const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const { User, TravelRequest, TravelGroup, Journey } = require('../models');
const groupService = require('../services/groupService');
const journeyService = require('../services/journeyService');
const tokenService = require('../services/tokenService');
const otpService = require('../services/otpService');
const { runInTransaction } = require('../utils/transaction');

const testUri = process.env.RIDESHARE_TEST_MONGO_URI;
test('email session renewal and ride lifecycle on a MongoDB replica set', { skip: !testUri }, async () => {
  // Use an isolated temporary database even if the supplied URI names an existing one.
  const uri = new URL(testUri);
  uri.pathname = '/rideshare_test_' + crypto.randomBytes(8).toString('hex');
  process.env.MONGO_URI = uri.toString();
  try {
    await mongoose.connect(process.env.MONGO_URI, { autoIndex: false });
    await User.collection.createIndex(
      { phone: 1 },
      { unique: true, name: 'unique_optional_phone', partialFilterExpression: { phone: { $type: 'string' } } }
    );
    await TravelRequest.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await mongoose.disconnect();

    await connectDB();
    const target = 'otp-rider@example.test';
    const challenge = await otpService.requestOtp({ target, channel: 'email' });
    assert.match(challenge.devOtp, /^\d{6}$/);
    assert.equal(await otpService.verifyOtp({ target, channel: 'email', otp: challenge.devOtp }), true);
    const indexes = await TravelRequest.collection.indexes();
    assert.equal(indexes.some((index) => index.key.expiresAt && index.expireAfterSeconds !== undefined), false);

    const [organizer, passenger, secondPassenger] = await User.create([
      { name: 'Demo Organizer', email: 'organizer@example.test', emailVerified: true, phone: '+919000000001', profileCompleted: true },
      { name: 'Demo Passenger', email: 'passenger@example.test', emailVerified: true, phone: '+919000000001', profileCompleted: true },
      { name: 'Second Demo Passenger', email: 'second@example.test', emailVerified: true, phone: '+919000000002', profileCompleted: true },
    ]);
    assert.equal(organizer.phoneVerified, false);
    assert.equal(passenger.phoneVerified, false);
    assert.equal(passenger.phone, organizer.phone);
    await assert.rejects(runInTransaction(async (session) => {
      await User.updateOne({ _id: organizer._id }, { $set: { name: 'Uncommitted update' } }, { session });
      throw new Error('Test rollback');
    }), /Test rollback/);
    assert.equal((await User.findById(organizer._id)).name, 'Demo Organizer');

    const session = await tokenService.issueAuthTokens(organizer);
    const renewed = await tokenService.rotateRefreshToken(session.refreshToken);
    assert.equal(tokenService.verifyAccessToken(renewed.accessToken).sub, String(organizer._id));

    const pickupLocation = { address: 'Demo pickup', coordinates: { type: 'Point', coordinates: [83.4, 18.1] } };
    const destination = { address: 'Demo destination', coordinates: { type: 'Point', coordinates: [83.38, 18.15] } };
    const expectedDeparture = new Date(Date.now() + 30 * 60_000);
    const group = await TravelGroup.create({
      createdBy: organizer._id, pickupLocation, destination, expectedDeparture,
      matchingWindowEndsAt: new Date(Date.now() + 45 * 60_000),
    });
    for (const rider of [organizer, passenger, secondPassenger]) {
      const request = await TravelRequest.create({
        createdBy: rider._id, pickupLocation, destination, expectedDeparture, groupId: group._id,
        status: 'MATCHED',
      });
      group.members.push({ userId: rider._id, travelRequestId: request._id });
    }
    await group.save();

    const split = await groupService.splitGroup(organizer._id, group._id, { memberUserIds: [String(organizer._id), String(secondPassenger._id)] });
    assert.equal(String(split.originalGroup.createdBy), String(passenger._id));
    assert.equal(String(split.newGroup.createdBy), String(organizer._id));

    await groupService.closeGroupMatching(organizer._id, split.newGroup._id);
    await groupService.checkInAtPickup(secondPassenger._id, split.newGroup._id, {
      coordinates: pickupLocation.coordinates.coordinates,
    });
    const started = await journeyService.startJourney(organizer._id, {
      groupId: split.newGroup._id,
      coordinates: pickupLocation.coordinates.coordinates,
    });
    assert.equal(started.started, true);
    const journeyId = started.journey._id;
    await journeyService.updateMemberLocation(organizer._id, journeyId, { coordinates: [83.395, 18.11] });
    await journeyService.updateMemberLocation(secondPassenger._id, journeyId, {
      coordinates: [83.39, 18.12],
    });
    const link = await journeyService.createShareLink(organizer._id, journeyId);
    const publicTrip = await journeyService.getSharedTripByToken(link.token);
    assert.deepEqual(publicTrip.anonymizedLocations[0].coordinates, [83.395, 18.11]);
    assert.equal(publicTrip.activeLocationCount, 1);

    const hydrated = await Journey.findById(journeyId).select('+shareLinks');
    assert.equal(hydrated.toJSON().shareLinks, undefined);
    await journeyService.stopSharingLocation(organizer._id, journeyId);
    assert.equal((await journeyService.getSharedTripByToken(link.token)).activeLocationCount, 0);
    await journeyService.completeJourney(organizer._id, journeyId);
    assert.equal((await TravelRequest.findOne({ createdBy: organizer._id })).status, 'COMPLETED');
    assert.equal((await Journey.findById(journeyId)).status, 'COMPLETED');
  } finally {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
