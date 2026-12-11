const mongoose = require('mongoose');

const { Schema } = mongoose;

const MESSAGE_TYPES = ['TEXT', 'SYSTEM', 'SOS'];

const messageSchema = new Schema(
  {
    groupId: {
      type: Schema.Types.ObjectId,
      ref: 'TravelGroup',
      required: [true, 'groupId is required'],
    },
    senderId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      required: [
        function () {
          return this.messageType === 'TEXT';
        },
        'senderId is required for TEXT messages',
      ],
    },
    text: {
      type: String,
      required: [true, 'Message text is required'],
      trim: true,
      maxlength: [2000, 'Message cannot exceed 2000 characters'],
    },
    messageType: {
      type: String,
      enum: MESSAGE_TYPES,
      default: 'TEXT',
      required: true,
    },
    editedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'messages',
    timestamps: { createdAt: true, updatedAt: false },
  }
);

messageSchema.statics.TYPES = Object.freeze({
  TEXT: 'TEXT',
  SYSTEM: 'SYSTEM',
  SOS: 'SOS',
});

// Load group chat history efficiently in chronological order
messageSchema.index({ groupId: 1, createdAt: -1, _id: -1 });

module.exports = mongoose.model('Message', messageSchema);

