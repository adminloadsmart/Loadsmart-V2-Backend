import { DelayedError, Job, Worker } from 'bullmq';
import { env } from '../../../config/env';
import { getQueueConnection } from '../../../jobs/queue-connection';
import { VahanIpRateGate } from '../../masters/vehicle/vahan-ip-rate-gate';
import {
  DriverSarathiVerificationService,
  SARATHI_VERIFICATION_QUEUE,
  SarathiVerificationJobPayload,
} from '../driver-sarathi-verification.service';

/**
 * BullMQ Worker for the 'sarathi-verification' queue, started in-process like the other workers
 * (composition-root.ts's backgroundWorkers). Each importer IP is its own lane: a job first takes
 * that IP's slot in the rate gate (kept in Redis, so "one ULIP lookup per window per IP" holds
 * across every API instance). A job whose lane is busy is moved back to delayed until the slot
 * frees — that doesn't count as an attempt — so other IPs' jobs keep running alongside it.
 */
export function createDriverSarathiVerificationWorker(
  service: DriverSarathiVerificationService,
  gate: VahanIpRateGate,
): Worker {
  const worker = new Worker<SarathiVerificationJobPayload>(
    SARATHI_VERIFICATION_QUEUE,
    async (job: Job<SarathiVerificationJobPayload>, token?: string) => {
      const slot = await gate.tryAcquire(job.data.clientIp ?? 'unknown');
      if (!slot.ok) {
        await job.moveToDelayed(Date.now() + slot.retryInMs, token);
        throw new DelayedError();
      }
      return service.process(job.data, job.attemptsMade + 1, job.opts.attempts ?? 1);
    },
    {
      connection: getQueueConnection(),
      concurrency: env.sarathiVerificationConcurrency,
    },
  );
  worker.on('failed', (job, error) => {
    if (job)
      console.error(
        `[sarathi-verification] job ${job.id} attempt ${job.attemptsMade} failed: ${error.message}`,
      );
  });
  return worker;
}
