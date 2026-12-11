const TravelGroup = require('../models/TravelGroup');
const AppError = require('../utils/AppError');
const { haversineDistanceMeters, metersToRadians } = require('../utils/geo');

function parseOptionalCoordPair(lngRaw, latRaw, label) {
  if (lngRaw === undefined && latRaw === undefined) {
    return null;
  }
  if (typeof lngRaw !== 'string' || typeof latRaw !== 'string' || !lngRaw.trim() || !latRaw.trim()) {
    throw new AppError(400, 'Supply both coordinate values', 'INVALID_COORDINATES');
  }
  const lng = Number(lngRaw);
  const lat = Number(latRaw);
  if (
    !Number.isFinite(lng) ||
    !Number.isFinite(lat) ||
    lng < -180 ||
    lng > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    throw new AppError(400, `Invalid ${label} coordinates`, 'INVALID_COORDINATES');
  }
  return [lng, lat];
}

function toPublicGroupSummary(group, distances = {}) {
  const activeMembers = group.members.filter((m) => m.status === 'ACTIVE');
  const occupiedSeats = group.activePassengerCount;

  return {
    id: String(group._id),
    pickupLocation: group.pickupLocation,
    destination: group.destination,
    expectedDeparture: group.expectedDeparture,
    matchingWindowEndsAt: group.matchingWindowEndsAt,
    status: group.status,
    willingToConnect: Boolean(group.willingToConnect),
    occupiedSeats,
    maxMembers: group.maxMembers,
    availableSeats: Math.max(0, group.maxMembers - occupiedSeats),
    memberCount: activeMembers.length,
    pickupRadiusMeters: group.pickupRadiusMeters,
    destinationRadiusMeters: group.destinationRadiusMeters,
    ...distances,
  };
}

async function listAvailableGroups(query = {}) {
  const now = new Date();
  const minSeats = query.minSeats !== undefined ? Math.max(1, Number(query.minSeats) || 1) : 1;
  const limit = Math.min(Math.max(Math.trunc(Number(query.limit)) || 20, 1), 50);

  const pickupPoint = parseOptionalCoordPair(query.pickupLng, query.pickupLat, 'pickup');
  const destPoint = parseOptionalCoordPair(query.destLng, query.destLat, 'destination');
  const pickupRadiusMeters = Number(query.pickupRadiusMeters ?? 2000);
  const destRadiusMeters = Number(query.destRadiusMeters ?? 3000);
  if (![pickupRadiusMeters, destRadiusMeters].every((radius) => radius > 0 && radius <= 100_000)) {
    throw new AppError(400, 'Search radius must be between 0 and 100000 meters', 'INVALID_RADIUS');
  }

  const filter = {
    status: 'FORMING',
    isPubliclyDiscoverable: true,
    willingToConnect: true,
    matchingWindowEndsAt: { $gt: now },
  };

  if (query.departureAfter || query.departureBefore) {
    filter.expectedDeparture = {};
    if (query.departureAfter) {
      const after = new Date(query.departureAfter);
      if (Number.isNaN(after.getTime())) {
        throw new AppError(400, 'Invalid departureAfter date', 'INVALID_DATE');
      }
      filter.expectedDeparture.$gte = after;
    }
    if (query.departureBefore) {
      const before = new Date(query.departureBefore);
      if (Number.isNaN(before.getTime())) {
        throw new AppError(400, 'Invalid departureBefore date', 'INVALID_DATE');
      }
      filter.expectedDeparture.$lte = before;
    }
  }

  if (pickupPoint) {
    filter['pickupLocation.coordinates'] = {
      $geoWithin: {
        $centerSphere: [pickupPoint, metersToRadians(pickupRadiusMeters)],
      },
    };
  }

  filter.$expr = {
    $lte: [
      { $add: [minSeats, { $sum: {
        $map: {
          input: '$members',
          as: 'member',
          in: { $cond: [{ $eq: ['$member.status', 'ACTIVE'] }, { $ifNull: ['$member.passengerCount', 1] }, 0] },
        },
      } }] },
      '$maxMembers',
    ],
  };
  if (destPoint) {
    filter['destination.coordinates'] = {
      $geoWithin: { $centerSphere: [destPoint, metersToRadians(destRadiusMeters)] },
    };
  }

  const groups = await TravelGroup.find(filter).sort({ expectedDeparture: 1, _id: 1 }).limit(limit);
  const results = [];
  for (const group of groups) {
    if (!group.hasCapacityFor(minSeats)) {
      continue;
    }

    const distances = {};
    if (pickupPoint) {
      distances.pickupDistanceMeters = Math.round(
        haversineDistanceMeters(pickupPoint, group.pickupLocation.coordinates.coordinates)
      );
    }
    if (destPoint) {
      const destDist = Math.round(
        haversineDistanceMeters(destPoint, group.destination.coordinates.coordinates)
      );
      if (destDist > destRadiusMeters) {
        continue;
      }
      distances.destinationDistanceMeters = destDist;
    }

    results.push(toPublicGroupSummary(group, distances));
    if (results.length >= limit) {
      break;
    }
  }

  return results;
}

module.exports = {
  listAvailableGroups,
  toPublicGroupSummary,
};

