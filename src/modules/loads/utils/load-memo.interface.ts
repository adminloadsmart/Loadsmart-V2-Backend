import type { NAME_DRIVER_REFUSALS } from '../memo/load-memo.constants';
import type { LoadMemoEntity } from '../memo/load-memo.entity';
import type { LoadEntity } from '../entities/load.entity';
import type { MemoStatus } from './loads.types';
import type { LoadChecksView } from './load-verification.interface';

export type CreateLoadMemoData = Pick<
  LoadMemoEntity,
  | 'tenantId'
  | 'loadId'
  | 'transporterId'
  | 'vehicleNumber'
  | 'driverName'
  | 'driverMobile'
  | 'loadingContactName'
  | 'loadingContactPhone'
  | 'sentAt'
  | 'sentBy'
  | 'expiresAt'
  | 'version'
  | 'reference'
  | 'driverLicenceNumber'
  | 'freightType'
  | 'freightValue'
  | 'advancePercentage'
  | 'balancePercentage'
  | 'pdfFileKey'
>;

export interface NameDriverInput {
  driverName: string;
  driverMobile: string;
  /** Checked on Sarathi with the date of birth. */
  licenceNumber: string;
  /** YYYY-MM-DD. */
  dateOfBirth: string;
  /** The truck, when the load has none yet (not sent with the bid, or the truck was cancelled)
   *  or the transporter changes it — checked on VAHAN. */
  vehicleNumber?: string;
  /** Why the shipper entered details the transporter gave outside WhatsApp — logged. */
  reason?: string;
}

/** A refusal reason from NAME_DRIVER_REFUSALS. */
export type NameDriverRefusal = (typeof NAME_DRIVER_REFUSALS)[keyof typeof NAME_DRIVER_REFUSALS];

/** The `details` of a refused "name the driver". */
export interface NameDriverRefusalDetails {
  reason: NameDriverRefusal;
  vehicleNumber?: string;
  driverName?: string;
  /** The clashing load's code — only when it is in the same tenant (codes repeat across tenants
   *  and another shipper's load is not ours to show). */
  clashLoadCode?: string;
  /** The clashing load's stage, e.g. "In transit for unloading". */
  clashStatus?: string;
}

export interface NameDriverOptions {
  /** Save the driver and run the checks, but don't send the memo even when they pass — the
   *  details came from a Loadsmart partner on WhatsApp and Placement sends the memo after its
   *  review (re-run checks / manual verification). */
  holdMemo?: boolean;
  /** Tell the sender of a failed check with LS_N_0108 / LS_N_0108B even though no user entered
   *  it: the details came from the transporter's WhatsApp form, whose verdict is that template. */
  tellFailedChecks?: boolean;
}

/** What naming the driver (or re-running the checks) produced: the memo, or — while a check
 *  failed or couldn't run — no memo and what blocks it ("A failed check sits next to the truck
 *  number or driver name"). */
export interface NameDriverResult {
  memo: MemoView | null;
  checks: LoadChecksView;
  /** The driver as saved on the load. When the licence is already on file (masters.drivers),
   *  the name, mobile and date of birth come from that record, not from what was typed. */
  driver?: {
    name: string;
    mobile: string;
    dateOfBirth: string;
    /** The masters.drivers row the licence matched; null when the licence isn't on file. */
    driverOnRecordId: string | null;
  };
}

/** Who receives the truck at the loading point — overrides the posting's when given. */
export interface LoadingContact {
  name?: string;
  phone?: string;
}

/** The shipper's rejection of the load memo from the portal — the reason is optional (a tap
 *  on WhatsApp has none). */
export interface RejectMemoInput {
  reason?: string;
}

export interface AcceptMemoInput {
  loadingContactName?: string;
  loadingContactPhone?: string;
  loadingPointNote?: string;
}

export interface MemoView extends Omit<LoadMemoEntity, 'load' | 'status'> {
  status: MemoStatus;
}

/** LS_N_0069 Reject memo: takes the award, truck and driver off the load (LoadBidService) — a
 *  market load waits in Bids received for another pick, an indent opens to the market. */
export type MemoAwardRelease = (
  tenantId: string,
  actorId: string | null,
  loadId: string,
  actorType: 'shipper' | 'ls_team',
  cause?: MemoReleaseCause,
) => Promise<void>;

/** Why the award came off after a memo: the shipper rejected it (LS_N_0069), or the truck on an
 *  expired memo is no longer free (MEMO-01 Not available). */
export type MemoReleaseCause = 'memo_rejected' | 'truck_unavailable';

/** One memo version to expire when its hour runs out (LS_N_0070). */
export interface MemoExpiryJob {
  tenantId: string;
  loadId: string;
  memoId: string;
}

/** Queues the memo's expiry job — one per memo version. */
export type MemoExpiryScheduler = (job: MemoExpiryJob, delayMs: number) => Promise<void>;

/** "I still want the truck" on LS_N_0070: what came of the request. */
export type MemoResendRequestResult =
  'requested' | 'already_requested' | 'superseded' | 'not_expired' | 'closed';

/** MEMO-01: the broker / transporter's answer on whether the truck is still free. */
export interface TruckAvailabilityResult {
  result: 'reissued' | 'released' | 'stale' | 'closed';
  vehicleNumber: string | null;
}

/** Told when LS_N_0108's Send new truck replaced the truck on a Loadsmart load, with its VAHAN
 *  result (null: the check couldn't run) — Placement's bid row shows the new truck. */
export type TruckReplacedHook = (
  load: LoadEntity,
  vehicleNumber: string,
  truckVerified: boolean | null,
) => Promise<void>;

/** BID-T9 on the shipper's Remind: sent, too soon after the last one (10 min), nothing missing,
 *  or the load no longer waits for the transporter's details. */
export type DetailsReminderResult = 'sent' | 'too_soon' | 'complete' | 'closed';

/** Sends BID-T9 for a load (modules/messaging). */
export type DetailsReminder = (tenantId: string, loadId: string) => Promise<DetailsReminderResult>;

/** Told when the shipper asks for a new memo on a Loadsmart load (Placement's console task). */
export type MemoResendRequestedHook = (load: LoadEntity, memo: LoadMemoEntity) => Promise<void>;
