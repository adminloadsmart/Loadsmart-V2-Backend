import { JobQueue } from '../../../jobs/queue-registry';
import { TripEta } from '../../../adapters/tracking.types';
import { INDIA_TIME_ZONE, MS_PER_MINUTE } from '../notifications.constants';
import { LateDeliveryCheckDeps, LateTripEta } from '../notifications.interface';

export const LATE_DELIVERY_JOB = 'late-delivery-check';
/** Tracking recomputes a trip's ETA about every 15 minutes; the check follows it. */
const LATE_DELIVERY_CRON = '*/15 * * * *';

export async function scheduleLateDeliveryChecks(queue: JobQueue): Promise<void> {
  await queue.upsertSchedule(
    LATE_DELIVERY_JOB,
    LATE_DELIVERY_CRON,
    INDIA_TIME_ZONE,
    LATE_DELIVERY_JOB,
  );
}

/** A live ETA behind the promised time — a stale one (no GPS for a while) or one with no promised
 *  time to compare against doesn't count. */
function lateEtaOf(eta: TripEta | null): LateTripEta | null {
  if (!eta || eta.stale || eta.projectedDelayMin == null || eta.projectedDelayMin <= 0) return null;
  return eta as LateTripEta;
}

/**
 * LS_N_0082 "Truck running late" — every 15 minutes, each load in In-transit for unloading:
 * tracking's ETA against the promised delivery time (user, 3 Dec: compare them here, not
 * tracking's company-limit notice). The first time the ETA is past it, a notice; after that, only
 * when the delay has at least doubled since the last notice. Dedupe is per load and sequence, so a
 * notice still queued from the previous run isn't sent twice.
 */
export function createLateDeliveryCheck({
  loadAlertRepository,
  tracking,
  triggers,
}: LateDeliveryCheckDeps) {
  return {
    async run(): Promise<number> {
      let queued = 0;
      for (const { loadId, tenantId } of await loadAlertRepository.findLoadsInTransitToDrop()) {
        try {
          const late = lateEtaOf(await tracking.getTripEta(tenantId, loadId));
          if (!late) continue;
          const last = await loadAlertRepository.findLastLateDeliveryNotice(tenantId, loadId);
          if (last && late.projectedDelayMin < 2 * last.delayMin) continue;
          const promisedAt = new Date(
            late.etaAt.getTime() - late.projectedDelayMin * MS_PER_MINUTE,
          );
          await triggers.enqueue('load.delivery_late', tenantId, {
            loadId,
            sequence: (last?.sequence ?? 0) + 1,
            delayMin: late.projectedDelayMin,
            etaAt: late.etaAt.toISOString(),
            promisedAt: promisedAt.toISOString(),
          });
          queued++;
        } catch (error) {
          console.warn(`[notifications] LS_N_0082 check for load ${loadId} failed`, error);
        }
      }
      return queued;
    },
  };
}
