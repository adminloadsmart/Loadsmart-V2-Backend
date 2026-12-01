import { Job, Worker } from 'bullmq';
import { getQueueConnection } from '../../../jobs/queue-connection';
import { LoadRepository } from '../core/load.repository';
import { LOAD_REMINDERS_QUEUE, POD_REMINDER_JOB } from '../alerts/load-alert-scheduler';
import { processPodReminder } from '../alerts/pod-reminder';
import { PodReminderJobPayload, DriverTripNotifier } from '../utils/load-alert.interface';
import { MEMO_EXPIRY_JOB } from '../memo/load-memo.constants';
import { MemoExpiryJob } from '../utils/load-memo.interface';

/** BullMQ worker for the 'load-reminders' queue — started in-process with the other workers (see
 *  composition-root.ts's backgroundWorkers). */
export function createLoadRemindersWorker(
  loadRepository: LoadRepository,
  notifier: DriverTripNotifier,
  /** LS_N_0070: the memo version's hour ran out (LoadMemoService.expireIfDue). */
  expireMemo: (job: MemoExpiryJob) => Promise<void>,
): Worker {
  const worker = new Worker<PodReminderJobPayload | MemoExpiryJob>(
    LOAD_REMINDERS_QUEUE,
    async (job: Job<PodReminderJobPayload | MemoExpiryJob>) => {
      if (job.name === MEMO_EXPIRY_JOB) return expireMemo(job.data as MemoExpiryJob);
      if (job.name !== POD_REMINDER_JOB) throw new Error(`Unknown load reminder "${job.name}"`);
      return processPodReminder(job.data as PodReminderJobPayload, loadRepository, notifier);
    },
    { connection: getQueueConnection(), concurrency: 5 },
  );
  worker.on('failed', (job, error) => {
    if (job) console.error(`[load-reminders] job ${job.name}/${job.id} failed: ${error.message}`);
  });
  return worker;
}
