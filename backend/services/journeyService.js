const crypto = require('crypto');
const mongoose = require('mongoose');
const Journey = require('../models/Journey');
const TravelGroup = require('../models/TravelGroup');
const TravelRequest = require('../models/TravelRequest');
const ConnectionRequest = require('../models/ConnectionRequest');
const User = require('../models/User');
const { isValidLngLat } = require('../models/schemas/locationSchema');
const AppError = require('../utils/AppError');
const { haversineDistanceMeters } = require('../utils/geo');
const { isRecent, LIVE_LOCATION_MAX_AGE_MS, PICKUP_CHECK_IN_MAX_AGE_MS } = require('../utils/liveLocation');
const { runInTransaction } = require('../utils/transaction');
const { postSystemMessage, postSosMessage } = require('./messageService');
const { emitToGroup, emitToUser } = require('../socket/emitter');

function ensureValidId(id, label) {
  if (!mongoose.isValidObjectId(id)) {
    throw new AppError(400, `Invalid ${label}`, 'INVALID_ID');
  }
}

async function startJourney(userId, payload = {}) {
  const {
    groupId,
    coordinates,
    pickupConfirmed = false,
    confirmWarnings = false,
  } = payload;
  ensureValidId(groupId, 'groupId');

  const preCheck = await (async () => {
    const group = await TravelGroup.findById(groupId).populate(
      'members.userId',
      'name userType affiliation'
    );
    if (!group) {
      throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
    }

    if (!group.isActiveMember(userId)) {
      throw new AppError(403, 'Only group members can view or start the journey', 'FORBIDDEN');
    }

    if (String(group.createdBy) !== String(userId)) {
      throw new AppError(403, 'Only the group organizer can start the journey', 'FORBIDDEN');
    }

    if (group.status !== 'READY') {
      throw new AppError(
        409,
        group.status === 'FORMING'
          ? 'Close matching before starting the journey'
          : `Cannot start journey when group status is ${group.status}`,
        'INVALID_GROUP_STATE'
      );
    }

    const existingActive = await Journey.findOne({
      groupId: group._id,
      status: { $in: ['NOT_STARTED', 'IN_PROGRESS'] },
    });
    if (existingActive) {
      throw new AppError(409, 'An active journey already exists for this group', 'JOURNEY_EXISTS');
    }

    const allowedRadiusMeters = group.pickupRadiusMeters || 1000;
    const pickupCoords = group.pickupLocation.coordinates.coordinates;

    // 1. Evaluate organizer location
    let organizerCheck;
    if (isValidLngLat(coordinates)) {
      const distanceMeters = Math.round(haversineDistanceMeters(coordinates, pickupCoords));
      const withinGeofence = distanceMeters <= allowedRadiusMeters;
      organizerCheck = {
        userId: String(userId),
        verified: withinGeofence,
        status: withinGeofence ? 'WITHIN_GEOFENCE' : 'OUTSIDE_GEOFENCE',
        reason: withinGeofence ? null : 'OUTSIDE_GEOFENCE',
        distanceMeters,
        coordinates: [coordinates[0], coordinates[1]],
      };
    } else {
      organizerCheck = {
        userId: String(userId),
        verified: false,
        status: 'LOCATION_UNAVAILABLE',
        reason: 'LOCATION_UNAVAILABLE',
        distanceMeters: null,
        coordinates: null,
      };
    }

    // 2. Evaluate all other active passengers using their latest checked-in coordinates
    const passengerChecks = [];
    const locationWarnings = [];

    for (const member of group.members) {
      if (member.status !== 'ACTIVE') continue;
      const memberProfile = member.userId || {};
      const memberId = String(memberProfile._id || member.userId);
      if (memberId === String(userId)) continue;

      const memberName = memberProfile.name || 'Rider';
      const lastCoords = member.lastKnownLocation?.coordinates;

      if (isValidLngLat(lastCoords) && isRecent(member.lastKnownLocation.updatedAt, PICKUP_CHECK_IN_MAX_AGE_MS)) {
        const distanceMeters = Math.round(haversineDistanceMeters(lastCoords, pickupCoords));
        if (distanceMeters <= allowedRadiusMeters) {
          passengerChecks.push({
            userId: memberId,
            name: memberName,
            status: 'WITHIN_GEOFENCE',
            distanceMeters,
          });
        } else {
          passengerChecks.push({
            userId: memberId,
            name: memberName,
            status: 'OUTSIDE_GEOFENCE',
            reason: 'OUTSIDE_GEOFENCE',
            distanceMeters,
          });
          locationWarnings.push({
            userId: memberId,
            reason: 'OUTSIDE_GEOFENCE',
            distanceMeters,
          });
        }
      } else {
        passengerChecks.push({
          userId: memberId,
          name: memberName,
          status: 'LOCATION_UNAVAILABLE',
          reason: 'LOCATION_UNAVAILABLE',
          distanceMeters: null,
        });
        locationWarnings.push({
          userId: memberId,
          reason: 'LOCATION_UNAVAILABLE',
          distanceMeters: null,
        });
      }
    }

    return {
      group,
      allowedRadiusMeters,
      organizerCheck,
      passengerChecks,
      locationWarnings,
    };
  })();

  const { organizerCheck, passengerChecks, locationWarnings, allowedRadiusMeters } = preCheck;
  const hasAnyIssues = !organizerCheck.verified || locationWarnings.length > 0;

  if (confirmWarnings !== true && hasAnyIssues) {
    return {
      started: false,
      requiresConfirmation: true,
      allowedRadiusMeters,
      organizerCheck,
      passengerChecks,
    };
  }

  if (!organizerCheck.verified && pickupConfirmed !== true) {
    throw new AppError(
      400,
      'Manual pickup confirmation is required when organizer GPS is outside the geofence or unavailable',
      'PICKUP_CONFIRMATION_REQUIRED'
    );
  }

  const effectiveStartMethod = organizerCheck.verified ? 'GPS' : 'MANUAL';

  const result = await runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const group = await TravelGroup.findById(groupId).session(session);
    if (!group) {
      throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
    }

    if (!group.isActiveMember(userId) || String(group.createdBy) !== String(userId)) {
      throw new AppError(403, 'Only the group organizer can start the journey', 'FORBIDDEN');
    }

    if (!group.updatedAt || group.updatedAt.getTime() !== preCheck.group.updatedAt?.getTime()) {
      throw new AppError(409, 'The group has changed. Check pickup status again.', 'GROUP_CHANGED');
    }

    if (group.status !== 'READY') {
      throw new AppError(409, 'Group must be in READY state to start journey', 'INVALID_GROUP_STATE');
    }

    const now = new Date();
    const [journey] = await Journey.create(
      [
        {
          groupId: group._id,
          startedBy: userId,
          startMethod: effectiveStartMethod,
          status: 'IN_PROGRESS',
          startedAt: now,
          endedAt: null,
          memberLocations: [],
          startedWithLocationWarnings: locationWarnings.length > 0 || !organizerCheck.verified,
          locationWarnings,
        },
      ],
      opts
    );

    group.status = 'ACTIVE';
    group.willingToConnect = false;
    group.journeyId = journey._id;
    await group.save(opts);

    await ConnectionRequest.updateMany(
      {
        status: 'PENDING',
        $or: [{ travelGroupId: group._id }, { sourceGroupId: group._id }],
      },
      { $set: { status: 'CANCELLED' } },
      opts
    );

    const systemMessage = await postSystemMessage(
      group._id,
      `Journey started (${effectiveStartMethod}).`,
      session
    );

    const remainingUserIds = group.members
      .filter((m) => m.status === 'ACTIVE')
      .map((m) => String(m.userId));

    return { journey, group, systemMessage, remainingUserIds };
  });

  const hydratedJourney = await Journey.findById(result.journey._id)
    .populate('startedBy', 'name userType affiliation profileImage')
    .populate('memberLocations.userId', 'name userType affiliation profileImage');

  emitToGroup(groupId, 'chat:message', result.systemMessage);
  emitToGroup(groupId, 'journey:started', {
    journeyId: String(hydratedJourney._id),
    groupId: String(groupId),
  });
  const groupEvent = {
    groupId: String(groupId),
    reason: 'JOURNEY_STARTED',
    status: result.group.status,
  };
  emitToGroup(groupId, 'notification:group_updated', groupEvent);
  for (const memberId of result.remainingUserIds) {
    emitToUser(memberId, 'notification:group_updated', groupEvent);
  }

  return { started: true, journey: hydratedJourney };
}

async function updateMemberLocation(userId, journeyId, payload = {}) {
  ensureValidId(journeyId, 'journeyId');
  const { coordinates, pickupConfirmed } = payload;

  if (!isValidLngLat(coordinates)) {
    throw new AppError(
      400,
      'coordinates must be a valid [longitude, latitude] pair',
      'INVALID_COORDINATES'
    );
  }

  const journey = await Journey.findById(journeyId);
  if (!journey) {
    throw new AppError(404, 'Journey not found', 'JOURNEY_NOT_FOUND');
  }

  if (journey.status !== 'IN_PROGRESS') {
    throw new AppError(
      409,
      'Location updates are only allowed while journey is IN_PROGRESS',
      'JOURNEY_NOT_IN_PROGRESS'
    );
  }

  const group = await TravelGroup.findById(journey.groupId).select('members');
  if (!group || !group.isActiveMember(userId)) {
    throw new AppError(403, 'Only active group members can share journey location', 'FORBIDDEN');
  }

  const now = new Date();
  const cleanCoords = [coordinates[0], coordinates[1]];
  const setFields = {
    'memberLocations.$.coordinates': cleanCoords,
    'memberLocations.$.updatedAt': now,
  };
  if (pickupConfirmed !== undefined) {
    setFields['memberLocations.$.pickupConfirmed'] = Boolean(pickupConfirmed);
  }

  let updated = await Journey.findOneAndUpdate(
    {
      _id: journey._id,
      status: 'IN_PROGRESS',
      'memberLocations.userId': userId,
    },
    { $set: setFields },
    { returnDocument: 'after' }
  );

  if (!updated) {
    updated = await Journey.findOneAndUpdate(
      {
        _id: journey._id,
        status: 'IN_PROGRESS',
        'memberLocations.userId': { $ne: userId },
      },
      {
        $push: {
          memberLocations: {
            userId,
            coordinates: cleanCoords,
            updatedAt: now,
            pickupConfirmed: Boolean(pickupConfirmed),
          },
        },
      },
      { returnDocument: 'after' }
    );
  }

  if (!updated) {
    updated = await Journey.findOneAndUpdate(
      { _id: journey._id, status: 'IN_PROGRESS', 'memberLocations.userId': userId },
      { $set: setFields },
      { returnDocument: 'after' }
    );
  }

  if (!updated) {
    throw new AppError(409, 'Journey is no longer in progress', 'JOURNEY_NOT_IN_PROGRESS');
  }

  const sender = await User.findById(userId).select('name');

  const locationEvent = {
    journeyId: String(updated._id),
    groupId: String(updated.groupId),
    userId: String(userId),
    userName: sender?.name || 'Rider',
    coordinates: cleanCoords,
    updatedAt: now,
    sharing: true,
    ...(pickupConfirmed !== undefined ? { pickupConfirmed: Boolean(pickupConfirmed) } : {}),
  };

  emitToGroup(updated.groupId, 'journey:location_updated', locationEvent);

  return { locationUpdate: locationEvent };
}

async function stopSharingLocation(userId, journeyId) {
  ensureValidId(journeyId, 'journeyId');

  const journey = await Journey.findById(journeyId);
  if (!journey) {
    throw new AppError(404, 'Journey not found', 'JOURNEY_NOT_FOUND');
  }

  const group = await TravelGroup.findById(journey.groupId).select('members');
  if (!group || !group.isActiveMember(userId)) {
    throw new AppError(403, 'Only active group members can update sharing status', 'FORBIDDEN');
  }

  await Journey.updateOne(
    { _id: journey._id },
    { $pull: { memberLocations: { userId } } }
  );

  const locationEvent = {
    journeyId: String(journey._id),
    groupId: String(journey.groupId),
    userId: String(userId),
    coordinates: null,
    sharing: false,
    updatedAt: new Date(),
  };

  emitToGroup(journey.groupId, 'journey:location_updated', locationEvent);
  return { stopped: true, locationUpdate: locationEvent };
}

async function getJourneyById(userId, journeyId) {
  ensureValidId(journeyId, 'journeyId');

  const journey = await Journey.findById(journeyId)
    .populate('startedBy', 'name userType affiliation profileImage')
    .populate('memberLocations.userId', 'name userType affiliation profileImage');

  if (!journey) {
    throw new AppError(404, 'Journey not found', 'JOURNEY_NOT_FOUND');
  }

  const group = await TravelGroup.findById(journey.groupId).select('members');
  const isMember = group?.isActiveMember(userId);
  if (!isMember) {
    throw new AppError(403, 'Only group members can view this journey', 'FORBIDDEN');
  }

  return journey;
}

async function getJourneyByGroup(userId, groupId) {
  ensureValidId(groupId, 'groupId');

  const group = await TravelGroup.findById(groupId).select('members journeyId');
  if (!group) {
    throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
  }

  const isMember = group.isActiveMember(userId);
  if (!isMember) {
    throw new AppError(403, 'Only group members can view this group journey', 'FORBIDDEN');
  }

  if (!group.journeyId) {
    return null;
  }

  return Journey.findById(group.journeyId)
    .populate('startedBy', 'name userType affiliation profileImage')
    .populate('memberLocations.userId', 'name userType affiliation profileImage');
}

async function triggerSosAlert(userId, journeyId, payload = {}) {
  ensureValidId(journeyId, 'journeyId');

  const journey = await Journey.findById(journeyId);
  if (!journey) {
    throw new AppError(404, 'Journey not found', 'JOURNEY_NOT_FOUND');
  }

  if (journey.status !== 'IN_PROGRESS') {
    throw new AppError(409, 'SOS alert can only be sent during an active journey', 'JOURNEY_NOT_IN_PROGRESS');
  }

  const group = await TravelGroup.findById(journey.groupId).select('members');
  if (!group || !group.isActiveMember(userId)) {
    throw new AppError(403, 'Only active group members can send SOS alerts', 'FORBIDDEN');
  }

  const userDoc = await User.findById(userId).select('name');
  const senderName = userDoc?.name || 'A rider';

  const latestMemberLoc = journey.memberLocations.find(
    (m) => String(m.userId) === String(userId)
  );
  const coords = isValidLngLat(payload.coordinates)
    ? [payload.coordinates[0], payload.coordinates[1]]
    : latestMemberLoc && isValidLngLat(latestMemberLoc.coordinates) && isRecent(latestMemberLoc.updatedAt, LIVE_LOCATION_MAX_AGE_MS)
      ? latestMemberLoc.coordinates
      : null;

  const coordsText = coords
    ? ` Last GPS: ${coords[1].toFixed(5)}, ${coords[0].toFixed(5)}.`
    : ' GPS location is currently unavailable.';

  const alertText = `Emergency alert! ${senderName} has requested assistance during this journey.${coordsText} Please check their location and contact them immediately.`;
  const sosMessage = await postSosMessage(userId, journey.groupId, alertText);

  const sosPayload = {
    journeyId: String(journey._id),
    groupId: String(journey.groupId),
    userId: String(userId),
    senderName,
    coordinates: coords,
    message: sosMessage,
  };

  emitToGroup(journey.groupId, 'chat:message', sosMessage);
  emitToGroup(journey.groupId, 'journey:sos', sosPayload);
  for (const member of group.members) {
    if (member.status === 'ACTIVE' && String(member.userId) !== String(userId)) {
      emitToUser(member.userId, 'journey:sos', sosPayload);
    }
  }

  return sosPayload;
}

async function createShareLink(userId, journeyId) {
  ensureValidId(journeyId, 'journeyId');

  const journey = await Journey.findById(journeyId).select('+shareLinks');
  if (!journey) {
    throw new AppError(404, 'Journey not found', 'JOURNEY_NOT_FOUND');
  }

  const group = await TravelGroup.findById(journey.groupId).select('members');
  if (!group || !group.isActiveMember(userId)) {
    throw new AppError(403, 'Only active group members can create a share link', 'FORBIDDEN');
  }

  if (!['NOT_STARTED', 'IN_PROGRESS'].includes(journey.status)) {
    throw new AppError(409, 'Cannot share a completed or cancelled journey', 'JOURNEY_CLOSED');
  }

  const now = new Date();
  const existingActive = journey.shareLinks.find(
    (link) =>
      String(link.createdBy) === String(userId) && !link.revokedAt && link.expiresAt > now
  );

  if (existingActive) {
    return {
      token: existingActive.token,
      expiresAt: existingActive.expiresAt,
    };
  }

  const token = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(now.getTime() + 12 * 60 * 60 * 1000);
  journey.shareLinks.push({
    token,
    createdBy: userId,
    createdAt: now,
    revokedAt: null,
    expiresAt,
  });
  await journey.save();

  return { token, expiresAt };
}

async function revokeShareLinks(userId, journeyId) {
  ensureValidId(journeyId, 'journeyId');

  const journey = await Journey.findById(journeyId).select('+shareLinks');
  if (!journey) {
    throw new AppError(404, 'Journey not found', 'JOURNEY_NOT_FOUND');
  }

  const group = await TravelGroup.findById(journey.groupId).select('members');
  if (!group || !group.isActiveMember(userId)) {
    throw new AppError(403, 'Only active group members can revoke share links', 'FORBIDDEN');
  }

  const now = new Date();
  let revokedCount = 0;
  for (const link of journey.shareLinks) {
    if (String(link.createdBy) === String(userId) && !link.revokedAt) {
      link.revokedAt = now;
      revokedCount += 1;
    }
  }
  await journey.save();

  return { revoked: true, revokedCount };
}

async function getSharedTripByToken(token) {
  if (typeof token !== 'string' || token.trim().length < 16) {
    throw new AppError(404, 'Shared trip link is invalid', 'SHARE_LINK_INVALID');
  }

  const cleanToken = token.trim();
  const journey = await Journey.findOne({ 'shareLinks.token': cleanToken }).select('+shareLinks');
  if (!journey) {
    throw new AppError(404, 'Shared trip link not found', 'SHARE_LINK_NOT_FOUND');
  }

  const now = new Date();
  const link = journey.shareLinks.find((item) => item.token === cleanToken);
  if (!link || link.revokedAt || link.expiresAt <= now) {
    throw new AppError(410, 'This shared trip link has expired or been revoked', 'SHARE_LINK_REVOKED');
  }

  const group = await TravelGroup.findById(journey.groupId).select(
    'pickupLocation destination expectedDeparture members status'
  );
  if (!group) {
    throw new AppError(404, 'Trip details unavailable', 'GROUP_NOT_FOUND');
  }

  if (!group.isActiveMember(link.createdBy)) {
    throw new AppError(410, 'This shared trip link is no longer active', 'SHARE_LINK_REVOKED');
  }

  const locations = journey.status === 'IN_PROGRESS'
    ? journey.memberLocations.filter((location) =>
        String(location.userId) === String(link.createdBy) &&
        isRecent(location.updatedAt, LIVE_LOCATION_MAX_AGE_MS)
      )
    : [];

  const passengerCount = group.members.reduce(
    (sum, m) => (m.status === 'ACTIVE' ? sum + (m.passengerCount || 1) : sum),
    0
  );

  return {
    status: journey.status,
    pickupLocation: group.pickupLocation,
    destination: group.destination,
    expectedDeparture: group.expectedDeparture,
    passengerCount,
    startedAt: journey.startedAt,
    endedAt: journey.endedAt,
    activeLocationCount: locations.length,
    anonymizedLocations: locations.map((loc) => ({
      coordinates: loc.coordinates,
      updatedAt: loc.updatedAt,
    })),
  };
}

async function finishJourney(userId, journeyId, targetStatus) {
  ensureValidId(journeyId, 'journeyId');

  const result = await runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const journey = await Journey.findById(journeyId).select('+shareLinks').session(session);
    if (!journey) {
      throw new AppError(404, 'Journey not found', 'JOURNEY_NOT_FOUND');
    }

    const group = await TravelGroup.findById(journey.groupId).session(session);
    if (!group || !group.isActiveMember(userId) || String(group.createdBy) !== String(userId)) {
      throw new AppError(403, 'Only the group organizer can finish a journey', 'FORBIDDEN');
    }

    if (targetStatus === 'COMPLETED' && journey.status !== 'IN_PROGRESS') {
      throw new AppError(409, 'Only an IN_PROGRESS journey can be completed', 'INVALID_JOURNEY_STATE');
    }

    if (
      targetStatus === 'CANCELLED' &&
      !['NOT_STARTED', 'IN_PROGRESS'].includes(journey.status)
    ) {
      throw new AppError(409, 'Journey is already closed', 'INVALID_JOURNEY_STATE');
    }

    const now = new Date();
    journey.status = targetStatus;
    journey.endedAt = now;
    // Automatically stop sharing live locations when the journey ends
    journey.memberLocations = [];
    for (const link of journey.shareLinks) {
      if (!link.revokedAt && link.expiresAt > now) {
        link.expiresAt = new Date(Math.min(link.expiresAt.getTime(), now.getTime() + 15 * 60 * 1000));
      }
    }
    await journey.save(opts);

    group.status = targetStatus;
    group.willingToConnect = false;
    await group.save(opts);

    const activeRequestIds = group.members
      .filter((m) => m.status === 'ACTIVE')
      .map((m) => m.travelRequestId);
    if (activeRequestIds.length > 0) {
      await TravelRequest.updateMany(
        { _id: { $in: activeRequestIds }, status: 'MATCHED' },
        { $set: { status: targetStatus } },
        opts
      );
    }

    const text = targetStatus === 'COMPLETED' ? 'Journey completed.' : 'Journey cancelled.';
    const systemMessage = await postSystemMessage(group._id, text, session);
    const activeUserIds = group.members
      .filter((m) => m.status === 'ACTIVE')
      .map((m) => String(m.userId));

    return { journey, group, systemMessage, activeUserIds };
  });

  const groupId = String(result.group._id);
  const eventName = targetStatus === 'COMPLETED' ? 'journey:completed' : 'journey:cancelled';

  emitToGroup(groupId, 'chat:message', result.systemMessage);
  emitToGroup(groupId, eventName, { journeyId: String(result.journey._id), groupId });
  const groupEvent = {
    groupId,
    reason: targetStatus === 'COMPLETED' ? 'JOURNEY_COMPLETED' : 'JOURNEY_CANCELLED',
    status: result.group.status,
  };
  emitToGroup(groupId, 'notification:group_updated', groupEvent);
  for (const memberId of result.activeUserIds) {
    emitToUser(memberId, 'notification:group_updated', groupEvent);
  }

  return { journey: result.journey, group: result.group };
}

async function completeJourney(userId, journeyId) {
  return finishJourney(userId, journeyId, 'COMPLETED');
}

async function cancelJourney(userId, journeyId) {
  return finishJourney(userId, journeyId, 'CANCELLED');
}

module.exports = {
  startJourney,
  updateMemberLocation,
  stopSharingLocation,
  getJourneyById,
  getJourneyByGroup,
  triggerSosAlert,
  createShareLink,
  revokeShareLinks,
  getSharedTripByToken,
  completeJourney,
  cancelJourney,
};
