const mongoose = require('mongoose');
const Message = require('../models/Message');
const TravelGroup = require('../models/TravelGroup');
const AppError = require('../utils/AppError');

const CHAT_WRITABLE_GROUP_STATUSES = ['FORMING', 'READY', 'ACTIVE'];

async function postSystemMessage(groupId, text, session = null) {
  const [message] = await Message.create(
    [
      {
        groupId,
        senderId: null,
        text,
        messageType: 'SYSTEM',
      },
    ],
    session ? { session } : {}
  );
  return message;
}

async function postSosMessage(userId, groupId, text) {
  const created = await Message.create({
    groupId,
    senderId: userId,
    text,
    messageType: 'SOS',
  });
  return Message.findById(created._id).populate(
    'senderId',
    'name userType affiliation profileImage'
  );
}

async function sendTextMessage(userId, groupId, rawText) {
  if (!mongoose.isValidObjectId(groupId)) {
    throw new AppError(400, 'Invalid groupId', 'INVALID_GROUP_ID');
  }

  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new AppError(400, 'Message text cannot be empty', 'EMPTY_MESSAGE');
  }

  const text = rawText.trim();
  if (text.length > 2000) {
    throw new AppError(400, 'Message cannot exceed 2000 characters', 'MESSAGE_TOO_LONG');
  }

  const group = await TravelGroup.findById(groupId);
  if (!group) {
    throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
  }

  if (!group.isActiveMember(userId)) {
    throw new AppError(403, 'Only active group members can send messages', 'FORBIDDEN');
  }

  if (!CHAT_WRITABLE_GROUP_STATUSES.includes(group.status)) {
    throw new AppError(409, 'Group chat is closed for this trip', 'CHAT_CLOSED');
  }

  const created = await Message.create({
    groupId: group._id,
    senderId: userId,
    text,
    messageType: 'TEXT',
  });

  return Message.findById(created._id).populate(
    'senderId',
    'name userType affiliation profileImage'
  );
}

async function getGroupMessages(userId, groupId, { before, beforeId, limit = 50 } = {}) {
  if (!mongoose.isValidObjectId(groupId)) {
    throw new AppError(400, 'Invalid groupId', 'INVALID_GROUP_ID');
  }

  const group = await TravelGroup.findById(groupId).select('members');
  if (!group) {
    throw new AppError(404, 'Travel group not found', 'GROUP_NOT_FOUND');
  }

  if (!group.isActiveMember(userId)) {
    throw new AppError(403, 'Only group members can view chat history', 'FORBIDDEN');
  }

  const filter = { groupId };
  if (before) {
    const beforeDate = new Date(before);
    if (Number.isNaN(beforeDate.getTime())) {
      throw new AppError(400, 'Invalid before cursor timestamp', 'INVALID_CURSOR');
    }
    if (beforeId) {
      if (!mongoose.isValidObjectId(beforeId)) {
        throw new AppError(400, 'Invalid chat cursor ID', 'INVALID_CURSOR');
      }
      filter.$or = [
        { createdAt: { $lt: beforeDate } },
        { createdAt: beforeDate, _id: { $lt: beforeId } },
      ];
    } else {
      filter.createdAt = { $lt: beforeDate };
    }
  }

  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit)) || 50, 1), 100);
  const docs = await Message.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(safeLimit)
    .populate('senderId', 'name userType affiliation profileImage');

  return docs.reverse();
}

module.exports = {
  postSystemMessage,
  postSosMessage,
  sendTextMessage,
  getGroupMessages,
};
