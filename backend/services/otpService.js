const crypto = require('crypto');
const authConfig = require('../config/auth');
const OtpChallenge = require('../models/OtpChallenge');
const AppError = require('../utils/AppError');
const { sendEmailOtp, sendSmsOtp } = require('./otpProvider');

function resolveChannelAndTarget(input) {
  if (typeof input === 'string') {
    return { channel: 'phone', target: input };
  }
  const channel = input?.channel === 'phone' ? 'phone' : 'email';
  const target = input?.target;
  return { channel, target };
}

function hashOtp(channel, target, purpose, subject, otp) {
  return crypto
    .createHmac('sha256', authConfig.otpSecret)
    .update(JSON.stringify([channel, target, purpose, subject, otp]))
    .digest('hex');
}

function generateOtpCode() {
  return String(crypto.randomInt(100000, 1000000));
}

async function requestOtp(input) {
  const { channel, target } = resolveChannelAndTarget(input);
  const now = new Date();
  const { purpose = 'login', subject = null } = input || {};
  const cooldownSeconds = authConfig.otpResendCooldownSeconds;
  const cutoff = new Date(now.getTime() - cooldownSeconds * 1000);

  const otp = generateOtpCode();
  const otpHash = hashOtp(channel, target, purpose, subject, otp);
  const expiresAt = new Date(now.getTime() + authConfig.otpTtlMinutes * 60 * 1000);

  const updateSet = {
    channel,
    target,
    otpHash,
    purpose,
    subject,
    attempts: 0,
    lastSentAt: now,
    expiresAt,
  };
  if (channel === 'phone') {
    updateSet.phone = target;
  }

  try {
    await OtpChallenge.findOneAndUpdate(
      { channel, target, lastSentAt: { $lte: cutoff } },
      {
        $set: updateSet,
        ...(channel === 'email' ? { $unset: { phone: 1 } } : {}),
      },
      { upsert: true, setDefaultsOnInsert: true, runValidators: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    const current = await OtpChallenge.findOne({ channel, target });
    const retryAfterSeconds = current
      ? Math.max(1, Math.ceil(cooldownSeconds - (Date.now() - current.lastSentAt.getTime()) / 1000))
      : cooldownSeconds;
    throw new AppError(429, 'Please wait before requesting another OTP', 'OTP_COOLDOWN', { retryAfterSeconds });
  }

  let delivery;
  try {
    delivery =
      channel === 'email'
        ? await sendEmailOtp({
            email: target,
            otp,
            ttlMinutes: authConfig.otpTtlMinutes,
          })
        : await sendSmsOtp({
            phone: target,
            otp,
            ttlMinutes: authConfig.otpTtlMinutes,
          });
  } catch (err) {
    await OtpChallenge.deleteOne({ channel, target, otpHash }).catch(() => {});
    throw err;
  }

  return {
    channel,
    target,
    expiresAt,
    provider: delivery.provider,
    ...(authConfig.otpEchoDev && delivery.provider === 'dev-mock' ? { devOtp: otp } : {}),
  };
}

async function verifyOtp(inputOrTarget, maybeOtp) {
  let channel;
  let target;
  let otp;

  if (typeof inputOrTarget === 'object' && inputOrTarget !== null) {
    ({ channel, target } = resolveChannelAndTarget(inputOrTarget));
    otp = inputOrTarget.otp;
  } else {
    channel = 'phone';
    target = inputOrTarget;
    otp = maybeOtp;
  }

  if (typeof otp !== 'string' || !/^\d{6}$/.test(otp.trim())) {
    throw new AppError(400, 'OTP must be a 6-digit code', 'INVALID_OTP_FORMAT');
  }

  const { purpose = 'login', subject = null } = inputOrTarget || {};
  const challenge = await OtpChallenge.findOne({ channel, target, purpose, subject });
  if (!challenge) {
    throw new AppError(
      400,
      `No active OTP found for this ${channel === 'email' ? 'email address' : 'phone number'}`,
      'OTP_NOT_FOUND'
    );
  }

  const now = new Date();
  if (challenge.expiresAt <= now) {
    throw new AppError(400, 'OTP has expired. Please request a new one.', 'OTP_EXPIRED');
  }

  if (challenge.attempts >= authConfig.otpMaxAttempts) {
    throw new AppError(
      429,
      'Too many failed OTP attempts. Please request a new OTP.',
      'OTP_MAX_ATTEMPTS'
    );
  }

  const expectedBuf = Buffer.from(challenge.otpHash, 'hex');
  const providedBuf = Buffer.from(hashOtp(channel, target, purpose, subject, otp.trim()), 'hex');
  const isMatch =
    expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);

  const currentChallenge = {
    _id: challenge._id,
    otpHash: challenge.otpHash,
    expiresAt: { $gt: new Date() },
    attempts: { $lt: authConfig.otpMaxAttempts },
  };

  if (!isMatch) {
    const updated = await OtpChallenge.findOneAndUpdate(
      currentChallenge,
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    );
    const remaining = Math.max(0, authConfig.otpMaxAttempts - (updated?.attempts ?? authConfig.otpMaxAttempts));
    throw new AppError(401, 'Invalid OTP code', 'OTP_MISMATCH', {
      remainingAttempts: remaining,
    });
  }

  const result = await OtpChallenge.deleteOne(currentChallenge);
  if (result.deletedCount !== 1) {
    throw new AppError(400, 'OTP is no longer valid. Request a fresh code.', 'OTP_NOT_FOUND');
  }
  return true;
}

module.exports = {
  requestOtp,
  verifyOtp,
};
