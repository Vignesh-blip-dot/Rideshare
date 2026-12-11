const messageService = require('../services/messageService');
const { emitToGroup } = require('../socket/emitter');

async function getGroupMessages(req, res) {
  const messages = await messageService.getGroupMessages(req.user._id, req.params.id, {
    before: req.query.before,
    beforeId: req.query.beforeId,
    limit: req.query.limit,
  });

  res.status(200).json({
    success: true,
    data: { messages },
  });
}

async function postGroupMessage(req, res) {
  const message = await messageService.sendTextMessage(
    req.user._id,
    req.params.id,
    req.body?.text
  );

  emitToGroup(req.params.id, 'chat:message', message);

  res.status(201).json({
    success: true,
    data: { message },
  });
}

module.exports = {
  getGroupMessages,
  postGroupMessage,
};

