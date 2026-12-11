const mongoose = require('mongoose');

const { Schema } = mongoose;

const otpChallengeSchema = new Schema(
  {
    channel: {
      type: String,
      enum: ['email', 'phone'],
      default: 'email',
      required: true,
    },
    target: {
      type: String,
      required: [true, 'OTP target is required'],
      trim: true,
    },
    purpose: { type: String, enum: ['login', 'link-email'], required: true, default: 'login' },
    subject: { type: String, default: null },
    phone: {
      type: String,
      trim: true,
    },
    otpHash: {
      type: String,
      required: [true, 'OTP hash is required'],
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
      required: true,
    },
    lastSentAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: [true, 'expiresAt is required'],
    },
  },
  {
    collection: 'otpChallenges',
    timestamps: true,
  }
);

otpChallengeSchema.index({ channel: 1, target: 1 }, { unique: true });
otpChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('OtpChallenge', otpChallengeSchema);
