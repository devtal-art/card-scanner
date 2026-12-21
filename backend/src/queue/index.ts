import type { Model } from 'mongoose';
import { isDuplicateKey } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import type { Job } from '../db/models.js';

/** Implement this with BullMQ to move to Redis; nothing else needs to change. */
export interface JobQueue {
  /** Durable. Asking again while a job for the same record is waiting does not add a second one. */
  enqueue(ref: string): Promise<void>;
  start(handler: JobHandler): void;
  stop(): Promise<void>;
}
export type JobHandler = (ref: string, job: Job) => Promise<string>;

/** Will not succeed by trying again. */
export class PermanentError extends Error {}

export interface QueueOptions {
  doneStatus: string; maxAttempts: number; leaseMs: number;
  onFailed?: (ref: string, message: string) => Promise<void>;
  pollMs?: number; backoffMs?: (attempt: number) => number;
}

/** Queue stored in MongoDB: survives restarts, and a job whose worker died is picked up when its lease ends. */
export class MongoQueue implements JobQueue {
  private running = false;
  private loop: Promise<void> = Promise.resolve();
  private wake: () => void = () => {};

  constructor(private readonly jobs: Model<Job>, private readonly options: QueueOptions) {}

  async enqueue(ref: string) {
    try {
      await this.jobs.updateOne(
        { ref, status: 'pending' },
        { $set: { nextRunAt: new Date() }, $setOnInsert: { attempts: 0 } },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKey(error)) throw error; // another request queued it first
    }
    this.wake();
  }

  start(handler: JobHandler) {
    if (this.running) return;
    this.running = true;
    this.loop = this.work(handler);
  }

  async stop() {
    this.running = false;
    this.wake();
    await this.loop;
  }

  private async work(handler: JobHandler) {
    while (this.running) {
      try {
        const job = await this.claim();
        if (job) {
          await this.run(job, handler);
          continue;
        }
      } catch (error) {
        logger.error({ err: error, queue: this.jobs.collection.name }, 'Queue error');
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.options.pollMs ?? 1000);
        this.wake = () => { clearTimeout(timer); resolve(); };
      });
    }
  }

  private claim() {
    const now = new Date();
    return this.jobs.findOneAndUpdate(
      { $or: [{ status: 'pending', nextRunAt: { $lte: now } }, { status: 'processing', leaseUntil: { $lt: now } }] },
      { $set: { status: 'processing', leaseUntil: new Date(now.getTime() + this.options.leaseMs) }, $inc: { attempts: 1 } },
      { sort: { nextRunAt: 1 }, returnDocument: 'after' },
    ).lean<Job>();
  }

  private async run(job: Job, handler: JobHandler) {
    try {
      const result = await handler(job.ref, job);
      await this.finish(job, { status: this.options.doneStatus, result, lastError: '', finishedAt: new Date() });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof PermanentError || job.attempts >= this.options.maxAttempts) {
        logger.warn({ queue: this.jobs.collection.name, ref: job.ref, attempts: job.attempts, reason: message }, 'Job failed');
        await this.finish(job, { status: 'failed', lastError: message, finishedAt: new Date() });
        await this.options.onFailed?.(job.ref, message);
      } else {
        const delay = this.options.backoffMs?.(job.attempts) ?? Math.min(2 ** job.attempts * 5000, 300_000);
        await this.requeue(job, message, delay);
      }
    }
  }

  private finish(job: Job, set: Partial<Job>) {
    return this.jobs.updateOne({ _id: job._id }, { $set: { ...set, leaseUntil: null } });
  }

  private async requeue(job: Job, lastError: string, delay: number) {
    try {
      await this.finish(job, { status: 'pending', lastError, nextRunAt: new Date(Date.now() + delay) });
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      // A newer job for this record is already waiting and will do the same work.
      await this.jobs.deleteOne({ _id: job._id });
    }
  }
}
