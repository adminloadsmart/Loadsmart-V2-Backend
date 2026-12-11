import { DEFAULT_MIN_BID_STEP_RUPEES } from '../loads/bids/reduction/bid-reduction.constants';
/**
 * Placement console v2 bidding rules (spec "Bidding rules", "Clocks and timers", "Log a call",
 * "Extend bidding"). Pure — unit-tested in placement-bidding.test.ts.
 */

// --- Cuts ----------------------------------------------------------------------------------------

/** "First bid plus up to 3 cuts on WhatsApp. The 4th change is refused; the bid is locked." */
export const MAX_CUTS = 3;

/** Where a broker's bid came from. A rate Placement records after a call ranks the same as a
 *  WhatsApp bid but never counts as a cut. */
export const BID_SOURCES = ['whatsapp', 'call'] as const;
export type PlacementBidSource = (typeof BID_SOURCES)[number];

export interface LiveBidState {
  rate: number;
  cutsUsed: number;
  locked: boolean;
}

export type RateChange =
  | { refused: true; reason: 'locked' }
  | { refused: false; cutsUsed: number; locked: boolean; isCut: boolean };

/** What a new rate does to the broker's live bid. A WhatsApp change to the rate after the first
 *  bid is a cut; the third cut locks the bid, and a change after that is refused. A call rate, or
 *  the same rate again (a truck number added), leaves the cuts as they are. The minimum cut is not
 *  enforced (criterion 7). */
export function applyRateChange(
  live: LiveBidState | null,
  newRate: number,
  source: PlacementBidSource,
): RateChange {
  if (!live) return { refused: false, cutsUsed: 0, locked: false, isCut: false };
  const changed = newRate !== live.rate;
  if (source === 'call' || !changed) {
    return { refused: false, cutsUsed: live.cutsUsed, locked: live.locked, isCut: false };
  }
  if (live.locked || live.cutsUsed >= MAX_CUTS) return { refused: true, reason: 'locked' };
  const cutsUsed = live.cutsUsed + 1;
  return { refused: false, cutsUsed, locked: cutsUsed >= MAX_CUTS, isCut: true };
}

export function cutsLeft(cutsUsed: number): number {
  return Math.max(MAX_CUTS - cutsUsed, 0);
}

/** "cuts_left_text reads '3 more times', '2 more times' or '1 more time'." */
export function cutsLeftText(left: number): string {
  return left === 1 ? '1 more time' : `${left} more times`;
}

/** The smallest reduction, measured against his own last rate: Placement's per-load figure, else
 *  ₹500 — the same default as the shipper's transporters (artifact BID-T5; user, 11 Dec). */
export function minStep(loadMinCut: number | null): number {
  if (loadMinCut !== null && loadMinCut > 0) return loadMinCut;
  return DEFAULT_MIN_BID_STEP_RUPEES;
}

// --- Position messages ---------------------------------------------------------------------------

export interface PositionedBid {
  partnerId: string;
  rank: number;
  locked: boolean;
  kept: boolean;
}

/**
 * Who gets BID-T5 (artifact; user, 11 Dec): after every new or reduced bid, every broker with a
 * live bid who is not lowest — even if his position is the same — unless his bid is locked or he
 * said "No, keep my bid". A change with no new rate (a truck added) tells them only when it made
 * someone else the lowest. The lowest is never told he is lowest.
 */
export function positionRecipients(
  before: readonly PositionedBid[],
  after: readonly PositionedBid[],
  rateChanged: boolean,
): string[] {
  const lowestBefore = new Set(before.filter((bid) => bid.rank === 1).map((bid) => bid.partnerId));
  const newLowest = after.some((bid) => bid.rank === 1 && !lowestBefore.has(bid.partnerId));
  if (!rateChanged && !newLowest) return [];
  return after
    .filter((bid) => bid.rank > 1 && !bid.locked && !bid.kept)
    .map((bid) => bid.partnerId);
}

/** "First bid on a load, and every new lowest bid" — the alert to Placement. */
export function isNewLowest(
  before: readonly PositionedBid[],
  after: readonly PositionedBid[],
  bidderId: string,
): boolean {
  const bidder = after.find((bid) => bid.partnerId === bidderId);
  if (!bidder || bidder.rank !== 1) return false;
  return !before.some((bid) => bid.partnerId === bidderId && bid.rank === 1);
}

// --- Log a call ----------------------------------------------------------------------------------

/** "Spoke with": Driver only after the memo (phase 3). */
export const CALL_PARTIES = [
  'broker',
  'shipper',
  'shipper_sales',
  'trucker_sales',
  'driver',
] as const;
export type CallParty = (typeof CALL_PARTIES)[number];

export const BROKER_CALL_OUTCOMES = [
  'picked_up',
  'rate_agreed',
  'no_change',
  'not_interested',
  'no_answer',
  'busy',
  'switched_off',
  'wrong_number',
] as const;

export const SHIPPER_CALL_OUTCOMES = [
  'revised_rate',
  'accepted_our_bid',
  'rejected_our_bid',
  'no_change',
  'no_answer',
] as const;

/** Any other party: whether the call went through. */
export const OTHER_CALL_OUTCOMES = [
  'picked_up',
  'no_answer',
  'busy',
  'switched_off',
  'wrong_number',
] as const;

export type PlacementCallOutcome =
  | (typeof BROKER_CALL_OUTCOMES)[number]
  | (typeof SHIPPER_CALL_OUTCOMES)[number]
  | (typeof OTHER_CALL_OUTCOMES)[number];

/** Every outcome any party can have — what the validator takes before the per-party check. */
export const PLACEMENT_CALL_OUTCOMES = [
  ...new Set<PlacementCallOutcome>([
    ...BROKER_CALL_OUTCOMES,
    ...SHIPPER_CALL_OUTCOMES,
    ...OTHER_CALL_OUTCOMES,
  ]),
] as [PlacementCallOutcome, ...PlacementCallOutcome[]];

export function outcomesFor(party: CallParty): readonly PlacementCallOutcome[] {
  if (party === 'broker') return BROKER_CALL_OUTCOMES;
  if (party === 'shipper') return SHIPPER_CALL_OUTCOMES;
  return OTHER_CALL_OUTCOMES;
}

const NOT_PICKED_UP: readonly PlacementCallOutcome[] = [
  'no_answer',
  'busy',
  'switched_off',
  'wrong_number',
];

/** A broker call that reached rates (picked up and not "not interested") must carry the rate he
 *  gave and his truck number. What was discussed is optional. */
export function callNeedsRateAndTruck(outcome: PlacementCallOutcome): boolean {
  return !NOT_PICKED_UP.includes(outcome) && outcome !== 'not_interested';
}

/** "Call back: 15 min, 30 min, 1 h, No." */
export const CALL_BACK_MINUTES = [15, 30, 60] as const;

// --- Extend bidding ------------------------------------------------------------------------------

/** "New close: +15 min, +30 min, +45 min, +1 h, never past the reporting time." */
export const EXTEND_MINUTES = [15, 30, 45, 60] as const;

export const EXTEND_REASONS = [
  'shipper_asked_more_time',
  'few_bids_on_lane',
  'brokers_confirming_trucks',
  'other',
] as const;
export type ExtendReason = (typeof EXTEND_REASONS)[number];

/** The close after extending by `minutes`, capped at the reporting time (the new one, when the
 *  shipper agreed to a later truck on a call). */
export function extendedClose(currentClose: Date, minutes: number, reportingAt: Date): Date {
  return new Date(Math.min(currentClose.getTime() + minutes * 60_000, reportingAt.getTime()));
}

// --- Timers --------------------------------------------------------------------------------------

export const UNCLAIMED_ALERT_MS = 10 * 60 * 1000;
export const UNREAD_ALERT_MS = 30 * 60 * 1000;
export const CLOSE_SOON_ALERT_MS = 15 * 60 * 1000;
/** "Truck number nudge (PLC-01): at most once every 10 minutes." */
export const TRUCK_NUMBER_NUDGE_MS = 10 * 60 * 1000;

/** How long before Placement may ask the same broker for a truck number again; 0 when it may now. */
export function truckNudgeWaitMs(lastAskedAt: Date | null, now: Date): number {
  if (!lastAskedAt) return 0;
  return Math.max(lastAskedAt.getTime() + TRUCK_NUMBER_NUDGE_MS - now.getTime(), 0);
}

/** The key a fired timer is kept under, so it fires once per close time (an extension, or a new
 *  reporting time, arms it again). */
export function timerKey(
  timer: 'unclaimed' | 'close_soon' | 'closed' | 'no_truck',
  at?: Date | null,
): string {
  return at ? `${timer}:${at.toISOString()}` : timer;
}

// --- No truck yet (LS_N_0138) --------------------------------------------------------------------

/** "No truck yet prompt: bidding close minus 15 minutes, only if no memo is accepted." */
export const NO_TRUCK_PROMPT_MS = 15 * 60 * 1000;

/** Whether the shipper's No truck yet prompt is still waiting for his answer: it went out for the
 *  current close time (a Still need it moves the close, so the prompt is gone), no memo is
 *  accepted and the load is still being worked (Placed elsewhere makes it Lost). */
export function noTruckPromptOpen(facts: {
  timers: Record<string, string>;
  closesAt: Date | null;
  memoAccepted: boolean;
  active: boolean;
}): boolean {
  if (!facts.closesAt || facts.memoAccepted || !facts.active) return false;
  return Boolean(facts.timers[timerKey('no_truck', facts.closesAt)]);
}

/** "Still need it: … Saving reopens bidding (close = new reporting time minus 1 hour)." Why this
 *  new reporting time can't be used, or null when it can: bidding must still be open after it. */
export function stillNeedItError(newReportingAt: Date, now: Date): string | null {
  if (Number.isNaN(newReportingAt.getTime()))
    return 'Pick the date and time the truck should report';
  if (newReportingAt.getTime() - 60 * 60 * 1000 <= now.getTime()) {
    return 'Pick a time at least 1 hour from now, so brokers can still bid';
  }
  return null;
}

// --- Mark lost and Truck cancelled (ADM-PLC-027 / 029) ------------------------------------------

/** "Mark load lost: Reason (required)" — Other needs a note. */
export const LOST_REASONS = [
  { code: 'no_truck_before_close', label: 'No truck found before bidding closed' },
  { code: 'placed_with_own_transporter', label: "Placed with the shipper's own transporter" },
  { code: 'shipper_price_too_low', label: "Shipper's price too low for this lane" },
  { code: 'shipper_cancelled', label: 'Shipper cancelled the load' },
  // The shipper's answer on LS_N_0138, not a reason Placement picks.
  { code: 'placed_elsewhere', label: 'Placed elsewhere (shipper on No truck yet)' },
  { code: 'other', label: 'Other' },
] as const;
export type LostReason = (typeof LOST_REASONS)[number]['code'];

/** "Truck cancelled: Reason (required)" — Other needs a note. */
export const TRUCK_CANCEL_REASONS = [
  { code: 'truck_broke_down', label: 'Truck broke down before loading' },
  { code: 'driver_refused', label: 'Driver refused the trip' },
  { code: 'broker_gave_truck_elsewhere', label: 'Broker gave the truck elsewhere' },
  { code: 'truck_cant_reach', label: "Truck can't reach on time" },
  { code: 'other', label: 'Other' },
] as const;
export type TruckCancelReason = (typeof TRUCK_CANCEL_REASONS)[number]['code'];

/** "Change truck: Reason (required)" — same broker, same rate. Other needs a note. */
export const CHANGE_TRUCK_REASONS = [
  { code: 'broker_sending_different_truck', label: 'Broker is sending a different truck' },
  { code: 'wrong_number_entered', label: 'Wrong number was entered' },
  { code: 'truck_broke_down', label: 'Truck broke down before loading' },
  { code: 'truck_failed_vahan', label: 'Truck failed a Vahan check' },
  { code: 'other', label: 'Other' },
] as const;
export type ChangeTruckReason = (typeof CHANGE_TRUCK_REASONS)[number]['code'];

export function reasonLabel(
  list: readonly { code: string; label: string }[],
  code: string,
): string | null {
  return list.find((reason) => reason.code === code)?.label ?? null;
}
