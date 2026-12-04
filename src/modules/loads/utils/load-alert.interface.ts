import type { LoadEntity } from '../entities/load.entity';
import type { DriverMessage } from '../../notifications/notifications.types';

/** Load reminders (alerts/) — pickup/drop reminders and the POD reminder ladder. */

export interface PodReminderJobPayload {
  tenantId: string;
  loadId: string;
  /** 0 = on arrival, 1 = the 3-hour reminder (LS_N_0132). */
  sequence: number;
}

/** One arrival reminder still ahead: its lead before the ETA and how long until it is sent. */
export interface ArrivalReminder {
  leadMinutes: number;
  sendInMs: number;
}

/** When a load is due at each end. */
export interface LoadDueTimes {
  pickupAt: Date | null;
  dropDueAt: Date | null;
}

/** When the load is due at each end — the posting's pickup time and deliver-by (drop ETA). */
export type LoadSchedule = (load: LoadEntity) => Promise<LoadDueTimes>;

/** The driver-app notifications the loads module sends (E-POD reminders, load updates) —
 *  DriverPushNotifier satisfies it. */
export interface DriverTripNotifier {
  /** `loadId` is saved on the in-app row (and rides on the push) so the card can follow the load. */
  notifyTripReminder(
    tenantId: string,
    driverId: string,
    message: DriverMessage,
    load?: { loadId: string },
  ): Promise<void>;
  /** New load assigned / loading contact or point changed: one in-app card always (signed in or
   *  not), plus a push to each signed-in device. Never throws. */
  notifyLoadUpdate(
    tenantId: string,
    driverId: string,
    message: DriverMessage,
    metadata: Record<string, unknown>,
  ): Promise<void>;
}

/** LS_N_0131 — the unloading details were saved on a load (LoadService.setUnloadingDetails). */
export type DeliveryPointHook = (tenantId: string, loadId: string) => Promise<void>;

/** LS_N_0133 — told the load as it was before a load or truck cancel (the driver still on it). */
export type TripCancelledHook = (load: LoadEntity) => Promise<void>;
