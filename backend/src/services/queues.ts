import { OcrJobs, Scans } from '../db/models.js';
import { MongoQueue, type JobQueue } from '../queue/index.js';

const fast = process.env.NODE_ENV === 'test';

export const ocrQueue: JobQueue = new MongoQueue(OcrJobs, {
  doneStatus: 'done', maxAttempts: 3, leaseMs: 6 * 60_000, pollMs: fast ? 50 : 1000,
  backoffMs: (attempt) => (fast ? 50 : attempt * 5000),
  onFailed: async (scanId, message) => {
    await Scans.updateOne({ _id: scanId, status: 'processing' }, { $set: { status: 'failed', error: { message, at: new Date() } } });
  },
});
