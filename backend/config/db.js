const mongoose = require('mongoose');
const dbConfig = require('./db.json');

async function dropLegacyPhoneIndexIfPresent(collection, model) {
  try {
    const indexes = await collection.indexes();
    const legacyPhoneIdx = indexes.find(
      (idx) => idx.name === 'phone_1' && !idx.partialFilterExpression
    );
    if (legacyPhoneIdx) {
      await collection.dropIndex('phone_1');
      await model.createIndexes();
      console.log(`Migrated legacy phone_1 index on ${collection.collectionName}`);
    }
  } catch (error) {
    if (error.codeName !== 'NamespaceNotFound' && error.code !== 26) throw error;
  }
}

async function removeLegacyRideTtlIndexes() {
  // Match cutoffs are workflow timestamps. A TTL index would delete active trip
  // references and ride history. Remove just the previous schema's TTL index.
  for (const Model of [require('../models/TravelRequest'), require('../models/ConnectionRequest')]) {
    const collection = Model.collection;
    try {
      const indexes = await collection.indexes();
      const ttl = indexes.find((index) =>
        index.key.expiresAt === 1 && Object.keys(index.key).length === 1 &&
        index.expireAfterSeconds !== undefined
      );
      if (ttl) await collection.dropIndex(ttl.name);
    } catch (error) {
      if (![26, 27].includes(error.code)) throw error;
    }
  }
}

async function ensureAuthIndexes() {
  const User = require('../models/User');
  const OtpChallenge = require('../models/OtpChallenge');
  await Promise.all([
    dropLegacyPhoneIndexIfPresent(User.collection, User),
    dropLegacyPhoneIndexIfPresent(OtpChallenge.collection, OtpChallenge),
  ]);
}

/**
 * Connects to MongoDB using MONGO_URI env var or config/db.json fallback.
 * @returns {Promise<typeof mongoose>}
 */
async function connectDB() {
  const mongoUri = process.env.MONGO_URI || dbConfig.mongoUri;
  if (!mongoUri) {
    throw new Error('MongoDB connection URI is not configured');
  }

  const connection = await mongoose.connect(mongoUri, { autoIndex: false });
  const hello = await connection.connection.db.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== 'isdbgrid') {
    await mongoose.disconnect();
    throw new Error('Rideshare requires a MongoDB replica set or Atlas cluster. A standalone server cannot commit ride changes safely.');
  }
  await ensureAuthIndexes();
  await removeLegacyRideTtlIndexes();
  await Promise.all(Object.values(connection.models).map((model) => model.createIndexes()));
  console.log(`MongoDB connected: ${connection.connection.host}/${connection.connection.name}`);
  return connection;
}

module.exports = connectDB;
