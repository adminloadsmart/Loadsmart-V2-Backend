/**
 * Placement console v2 ranking (spec "Bidding rules"): P1, P2, P3 among the brokers on a load.
 * Pure — unit-tested in placement-ranking.test.ts.
 *
 *  - Lowest rate first. A rate Placement records from a call ranks the same as a WhatsApp bid.
 *  - Same rate: the bid with a truck number ranks above the one without.
 *  - Same rate, both with a truck number: they share the rank (and so do two without one).
 *  - Ranks skip after a shared rank (1, 1, 3), so "position 3rd" stays true for the broker below.
 */

export interface RankableBid {
  id: string;
  rate: number;
  /** A truck number is on the bid and it has not failed Vahan. */
  withTruck: boolean;
}

export interface RankedBid<T extends RankableBid> {
  bid: T;
  rank: number;
}

/** The bids best first, each with its rank. */
export function rankBrokerBids<T extends RankableBid>(bids: readonly T[]): RankedBid<T>[] {
  const sorted = [...bids].sort(
    (a, b) => a.rate - b.rate || Number(b.withTruck) - Number(a.withTruck),
  );
  const ranked: RankedBid<T>[] = [];
  sorted.forEach((bid, index) => {
    const previous = ranked[index - 1];
    const tied =
      previous && previous.bid.rate === bid.rate && previous.bid.withTruck === bid.withTruck;
    ranked.push({ bid, rank: tied ? previous.rank : index + 1 });
  });
  return ranked;
}

/** The rank of each bid by id. */
export function ranksById(bids: readonly RankableBid[]): Map<string, number> {
  return new Map(rankBrokerBids(bids).map(({ bid, rank }) => [bid.id, rank]));
}

/** "Brokers hear 'position 2nd, 3rd'." */
export function positionInWords(rank: number): string {
  const tens = rank % 100;
  if (tens >= 11 && tens <= 13) return `${rank}th`;
  switch (rank % 10) {
    case 1:
      return `${rank}st`;
    case 2:
      return `${rank}nd`;
    case 3:
      return `${rank}rd`;
    default:
      return `${rank}th`;
  }
}
