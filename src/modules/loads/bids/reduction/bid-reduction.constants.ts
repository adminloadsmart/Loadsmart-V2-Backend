/** BID-T4 to BID-T7 (load-flow spec §13): the first bid plus at most this many reductions, then
 *  the bid is locked. */
export const MAX_BID_REDUCTIONS = 3;

/** The smallest cut a bidder may make, in rupees, when the shipper hasn't set one for the load
 *  (the spec's default; measured against the bidder's own last bid). */
export const DEFAULT_MIN_BID_STEP_RUPEES = 500;

/** BID-T4's "Reductions left" line when none are left (the spec: the line reads "Your bid is now
 *  locked."). */
export const BID_LOCKED_TEXT = 'Your bid is now locked.';
