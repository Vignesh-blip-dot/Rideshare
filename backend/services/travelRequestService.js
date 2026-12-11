const mongoose = require('mongoose');
const TravelRequest = require('../models/TravelRequest');
const TravelGroup = require('../models/TravelGroup');
const ConnectionRequest = require('../models/ConnectionRequest');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const { runInTransaction } = require('../utils/transaction');
const { triggerMatchingSweepAsync } = require('./matchingService');
const { postSystemMessage } = require('./messageService');
const { emitToGroup, emitToUser, removeGroupMember } = require('../socket/emitter');

function computeExpiresAt(expectedDeparture, maxWaitingTime) {
  return new Date(expectedDeparture.getTime() + maxWaitingTime * 60 * 1000);
}

async function cancelPendingConnectionsForRequest(travelRequestId, session = null) {
  await ConnectionRequest.updateMany(
    { status: 'PENDING', $or: [{ travelRequestId }, { targetRequestId: travelRequestId }] },
    { $set: { status: 'CANCELLED' } },
    session ? { session } : {}
  );
}

async function expireStaleRequestsForUser(userId, session = null) {
  const now = new Date();
  const opts = session ? { session } : {};
  const findQuery = TravelRequest.find({
    createdBy: userId,
    status: 'SEARCHING',
    expiresAt: { $lte: now },
  }).select('_id');

  if (session) {
    findQuery.session(session);
  }

  const stale = await findQuery;
  if (stale.length > 0) {
    const staleIds = stale.map((doc) => doc._id);

    await TravelRequest.updateMany(
      { _id: { $in: staleIds }, status: 'SEARCHING' },
      { $set: { status: 'EXPIRED' } },
      opts
    );

    await ConnectionRequest.updateMany(
      {
        status: 'PENDING',
        $or: [{ travelRequestId: { $in: staleIds } }, { targetRequestId: { $in: staleIds } }],
      },
      { $set: { status: 'EXPIRED' } },
      opts
    );
  }

  // Reconcile any orphaned MATCHED request whose group no longer exists or has closed/removed this user
  const matchedQuery = TravelRequest.find({
    createdBy: userId,
    status: 'MATCHED',
  });
  if (session) {
    matchedQuery.session(session);
  }
  const matchedRequests = await matchedQuery;

  for (const reqDoc of matchedRequests) {
    const groupQuery = reqDoc.groupId
      ? TravelGroup.findById(reqDoc.groupId).select('status members')
      : null;
    if (groupQuery && session) {
      groupQuery.session(session);
    }
    const group = groupQuery ? await groupQuery : null;

    const isGroupActive =
      group &&
      ['FORMING', 'READY', 'ACTIVE'].includes(group.status) &&
      group.isActiveMember(userId);

    if (!isGroupActive) {
      reqDoc.status = group?.status === 'COMPLETED' ? 'COMPLETED' : 'CANCELLED';
      await reqDoc.save(opts);
      await ConnectionRequest.updateMany(
        {
          status: 'PENDING',
          $or: [{ travelRequestId: reqDoc._id }, { targetRequestId: reqDoc._id }],
        },
        { $set: { status: 'CANCELLED' } },
        opts
      );
    }
  }
}

async function findOwnedRequest(userId, requestId, session = null) {
  if (!mongoose.isValidObjectId(requestId)) {
    throw new AppError(400, 'Invalid travel request ID', 'INVALID_REQUEST_ID');
  }

  const query = TravelRequest.findById(requestId);
  if (session) {
    query.session(session);
  }

  const request = await query;
  if (!request) {
    throw new AppError(404, 'Travel request not found', 'REQUEST_NOT_FOUND');
  }

  if (String(request.createdBy) !== String(userId)) {
    throw new AppError(403, 'You do not have access to this travel request', 'FORBIDDEN');
  }

  if (request.status === 'SEARCHING' && request.expiresAt <= new Date()) {
    request.status = 'EXPIRED';
    await request.save(session ? { session } : {});
    await ConnectionRequest.updateMany(
      { status: 'PENDING', $or: [{ travelRequestId: request._id }, { targetRequestId: request._id }] },
      { $set: { status: 'EXPIRED' } },
      session ? { session } : {}
    );
  }

  return request;
}

async function createRequest(userId, payload) {
  await expireStaleRequestsForUser(userId);

  const [existingActive, existingGroup] = await Promise.all([
    TravelRequest.findOne({
      createdBy: userId,
      status: { $in: ['SEARCHING', 'MATCHED'] },
    }),
    TravelGroup.findActiveGroupForUser(userId),
  ]);

  if (existingActive) {
    throw new AppError(
      409,
      'You already have an active travel request',
      'ACTIVE_REQUEST_EXISTS',
      { activeRequestId: String(existingActive._id) }
    );
  }

  if (existingGroup) {
    throw new AppError(
      409,
      'You are already an active member of a travel group',
      'ACTIVE_GROUP_EXISTS',
      { activeGroupId: String(existingGroup._id) }
    );
  }

  const expiresAt = computeExpiresAt(payload.expectedDeparture, payload.maxWaitingTime);

  const request = await TravelRequest.create({
    createdBy: userId,
    passengerCount: payload.passengerCount,
    pickupLocation: payload.pickupLocation,
    destination: payload.destination,
    expectedDeparture: payload.expectedDeparture,
    maxWaitingTime: payload.maxWaitingTime,
    pickupNote: payload.pickupNote || null,
    status: 'SEARCHING',
    groupId: null,
    expiresAt,
  });

  triggerMatchingSweepAsync();
  return request;
}

async function getActiveRequest(userId) {
  await expireStaleRequestsForUser(userId);

  return TravelRequest.findOne({
    createdBy: userId,
    status: { $in: ['SEARCHING', 'MATCHED'] },
  }).populate('groupId', 'status pickupLocation destination expectedDeparture maxMembers members');
}

async function listUserRequests(userId, { limit = 20 } = {}) {
  await expireStaleRequestsForUser(userId);

  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
  return TravelRequest.find({ createdBy: userId })
    .sort({ createdAt: -1 })
    .limit(safeLimit);
}

async function getRequestById(userId, requestId) {
  return findOwnedRequest(userId, requestId);
}

async function updateRequest(userId, requestId, updates) {
  const request = await runInTransaction(async (session) => {
    const current = await findOwnedRequest(userId, requestId, session);
    if (current.status !== 'SEARCHING') {
      throw new AppError(
        409,
        'Only SEARCHING requests can be updated. Cancel or leave your group first.',
        'REQUEST_NOT_EDITABLE'
      );
    }
    Object.assign(current, updates);
    current.expiresAt = computeExpiresAt(current.expectedDeparture, current.maxWaitingTime);
    await current.save({ session });
    return current;
  });

  triggerMatchingSweepAsync();
  return request;
}

async function cancelRequest(userId, requestId) {
  const result = await runInTransaction(async (session) => {
    const request = await findOwnedRequest(userId, requestId, session);

    if (!['SEARCHING', 'MATCHED'].includes(request.status)) {
      throw new AppError(
        409,
        `Travel request is already ${request.status.toLowerCase()}`,
        'REQUEST_ALREADY_CLOSED'
      );
    }

    let groupCancelled = false;
    let affectedGroupId = null;
    let groupStatusAfter = null;
    let remainingUserIds = [];
    let systemMessage = null;
    let actorName = null;

    if (request.status === 'MATCHED' && request.groupId) {
      const groupQuery = TravelGroup.findById(request.groupId);
      if (session) {
        groupQuery.session(session);
      }
      const group = await groupQuery;

      if (group) {
        if (group.status === 'ACTIVE') {
          throw new AppError(
            409,
            'Cannot cancel a travel request while the group journey is in progress',
            'JOURNEY_IN_PROGRESS'
          );
        }

        for (const member of group.members) {
          if (member.status === 'ACTIVE' && String(member.userId) === String(userId)) {
            member.status = 'LEFT';
            member.lastKnownLocation = null;
          }
        }

        const remainingActive = group.members.filter((m) => m.status === 'ACTIVE');
        if (remainingActive.length === 0 && ['FORMING', 'READY'].includes(group.status)) {
          group.status = 'CANCELLED';
          group.willingToConnect = false;
          groupCancelled = true;
          await ConnectionRequest.updateMany(
            { status: 'PENDING', $or: [{ travelGroupId: group._id }, { sourceGroupId: group._id }] },
            { $set: { status: 'CANCELLED' } },
            { session }
          );
        } else if (remainingActive.length > 0 && String(group.createdBy) === String(userId)) {
          group.createdBy = remainingActive[0].userId;
        }

        await group.save(session ? { session } : {});

        const userDoc = await User.findById(userId).select('name');
        actorName = userDoc?.name || null;
        affectedGroupId = String(group._id);
        groupStatusAfter = group.status;
        remainingUserIds = remainingActive.map((m) => String(m.userId));
        systemMessage = await postSystemMessage(
          group._id,
          `${actorName || 'A member'} left the group.`,
          session
        );
      }
    }

    await cancelPendingConnectionsForRequest(request._id, session);

    request.status = 'CANCELLED';
    await request.save(session ? { session } : {});

    return {
      request,
      groupCancelled,
      affectedGroupId,
      groupStatusAfter,
      remainingUserIds,
      systemMessage,
      actorName,
    };
  });

  if (result.affectedGroupId) {
    removeGroupMember(userId, result.affectedGroupId);
    if (result.systemMessage) {
      emitToGroup(result.affectedGroupId, 'chat:message', result.systemMessage);
    }
    const payload = {
      groupId: result.affectedGroupId,
      reason: 'MEMBER_LEFT',
      status: result.groupStatusAfter,
      actorId: String(userId),
      actorName: result.actorName,
    };
    emitToGroup(result.affectedGroupId, 'notification:group_updated', payload);
    for (const memberId of result.remainingUserIds) {
      emitToUser(memberId, 'notification:group_updated', payload);
    }
  }

  return { request: result.request, groupCancelled: result.groupCancelled };
}

module.exports = {
  createRequest,
  getActiveRequest,
  listUserRequests,
  getRequestById,
  updateRequest,
  cancelRequest,
  expireStaleRequestsForUser,
};
