import { Worker } from 'bullmq';
import { getQueueConnection } from '../../../jobs/queue-connection';
import { JobQueue } from '../../../jobs/queue-registry';

/** Placement console v2 timers: one sweep a minute re-checks every active load (unclaimed,
 *  unread rate requests, bidding closing / closed, call-back reminders) and fires what is due. */
export const PLACEMENT_TIMERS_QUEUE = 'placement-timers';
export const PLACEMENT_SWEEP_JOB = 'placement.sweep';
const EVERY_MINUTE = '* * * * *';

/** Registers the minute sweep (idempotent — safe on every boot and instance). */
export async function schedulePlacementTimers(queue: JobQueue): Promise<void> {
  await queue.upsertSchedule(
    PLACEMENT_SWEEP_JOB,
    EVERY_MINUTE,
    'Asia/Kolkata',
    PLACEMENT_SWEEP_JOB,
  );
}

/** Runs the sweep. One at a time, so two sweeps never fire the same timer twice. */
export function createPlacementTimersWorker(sweep: () => Promise<void>): Worker {
  const worker = new Worker(
    PLACEMENT_TIMERS_QUEUE,
    async (job) => {
      if (job.name !== PLACEMENT_SWEEP_JOB) throw new Error(`Unknown placement job "${job.name}"`);
      await sweep();
    },
    { connection: getQueueConnection(), concurrency: 1 },
  );
  worker.on('failed', (job, error) => {
    if (job) console.error(`[placement-timers] job ${job.name}/${job.id} failed: ${error.message}`);
  });
  return worker;
}
