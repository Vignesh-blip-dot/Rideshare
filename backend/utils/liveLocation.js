const LIVE_LOCATION_MAX_AGE_MS = 60_000;
const PICKUP_CHECK_IN_MAX_AGE_MS = 15 * 60_000;

function isRecent(updatedAt, maxAgeMs, now = Date.now()) {
  const timestamp = new Date(updatedAt).getTime();
  return Number.isFinite(timestamp) && timestamp <= now && now - timestamp < maxAgeMs;
}

module.exports = { isRecent, LIVE_LOCATION_MAX_AGE_MS, PICKUP_CHECK_IN_MAX_AGE_MS };
