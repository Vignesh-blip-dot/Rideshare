const mongoose = require('mongoose');
const TravelRequest = require('../models/TravelRequest');
const TravelGroup = require('../models/TravelGroup');
const ConnectionRequest = require('../models/ConnectionRequest');
const AppError = require('../utils/AppError');
const { emitToUser, emitToGroup } = require('../socket/emitter');
const {
  haversineDistanceMeters,
  metersToRadians,
  getDepartureWindow,
  windowsOverlap,
  computeCompatibilityScore,
} = require('../utils/geo');

const DEFAULT_MATCH_CONFIG = Object.freeze({
  pickupRadiusMeters: Number(process.env.MATCH_PICKUP_RADIUS_METERS) || 1000,
  destinationRadiusMeters: Number(process.env.MATCH_DESTINATION_RADIUS_METERS) || 2000,
  defaultMaxMembers: Number(process.env.MATCH_DEFAULT_MAX_MEMBERS) || 8,
  sweepIntervalMs: Number(process.env.MATCHING_SWEEP_INTERVAL_MS) || 30000,
});

let sweepTimer = null;
let isSweeping = false;

function getGroupDepartureWindow(group) {
  const start = new Date(group.expectedDeparture);
  const end =
    group.matchingWindowEndsAt && group.matchingWindowEndsAt > start
      ? new Date(group.matchingWindowEndsAt)
      : new Date(start.getTime() + 30 * 60 * 1000);
  return { start, end };
}

function summarizeGroupForMatch(group, metrics = {}) {
  return {
    groupId: String(group._id),
    pickupLocation: group.pickupLocation,
    destination: group.destination,
    expectedDeparture: group.expectedDeparture,
    matchingWindowEndsAt: group.matchingWindowEndsAt,
    occupiedSeats: group.activePassengerCount,
    maxMembers: group.maxMembers,
    availableSeats: Math.max(0, group.maxMembers - group.activePassengerCount),
    memberCount: group.members.filter((m) => m.status === 'ACTIVE').length,
    ...metrics,
  };
}

function summarizeRequestForMatch(request, metrics = {}) {
  return {
    requestId: String(request._id),
    passengerCount: request.passengerCount,
    pickupLocation: request.pickupLocation,
    destination: request.destination,
    expectedDeparture: request.expectedDeparture,
    maxWaitingTime: request.maxWaitingTime,
    pickupNote: request.pickupNote || null,
    ...metrics,
  };
}

function evaluatePairCompatibility({
  pickupA,
  destA,
  winA,
  pickupB,
  destB,
  winB,
  maxPickupMeters,
  maxDestinationMeters,
}) {
  if (!windowsOverlap(winA, winB)) {
    return null;
  }

  const pickupDistanceMeters = Math.round(
    haversineDistanceMeters(pickupA.coordinates.coordinates, pickupB.coordinates.coordinates)
  );
  if (pickupDistanceMeters > maxPickupMeters) {
    return null;
  }

  const destinationDistanceMeters = Math.round(
    haversineDistanceMeters(destA.coordinates.coordinates, destB.coordinates.coordinates)
  );
  if (destinationDistanceMeters > maxDestinationMeters) {
    return null;
  }

  const departureDiffMinutes = Math.round(
    Math.abs(winA.start.getTime() - winB.start.getTime()) / 60000
  );

  const compatibilityScore = computeCompatibilityScore({
    pickupDistanceMeters,
    destinationDistanceMeters,
    departureDiffMinutes,
    maxPickupMeters,
    maxDestinationMeters,
  });

  return {
    pickupDistanceMeters,
    destinationDistanceMeters,
    departureDiffMinutes,
    compatibilityScore,
  };
}

function buildSplitSuggestions(anchorRequest, compatibleRequests, maxMembers) {
  const allItems = [
    { id: String(anchorRequest._id), passengerCount: anchorRequest.passengerCount },
    ...compatibleRequests.map((r) => ({
      id: r.requestId,
      passengerCount: r.passengerCount,
    })),
  ];

  const totalPassengers = allItems.reduce((sum, item) => sum + item.passengerCount, 0);
  if (totalPassengers <= maxMembers) {
    return [];
  }

  // First-fit decreasing bin packing with anchorRequest pinned to Group 1
  const [anchor, ...rest] = allItems;
  rest.sort((a, b) => b.passengerCount - a.passengerCount);

  const bins = [{ totalPassengers: anchor.passengerCount, requestIds: [anchor.id] }];

  for (const item of rest) {
    const targetBin = bins.find((b) => b.totalPassengers + item.passengerCount <= maxMembers);
    if (targetBin) {
      targetBin.totalPassengers += item.passengerCount;
      targetBin.requestIds.push(item.id);
    } else {
      bins.push({ totalPassengers: item.passengerCount, requestIds: [item.id] });
    }
  }

  return bins.map((bin, idx) => ({
    suggestedGroupNumber: idx + 1,
    totalPassengers: bin.totalPassengers,
    maxMembers,
    requestIds: bin.requestIds,
  }));
}

async function findMatchesForRequest(requestOrId, options = {}) {
  const request =
    typeof requestOrId === 'string' || requestOrId instanceof mongoose.Types.ObjectId
      ? await TravelRequest.findById(requestOrId)
      : requestOrId;

  if (!request) {
    throw new AppError(404, 'Travel request not found', 'REQUEST_NOT_FOUND');
  }

  const now = new Date();
  if (request.status !== 'SEARCHING' || request.expiresAt <= now) {
    throw new AppError(
      409,
      'Matching is only available for active SEARCHING requests',
      'REQUEST_NOT_SEARCHING'
    );
  }

  const maxPickupMeters =
    Number(options.pickupRadiusMeters) || DEFAULT_MATCH_CONFIG.pickupRadiusMeters;
  const maxDestinationMeters =
    Number(options.destinationRadiusMeters) || DEFAULT_MATCH_CONFIG.destinationRadiusMeters;
  const maxMembers = DEFAULT_MATCH_CONFIG.defaultMaxMembers;

  const reqWin = getDepartureWindow(request.expectedDeparture, request.maxWaitingTime);
  const pickupCoords = request.pickupLocation.coordinates.coordinates;
  const radiusRadians = metersToRadians(maxPickupMeters);

  const [candidateGroups, candidateRequests, pendingSuggestions] = await Promise.all([
    TravelGroup.find({
      status: 'FORMING',
      willingToConnect: true,
      matchingWindowEndsAt: { $gt: now },
      'pickupLocation.coordinates': {
        $geoWithin: { $centerSphere: [pickupCoords, radiusRadians] },
      },
    }),
    TravelRequest.find({
      _id: { $ne: request._id },
      createdBy: { $ne: request.createdBy },
      status: 'SEARCHING',
      expiresAt: { $gt: now },
      'pickupLocation.coordinates': {
        $geoWithin: { $centerSphere: [pickupCoords, radiusRadians] },
      },
    }),
    ConnectionRequest.find({
      status: 'PENDING',
      expiresAt: { $gt: now },
      $or: [
        { requesterId: request.createdBy, travelRequestId: request._id },
        { targetRequestId: request._id },
      ],
    })
      .populate('requesterId', 'name userType affiliation')
      .populate('travelRequestId', 'pickupLocation destination expectedDeparture passengerCount pickupNote')
      .populate('targetRequestId', 'createdBy pickupLocation destination expectedDeparture passengerCount pickupNote')
      .populate('travelGroupId', 'pickupLocation destination expectedDeparture maxMembers'),
  ]);

  const compatibleGroups = [];
  for (const group of candidateGroups) {
    if (group.isActiveMember(request.createdBy)) {
      continue;
    }
    if (!group.hasCapacityFor(request.passengerCount)) {
      continue;
    }

    const effectivePickupMax = Math.min(maxPickupMeters, group.pickupRadiusMeters || maxPickupMeters);
    const effectiveDestMax = Math.min(
      maxDestinationMeters,
      group.destinationRadiusMeters || maxDestinationMeters
    );

    const metrics = evaluatePairCompatibility({
      pickupA: request.pickupLocation,
      destA: request.destination,
      winA: reqWin,
      pickupB: group.pickupLocation,
      destB: group.destination,
      winB: getGroupDepartureWindow(group),
      maxPickupMeters: effectivePickupMax,
      maxDestinationMeters: effectiveDestMax,
    });

    if (metrics) {
      compatibleGroups.push(summarizeGroupForMatch(group, metrics));
    }
  }
  compatibleGroups.sort((a, b) => b.compatibilityScore - a.compatibilityScore);

  const compatibleRequests = [];
  for (const peer of candidateRequests) {
    if (request.passengerCount + peer.passengerCount > maxMembers) {
      continue;
    }

    const metrics = evaluatePairCompatibility({
      pickupA: request.pickupLocation,
      destA: request.destination,
      winA: reqWin,
      pickupB: peer.pickupLocation,
      destB: peer.destination,
      winB: getDepartureWindow(peer.expectedDeparture, peer.maxWaitingTime),
      maxPickupMeters,
      maxDestinationMeters,
    });

    if (metrics) {
      compatibleRequests.push(summarizeRequestForMatch(peer, metrics));
    }
  }
  compatibleRequests.sort((a, b) => b.compatibilityScore - a.compatibilityScore);

  const splitSuggestions = buildSplitSuggestions(request, compatibleRequests, maxMembers);

  return {
    requestId: String(request._id),
    compatibleGroups,
    compatibleRequests,
    splitSuggestions,
    pendingConnections: pendingSuggestions,
  };
}

async function findMatchesForGroup(groupId, userId, options = {}) {
  if (!mongoose.isValidObjectId(groupId)) {
    throw new AppError(400, 'Invalid travel group ID', 'INVALID_GROUP_ID');
  }

  const group = await TravelGroup.findById(groupId);
  if (!group) {
    throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
  }

  if (!group.isActiveMember(userId)) {
    throw new AppError(403, 'Only active group members can view group match suggestions', 'FORBIDDEN');
  }

  const now = new Date();
  if (group.status !== 'FORMING' || group.matchingWindowEndsAt <= now) {
    return {
      groupId: String(group._id),
      compatibleRequests: [],
      compatibleGroups: [],
      pendingConnections: [],
    };
  }

  const maxPickupMeters = Math.min(
    Number(options.pickupRadiusMeters) || DEFAULT_MATCH_CONFIG.pickupRadiusMeters,
    group.pickupRadiusMeters || DEFAULT_MATCH_CONFIG.pickupRadiusMeters
  );
  const maxDestinationMeters = Math.min(
    Number(options.destinationRadiusMeters) || DEFAULT_MATCH_CONFIG.destinationRadiusMeters,
    group.destinationRadiusMeters || DEFAULT_MATCH_CONFIG.destinationRadiusMeters
  );

  const groupWin = getGroupDepartureWindow(group);
  const pickupCoords = group.pickupLocation.coordinates.coordinates;
  const radiusRadians = metersToRadians(maxPickupMeters);
  const activeMemberIds = new Set(
    group.members.filter((m) => m.status === 'ACTIVE').map((m) => String(m.userId))
  );

  const [candidateRequests, candidateGroups, pendingConnections] = await Promise.all([
    TravelRequest.find({
      status: 'SEARCHING',
      expiresAt: { $gt: now },
      'pickupLocation.coordinates': {
        $geoWithin: { $centerSphere: [pickupCoords, radiusRadians] },
      },
    }),
    TravelGroup.find({
      _id: { $ne: group._id },
      status: 'FORMING',
      willingToConnect: true,
      matchingWindowEndsAt: { $gt: now },
      'pickupLocation.coordinates': {
        $geoWithin: { $centerSphere: [pickupCoords, radiusRadians] },
      },
    }),
    ConnectionRequest.find({
      status: 'PENDING',
      expiresAt: { $gt: now },
      $or: [{ travelGroupId: group._id }, { sourceGroupId: group._id }],
    }),
  ]);

  const compatibleRequests = [];
  for (const reqDoc of candidateRequests) {
    if (activeMemberIds.has(String(reqDoc.createdBy))) {
      continue;
    }
    if (!group.hasCapacityFor(reqDoc.passengerCount)) {
      continue;
    }

    const metrics = evaluatePairCompatibility({
      pickupA: group.pickupLocation,
      destA: group.destination,
      winA: groupWin,
      pickupB: reqDoc.pickupLocation,
      destB: reqDoc.destination,
      winB: getDepartureWindow(reqDoc.expectedDeparture, reqDoc.maxWaitingTime),
      maxPickupMeters,
      maxDestinationMeters,
    });

    if (metrics) {
      compatibleRequests.push(summarizeRequestForMatch(reqDoc, metrics));
    }
  }
  compatibleRequests.sort((a, b) => b.compatibilityScore - a.compatibilityScore);

  const compatibleGroups = [];
  for (const other of candidateGroups) {
    const otherActiveUsers = other.members
      .filter((m) => m.status === 'ACTIVE')
      .map((m) => String(m.userId));
    const overlapsMember = otherActiveUsers.some((id) => activeMemberIds.has(id));
    if (overlapsMember) {
      continue;
    }

    const combinedCapacity = Math.min(group.maxMembers, other.maxMembers);
    if (group.activePassengerCount + other.activePassengerCount > combinedCapacity) {
      continue;
    }

    const pairPickupMax = Math.min(
      maxPickupMeters,
      other.pickupRadiusMeters || DEFAULT_MATCH_CONFIG.pickupRadiusMeters
    );
    const pairDestMax = Math.min(
      maxDestinationMeters,
      other.destinationRadiusMeters || DEFAULT_MATCH_CONFIG.destinationRadiusMeters
    );

    const metrics = evaluatePairCompatibility({
      pickupA: group.pickupLocation,
      destA: group.destination,
      winA: groupWin,
      pickupB: other.pickupLocation,
      destB: other.destination,
      winB: getGroupDepartureWindow(other),
      maxPickupMeters: pairPickupMax,
      maxDestinationMeters: pairDestMax,
    });

    if (metrics) {
      compatibleGroups.push(summarizeGroupForMatch(other, metrics));
    }
  }
  compatibleGroups.sort((a, b) => b.compatibilityScore - a.compatibilityScore);

  return {
    groupId: String(group._id),
    compatibleRequests,
    compatibleGroups,
    pendingConnections,
  };
}

async function expireStaleRecords(now = new Date()) {
  const [expiredRequests, expiredConnections, readyGroups] = await Promise.all([
    TravelRequest.updateMany(
      { status: 'SEARCHING', expiresAt: { $lte: now } },
      { $set: { status: 'EXPIRED' } }
    ),
    ConnectionRequest.updateMany(
      { status: 'PENDING', expiresAt: { $lte: now } },
      { $set: { status: 'EXPIRED' } }
    ),
    TravelGroup.updateMany(
      { status: 'FORMING', matchingWindowEndsAt: { $lte: now } },
      { $set: { status: 'READY' } }
    ),
  ]);

  return {
    expiredRequests: expiredRequests.modifiedCount,
    expiredConnections: expiredConnections.modifiedCount,
    closedFormingGroups: readyGroups.modifiedCount,
  };
}

async function createSuggestionIfAbsent(filter, doc) {
  const existing = await ConnectionRequest.findOne({
    ...filter,
    status: { $in: ['PENDING', 'REJECTED'] },
  }).select('_id');

  if (existing) {
    return null;
  }

  try {
    return await ConnectionRequest.create(doc);
  } catch (error) {
    // Ignore duplicate key races on partial unique indexes
    if (error.code === 11000) {
      return null;
    }
    throw error;
  }
}

async function runMatchingSweep() {
  if (isSweeping) {
    return { skipped: true };
  }

  isSweeping = true;
  try {
    const now = new Date();
    const expiryStats = await expireStaleRecords(now);

    const [searchingRequests, formingGroups] = await Promise.all([
      TravelRequest.find({ status: 'SEARCHING', expiresAt: { $gt: now } }).limit(200),
      TravelGroup.find({
        status: 'FORMING',
        willingToConnect: true,
        matchingWindowEndsAt: { $gt: now },
      }).limit(200),
    ]);

    let requestSuggestionsCreated = 0;
    let groupMergeSuggestionsCreated = 0;

    // 1. System suggestions: SEARCHING TravelRequest <-> FORMING TravelGroup
    for (const reqDoc of searchingRequests) {
      const reqWin = getDepartureWindow(reqDoc.expectedDeparture, reqDoc.maxWaitingTime);
      for (const group of formingGroups) {
        if (group.isActiveMember(reqDoc.createdBy) || !group.hasCapacityFor(reqDoc.passengerCount)) {
          continue;
        }

        const metrics = evaluatePairCompatibility({
          pickupA: reqDoc.pickupLocation,
          destA: reqDoc.destination,
          winA: reqWin,
          pickupB: group.pickupLocation,
          destB: group.destination,
          winB: getGroupDepartureWindow(group),
          maxPickupMeters: Math.min(
            DEFAULT_MATCH_CONFIG.pickupRadiusMeters,
            group.pickupRadiusMeters || DEFAULT_MATCH_CONFIG.pickupRadiusMeters
          ),
          maxDestinationMeters: Math.min(
            DEFAULT_MATCH_CONFIG.destinationRadiusMeters,
            group.destinationRadiusMeters || DEFAULT_MATCH_CONFIG.destinationRadiusMeters
          ),
        });

        if (!metrics) {
          continue;
        }

        const expiresAt = new Date(
          Math.min(reqDoc.expiresAt.getTime(), group.matchingWindowEndsAt.getTime())
        );

        const created = await createSuggestionIfAbsent(
          {
            connectionType: 'REQUEST_TO_GROUP',
            travelGroupId: group._id,
            requesterId: reqDoc.createdBy,
          },
          {
            connectionType: 'REQUEST_TO_GROUP',
            travelGroupId: group._id,
            requesterId: reqDoc.createdBy,
            travelRequestId: reqDoc._id,
            direction: 'MATCH_SUGGESTION',
            requesterAccepted: false,
            groupAccepted: false,
            status: 'PENDING',
            expiresAt,
          }
        );

        if (created) {
          requestSuggestionsCreated += 1;
          emitToUser(reqDoc.createdBy, 'notification:match_suggestion', { connection: created });
          emitToGroup(group._id, 'notification:match_suggestion', { connection: created });
        }
      }
    }

    // 2. System suggestions: small FORMING TravelGroup <-> compatible FORMING TravelGroup
    for (let i = 0; i < formingGroups.length; i += 1) {
      for (let j = i + 1; j < formingGroups.length; j += 1) {
        const groupA = formingGroups[i];
        const groupB = formingGroups[j];

        const combinedLimit = Math.min(groupA.maxMembers, groupB.maxMembers);
        if (groupA.activePassengerCount + groupB.activePassengerCount > combinedLimit) {
          continue;
        }

        const aActive = new Set(
          groupA.members.filter((m) => m.status === 'ACTIVE').map((m) => String(m.userId))
        );
        const overlapsUser = groupB.members.some(
          (m) => m.status === 'ACTIVE' && aActive.has(String(m.userId))
        );
        if (overlapsUser) {
          continue;
        }

        const metrics = evaluatePairCompatibility({
          pickupA: groupA.pickupLocation,
          destA: groupA.destination,
          winA: getGroupDepartureWindow(groupA),
          pickupB: groupB.pickupLocation,
          destB: groupB.destination,
          winB: getGroupDepartureWindow(groupB),
          maxPickupMeters: Math.min(
            DEFAULT_MATCH_CONFIG.pickupRadiusMeters,
            groupA.pickupRadiusMeters || DEFAULT_MATCH_CONFIG.pickupRadiusMeters,
            groupB.pickupRadiusMeters || DEFAULT_MATCH_CONFIG.pickupRadiusMeters
          ),
          maxDestinationMeters: Math.min(
            DEFAULT_MATCH_CONFIG.destinationRadiusMeters,
            groupA.destinationRadiusMeters || DEFAULT_MATCH_CONFIG.destinationRadiusMeters,
            groupB.destinationRadiusMeters || DEFAULT_MATCH_CONFIG.destinationRadiusMeters
          ),
        });

        if (!metrics) {
          continue;
        }

        const [first, second] =
          String(groupA._id) < String(groupB._id) ? [groupA, groupB] : [groupB, groupA];
        const expiresAt = new Date(
          Math.min(first.matchingWindowEndsAt.getTime(), second.matchingWindowEndsAt.getTime())
        );

        const created = await createSuggestionIfAbsent(
          {
            connectionType: 'GROUP_TO_GROUP',
            $or: [
              { sourceGroupId: first._id, travelGroupId: second._id },
              { sourceGroupId: second._id, travelGroupId: first._id },
            ],
          },
          {
            connectionType: 'GROUP_TO_GROUP',
            sourceGroupId: first._id,
            travelGroupId: second._id,
            direction: 'MATCH_SUGGESTION',
            requesterAccepted: false,
            groupAccepted: false,
            status: 'PENDING',
            expiresAt,
          }
        );

        if (created) {
          groupMergeSuggestionsCreated += 1;
          emitToGroup(first._id, 'notification:match_suggestion', { connection: created });
          emitToGroup(second._id, 'notification:match_suggestion', { connection: created });
        }
      }
    }

    return {
      ...expiryStats,
      requestSuggestionsCreated,
      groupMergeSuggestionsCreated,
    };
  } finally {
    isSweeping = false;
  }
}

function triggerMatchingSweepAsync() {
  setImmediate(() => {
    runMatchingSweep().catch((err) => {
      console.error('Matching sweep error:', err.message);
    });
  });
}

function startMatchingLoop(intervalMs = DEFAULT_MATCH_CONFIG.sweepIntervalMs) {
  if (sweepTimer) {
    return sweepTimer;
  }
  sweepTimer = setInterval(() => {
    runMatchingSweep().catch((err) => {
      console.error('Scheduled matching sweep error:', err.message);
    });
  }, intervalMs);

  if (typeof sweepTimer.unref === 'function') {
    sweepTimer.unref();
  }
  return sweepTimer;
}

function stopMatchingLoop() {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}

module.exports = {
  DEFAULT_MATCH_CONFIG,
  findMatchesForRequest,
  findMatchesForGroup,
  runMatchingSweep,
  triggerMatchingSweepAsync,
  startMatchingLoop,
  stopMatchingLoop,
};
