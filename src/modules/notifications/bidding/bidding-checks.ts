import { JobQueue } from '../../../jobs/queue-registry';
import { bidWindowClosesAt } from '../../loads/bids/bid-rules';
import { LoadAlertRepository } from '../load-alert.repository';
import { LoadEvent } from '../notifications.interface';
import { INDIA_TIME_ZONE, MS_PER_MINUTE } from '../notifications.constants';

export const BIDDING_CHECK_JOB = 'bidding-window-check';
/** Every minute — the 15-minute warning and the close go out within a minute of when they fall. */
const BIDDING_CHECK_CRON = '* * * * *';

/** BID-S1 goes 15 minutes before bidding closes; BID-S2's reminder 20 minutes after it. */
export const BIDDING_WARNING_MINUTES = 15;
export const BIDDING_REMINDER_MINUTES = 20;
/** A step counts as due for this long after its moment, so a backlog never sends a stale one;
 *  the receivers drop a step that already went out. */
export const BIDDING_STEP_GRACE_MINUTES = 5;

export async function scheduleBiddingChecks(queue: JobQueue): Promise<void> {
  await queue.upsertSchedule(
    BIDDING_CHECK_JOB,
    BIDDING_CHECK_CRON,
    INDIA_TIME_ZONE,
    BIDDING_CHECK_JOB,
  );
}

/**
 * BID-S1 "Bidding closes in 15 minutes", BID-S2 "Bidding closed, pick a bid" and its reminder 20
 * minutes later — for each market load still at Bids received with no bid accepted (the shipper
 * can still pick). The close is reporting − 1 h, moved by an extension (bidWindowClosesAt). Each
 * step is raised as a load event once it is due; the in-app card (dedupe key) and the WhatsApp
 * send (once per recipient) drop a step that already went out. Nothing goes for a load with no
 * live bid.
 */
export function createBiddingChecks(
  loadAlertRepository: Pick<LoadAlertRepository, 'findBiddingLoads' | 'findLiveBidSummary'>,
  emit: (event: LoadEvent) => Promise<void>,
) {
  return {
    async run(now: Date = new Date()): Promise<number> {
      let raised = 0;
      for (const load of await loadAlertRepository.findBiddingLoads()) {
        try {
          const closesAt = bidWindowClosesAt(load);
          const minutesToClose = (closesAt.getTime() - now.getTime()) / MS_PER_MINUTE;
          const minutesSinceClose = -minutesToClose;
          const within = (minutes: number) => minutes >= 0 && minutes < BIDDING_STEP_GRACE_MINUTES;
          const closing = within(BIDDING_WARNING_MINUTES - minutesToClose);
          const closed = within(minutesSinceClose);
          const reminder = within(minutesSinceClose - BIDDING_REMINDER_MINUTES);
          if (!closing && !closed && !reminder) continue;
          const summary = await loadAlertRepository.findLiveBidSummary(load.tenantId, load.loadId);
          if (summary.count === 0) continue;
          const base = { tenantId: load.tenantId, loadId: load.loadId, at: now };
          if (closing) {
            await emit({ kind: 'bidding_closing', ...base, closesAt });
          } else {
            await emit({
              kind: 'bidding_closed',
              ...base,
              step: closed ? 'close' : 'reminder',
              reportingAt: load.reportingAt,
            });
          }
          raised++;
        } catch (error) {
          console.warn(`[notifications] bidding check for load ${load.loadId} failed`, error);
        }
      }
      return raised;
    },
  };
}
