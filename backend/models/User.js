const mongoose = require('mongoose');

const { Schema } = mongoose;

const USER_TYPES = ['student', 'parent', 'employee', 'visitor', 'other'];

const userSchema = new Schema(
  {
    name: {
      type: String,
      trim: true,
      default: null,
      maxlength: [100, 'Name cannot exceed 100 characters'],
      validate: {
        validator(value) {
          return value === null || value === undefined || value.length >= 2;
        },
        message: 'Name must be at least 2 characters',
      },
    },
    phone: {
      type: String,
      trim: true,
      match: [/^\+?[1-9]\d{6,14}$/, 'Please provide a valid phone number'],
    },
    phoneVerified: {
      type: Boolean,
      default: false,
      required: true,
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please provide a valid email address'],
    },
    emailVerified: {
      type: Boolean,
      default: false,
      required: true,
    },
    // Optional when authenticating via email/phone OTP
    passwordHash: {
      type: String,
      default: null,
      select: false,
    },
    profileImage: {
      type: String,
      trim: true,
      default: null,
    },
    userType: {
      type: String,
      enum: USER_TYPES,
      default: 'other',
      required: true,
    },
    affiliation: {
      type: String,
      trim: true,
      default: null,
      maxlength: [150, 'Affiliation cannot exceed 150 characters'],
    },
    profileCompleted: {
      type: Boolean,
      default: false,
      required: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      required: true,
    },
  },
  {
    collection: 'users',
    timestamps: true,
  }
);

userSchema.statics.USER_TYPES = Object.freeze({
  STUDENT: 'student',
  PARENT: 'parent',
  EMPLOYEE: 'employee',
  VISITOR: 'visitor',
  OTHER: 'other',
});

userSchema.index(
  { phone: 1 },
  {
    unique: true,
    partialFilterExpression: { phone: { $type: 'string' }, phoneVerified: true },
    name: 'unique_verified_phone',
  }
);
userSchema.index(
  { email: 1 },
  {
    unique: true,
    partialFilterExpression: { email: { $type: 'string' } },
    name: 'unique_optional_email',
  }
);

module.exports = mongoose.model('User', userSchema);
