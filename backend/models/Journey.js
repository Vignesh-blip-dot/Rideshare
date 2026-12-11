const mongoose = require('mongoose');
const { isValidLngLat } = require('./schemas/locationSchema');

const { Schema } = mongoose;

const JOURNEY_STATUSES = ['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];
const START_METHODS = ['GPS', 'MANUAL'];
const LOCATION_WARNING_REASONS = ['OUTSIDE_GEOFENCE', 'LOCATION_UNAVAILABLE'];

const locationWarningSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    reason: {
      type: String,
      enum: LOCATION_WARNING_REASONS,
      required: true,
    },
    distanceMeters: {
      type: Number,
      default: null,
    },
  },
  { _id: false }
);

const shareLinkSchema = new Schema(
  {
    token: {
      type: String,
      required: true,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  { _id: false }
);

const memberLocationSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Member userId is required'],
    },
    coordinates: {
      type: [Number],
      required: [true, 'Member coordinates [longitude, latitude] are required'],
      validate: {
        validator: isValidLngLat,
        message: 'Coordinates must be [longitude, latitude] with valid bounds',
      },
    },
    updatedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    pickupConfirmed: {
      type: Boolean,
      default: false,
    },
  },
  { _id: false }
);

const journeySchema = new Schema(
  {
    groupId: {
      type: Schema.Types.ObjectId,
      ref: 'TravelGroup',
      required: [true, 'groupId is required'],
    },
    startedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'startedBy is required'],
    },
    startMethod: {
      type: String,
      enum: START_METHODS,
      required: [true, 'startMethod is required'],
    },
    status: {
      type: String,
      enum: JOURNEY_STATUSES,
      default: 'NOT_STARTED',
      required: true,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    endedAt: {
      type: Date,
      default: null,
    },
    // Stores only the latest location per member for V1 (live broadcasts happen over Socket.IO)
    memberLocations: {
      type: [memberLocationSchema],
      default: [],
    },
    startedWithLocationWarnings: {
      type: Boolean,
      default: false,
    },
    locationWarnings: {
      type: [locationWarningSchema],
      default: [],
    },
    shareLinks: {
      type: [shareLinkSchema],
      default: [],
      select: false,
    },
  },
  {
    collection: 'journeys',
    timestamps: true,
    toJSON: {
      transform(_doc, result) {
        delete result.shareLinks;
        const { isRecent, LIVE_LOCATION_MAX_AGE_MS } = require('../utils/liveLocation');
        result.memberLocations = (result.memberLocations || []).filter((location) =>
          isRecent(location.updatedAt, LIVE_LOCATION_MAX_AGE_MS)
        );
        return result;
      },
    },
  }
);

journeySchema.index({ 'shareLinks.token': 1 });

journeySchema.statics.STATUSES = Object.freeze({
  NOT_STARTED: 'NOT_STARTED',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
});

journeySchema.statics.START_METHODS = Object.freeze({
  GPS: 'GPS',
  MANUAL: 'MANUAL',
});

journeySchema.index({ groupId: 1, status: 1 });
// Prevent multiple simultaneous active journeys for the same group
journeySchema.index(
  { groupId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['NOT_STARTED', 'IN_PROGRESS'] } },
    name: 'unique_active_journey_per_group',
  }
);

module.exports = mongoose.model('Journey', journeySchema);

