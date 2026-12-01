import { BidStatus } from '../utils/loads.types';
import { BidLike } from '../utils/load-bid.interface';

/**
 * Pure bidding and load-memo rules from the client's flow — no DB/IO, unit-tested in
 * bid-rules.test.ts.
 */

/** "Bidding closes 1 hour before the truck's reporting time" — replaced the old 4-hours-after-
 *  posting rule on 27 Nov. */
export const BID_CLOSE_BEFORE_REPORTING_MS = 60 * 60 * 1000;
/** "The load memo expires 1 hour after it is sent." */
export const MEMO_TTL_MS = 60 * 60 * 1000;

export const BIDDING_CLOSED_MESSAGE =
  "Bidding on this load has closed — it closes 1 hour before the truck's reporting time";

/** A load's bid window: when it went out, the truck's reporting time, and the minutes Placement
 *  or the shipper added ("Extend bid window"). */
export interface BidWindow {
  sentAt: Date;
  reportingAt: Date;
  extraMinutes?: number;
}

/** Bidding closes 1 hour before reporting. A load posted with less than that to go (the minimum
 *  reporting lead is shorter) stays open until reporting itself. An extension moves the close
 *  later, but never past the reporting time. */
export function bidWindowClosesAt({ sentAt, reportingAt, extraMinutes = 0 }: BidWindow): Date {
  let base = reportingAt.getTime() - BID_CLOSE_BEFORE_REPORTING_MS;
  if (base <= sentAt.getTime()) base = reportingAt.getTime();
  return new Date(Math.min(base + extraMinutes * 60 * 1000, reportingAt.getTime()));
}

/** Why the window can't be extended any further, or null when it can. */
export function extendBlocker(window: BidWindow, now: Date): string | null {
  if (now >= window.reportingAt) return "The truck's reporting time has passed — bidding is over";
  if (bidWindowClosesAt(window).getTime() >= window.reportingAt.getTime())
    return "Bidding already runs until the truck's reporting time — it can't go any later";
  return null;
}

/** The extra minutes that move this window's close to the reporting time (the most an Extend can
 *  give). */
export function extraMinutesToReporting(window: BidWindow): number {
  const closesAt = bidWindowClosesAt({ ...window, extraMinutes: 0 });
  return Math.ceil((window.reportingAt.getTime() - closesAt.getTime()) / 60_000);
}

/** A requisition's pickup date (YYYY-MM-DD, no time) as a reporting time: midnight India time. */
export function reportingAtOfPickupDate(pickupDate: string): Date {
  return new Date(`${pickupDate}T00:00:00+05:30`);
}

/** Why the shipper can't type in a phone rate right now, or null when they can. */
export function manualRateError(window: BidWindow, now: Date): string | null {
  return now >= bidWindowClosesAt(window) ? BIDDING_CLOSED_MESSAGE : null;
}

/** A live bid past its window is expired, whatever the row still says. */
export function effectiveBidStatus(bid: BidLike, now: Date): BidStatus {
  if (bid.status === 'received' && bid.expiresAt && bid.expiresAt <= now) return 'expired';
  return bid.status;
}

/** Why this bid can't be accepted, or null when it can. "Accept needs a verified truck": no
 *  truck number or a failed check keeps Accept off. */
export function acceptBlocker(bid: BidLike, now: Date): string | null {
  const status = effectiveBidStatus(bid, now);
  if (status === 'expired')
    return "This bid has expired — bidding closes 1 hour before the truck's reporting time";
  if (status !== 'received') return `This bid is already ${status}`;
  if (bid.counterStatus === 'pending') {
    // No amount here: a per-tonne load stores the counter per tonne, and the screen shows it.
    return 'Waiting for the answer to your counter — record it first';
  }
  // Every bid carries its truck — Loadsmart's too (Placement sends a partner bid only with one).
  if (!bid.vehicleNumber) {
    return bid.source === 'loadsmart'
      ? "Waiting for Loadsmart's truck number"
      : 'Ask the transporter for the truck number';
  }
  if (bid.truckVerified === false) {
    return 'The truck failed the govt portal checks — ask the transporter for another truck';
  }
  return null;
}

/** Live bids, best first: "Loadsmart's bid comes first" (always, highlighted), then a bid that
 *  can be accepted ranks above one that can't, then the lowest rate, then the earliest. */
export function rankBids<T extends BidLike>(bids: T[], now: Date): T[] {
  return bids
    .filter((bid) => effectiveBidStatus(bid, now) === 'received')
    .sort((a, b) => {
      const loadsmart = Number(a.source === 'loadsmart') - Number(b.source === 'loadsmart');
      if (loadsmart !== 0) return -loadsmart;
      const acceptable = Number(!acceptBlocker(a, now)) - Number(!acceptBlocker(b, now));
      if (acceptable !== 0) return -acceptable;
      const byRate = Number(a.rate) - Number(b.rate);
      if (byRate !== 0) return byRate;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });
}
