const mongoose = require('mongoose');
const { isValidLngLat, locationSchema } = require('./schemas/locationSchema');

const { Schema } = mongoose;

const TRAVEL_GROUP_STATUSES = ['FORMING', 'READY', 'ACTIVE', 'COMPLETED', 'CANCELLED'];
const MEMBER_STATUSES = ['ACTIVE', 'LEFT', 'REMOVED'];
const ACTIVE_GROUP_STATUSES = ['FORMING', 'READY', 'ACTIVE'];

const memberLastLocationSchema = new Schema(
  {
    coordinates: {
      type: [Number],
      required: true,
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
  },
  { _id: false }
);

const groupMemberSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Member userId is required'],
    },
    travelRequestId: {
      type: Schema.Types.ObjectId,
      ref: 'TravelRequest',
      required: [true, 'Member travelRequestId is required'],
    },
    passengerCount: {
      type: Number,
      default: 1,
      min: [1, 'passengerCount must be at least 1'],
      validate: {
        validator: Number.isInteger,
        message: 'passengerCount must be a whole number',
      },
    },
    joinedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    lastKnownLocation: {
      type: memberLastLocationSchema,
      default: null,
    },
    status: {
      type: String,
      enum: MEMBER_STATUSES,
      default: 'ACTIVE',
      required: true,
    },
  },
  { _id: false }
);

const travelGroupSchema = new Schema(
  {
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'createdBy (verified user) is required'],
    },
    members: {
      type: [groupMemberSchema],
      default: [],
      validate: {
        validator(members) {
          const activeUsers = new Set();
          for (const member of members) {
            if (member.status === 'ACTIVE') {
              const id = String(member.userId?._id || member.userId);
              if (activeUsers.has(id)) {
                return false;
              }
              activeUsers.add(id);
            }
          }
          return true;
        },
        message: 'A user cannot be an ACTIVE member more than once in the same group',
      },
    },
    // Anchor pickup & destination areas; individual endpoints stay on each TravelRequest
    pickupLocation: {
      type: locationSchema,
      required: [true, 'Group pickup area is required'],
    },
    destination: {
      type: locationSchema,
      required: [true, 'Group anchor destination is required'],
    },
    pickupRadiusMeters: {
      type: Number,
      default: 1000,
      min: [0, 'pickupRadiusMeters cannot be negative'],
    },
    destinationRadiusMeters: {
      type: Number,
      default: 2000,
      min: [0, 'destinationRadiusMeters cannot be negative'],
    },
    expectedDeparture: {
      type: Date,
      required: [true, 'Expected departure time is required'],
    },
    maxMembers: {
      type: Number,
      required: true,
      default: 8,
      min: [2, 'maxMembers must be at least 2'],
      max: [20, 'maxMembers cannot exceed 20'],
      validate: {
        validator: Number.isInteger,
        message: 'maxMembers must be a whole number',
      },
    },
    status: {
      type: String,
      enum: TRAVEL_GROUP_STATUSES,
      default: 'FORMING',
      required: true,
    },
    isPubliclyDiscoverable: {
      type: Boolean,
      default: true,
      required: true,
    },
    willingToConnect: {
      type: Boolean,
      default: true,
      required: true,
    },
    matchingWindowEndsAt: {
      type: Date,
      required: [true, 'matchingWindowEndsAt is required'],
    },
    journeyId: {
      type: Schema.Types.ObjectId,
      ref: 'Journey',
      default: null,
    },
  },
  {
    collection: 'travelGroups',
    timestamps: true,
    toJSON: {
      transform(_doc, result) {
        for (const member of result.members || []) delete member.lastKnownLocation;
        return result;
      },
    },
  }
);

travelGroupSchema.virtual('activePassengerCount').get(function () {
  return this.members.reduce(
    (sum, member) => (member.status === 'ACTIVE' ? sum + (member.passengerCount || 1) : sum),
    0
  );
});

travelGroupSchema.pre('validate', function () {
  if (this.activePassengerCount > this.maxMembers) {
    this.invalidate(
      'members',
      `Active passengers (${this.activePassengerCount}) exceed maxMembers (${this.maxMembers})`
    );
  }
});

travelGroupSchema.methods.hasCapacityFor = function (passengerCount = 1) {
  return this.activePassengerCount + passengerCount <= this.maxMembers;
};

travelGroupSchema.methods.isActiveMember = function (userId) {
  const targetId = String(userId?._id || userId);
  return this.members.some(
    (member) =>
      member.status === 'ACTIVE' &&
      String(member.userId?._id || member.userId) === targetId
  );
};

travelGroupSchema.statics.findActiveGroupForUser = function (userId, session = null) {
  const query = this.findOne({
    status: { $in: ACTIVE_GROUP_STATUSES },
    members: { $elemMatch: { userId, status: 'ACTIVE' } },
  });
  return session ? query.session(session) : query;
};

travelGroupSchema.statics.STATUSES = Object.freeze({
  FORMING: 'FORMING',
  READY: 'READY',
  ACTIVE: 'ACTIVE',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
});

travelGroupSchema.index({ 'members.userId': 1 });
travelGroupSchema.index({ status: 1, isPubliclyDiscoverable: 1, expectedDeparture: 1 });
travelGroupSchema.index({ 'pickupLocation.coordinates': '2dsphere' });
travelGroupSchema.index({ 'destination.coordinates': '2dsphere' });

module.exports = mongoose.model('TravelGroup', travelGroupSchema);

