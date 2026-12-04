/** Truck reporting time (user decision, 4 Dec 2026):
 *  - market fleet: at least 3 hours after posting, rounded up to the next half hour;
 *  - own fleet / indent: the next half-hour slot after posting or later (6:07 → 6:30).
 *  Replaces the old "minReportingLeadMinutes from now" rule; that setting is still stored and
 *  returned but no longer enforced here. */

const MINUTE_MS = 60_000;
const HALF_HOUR_MS = 30 * MINUTE_MS;
export const MARKET_FLEET_LEAD_MINUTES = 180;

/** The earliest reporting time the form should offer for this posting mode. */
export function earliestReporting(now: Date, mode?: string): Date {
  if (mode === 'market_fleet') {
    const earliest = now.getTime() + MARKET_FLEET_LEAD_MINUTES * MINUTE_MS;
    return new Date(Math.ceil(earliest / HALF_HOUR_MS) * HALF_HOUR_MS);
  }
  return new Date((Math.floor(now.getTime() / HALF_HOUR_MS) + 1) * HALF_HOUR_MS);
}

/** Why this reporting time is too soon for the mode, or null when it's late enough. */
export function reportingLeadError(reportingAt: Date, now: Date, mode?: string): string | null {
  if (reportingAt.getTime() >= earliestReporting(now, mode).getTime()) return null;
  return mode === 'market_fleet'
    ? 'Market fleet loads need a truck reporting time at least 3 hours after posting'
    : 'Truck reporting time must be the next half-hour slot or later';
}
