const { Server } = require('socket.io');
const mongoose = require('mongoose');
const User = require('../models/User');
const TravelGroup = require('../models/TravelGroup');
const tokenService = require('../services/tokenService');
const { authenticateAccessToken } = require('../middleware/authMiddleware');
const messageService = require('../services/messageService');
const journeyService = require('../services/journeyService');
const { getCorsOptions } = require('../config/network');
const { setIO, getIO, userRoom, groupRoom, emitToUser, emitToGroup } = require('./emitter');

function extractSocketToken(socket) {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.trim()) {
    return authToken.replace(/^Bearer\s+/i, '').trim();
  }

  const header = socket.handshake.headers?.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }

  return null;
}

function initSocketServer(httpServer) {
  const io = new Server(httpServer, {
    cors: getCorsOptions(),
  });
  setIO(io);

  // Authenticate verified users only (guests cannot connect to Socket.IO)
  io.use(async (socket, next) => {
    try {
      const token = extractSocketToken(socket);
      if (!token) {
        return next(new Error('Authentication required'));
      }

      const payload = tokenService.verifyAccessToken(token);
      const user = await authenticateAccessToken(token);

      if (!user || !user.isActive || !user.emailVerified || !user.phone || !user.profileCompleted) {
        return next(new Error('Verified email and mobile number required'));
      }

      socket.data.expiresAt = payload.exp * 1000;
      socket.userId = String(user._id);
      return next();
    } catch {
      return next(new Error('Invalid or expired access token'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(userRoom(socket.userId));
    const expiryTimer = setTimeout(() => socket.disconnect(true), Math.max(0, socket.data.expiresAt - Date.now()));
    socket.once('disconnect', () => clearTimeout(expiryTimer));

    // Apply current account status and the same rider requirements as the REST API.
    socket.use(async (_packet, next) => {
      try {
        const user = await User.findById(socket.userId);
        if (!user?.isActive || !user.emailVerified || !user.phone || !user.profileCompleted) {
          socket.disconnect(true);
          return;
        }
        next();
      } catch {
        next(new Error('Unable to verify rider session'));
      }
    });

    socket.on('group:join', async (payload = {}, ack) => {
      try {
        const { groupId } = payload;
        if (!mongoose.isValidObjectId(groupId)) {
          throw new Error('Invalid groupId');
        }
        const group = await TravelGroup.findById(groupId);
        if (!group || !group.isActiveMember(socket.userId)) {
          throw new Error('Not authorized for this group');
        }
        await socket.join(groupRoom(group._id));
        const current = await TravelGroup.findById(groupId).select('members');
        if (!current?.isActiveMember(socket.userId)) {
          await socket.leave(groupRoom(group._id));
          throw new Error('Not authorized for this group');
        }
        if (typeof ack === 'function') {
          ack({ ok: true, groupId: String(group._id) });
        }
      } catch (error) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: error.message });
        }
      }
    });

    socket.on('group:leave', async (payload = {}, ack) => {
      if (payload?.groupId) {
        await socket.leave(groupRoom(payload.groupId));
      }
      if (typeof ack === 'function') {
        ack({ ok: true });
      }
    });

    socket.on('chat:send', async (payload = {}, ack) => {
      try {
        const message = await messageService.sendTextMessage(
          socket.userId,
          payload.groupId,
          payload.text
        );
        emitToGroup(payload.groupId, 'chat:message', message);

        if (typeof ack === 'function') {
          ack({ ok: true, message });
        }
      } catch (error) {
        if (typeof ack === 'function') {
          ack({
            ok: false,
            error: error.statusCode && error.statusCode < 500 ? error.message : 'Unable to process chat message',
            code: error.code || 'CHAT_SEND_FAILED',
          });
        }
      }
    });

    socket.on('journey:location', async (payload = {}, ack) => {
      try {
        const result = await journeyService.updateMemberLocation(
          socket.userId,
          payload.journeyId,
          payload
        );
        if (typeof ack === 'function') {
          ack({ ok: true, locationUpdate: result.locationUpdate });
        }
      } catch (error) {
        if (typeof ack === 'function') {
          ack({
            ok: false,
            error: error.statusCode && error.statusCode < 500 ? error.message : 'Unable to update location',
            code: error.code || 'LOCATION_UPDATE_FAILED',
          });
        }
      }
    });

    socket.on('journey:stop_location', async (payload = {}, ack) => {
      try {
        const result = await journeyService.stopSharingLocation(
          socket.userId,
          payload.journeyId
        );
        if (typeof ack === 'function') {
          ack({ ok: true, locationUpdate: result.locationUpdate });
        }
      } catch (error) {
        if (typeof ack === 'function') {
          ack({
            ok: false,
            error: error.statusCode && error.statusCode < 500 ? error.message : 'Unable to stop location sharing',
            code: error.code || 'STOP_LOCATION_FAILED',
          });
        }
      }
    });
  });

  return io;
}

module.exports = {
  initSocketServer,
  getIO,
  emitToUser,
  emitToGroup,
};
