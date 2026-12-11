const mongoose = require('mongoose');
const ConnectionRequest = require('../models/ConnectionRequest');
const TravelGroup = require('../models/TravelGroup');
const TravelRequest = require('../models/TravelRequest');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const { runInTransaction } = require('../utils/transaction');
const { postSystemMessage } = require('./messageService');
const { emitToUser, emitToGroup, removeGroupMember } = require('../socket/emitter');

async function getUserDisplayName(userId) {
  if (!userId) return null;
  const user = await User.findById(userId).select('name');
  return user?.name || null;
}

function ensureValidObjectId(id, label) {
  if (!mongoose.isValidObjectId(id)) {
    throw new AppError(400, `Invalid ${label}`, 'INVALID_ID');
  }
}

async function createConnection(userId, payload = {}) {
  const { travelGroupId, travelRequestId, targetRequestId, sourceGroupId } = payload;

  // 1. GROUP_TO_GROUP request
  if (sourceGroupId) {
    ensureValidObjectId(sourceGroupId, 'sourceGroupId');
    ensureValidObjectId(travelGroupId, 'travelGroupId');

    if (String(sourceGroupId) === String(travelGroupId)) {
      throw new AppError(400, 'Cannot connect a group to itself', 'SAME_GROUP');
    }

    const [sourceGroup, targetGroup] = await Promise.all([
      TravelGroup.findById(sourceGroupId),
      TravelGroup.findById(travelGroupId),
    ]);

    if (!sourceGroup || !targetGroup) {
      throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
    }

    if (!sourceGroup.isActiveMember(userId)) {
      throw new AppError(403, 'Only active members of the source group can request a merge', 'FORBIDDEN');
    }

    const now = new Date();
    if (
      sourceGroup.status !== 'FORMING' ||
      targetGroup.status !== 'FORMING' ||
      !sourceGroup.willingToConnect || !targetGroup.willingToConnect ||
      sourceGroup.matchingWindowEndsAt <= now ||
      targetGroup.matchingWindowEndsAt <= now
    ) {
      throw new AppError(409, 'Both groups must be FORMING and open for connections', 'GROUP_NOT_FORMING');
    }

    const combinedLimit = Math.min(sourceGroup.maxMembers, targetGroup.maxMembers);
    if (sourceGroup.activePassengerCount + targetGroup.activePassengerCount > combinedLimit) {
      throw new AppError(409, 'Combined passengers exceed group capacity', 'CAPACITY_EXCEEDED');
    }

    const sourceUsers = new Set(
      sourceGroup.members.filter((m) => m.status === 'ACTIVE').map((m) => String(m.userId))
    );
    const hasOverlap = targetGroup.members.some(
      (m) => m.status === 'ACTIVE' && sourceUsers.has(String(m.userId))
    );
    if (hasOverlap) {
      throw new AppError(409, 'Groups share an active member', 'MEMBER_OVERLAP');
    }

    const expiresAt = new Date(
      Math.min(sourceGroup.matchingWindowEndsAt.getTime(), targetGroup.matchingWindowEndsAt.getTime())
    );

    const existingReverse = await ConnectionRequest.findOne({
      connectionType: 'GROUP_TO_GROUP',
      status: 'PENDING',
      $or: [
        { sourceGroupId, travelGroupId },
        { sourceGroupId: travelGroupId, travelGroupId: sourceGroupId },
      ],
    });
    if (existingReverse) {
      throw new AppError(409, 'A pending merge request already exists between these groups', 'CONNECTION_EXISTS');
    }

    const created = await ConnectionRequest.create({
      connectionType: 'GROUP_TO_GROUP',
      sourceGroupId,
      travelGroupId,
      direction: 'USER_TO_GROUP',
      requesterAccepted: true,
      groupAccepted: false,
      status: 'PENDING',
      expiresAt,
    });
    const requesterName = await getUserDisplayName(userId);
    emitToGroup(travelGroupId, 'notification:connection_request', {
      connection: created,
      requesterName,
      connectionType: 'GROUP_TO_GROUP',
      pickupAddress: sourceGroup.pickupLocation?.address || null,
      destinationAddress: sourceGroup.destination?.address || null,
      passengerCount: sourceGroup.activePassengerCount,
    });
    return created;
  }

  // Load caller's active SEARCHING travel request
  let myRequest;
  if (travelRequestId) {
    ensureValidObjectId(travelRequestId, 'travelRequestId');
    myRequest = await TravelRequest.findById(travelRequestId);
  } else {
    myRequest = await TravelRequest.findOne({ createdBy: userId, status: 'SEARCHING' });
  }

  if (!myRequest || String(myRequest.createdBy) !== String(userId)) {
    throw new AppError(404, 'Active SEARCHING travel request not found', 'REQUEST_NOT_FOUND');
  }

  const now = new Date();
  if (myRequest.status !== 'SEARCHING' || myRequest.expiresAt <= now) {
    throw new AppError(409, 'Travel request must be active and SEARCHING', 'REQUEST_NOT_SEARCHING');
  }

  const existingGroup = await TravelGroup.findActiveGroupForUser(userId);
  if (existingGroup) {
    throw new AppError(409, 'You already belong to an active travel group', 'ACTIVE_GROUP_EXISTS');
  }

  // 2. REQUEST_TO_REQUEST peer connection
  if (targetRequestId) {
    ensureValidObjectId(targetRequestId, 'targetRequestId');
    if (String(targetRequestId) === String(myRequest._id)) {
      throw new AppError(400, 'Cannot connect a request to itself', 'SAME_REQUEST');
    }

    const targetRequest = await TravelRequest.findById(targetRequestId);
    if (!targetRequest || targetRequest.status !== 'SEARCHING' || targetRequest.expiresAt <= now) {
      throw new AppError(404, 'Target travel request is no longer available', 'TARGET_UNAVAILABLE');
    }

    if (String(targetRequest.createdBy) === String(userId)) {
      throw new AppError(400, 'Cannot connect with your own travel request', 'SAME_USER');
    }

    if (myRequest.passengerCount + targetRequest.passengerCount > 8) {
      throw new AppError(409, 'Combined passengers exceed maximum group capacity (8)', 'CAPACITY_EXCEEDED');
    }

    const duplicate = await ConnectionRequest.findOne({
      connectionType: 'REQUEST_TO_REQUEST',
      status: 'PENDING',
      $or: [
        { travelRequestId: myRequest._id, targetRequestId: targetRequest._id },
        { travelRequestId: targetRequest._id, targetRequestId: myRequest._id },
      ],
    });
    if (duplicate) {
      throw new AppError(409, 'A pending connection already exists with this request', 'CONNECTION_EXISTS');
    }

    const expiresAt = new Date(
      Math.min(myRequest.expiresAt.getTime(), targetRequest.expiresAt.getTime())
    );

    const created = await ConnectionRequest.create({
      connectionType: 'REQUEST_TO_REQUEST',
      requesterId: userId,
      travelRequestId: myRequest._id,
      targetRequestId: targetRequest._id,
      direction: 'USER_TO_GROUP',
      requesterAccepted: true,
      groupAccepted: false,
      status: 'PENDING',
      expiresAt,
    });
    const requesterName = await getUserDisplayName(userId);
    emitToUser(targetRequest.createdBy, 'notification:connection_request', {
      connection: created,
      requesterName,
      connectionType: 'REQUEST_TO_REQUEST',
      pickupAddress: myRequest.pickupLocation?.address || null,
      destinationAddress: myRequest.destination?.address || null,
      passengerCount: myRequest.passengerCount,
      pickupNote: myRequest.pickupNote || null,
    });
    return created;
  }

  // 3. REQUEST_TO_GROUP connection
  ensureValidObjectId(travelGroupId, 'travelGroupId');
  const group = await TravelGroup.findById(travelGroupId);
  if (!group) {
    throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
  }

  if (group.status !== 'FORMING' || !group.willingToConnect || group.matchingWindowEndsAt <= now) {
    throw new AppError(409, 'Travel group is not accepting new connections', 'GROUP_NOT_FORMING');
  }

  if (group.isActiveMember(userId)) {
    throw new AppError(409, 'You are already an active member of this group', 'ALREADY_MEMBER');
  }

  if (!group.hasCapacityFor(myRequest.passengerCount)) {
    throw new AppError(409, 'Travel group does not have enough available seats', 'CAPACITY_EXCEEDED');
  }

  const expiresAt = new Date(
    Math.min(myRequest.expiresAt.getTime(), group.matchingWindowEndsAt.getTime())
  );

  // If the matching sweep already created a PENDING MATCH_SUGGESTION, promote requester approval
  const existingSuggestion = await ConnectionRequest.findOne({
    connectionType: 'REQUEST_TO_GROUP',
    travelGroupId: group._id,
    requesterId: userId,
    status: 'PENDING',
    direction: 'MATCH_SUGGESTION',
  });
  if (existingSuggestion) {
    if (!existingSuggestion.requesterAccepted) {
      const result = await respondToConnection(userId, String(existingSuggestion._id), 'ACCEPT');
      return result.connection || existingSuggestion;
    }
    throw new AppError(409, 'You already have a pending request for this group', 'CONNECTION_EXISTS');
  }

  try {
    const created = await ConnectionRequest.create({
      connectionType: 'REQUEST_TO_GROUP',
      travelGroupId: group._id,
      requesterId: userId,
      travelRequestId: myRequest._id,
      direction: 'USER_TO_GROUP',
      requesterAccepted: true,
      groupAccepted: false,
      status: 'PENDING',
      expiresAt,
    });
    const requesterName = await getUserDisplayName(userId);
    emitToGroup(group._id, 'notification:connection_request', {
      connection: created,
      requesterName,
      connectionType: 'REQUEST_TO_GROUP',
      pickupAddress: myRequest.pickupLocation?.address || null,
      destinationAddress: myRequest.destination?.address || null,
      passengerCount: myRequest.passengerCount,
      pickupNote: myRequest.pickupNote || null,
    });
    return created;
  } catch (error) {
    if (error.code === 11000) {
      throw new AppError(409, 'You already have a pending request for this group', 'CONNECTION_EXISTS');
    }
    throw error;
  }
}

async function listMyConnections(userId, { status = 'PENDING' } = {}) {
  const [myGroups, mySearchingRequests] = await Promise.all([
    TravelGroup.find({
      status: { $in: ['FORMING', 'READY', 'ACTIVE'] },
      members: { $elemMatch: { userId, status: 'ACTIVE' } },
    }).select('_id'),
    TravelRequest.find({
      createdBy: userId,
      status: 'SEARCHING',
    }).select('_id'),
  ]);

  const myGroupIds = myGroups.map((g) => g._id);
  const myRequestIds = mySearchingRequests.map((r) => r._id);

  const filter = {
    $or: [
      { requesterId: userId },
      ...(myGroupIds.length > 0
        ? [{ travelGroupId: { $in: myGroupIds } }, { sourceGroupId: { $in: myGroupIds } }]
        : []),
      ...(myRequestIds.length > 0 ? [{ targetRequestId: { $in: myRequestIds } }] : []),
    ],
  };

  if (status && status !== 'ALL') {
    filter.status = status;
  }

  return ConnectionRequest.find(filter)
    .sort({ createdAt: -1 })
    .limit(50)
    .populate('requesterId', 'name userType affiliation profileImage')
    .populate('travelRequestId', 'passengerCount pickupLocation destination expectedDeparture maxWaitingTime status pickupNote')
    .populate('targetRequestId', 'createdBy passengerCount pickupLocation destination expectedDeparture maxWaitingTime status pickupNote')
    .populate('travelGroupId', 'pickupLocation destination expectedDeparture maxMembers status')
    .populate('sourceGroupId', 'pickupLocation destination expectedDeparture maxMembers status');
}

async function finalizeRequestToGroup(conn, userId, now, session) {
  const opts = session ? { session } : {};
  const reqDoc = await TravelRequest.findById(conn.travelRequestId).session(session);
  const group = await TravelGroup.findById(conn.travelGroupId).session(session);
  const otherActiveGroup = await TravelGroup.findActiveGroupForUser(conn.requesterId, session);

  if (!reqDoc || reqDoc.status !== 'SEARCHING' || reqDoc.expiresAt <= now) {
    throw new AppError(409, 'Travel request is no longer active for matching', 'REQUEST_UNAVAILABLE');
  }
  if (otherActiveGroup && String(otherActiveGroup._id) !== String(conn.travelGroupId)) {
    throw new AppError(409, 'Requester already belongs to another active group', 'ACTIVE_GROUP_EXISTS');
  }
  if (!group || group.status !== 'FORMING' || !group.willingToConnect || group.matchingWindowEndsAt <= now) {
    throw new AppError(409, 'Target travel group is no longer forming', 'GROUP_NOT_FORMING');
  }
  if (group.isActiveMember(conn.requesterId)) {
    throw new AppError(409, 'User is already an active member of this group', 'ALREADY_MEMBER');
  }
  if (!group.hasCapacityFor(reqDoc.passengerCount)) {
    throw new AppError(409, 'Group no longer has enough capacity', 'CAPACITY_EXCEEDED');
  }

  group.members.push({
    userId: conn.requesterId,
    travelRequestId: reqDoc._id,
    passengerCount: reqDoc.passengerCount,
    joinedAt: now,
    status: 'ACTIVE',
  });
  await group.save(opts);

  reqDoc.status = 'MATCHED';
  reqDoc.groupId = group._id;
  await reqDoc.save(opts);

  conn.status = 'ACCEPTED';
  conn.reviewedBy = userId;
  conn.reviewedAt = now;
  await conn.save(opts);

  await ConnectionRequest.updateMany(
    {
      _id: { $ne: conn._id },
      status: 'PENDING',
      $or: [{ travelRequestId: reqDoc._id }, { targetRequestId: reqDoc._id }],
    },
    { $set: { status: 'CANCELLED' } },
    opts
  );

  const systemMessage = await postSystemMessage(
    group._id,
    'A new passenger request joined the group.',
    session
  );

  return { group, request: reqDoc, systemMessage };
}

async function finalizeRequestToRequest(conn, userId, now, session) {
  const opts = session ? { session } : {};
  const reqA = await TravelRequest.findById(conn.travelRequestId).session(session);
  const reqB = await TravelRequest.findById(conn.targetRequestId).session(session);
  const activeGroupA = await TravelGroup.findActiveGroupForUser(conn.requesterId, session);

  if (!reqA || reqA.status !== 'SEARCHING' || reqA.expiresAt <= now) {
    throw new AppError(409, 'Initiating travel request is no longer active', 'REQUEST_UNAVAILABLE');
  }
  if (!reqB || reqB.status !== 'SEARCHING' || reqB.expiresAt <= now) {
    throw new AppError(409, 'Target travel request is no longer active', 'REQUEST_UNAVAILABLE');
  }

  const groupB = await TravelGroup.findActiveGroupForUser(reqB.createdBy, session);
  if (activeGroupA || groupB) {
    throw new AppError(409, 'One of the users already belongs to an active group', 'ACTIVE_GROUP_EXISTS');
  }

  if (reqA.passengerCount + reqB.passengerCount > 8) {
    throw new AppError(409, 'Combined passengers exceed group capacity (8)', 'CAPACITY_EXCEEDED');
  }

  const matchingWindowEndsAt = new Date(
    Math.max(reqA.expiresAt.getTime(), reqB.expiresAt.getTime())
  );

  const [newGroup] = await TravelGroup.create(
    [
      {
        createdBy: reqA.createdBy,
        members: [
          {
            userId: reqA.createdBy,
            travelRequestId: reqA._id,
            passengerCount: reqA.passengerCount,
            joinedAt: now,
            status: 'ACTIVE',
          },
          {
            userId: reqB.createdBy,
            travelRequestId: reqB._id,
            passengerCount: reqB.passengerCount,
            joinedAt: now,
            status: 'ACTIVE',
          },
        ],
        pickupLocation: reqA.pickupLocation,
        destination: reqA.destination,
        expectedDeparture: reqA.expectedDeparture,
        maxMembers: 8,
        status: 'FORMING',
        matchingWindowEndsAt,
      },
    ],
    opts
  );

  reqA.status = 'MATCHED';
  reqA.groupId = newGroup._id;
  reqB.status = 'MATCHED';
  reqB.groupId = newGroup._id;
  await reqA.save(opts);
  await reqB.save(opts);

  conn.status = 'ACCEPTED';
  conn.travelGroupId = newGroup._id;
  conn.reviewedBy = userId;
  conn.reviewedAt = now;
  await conn.save(opts);

  await ConnectionRequest.updateMany(
    {
      _id: { $ne: conn._id },
      status: 'PENDING',
      $or: [
        { travelRequestId: { $in: [reqA._id, reqB._id] } },
        { targetRequestId: { $in: [reqA._id, reqB._id] } },
      ],
    },
    { $set: { status: 'CANCELLED' } },
    opts
  );

  const systemMessage = await postSystemMessage(
    newGroup._id,
    'Travel group formed from matched requests.',
    session
  );

  return { group: newGroup, systemMessage };
}

async function finalizeGroupToGroupMerge(conn, userId, now, session) {
  const opts = session ? { session } : {};
  const sourceGroup = await TravelGroup.findById(conn.sourceGroupId).session(session);
  const targetGroup = await TravelGroup.findById(conn.travelGroupId).session(session);

  if (
    !sourceGroup ||
    !targetGroup ||
    sourceGroup.status !== 'FORMING' ||
    targetGroup.status !== 'FORMING' ||
    !sourceGroup.willingToConnect || !targetGroup.willingToConnect ||
    sourceGroup.matchingWindowEndsAt <= now || targetGroup.matchingWindowEndsAt <= now
  ) {
    throw new AppError(409, 'Both groups must still be FORMING to merge', 'GROUP_NOT_FORMING');
  }

  // Larger group survives; tie-break on older createdAt
  const sourceSeats = sourceGroup.activePassengerCount;
  const targetSeats = targetGroup.activePassengerCount;
  let survivor = targetGroup;
  let donor = sourceGroup;

  if (
    sourceSeats > targetSeats ||
    (sourceSeats === targetSeats && sourceGroup.createdAt < targetGroup.createdAt)
  ) {
    survivor = sourceGroup;
    donor = targetGroup;
  }

  const combinedCapacity = Math.min(survivor.maxMembers, donor.maxMembers);
  if (survivor.activePassengerCount + donor.activePassengerCount > combinedCapacity) {
    throw new AppError(409, 'Combined passengers exceed group capacity', 'CAPACITY_EXCEEDED');
  }

  const survivorUsers = new Set(
    survivor.members.filter((m) => m.status === 'ACTIVE').map((m) => String(m.userId))
  );
  const donorActiveMembers = donor.members.filter((m) => m.status === 'ACTIVE');

  for (const member of donorActiveMembers) {
    if (survivorUsers.has(String(member.userId))) {
      throw new AppError(409, 'Cannot merge groups with overlapping active members', 'MEMBER_OVERLAP');
    }
    survivor.members.push({
      userId: member.userId,
      travelRequestId: member.travelRequestId,
      passengerCount: member.passengerCount,
      joinedAt: now,
      status: 'ACTIVE',
    });
    member.status = 'LEFT';
    member.lastKnownLocation = null;
  }

  donor.status = 'CANCELLED';
  donor.willingToConnect = false;

  const donorRequestIds = donorActiveMembers.map((m) => m.travelRequestId);
  survivor.maxMembers = combinedCapacity;
  await survivor.save(opts);
  await donor.save(opts);
  await TravelRequest.updateMany(
    { _id: { $in: donorRequestIds }, status: 'MATCHED' },
    { $set: { groupId: survivor._id } },
    opts
  );

  conn.status = 'ACCEPTED';
  conn.reviewedBy = userId;
  conn.reviewedAt = now;
  await conn.save(opts);

  await ConnectionRequest.updateMany(
    {
      _id: { $ne: conn._id },
      status: 'PENDING',
      $or: [{ sourceGroupId: donor._id }, { travelGroupId: donor._id }],
    },
    { $set: { status: 'CANCELLED' } },
    opts
  );

  const systemMessage = await postSystemMessage(
    survivor._id,
    `Merged ${donorActiveMembers.length} member(s) from a compatible group.`,
    session
  );

  return {
    survivingGroup: survivor,
    mergedGroupId: String(donor._id),
    movedUserIds: donorActiveMembers.map((member) => member.userId),
    systemMessage,
  };
}

async function respondToConnection(userId, connectionId, action) {
  ensureValidObjectId(connectionId, 'connectionId');

  const result = await runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const conn = await ConnectionRequest.findById(connectionId).session(session);
    if (!conn) {
      throw new AppError(404, 'Connection request not found', 'CONNECTION_NOT_FOUND');
    }

    const now = new Date();
    if (conn.status !== 'PENDING') {
      throw new AppError(
        409,
        `Connection request is already ${conn.status.toLowerCase()}`,
        'CONNECTION_CLOSED'
      );
    }

    if (conn.expiresAt <= now) {
      throw new AppError(400, 'Connection request has expired', 'CONNECTION_EXPIRED');
    }

    let canActAsInitiator = false;
    let canActAsReceiver = false;
    let targetUserId = null;

    if (conn.connectionType === 'REQUEST_TO_GROUP') {
      canActAsInitiator = String(conn.requesterId) === String(userId);
      const group = await TravelGroup.findById(conn.travelGroupId).session(session);
      canActAsReceiver = Boolean(group && group.isActiveMember(userId));
    } else if (conn.connectionType === 'REQUEST_TO_REQUEST') {
      canActAsInitiator = String(conn.requesterId) === String(userId);
      const targetReq = await TravelRequest.findById(conn.targetRequestId).session(session);
      targetUserId = targetReq ? String(targetReq.createdBy) : null;
      canActAsReceiver = Boolean(targetReq && String(targetReq.createdBy) === String(userId));
    } else if (conn.connectionType === 'GROUP_TO_GROUP') {
      const sourceGroup = await TravelGroup.findById(conn.sourceGroupId).session(session);
      const targetGroup = await TravelGroup.findById(conn.travelGroupId).session(session);
      canActAsInitiator = Boolean(sourceGroup && sourceGroup.isActiveMember(userId));
      canActAsReceiver = Boolean(targetGroup && targetGroup.isActiveMember(userId));
    }

    if (!canActAsInitiator && !canActAsReceiver) {
      throw new AppError(403, 'You are not authorized to respond to this connection request', 'FORBIDDEN');
    }

    if (action === 'DECLINE') {
      conn.status = 'REJECTED';
      conn.reviewedBy = userId;
      conn.reviewedAt = now;
      await conn.save(opts);
      return { connection: conn, merged: false, targetUserId };
    }

    if (canActAsInitiator) {
      conn.requesterAccepted = true;
    }
    if (canActAsReceiver) {
      conn.groupAccepted = true;
    }

    if (!conn.isMutuallyAccepted()) {
      await conn.save(opts);
      return {
        connection: conn,
        awaitingOtherSide: true,
        merged: false,
        targetUserId,
      };
    }

    let outcome;
    if (conn.connectionType === 'REQUEST_TO_GROUP') {
      outcome = await finalizeRequestToGroup(conn, userId, now, session);
    } else if (conn.connectionType === 'REQUEST_TO_REQUEST') {
      outcome = await finalizeRequestToRequest(conn, userId, now, session);
    } else {
      outcome = await finalizeGroupToGroupMerge(conn, userId, now, session);
    }

    return {
      connection: conn,
      awaitingOtherSide: false,
      merged: true,
      targetUserId,
      ...outcome,
    };
  });

  const { systemMessage, targetUserId, movedUserIds = [], ...publicResult } = result;
  const conn = publicResult.connection;
  const actorName = await getUserDisplayName(userId);
  const eventPayload = {
    ...publicResult,
    action,
    actorId: String(userId),
    actorName,
  };

  for (const movedUserId of movedUserIds) {
    removeGroupMember(movedUserId, publicResult.mergedGroupId);
    emitToUser(movedUserId, 'notification:connection_updated', eventPayload);
  }

  if (conn.requesterId) {
    emitToUser(conn.requesterId, 'notification:connection_updated', eventPayload);
  }
  if (targetUserId && String(targetUserId) !== String(conn.requesterId || '')) {
    emitToUser(targetUserId, 'notification:connection_updated', eventPayload);
  }
  if (conn.travelGroupId) {
    emitToGroup(conn.travelGroupId, 'notification:connection_updated', eventPayload);
  }
  if (conn.sourceGroupId) {
    emitToGroup(conn.sourceGroupId, 'notification:connection_updated', eventPayload);
  }
  if (publicResult.merged && systemMessage) {
    emitToGroup(systemMessage.groupId, 'chat:message', systemMessage);
    emitToGroup(systemMessage.groupId, 'notification:group_updated', {
      groupId: String(systemMessage.groupId),
      reason: 'CONNECTION_ACCEPTED',
      actorId: String(userId),
      actorName,
    });
  }

  return publicResult;
}

async function cancelConnection(userId, connectionId) {
  ensureValidObjectId(connectionId, 'connectionId');
  const conn = await ConnectionRequest.findById(connectionId);
  if (!conn) {
    throw new AppError(404, 'Connection request not found', 'CONNECTION_NOT_FOUND');
  }

  if (conn.status !== 'PENDING') {
    throw new AppError(409, 'Only PENDING connection requests can be cancelled', 'CONNECTION_CLOSED');
  }

  let authorized = false;
  if (conn.connectionType === 'GROUP_TO_GROUP') {
    const sourceGroup = await TravelGroup.findById(conn.sourceGroupId);
    authorized = Boolean(sourceGroup && sourceGroup.isActiveMember(userId));
  } else {
    authorized = String(conn.requesterId) === String(userId);
  }

  if (!authorized) {
    throw new AppError(403, 'Only the initiating side can cancel this connection request', 'FORBIDDEN');
  }

  const cancelled = await ConnectionRequest.findOneAndUpdate(
    { _id: conn._id, status: 'PENDING' },
    { $set: { status: 'CANCELLED' } },
    { returnDocument: 'after' }
  );
  if (!cancelled) throw new AppError(409, 'Connection request is already closed', 'CONNECTION_CLOSED');
  return cancelled;
}

module.exports = {
  createConnection,
  listMyConnections,
  respondToConnection,
  cancelConnection,
};
