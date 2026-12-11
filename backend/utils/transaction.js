const mongoose = require('mongoose');

/**
 * Execute a multi-document change as a single unit. MongoDB must be a replica set
 * or a sharded cluster. Errors are propagated so partial writes cannot be retried
 * outside the transaction.
 */
async function runInTransaction(work) {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(() => work(session));
  } finally {
    await session.endSession();
  }
}

module.exports = { runInTransaction };
