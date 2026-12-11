const mongoose = require('mongoose');
require('../models/Journey');
const TravelGroup = require('../models/TravelGroup');
const TravelRequest = require('../models/TravelRequest');
const ConnectionRequest = require('../models/ConnectionRequest');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const { runInTransaction } = require('../utils/transaction');
const { isValidLngLat } = require('../models/schemas/locationSchema');
const { haversineDistanceMeters } = require('../utils/geo');
const { postSystemMessage } = require('./messageService');
const { emitToGroup, emitToUser, removeGroupMember } = require('../socket/emitter');

async function getUserDisplayName(userId) {
  if (!userId) return null;
  const user = await User.findById(userId).select('name');
  return user?.name || null;
}

function ensureValidId(id, label) {
  if (!mongoose.isValidObjectId(id)) {
    throw new AppError(400, `Invalid ${label}`, 'INVALID_ID');
  }
}

async function createGroupFromRequest(userId, payload = {}) {
  return runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const {
      travelRequestId,
      maxMembers = 8,
      pickupRadiusMeters = 1000,
      destinationRadiusMeters = 2000,
      isPubliclyDiscoverable = true,
      willingToConnect = true,
      matchingWindowEndsAt,
    } = payload;

    let reqDoc;
    if (travelRequestId) {
      ensureValidId(travelRequestId, 'travelRequestId');
      reqDoc = await TravelRequest.findById(travelRequestId).session(session);
    } else {
      reqDoc = await TravelRequest.findOne({ createdBy: userId, status: 'SEARCHING' }).session(session);
    }

    if (!reqDoc || String(reqDoc.createdBy) !== String(userId)) {
      throw new AppError(404, 'Active SEARCHING travel request not found', 'REQUEST_NOT_FOUND');
    }

    const now = new Date();
    if (reqDoc.status !== 'SEARCHING' || reqDoc.expiresAt <= now) {
      throw new AppError(409, 'Only active SEARCHING requests can start a group', 'REQUEST_NOT_SEARCHING');
    }

    const existingGroup = await TravelGroup.findActiveGroupForUser(userId, session);
    if (existingGroup) {
      throw new AppError(409, 'You already belong to an active travel group', 'ACTIVE_GROUP_EXISTS');
    }

    if (reqDoc.passengerCount > maxMembers) {
      throw new AppError(400, 'maxMembers cannot be less than passengerCount', 'CAPACITY_EXCEEDED');
    }

    const cutoff = matchingWindowEndsAt ? new Date(matchingWindowEndsAt) : reqDoc.expiresAt;
    if (Number.isNaN(cutoff.getTime()) || cutoff <= now) {
      throw new AppError(400, 'matchingWindowEndsAt must be a future date', 'INVALID_DATE');
    }

    const [group] = await TravelGroup.create(
      [
        {
          createdBy: userId,
          members: [
            {
              userId,
              travelRequestId: reqDoc._id,
              passengerCount: reqDoc.passengerCount,
              joinedAt: now,
              status: 'ACTIVE',
            },
          ],
          pickupLocation: reqDoc.pickupLocation,
          destination: reqDoc.destination,
          pickupRadiusMeters,
          destinationRadiusMeters,
          expectedDeparture: reqDoc.expectedDeparture,
          maxMembers,
          status: 'FORMING',
          isPubliclyDiscoverable,
          willingToConnect,
          matchingWindowEndsAt: cutoff,
        },
      ],
      opts
    );

    reqDoc.status = 'MATCHED';
    reqDoc.groupId = group._id;
    await reqDoc.save(opts);

    await ConnectionRequest.updateMany(
      {
        status: 'PENDING',
        $or: [{ travelRequestId: reqDoc._id }, { targetRequestId: reqDoc._id }],
      },
      { $set: { status: 'CANCELLED' } },
      opts
    );

    await postSystemMessage(group._id, 'Travel group created.', session);

    return group;
  });
}

async function getMyActiveGroup(userId) {
  return TravelGroup.findOne({
    status: { $in: ['FORMING', 'READY', 'ACTIVE'] },
    members: { $elemMatch: { userId, status: 'ACTIVE' } },
  })
    .populate('members.userId', 'name userType affiliation profileImage')
    .populate('journeyId');
}

async function getGroupById(userId, groupId) {
  ensureValidId(groupId, 'groupId');
  const group = await TravelGroup.findById(groupId)
    .populate('members.userId', 'name userType affiliation profileImage')
    .populate('journeyId');

  if (!group) {
    throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
  }

  if (!group.isActiveMember(userId)) {
    throw new AppError(403, 'Only active group members can view full group details', 'FORBIDDEN');
  }

  return group;
}

async function leaveGroup(userId, groupId, { reopenRequest = false } = {}) {
  ensureValidId(groupId, 'groupId');

  const result = await runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const group = await TravelGroup.findById(groupId).session(session);
    if (!group) {
      throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
    }

    if (!group.isActiveMember(userId)) {
      throw new AppError(403, 'You are not an active member of this group', 'NOT_A_MEMBER');
    }

    if (group.status === 'ACTIVE') {
      throw new AppError(409, 'Cannot leave a group while the journey is in progress', 'JOURNEY_IN_PROGRESS');
    }

    if (['COMPLETED', 'CANCELLED'].includes(group.status)) {
      throw new AppError(409, `Group is already ${group.status.toLowerCase()}`, 'GROUP_CLOSED');
    }

    let leftMember = null;
    for (const member of group.members) {
      if (member.status === 'ACTIVE' && String(member.userId) === String(userId)) {
        member.status = 'LEFT';
        member.lastKnownLocation = null;
        leftMember = member;
      }
    }

    const remainingActive = group.members.filter((m) => m.status === 'ACTIVE');
    if (remainingActive.length === 0) {
      group.status = 'CANCELLED';
      group.willingToConnect = false;
    } else if (String(group.createdBy) === String(userId)) {
      // Auto-transfer organizer role so the remaining group is never deadlocked
      group.createdBy = remainingActive[0].userId;
    }

    await group.save(opts);

    if (leftMember?.travelRequestId) {
      const reqDoc = await TravelRequest.findById(leftMember.travelRequestId).session(session);
      if (reqDoc && reqDoc.status === 'MATCHED') {
        const now = new Date();
        if (reopenRequest && reqDoc.expiresAt > now) {
          reqDoc.status = 'SEARCHING';
          reqDoc.groupId = null;
        } else {
          reqDoc.status = 'CANCELLED';
        }
        await reqDoc.save(opts);
      }
    }

    if (group.status === 'CANCELLED') {
      await ConnectionRequest.updateMany(
        {
          status: 'PENDING',
          $or: [{ travelGroupId: group._id }, { sourceGroupId: group._id }],
        },
        { $set: { status: 'CANCELLED' } },
        opts
      );
    }

    const actorName = await getUserDisplayName(userId);
    const systemMessage = await postSystemMessage(
      group._id,
      `${actorName || 'A member'} left the group.`,
      session
    );

    const remainingUserIds = remainingActive.map((m) => String(m.userId));
    return { group, systemMessage, actorName, remainingUserIds };
  });

  removeGroupMember(userId, groupId);
  const payload = {
    groupId: String(groupId),
    reason: 'MEMBER_LEFT',
    status: result.group.status,
    actorId: String(userId),
    actorName: result.actorName,
  };

  emitToGroup(groupId, 'chat:message', result.systemMessage);
  emitToGroup(groupId, 'notification:group_updated', payload);
  for (const memberId of result.remainingUserIds) {
    emitToUser(memberId, 'notification:group_updated', payload);
  }

  return { group: result.group };
}

async function closeGroupMatching(userId, groupId) {
  ensureValidId(groupId, 'groupId');

  const result = await runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const group = await TravelGroup.findById(groupId).session(session);
    if (!group) {
      throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
    }

    if (!group.isActiveMember(userId) || String(group.createdBy) !== String(userId)) {
      throw new AppError(403, 'Only the group organizer can close matching', 'FORBIDDEN');
    }

    if (group.status !== 'FORMING') {
      throw new AppError(409, 'Only FORMING groups can close matching', 'INVALID_GROUP_STATE');
    }

    group.status = 'READY';
    group.willingToConnect = false;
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
      'Group formation closed. Ready for journey.',
      session
    );

    return { group, systemMessage };
  });

  const actorName = await getUserDisplayName(userId);
  emitToGroup(groupId, 'chat:message', result.systemMessage);
  emitToGroup(groupId, 'notification:group_updated', {
    groupId: String(groupId),
    reason: 'MATCHING_CLOSED',
    status: result.group.status,
    actorId: String(userId),
    actorName,
  });

  return result.group;
}

async function reopenGroupMatching(userId, groupId) {
  ensureValidId(groupId, 'groupId');

  const result = await runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const group = await TravelGroup.findById(groupId).session(session);
    if (!group) {
      throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
    }

    if (!group.isActiveMember(userId) || String(group.createdBy) !== String(userId)) {
      throw new AppError(403, 'Only the group organizer can reopen matching', 'FORBIDDEN');
    }

    if (group.status !== 'READY') {
      throw new AppError(409, 'Only READY groups can reopen matching', 'INVALID_GROUP_STATE');
    }

    const now = new Date();
    if (group.matchingWindowEndsAt <= now) {
      throw new AppError(
        409,
        'Matching window has already expired for this trip',
        'MATCHING_WINDOW_EXPIRED'
      );
    }

    group.status = 'FORMING';
    group.willingToConnect = true;
    await group.save(opts);

    const systemMessage = await postSystemMessage(
      group._id,
      'Matching reopened. Group is open for connections again.',
      session
    );

    return { group, systemMessage };
  });

  const actorName = await getUserDisplayName(userId);
  emitToGroup(groupId, 'chat:message', result.systemMessage);
  emitToGroup(groupId, 'notification:group_updated', {
    groupId: String(groupId),
    reason: 'MATCHING_REOPENED',
    status: result.group.status,
    actorId: String(userId),
    actorName,
  });

  return result.group;
}

async function splitGroup(userId, groupId, { memberUserIds } = {}) {
  ensureValidId(groupId, 'groupId');

  if (!Array.isArray(memberUserIds) || memberUserIds.length === 0) {
    throw new AppError(400, 'memberUserIds must be a non-empty array', 'INVALID_SPLIT_MEMBERS');
  }

  const targetIds = new Set(memberUserIds.map(String));

  const result = await runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const group = await TravelGroup.findById(groupId).session(session);
    if (!group) {
      throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
    }

    if (!group.isActiveMember(userId) || String(group.createdBy) !== String(userId)) {
      throw new AppError(403, 'Only the group organizer can split the group', 'FORBIDDEN');
    }

    if (!['FORMING', 'READY'].includes(group.status)) {
      throw new AppError(409, 'Cannot split a group after journey has started or ended', 'INVALID_GROUP_STATE');
    }

    const activeMembers = group.members.filter((m) => m.status === 'ACTIVE');
    const movingMembers = activeMembers.filter((m) => targetIds.has(String(m.userId)));
    const stayingMembers = activeMembers.filter((m) => !targetIds.has(String(m.userId)));

    if (movingMembers.length !== targetIds.size || movingMembers.length === 0 || stayingMembers.length === 0) {
      throw new AppError(
        400,
        'Split must leave at least 1 active member in both groups',
        'INVALID_SPLIT_PARTITION'
      );
    }

    const now = new Date();
    for (const member of group.members) {
      if (member.status === 'ACTIVE' && targetIds.has(String(member.userId))) {
        member.status = 'LEFT';
        member.lastKnownLocation = null;
      }
    }

    const originalOrganizerId = String(group.createdBy);
    if (targetIds.has(originalOrganizerId)) {
      group.createdBy = stayingMembers[0].userId;
    }

    const [splitGroupDoc] = await TravelGroup.create(
      [
        {
          createdBy: targetIds.has(originalOrganizerId) ? userId : movingMembers[0].userId,
          members: movingMembers.map((m) => ({
            userId: m.userId,
            travelRequestId: m.travelRequestId,
            passengerCount: m.passengerCount,
            joinedAt: now,
            status: 'ACTIVE',
          })),
          pickupLocation: group.pickupLocation,
          destination: group.destination,
          pickupRadiusMeters: group.pickupRadiusMeters,
          destinationRadiusMeters: group.destinationRadiusMeters,
          expectedDeparture: group.expectedDeparture,
          maxMembers: group.maxMembers,
          status: group.status === 'READY' ? 'READY' : 'FORMING',
          isPubliclyDiscoverable: group.isPubliclyDiscoverable,
          willingToConnect: group.status === 'FORMING',
          matchingWindowEndsAt: group.matchingWindowEndsAt,
        },
      ],
      opts
    );

    const movedRequestIds = movingMembers.map((m) => m.travelRequestId);
    await group.save(opts);
    await TravelRequest.updateMany(
      { _id: { $in: movedRequestIds }, status: 'MATCHED' },
      { $set: { groupId: splitGroupDoc._id } },
      opts
    );
    await ConnectionRequest.updateMany(
      { status: 'PENDING', $or: [{ sourceGroupId: group._id }, { travelGroupId: group._id }] },
      { $set: { status: 'CANCELLED' } },
      opts
    );

    const origMsg = await postSystemMessage(
      group._id,
      `Group split: ${movingMembers.length} member(s) moved to a new group.`,
      session
    );
    await postSystemMessage(
      splitGroupDoc._id,
      `New group created from split with ${movingMembers.length} member(s).`,
      session
    );

    return { originalGroup: group, newGroup: splitGroupDoc, origMsg };
  });

  for (const member of result.newGroup.members) {
    removeGroupMember(member.userId, groupId);
    emitToUser(member.userId, 'notification:group_updated', {
      groupId: String(result.newGroup._id),
      reason: 'GROUP_SPLIT',
    });
  }
  emitToGroup(groupId, 'chat:message', result.origMsg);
  emitToGroup(groupId, 'notification:group_updated', {
    groupId: String(groupId),
    reason: 'GROUP_SPLIT',
  });

  return { originalGroup: result.originalGroup, newGroup: result.newGroup };
}

async function checkInAtPickup(userId, groupId, { coordinates } = {}) {
  ensureValidId(groupId, 'groupId');

  if (!isValidLngLat(coordinates)) {
    throw new AppError(
      400,
      'Valid [longitude, latitude] coordinates are required to check in',
      'INVALID_COORDINATES'
    );
  }

  const group = await TravelGroup.findById(groupId);
  if (!group) {
    throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
  }

  if (!group.isActiveMember(userId)) {
    throw new AppError(403, 'Only active group members can check in', 'FORBIDDEN');
  }

  if (!['FORMING', 'READY'].includes(group.status)) {
    throw new AppError(409, 'Pickup check-in is only available before journey starts', 'INVALID_GROUP_STATE');
  }

  const now = new Date();
  const cleanCoords = [coordinates[0], coordinates[1]];
  for (const member of group.members) {
    if (member.status === 'ACTIVE' && String(member.userId) === String(userId)) {
      member.lastKnownLocation = {
        coordinates: cleanCoords,
        updatedAt: now,
      };
    }
  }
  await group.save();

  const allowedRadiusMeters = group.pickupRadiusMeters || 1000;
  const distanceMeters = Math.round(
    haversineDistanceMeters(cleanCoords, group.pickupLocation.coordinates.coordinates)
  );
  const withinGeofence = distanceMeters <= allowedRadiusMeters;

  const actorName = await getUserDisplayName(userId);
  emitToGroup(groupId, 'notification:group_updated', {
    groupId: String(groupId),
    reason: 'PICKUP_CHECKIN',
    actorId: String(userId),
    actorName,
    distanceMeters,
    withinGeofence,
  });

  return { group, distanceMeters, allowedRadiusMeters, withinGeofence };
}

module.exports = {
  createGroupFromRequest,
  getMyActiveGroup,
  getGroupById,
  leaveGroup,
  closeGroupMatching,
  reopenGroupMatching,
  splitGroup,
  checkInAtPickup,
};
