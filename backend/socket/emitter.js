let ioInstance = null;

function setIO(io) {
  ioInstance = io;
}

function getIO() {
  return ioInstance;
}

function userRoom(userId) {
  return `user:${String(userId)}`;
}

function groupRoom(groupId) {
  return `group:${String(groupId)}`;
}

function emitToUser(userId, event, payload) {
  if (!ioInstance || !userId) {
    return;
  }
  ioInstance.to(userRoom(userId)).emit(event, payload);
}

function removeGroupMember(userId, groupId) {
  ioInstance?.in(userRoom(userId)).socketsLeave(groupRoom(groupId));
}

function emitToGroup(groupId, event, payload) {
  if (!ioInstance || !groupId) {
    return;
  }
  ioInstance.to(groupRoom(groupId)).emit(event, payload);
}

module.exports = {
  setIO,
  getIO,
  userRoom,
  groupRoom,
  emitToUser,
  emitToGroup,
  removeGroupMember,
};

