const journeyService = require('../services/journeyService');

async function startJourney(req, res) {
  const result = await journeyService.startJourney(req.user._id, req.body);

  res.status(result.started ? 201 : 200).json({
    success: true,
    data: result,
  });
}

async function updateLocation(req, res) {
  const result = await journeyService.updateMemberLocation(
    req.user._id,
    req.params.id,
    req.body
  );

  res.status(200).json({
    success: true,
    data: result,
  });
}

async function stopLocationSharing(req, res) {
  const result = await journeyService.stopSharingLocation(req.user._id, req.params.id);

  res.status(200).json({
    success: true,
    data: result,
  });
}

async function getJourneyById(req, res) {
  const journey = await journeyService.getJourneyById(req.user._id, req.params.id);

  res.status(200).json({
    success: true,
    data: { journey },
  });
}

async function getJourneyByGroup(req, res) {
  const journey = await journeyService.getJourneyByGroup(req.user._id, req.params.groupId);

  res.status(200).json({
    success: true,
    data: { journey },
  });
}

async function sendSosAlert(req, res) {
  const result = await journeyService.triggerSosAlert(req.user._id, req.params.id, req.body);

  res.status(201).json({
    success: true,
    data: result,
  });
}

async function createShareLink(req, res) {
  const result = await journeyService.createShareLink(req.user._id, req.params.id);

  res.status(201).json({
    success: true,
    data: result,
  });
}

async function revokeShareLinks(req, res) {
  const result = await journeyService.revokeShareLinks(req.user._id, req.params.id);

  res.status(200).json({
    success: true,
    data: result,
  });
}

async function getSharedTrip(req, res) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  const trip = await journeyService.getSharedTripByToken(req.params.token);

  res.status(200).json({
    success: true,
    data: { trip },
  });
}

async function completeJourney(req, res) {
  const result = await journeyService.completeJourney(req.user._id, req.params.id);

  res.status(200).json({
    success: true,
    data: result,
  });
}

async function cancelJourney(req, res) {
  const result = await journeyService.cancelJourney(req.user._id, req.params.id);

  res.status(200).json({
    success: true,
    data: result,
  });
}

module.exports = {
  startJourney,
  updateLocation,
  stopLocationSharing,
  getJourneyById,
  getJourneyByGroup,
  sendSosAlert,
  createShareLink,
  revokeShareLinks,
  getSharedTrip,
  completeJourney,
  cancelJourney,
};
