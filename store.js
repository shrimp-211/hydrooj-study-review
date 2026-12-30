'use strict';

const { db } = require('hydrooj');

const COLLECTION = 'study_review_ai';

function collection() {
  return db.collection(COLLECTION);
}

async function get(id) {
  return collection().findOne({ _id: id });
}

async function getMany(ids) {
  const unique = [...new Set(ids.filter(id => typeof id === 'string' && id))];
  if (!unique.length) return new Map();
  const docs = await collection().find({ _id: { $in: unique } }).toArray();
  return new Map(docs.map(doc => [doc._id, doc]));
}

// Upsert keeps createdAt from the first generation and refreshes updatedAt.
async function put(doc) {
  const now = new Date();
  const { _id, ...value } = doc;
  await collection().updateOne(
    { _id },
    { $set: { ...value, updatedAt: now }, $setOnInsert: { _id, createdAt: now } },
    { upsert: true },
  );
  return { ...doc, createdAt: now, updatedAt: now };
}

async function remove(id) {
  const result = await collection().deleteOne({ _id: id });
  return !!result?.deletedCount;
}

module.exports = { COLLECTION, get, getMany, put, remove };
