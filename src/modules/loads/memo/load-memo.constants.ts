import type { UpdateLoadData } from '../core/load.repository';

/** Why naming the driver was refused, carried on the error's `details.reason` — so a WhatsApp
 *  reply can tell the transporter / broker exactly what to fix instead of "we couldn't record". */
export const NAME_DRIVER_REFUSALS = {
  /** The truck is on another active load. */
  vehicleInUse: 'vehicle_in_use',
  /** The driver (same licence or mobile) is on another active load. */
  driverInUse: 'driver_in_use',
  /** The load has no truck yet and none came with the driver. */
  vehicleMissing: 'vehicle_missing',
  /** The licence and mobile don't match one driver on file. */
  driverConflict: 'driver_conflict',
} as const;

/** The truck and driver come off the load; the memo has to be accepted again (truck cancelled,
 *  or the shipper rejected the memo — LS_N_0069). */
export const TRUCK_CLEARED: UpdateLoadData = {
  vehicleNumber: null,
  vehicleId: null,
  driverId: null,
  driverName: null,
  driverNumber: null,
  driverLicenceNumber: null,
  driverDateOfBirth: null,
  memoAcceptedAt: null,
  trackingSource: null,
};

/** The route change logged when a rejected memo opens an indent to the market (LS_N_0069). */
export const MEMO_REJECTED_ROUTE_CHANGE_REASON = 'Load memo rejected by the shipper';

/** The route change logged when the truck on an expired memo is no longer free (MEMO-01 Not
 *  available) and an indent opens to the market. */
export const TRUCK_UNAVAILABLE_ROUTE_CHANGE_REASON =
  'The truck on the expired load memo is no longer available';

/** The delayed job that expires a memo version when its hour runs out (LS_N_0070), on the
 *  load-reminders queue. One per memo version. */
export const MEMO_EXPIRY_JOB = 'memo-expiry';
export const MEMO_EXPIRY_JOB_ID_PREFIX = 'memo-expiry__';
/** A little after the expiry, so the memo reads as expired when the job runs. */
export const MEMO_EXPIRY_JOB_GRACE_MS = 5 * 1000;

/** Accepting a bid rejects the load's other live bids in the same request: a rejected bid
 *  decided by the same actor within this window of the award was rejected by it, and comes back
 *  when the memo is rejected. */
export const AWARD_REJECTION_MATCH_WINDOW_MS = 10 * 1000;
