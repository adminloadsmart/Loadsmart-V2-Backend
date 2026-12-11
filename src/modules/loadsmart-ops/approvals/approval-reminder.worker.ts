import { Worker } from 'bullmq';
import { getQueueConnection } from '../../../jobs/queue-connection';
import { APPROVAL_REMINDER_JOB, APPROVAL_REMINDERS_QUEUE } from './approval-notice.constants';
import type { ApprovalReminderJob } from './approval-notice.interface';

/** Runs each delayed approval reminder (see LsApprovalReminderService). */
export function createApprovalReminderWorker(
  remind: (job: ApprovalReminderJob) => Promise<void>,
): Worker {
  const worker = new Worker(
    APPROVAL_REMINDERS_QUEUE,
    async (job) => {
      if (job.name !== APPROVAL_REMINDER_JOB) {
        throw new Error(`Unknown approval reminder job "${job.name}"`);
      }
      await remind(job.data as ApprovalReminderJob);
    },
    { connection: getQueueConnection() },
  );
  worker.on('failed', (job, error) => {
    if (job) console.error(`[approval-reminders] job ${job.id} failed: ${error.message}`);
  });
  return worker;
}
