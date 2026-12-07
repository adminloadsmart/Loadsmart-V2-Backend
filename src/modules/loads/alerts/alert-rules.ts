import { ArrivalReminder } from '../utils/load-alert.interface';

/** "Alerts 2 h and 1 h before" — pickup and drop ETA, when there is no tracking. */
export const ARRIVAL_REMINDER_LEADS_MINUTES = [120, 60] as const;

/** LS_N_0132 "Send the POD": on arrival at the unloading point, and once more after 3 hours if
 *  the POD isn't in (artifact; replaces the PDF's every-30-minutes series; user, 3 Dec). */
export const POD_REMINDER_DELAYS_MS = [0, 3 * 60 * 60 * 1000] as const;

/** The arrival reminders still ahead of `now`, with how long until each is sent. A reminder whose
 *  time has already passed (the load was assigned late) is skipped. */
export function reminderTimes(dueAt: Date, now: Date): ArrivalReminder[] {
  return ARRIVAL_REMINDER_LEADS_MINUTES.map((leadMinutes) => ({
    leadMinutes,
    sendInMs: dueAt.getTime() - leadMinutes * 60_000 - now.getTime(),
  })).filter(({ sendInMs }) => sendInMs > 0);
}
