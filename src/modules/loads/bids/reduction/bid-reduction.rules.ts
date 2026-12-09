import type { BidRateStep } from '../../utils/loads.types';
import type { BidLike } from '../../utils/load-bid.interface';
import { effectiveBidStatus } from '../bid-rules';
import { MAX_BID_REDUCTIONS } from './bid-reduction.constants';
import type { BidPosition } from './bid-reduction.interface';

/** Pure rules for BID-T4 to BID-T7: no DB, no IO. */

/** Reductions already used: every revision after the first bid. */
export function reductionsUsed(rateHistory: readonly BidRateStep[] | null | undefined): number {
  return (rateHistory ?? []).filter((step) => step.kind === 'revised').length;
}

/** Reductions left of the 3 allowed (BID-T4's "Reductions left"). */
export function reductionsLeft(rateHistory: readonly BidRateStep[] | null | undefined): number {
  return Math.max(0, MAX_BID_REDUCTIONS - reductionsUsed(rateHistory));
}

/** The highest rate a reduction may carry: his last bid less the minimum step (BID-T6). */
export function maxAllowedRate(lastRate: number | string, minStep: number): number {
  return Number(lastRate) - minStep;
}

/** 1 → "1st", 2 → "2nd", 3 → "3rd", 11 → "11th" (positions are always plain words, never P1/P2). */
export function ordinalOf(position: number): string {
  const lastTwo = position % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${position}th`;
  const suffix = { 1: 'st', 2: 'nd', 3: 'rd' }[position % 10] ?? 'th';
  return `${position}${suffix}`;
}

/** Every live bid, lowest first, Loadsmart's included. At the same rate a bid with a truck number
 *  ranks above one without; after that the earlier bid wins (user, 9 Dec: not shared). */
export function positionsOf<T extends BidLike & { transporterId: string | null }>(
  bids: readonly T[],
  now: Date,
): BidPosition[] {
  return bids
    .filter((bid) => effectiveBidStatus(bid, now) === 'received')
    .sort((a, b) => {
      const byRate = Number(a.rate) - Number(b.rate);
      if (byRate !== 0) return byRate;
      const withTruck = Number(Boolean(b.vehicleNumber)) - Number(Boolean(a.vehicleNumber));
      if (withTruck !== 0) return withTruck;
      return a.createdAt.getTime() - b.createdAt.getTime();
    })
    .map((bid, index) => ({
      bidId: bid.id,
      transporterId: bid.transporterId,
      position: index + 1,
    }));
}
