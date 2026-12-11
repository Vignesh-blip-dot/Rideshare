const User = require('../models/User');
const tokenService = require('../services/tokenService');
const AppError = require('../utils/AppError');

function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice(7).trim();
  return token || null;
}

async function authenticateAccessToken(token) {
  let payload;
  try {
    payload = tokenService.verifyAccessToken(token);
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError(401, 'Invalid or expired access token', 'UNAUTHORIZED');
  }

  const user = await User.findById(payload.sub);
  if (!user || !user.isActive) {
    throw new AppError(401, 'User account is unavailable', 'UNAUTHORIZED');
  }

  if (!user.emailVerified && !user.phoneVerified) {
    throw new AppError(
      403,
      'OTP verification is required for this action',
      'VERIFICATION_REQUIRED'
    );
  }

  return user;
}

/**
 * Requires an OTP-authenticated user access JWT (used for auth/onboarding routes).
 */
async function requireVerifiedUser(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new AppError(401, 'Authorization Bearer token is required', 'UNAUTHORIZED');
    }

    const user = await authenticateAccessToken(token);
    req.user = user;
    req.auth = { role: 'USER', userId: String(user._id) };
    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Requires verified Email OTP plus a saved phone number & completed profile for ride actions.
 */
async function requireCompletedRider(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new AppError(401, 'Authorization Bearer token is required', 'UNAUTHORIZED');
    }

    const user = await authenticateAccessToken(token);
    if (!user.emailVerified) {
      throw new AppError(
        403,
        'Email OTP verification is required before using rides',
        'EMAIL_VERIFICATION_REQUIRED'
      );
    }
    if (!user.phone) {
      throw new AppError(
        403,
        'A mobile number is required in your profile before using rides',
        'PHONE_REQUIRED'
      );
    }
    if (!user.profileCompleted) {
      throw new AppError(
        403,
        'Please complete your profile setup first',
        'PROFILE_INCOMPLETE'
      );
    }

    req.user = user;
    req.auth = { role: 'USER', userId: String(user._id) };
    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Allows either a verified user access JWT or a signed guest session JWT.
 */
async function allowGuestOrUser(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new AppError(
        401,
        'Guest or verified user Bearer token is required',
        'AUTH_REQUIRED'
      );
    }

    try {
      const user = await authenticateAccessToken(token);
      req.user = user;
      req.auth = { role: 'USER', userId: String(user._id) };
      return next();
    } catch (accessError) {
      if (!(accessError instanceof AppError) || accessError.statusCode !== 401) {
        throw accessError;
      }
    }

    try {
      const guestPayload = tokenService.verifyGuestToken(token);
      req.auth = { role: 'GUEST', guestId: guestPayload.sub };
      return next();
    } catch {
      throw new AppError(401, 'Invalid or expired session token', 'UNAUTHORIZED');
    }
  } catch (error) {
    next(error);
  }
}

module.exports = {
  extractBearerToken,
  authenticateAccessToken,
  requireVerifiedUser,
  requireCompletedRider,
  allowGuestOrUser,
};
