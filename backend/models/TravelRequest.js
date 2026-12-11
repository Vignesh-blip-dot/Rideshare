const mongoose = require('mongoose');
const { locationSchema } = require('./schemas/locationSchema');

const { Schema } = mongoose;

const TRAVEL_REQUEST_STATUSES = ['SEARCHING', 'MATCHED', 'COMPLETED', 'CANCELLED', 'EXPIRED'];

const travelRequestSchema = new Schema(
  {
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'createdBy (verified user) is required'],
    },
    passengerCount: {
      type: Number,
      required: true,
      default: 1,
      min: [1, 'At least 1 passenger is required'],
      max: [8, 'Cannot request more than 8 passengers in a single request'],
      validate: {
        validator: Number.isInteger,
        message: 'passengerCount must be a whole number',
      },
    },
    pickupLocation: {
      type: locationSchema,
      required: [true, 'Pickup location is required'],
    },
    destination: {
      type: locationSchema,
      required: [true, 'Destination location is required'],
    },
    expectedDeparture: {
      type: Date,
      required: [true, 'Expected departure time is required'],
    },
    maxWaitingTime: {
      type: Number,
      required: true,
      default: 30,
      min: [0, 'maxWaitingTime cannot be negative'],
      max: [720, 'maxWaitingTime cannot exceed 720 minutes'],
      validate: {
        validator: Number.isInteger,
        message: 'maxWaitingTime must be a whole number of minutes',
      },
    },
    status: {
      type: String,
      enum: TRAVEL_REQUEST_STATUSES,
      default: 'SEARCHING',
      required: true,
    },
    groupId: {
      type: Schema.Types.ObjectId,
      ref: 'TravelGroup',
      default: null,
    },
    pickupNote: {
      type: String,
      trim: true,
      maxlength: [200, 'pickupNote cannot exceed 200 characters'],
      default: null,
    },
    expiresAt: {
      type: Date,
      required: [true, 'expiresAt is required'],
    },
  },
  {
    collection: 'travelRequests',
    timestamps: true,
  }
);

// Default expiration to expectedDeparture + maxWaitingTime when omitted
travelRequestSchema.pre('validate', function () {
  if (!this.expiresAt && this.expectedDeparture) {
    const waitMinutes = typeof this.maxWaitingTime === 'number' ? this.maxWaitingTime : 30;
    this.expiresAt = new Date(this.expectedDeparture.getTime() + waitMinutes * 60 * 1000);
  }
});

travelRequestSchema.statics.STATUSES = Object.freeze({
  SEARCHING: 'SEARCHING',
  MATCHED: 'MATCHED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED',
});

travelRequestSchema.index({ createdBy: 1, status: 1 });
travelRequestSchema.index({ status: 1, expectedDeparture: 1 });
travelRequestSchema.index({ status: 1, expiresAt: 1 });
travelRequestSchema.index(
  { createdBy: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['SEARCHING', 'MATCHED'] } },
    name: 'unique_active_travel_request_per_user',
  }
);
travelRequestSchema.index({ 'pickupLocation.coordinates': '2dsphere' });
travelRequestSchema.index({ 'destination.coordinates': '2dsphere' });

module.exports = mongoose.model('TravelRequest', travelRequestSchema);

