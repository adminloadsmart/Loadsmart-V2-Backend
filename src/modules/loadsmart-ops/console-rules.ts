import {
  hasPermission,
  PermissionHolder,
} from '../../shared/middleware/require-permission.middleware';
import {
  LS_APPROVAL,
  LS_MONEY_APPROVE,
  LS_PAYABLES,
  LS_PLACEMENT,
  LS_RECEIVABLES,
  LS_SETTINGS_MANAGE,
  LS_TRACKING,
} from '../../shared/constants/permissions';
import { LoadRoute, LoadStatus } from '../loads/utils/loads.types';
import {
  INVOICE_SETTLED_STATUSES,
  InvoiceStatus,
  PartnerPaymentStatus,
  SourcingStatus,
} from './loadsmart.types';

/** Pure rules for the console's read views (L01, S01, S02, T07) — no DB/IO; unit-tested in
 *  console.test.ts. */

export const CONSOLE_TEAMS = [
  'approval',
  'placement',
  'tracking',
  'cs',
  'receivables',
  'payables',
  'closed',
  'off_loadsmart', // lost, cancelled, or never Loadsmart's
] as const;
export type ConsoleTeam = (typeof CONSOLE_TEAMS)[number];

const EXECUTION: readonly LoadStatus[] = [
  'truck_assigned',
  'in_transit_loading',
  'reached_loading',
  'loaded',
  'in_transit_unloading',
  'reached_unloading',
];

export interface TeamHoldingInput {
  sourcingStatus: SourcingStatus;
  loadStatus: LoadStatus;
  /** The load's route; null while it has no winner (a Loadsmart award waits on the memo). */
  loadRoute?: LoadRoute | null;
  claimOpen: boolean;
  invoiceStatus: InvoiceStatus | null;
  carrierBalancePaid: boolean;
}

/** "Every load whichever team holds it" — the team whose queue the load is in now. After
 *  delivery Receivables bills while Payables chases the original POD; the load counts as
 *  Receivables' until the shipper is settled, then Payables' until the carrier is paid. */
export function teamHolding(input: TeamHoldingInput): ConsoleTeam {
  const { sourcingStatus, loadStatus } = input;
  if (sourcingStatus === 'pending_approval') return 'approval';
  if (sourcingStatus === 'posted' || sourcingStatus === 'bid_sent') return 'placement';
  if (sourcingStatus !== 'won') return 'off_loadsmart';
  // Won once, but the load went to another route (truck cancelled and reopened, then given to
  // the shipper's own transporter): not Loadsmart's to bill or close.
  if (input.loadRoute && input.loadRoute !== 'loadsmart') return 'off_loadsmart';
  if (loadStatus === 'created' || loadStatus === 'bids_received') return 'placement';
  if (EXECUTION.includes(loadStatus)) return 'tracking';
  if (loadStatus === 'delivered_with_issues' && input.claimOpen) return 'cs';
  // A Loadsmart load counts as closed only once Loadsmart's invoice is settled and the carrier is
  // paid — a closed load missing either stays in that team's queue rather than looking done.
  const shipperSettled =
    !!input.invoiceStatus && INVOICE_SETTLED_STATUSES.includes(input.invoiceStatus);
  if (!shipperSettled) return 'receivables';
  return input.carrierBalancePaid ? 'closed' : 'payables';
}

/** "Money they see": Placement sees both sides and the margin; Tracking and Payables only carrier
 *  money; Receivables and Approval only shipper money; CS none; Super Admin everything. */
export function moneyVisibility(actor: PermissionHolder) {
  const any = (...keys: string[]) => keys.some((key) => hasPermission(actor, key));
  const everything = any(LS_MONEY_APPROVE, LS_SETTINGS_MANAGE);
  const shipper = everything || any(LS_PLACEMENT, LS_RECEIVABLES, LS_APPROVAL);
  const carrier = everything || any(LS_PLACEMENT, LS_TRACKING, LS_PAYABLES);
  return { shipper, carrier, margin: shipper && carrier };
}

export const LIVE_STATUSES = ['moving', 'at_a_stop', 'no_signal', 'needs_action'] as const;
export type LiveStatus = (typeof LIVE_STATUSES)[number];

const NO_SIGNAL_MS = 2 * 60 * 60 * 1000;

export interface LiveStatusInput {
  position: { recordedAt: Date; stale: boolean } | null;
  /** Tracking's halt flag, when it sends one (not in its API yet). */
  halted?: boolean;
  /** Something waits on Tracking: papers to review, the POD to decide, no unloading details. */
  pendingAction: boolean;
  /** The tracking ETA is past the promised delivery. */
  runningLate: boolean;
}

/** T07: "every live load by status (moving, at a stop, no signal 2 h, needs action)". */
export function liveStatus(input: LiveStatusInput, now: Date): LiveStatus {
  if (input.pendingAction || input.runningLate) return 'needs_action';
  if (!input.position || now.getTime() - input.position.recordedAt.getTime() > NO_SIGNAL_MS) {
    return 'no_signal';
  }
  if (input.halted) return 'at_a_stop';
  return 'moving';
}

/** The middle value (the mean of the two middle ones for an even count); null when empty. */
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The period just before [from, to), the same length — S02 compares the two. */
export function previousPeriod(from: Date, to: Date): { from: Date; to: Date } {
  const length = to.getTime() - from.getTime();
  return { from: new Date(from.getTime() - length), to: new Date(from.getTime()) };
}

/** Change from the previous period, as a percentage (null when there's nothing to compare). */
export function changePercent(current: number, previous: number): number | null {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** My loads' stage filters, in the scope's order. The Delivered buckets end Tracking's work. */
export const TRACKING_DESK_STAGES = [
  'truck_assigned',
  'in_transit_loading',
  'reached_loading',
  'loaded',
  'in_transit_unloading',
  'reached_unloading',
  'delivered_ok',
  'delivered_with_issues',
] as const satisfies readonly LoadStatus[];
export type TrackingDeskStage = (typeof TRACKING_DESK_STAGES)[number];

export const TRACKING_DESK_VIEWS = ['new', 'mine', 'alerts'] as const;
export type TrackingDeskView = (typeof TRACKING_DESK_VIEWS)[number];

/** Is the load on Tracking's desk: a Loadsmart-run load (won, not handed to another route) at one
 *  of the eight stages. Own transporter, indent and own fleet loads never are. */
export function onTrackingDesk(input: {
  sourcingStatus: SourcingStatus;
  loadStatus: LoadStatus;
  loadRoute?: LoadRoute | null;
}): boolean {
  if (input.sourcingStatus !== 'won') return false;
  if (input.loadRoute && input.loadRoute !== 'loadsmart') return false;
  return (TRACKING_DESK_STAGES as readonly LoadStatus[]).includes(input.loadStatus);
}

/** Super Admin sees every Tracking load; a Tracking member sees New loads and their own. */
export function seesEveryTrackingLoad(actor: PermissionHolder): boolean {
  return hasPermission(actor, LS_SETTINGS_MANAGE) || hasPermission(actor, LS_MONEY_APPROVE);
}

/** Super Admin sees every Payables load; a Payables member sees New loads and their own. */
export function seesEveryPayablesLoad(actor: PermissionHolder): boolean {
  return hasPermission(actor, LS_SETTINGS_MANAGE) || hasPermission(actor, LS_MONEY_APPROVE);
}

export const TRACKING_TAGS = [
  'gps_active',
  'sim_active',
  'consent_pending',
  'fastag_only',
  'no_tracking',
] as const;
export type TrackingTag = (typeof TRACKING_TAGS)[number];

export interface TrackingTagInput {
  /** loads.tracking_source, decided once when the truck is assigned. */
  source: 'gps' | 'driver_app' | 'sim' | 'fastag' | null;
  /** The driver's SIM consent is given and still valid. */
  simConsentValid: boolean;
  /** The trip's latest location point from any device source. */
  lastPointAt: Date | null;
}

/** The list's Tracking column (scope §5): what feeds the truck's location right now. A device
 *  source counts as active only while its points arrive (no point for 2 h = no tracking). */
export function trackingTag(input: TrackingTagInput, now: Date): TrackingTag {
  const fresh = !!input.lastPointAt && now.getTime() - input.lastPointAt.getTime() <= NO_SIGNAL_MS;
  switch (input.source) {
    case 'gps':
    case 'driver_app':
      return fresh ? 'gps_active' : 'no_tracking';
    case 'sim':
      if (!input.simConsentValid) return 'consent_pending';
      return fresh ? 'sim_active' : 'no_tracking';
    case 'fastag':
      return 'fastag_only';
    default:
      return 'no_tracking';
  }
}

export const TRACKING_PAYMENT_STATUSES = [
  'payment_requested',
  'payment_approved',
  'payment_done',
] as const;
export type TrackingPaymentStatus = (typeof TRACKING_PAYMENT_STATUSES)[number];

/** The list's Payment status column for the carrier advance: requested (Tracking asked Super
 *  Admin), approved (Super Admin approved), done (the payment is recorded). Nothing raised, or
 *  rejected and not raised again, shows nothing. */
export function trackingPaymentStatus(
  advance: PartnerPaymentStatus | null,
): TrackingPaymentStatus | null {
  switch (advance) {
    case 'raised':
    case 'on_hold':
      return 'payment_requested';
    case 'approved':
      return 'payment_approved';
    case 'paid':
      return 'payment_done';
    default:
      return null;
  }
}

/** On time or Delayed against the promised delivery: an open delay alert from tracking, or the
 *  promise has passed and the load isn't delivered. Null when nothing was promised. */
export function deliveryTiming(
  input: {
    loadStatus: LoadStatus;
    deliverByAt: Date | null;
    delayAlertOpen: boolean;
  },
  now: Date,
): 'on_time' | 'delayed' | null {
  if (input.delayAlertOpen) return 'delayed';
  if (!input.deliverByAt) return null;
  const delivered =
    input.loadStatus === 'delivered_ok' || input.loadStatus === 'delivered_with_issues';
  if (!delivered && now.getTime() > input.deliverByAt.getTime()) return 'delayed';
  return 'on_time';
}

export const TRACKING_NEXT_ACTIONS = [
  'claim',
  'start_trip',
  'mark_reached_loading',
  'collect_documents',
  'raise_advance',
  'await_advance_approval',
  'record_advance_payment',
  'mark_in_transit_unloading',
  'mark_reached_unloading',
  'upload_pod',
] as const;
export type TrackingNextAction = (typeof TRACKING_NEXT_ACTIONS)[number];

/** The list's Action column: Claim on an unclaimed load, else what the stage waits for. */
export function trackingNextAction(input: {
  claimed: boolean;
  loadStatus: LoadStatus;
  advance: PartnerPaymentStatus | null;
}): TrackingNextAction | null {
  if (!input.claimed) return 'claim';
  switch (input.loadStatus) {
    case 'truck_assigned':
      return 'start_trip';
    case 'in_transit_loading':
      return 'mark_reached_loading';
    case 'reached_loading':
      return 'collect_documents';
    case 'loaded':
      if (!input.advance || input.advance === 'rejected') return 'raise_advance';
      if (input.advance === 'approved') return 'record_advance_payment';
      if (input.advance === 'paid') return 'mark_in_transit_unloading';
      return 'await_advance_approval';
    case 'in_transit_unloading':
      return 'mark_reached_unloading';
    case 'reached_unloading':
      return 'upload_pod';
    default:
      return null;
  }
}
