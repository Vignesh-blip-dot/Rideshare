const mongoose = require('mongoose');

const { Schema } = mongoose;

const CONNECTION_STATUSES = ['PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'EXPIRED'];
const CONNECTION_DIRECTIONS = ['USER_TO_GROUP', 'GROUP_TO_USER', 'MATCH_SUGGESTION'];
const CONNECTION_TYPES = ['REQUEST_TO_GROUP', 'REQUEST_TO_REQUEST', 'GROUP_TO_GROUP'];

const connectionRequestSchema = new Schema(
  {
    connectionType: {
      type: String,
      enum: CONNECTION_TYPES,
      default: 'REQUEST_TO_GROUP',
      required: true,
    },
    travelGroupId: {
      type: Schema.Types.ObjectId,
      ref: 'TravelGroup',
      default: null,
      required: [
        function () {
          return this.connectionType !== 'REQUEST_TO_REQUEST';
        },
        'travelGroupId is required for group connections',
      ],
    },
    sourceGroupId: {
      type: Schema.Types.ObjectId,
      ref: 'TravelGroup',
      default: null,
      required: [
        function () {
          return this.connectionType === 'GROUP_TO_GROUP';
        },
        'sourceGroupId is required for GROUP_TO_GROUP connections',
      ],
    },
    requesterId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      required: [
        function () {
          return this.connectionType !== 'GROUP_TO_GROUP';
        },
        'requesterId is required for individual connections',
      ],
    },
    travelRequestId: {
      type: Schema.Types.ObjectId,
      ref: 'TravelRequest',
      default: null,
      required: [
        function () {
          return this.connectionType !== 'GROUP_TO_GROUP';
        },
        'travelRequestId is required for individual connections',
      ],
    },
    targetRequestId: {
      type: Schema.Types.ObjectId,
      ref: 'TravelRequest',
      default: null,
      required: [
        function () {
          return this.connectionType === 'REQUEST_TO_REQUEST';
        },
        'targetRequestId is required for REQUEST_TO_REQUEST connections',
      ],
    },
    direction: {
      type: String,
      enum: CONNECTION_DIRECTIONS,
      default: 'USER_TO_GROUP',
      required: true,
    },
    // Initiating side acceptance (requester user, or sourceGroup for GROUP_TO_GROUP)
    requesterAccepted: {
      type: Boolean,
      default() {
        return this.direction === 'USER_TO_GROUP';
      },
      required: true,
    },
    // Receiving side acceptance (target travelGroup, or target user for REQUEST_TO_REQUEST)
    groupAccepted: {
      type: Boolean,
      default() {
        return this.direction === 'GROUP_TO_USER';
      },
      required: true,
    },
    reviewedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: CONNECTION_STATUSES,
      default: 'PENDING',
      required: true,
    },
    expiresAt: {
      type: Date,
      required: [true, 'expiresAt is required'],
    },
  },
  {
    collection: 'connectionRequests',
    timestamps: true,
  }
);

connectionRequestSchema.methods.isMutuallyAccepted = function () {
  return Boolean(this.requesterAccepted && this.groupAccepted);
};

connectionRequestSchema.statics.STATUSES = Object.freeze({
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED',
});

connectionRequestSchema.statics.DIRECTIONS = Object.freeze({
  USER_TO_GROUP: 'USER_TO_GROUP',
  GROUP_TO_USER: 'GROUP_TO_USER',
  MATCH_SUGGESTION: 'MATCH_SUGGESTION',
});

connectionRequestSchema.statics.TYPES = Object.freeze({
  REQUEST_TO_GROUP: 'REQUEST_TO_GROUP',
  REQUEST_TO_REQUEST: 'REQUEST_TO_REQUEST',
  GROUP_TO_GROUP: 'GROUP_TO_GROUP',
});

connectionRequestSchema.index({ travelGroupId: 1, status: 1 });
connectionRequestSchema.index({ sourceGroupId: 1, status: 1 });
connectionRequestSchema.index({ requesterId: 1, status: 1 });
connectionRequestSchema.index(
  { travelGroupId: 1, requesterId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: 'PENDING',
      connectionType: 'REQUEST_TO_GROUP',
      requesterId: { $type: 'objectId' },
      travelGroupId: { $type: 'objectId' },
    },
    name: 'unique_pending_connection_per_user_group',
  }
);
connectionRequestSchema.index(
  { sourceGroupId: 1, travelGroupId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: 'PENDING',
      connectionType: 'GROUP_TO_GROUP',
      sourceGroupId: { $type: 'objectId' },
      travelGroupId: { $type: 'objectId' },
    },
    name: 'unique_pending_group_merge',
  }
);
connectionRequestSchema.index({ status: 1, expiresAt: 1 });

module.exports = mongoose.model('ConnectionRequest', connectionRequestSchema);
