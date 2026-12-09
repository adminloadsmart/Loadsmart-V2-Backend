/** One live bid's place in the ranking of a load's bids (BID-T5). */
export interface BidPosition {
  bidId: string;
  /** Null on Loadsmart's own bid. */
  transporterId: string | null;
  /** 1 is the lowest bid. Ties on rate go to the bid with a truck number, then to the earlier bid. */
  position: number;
}

/** What a reduction attempt came to (BID-T6's Send new bid). */
export type BidReductionResult =
  | { status: 'reduced'; rate: number; reductionsLeft: number }
  /** He has no live bid on the load. */
  | { status: 'no_bid' }
  /** The first bid plus 3 reductions are used. */
  | { status: 'locked' }
  /** The new rate is above max_allowed (last bid − the minimum step). */
  | { status: 'too_high'; maxAllowed: number };
