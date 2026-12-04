/**
 * Placement console v2 — Loadsmart's bid to the shipper (spec steps 6–7, ADM-PLC-012 / 023 / 028):
 * the not-lowest reason, the floor approval, the shipper call outcomes and the call-rate dispute.
 * Pure — unit-tested in placement-offer.test.ts.
 */
import {
  isBelowFloor,
  lowestPriceAllowed,
  marginPercent,
  MarginSettings,
} from './placement-pricing';

/** "Send Loadsmart's bid, not the lowest" (ADM-PLC-023) — Other needs the reason typed. */
export const NOT_LOWEST_REASONS = [
  'truck_too_far',
  'broker_denied_on_call',
  'poor_past_service',
  'broker_not_reachable',
  'other',
] as const;
export type NotLowestReason = (typeof NOT_LOWEST_REASONS)[number];

/** What a broker's rank needs before his rate goes to the shipper: nothing for P1, a reason from
 *  the list for anyone else ("so the choice can be reviewed later"). */
export function notLowestReasonError(
  rank: number,
  reason: NotLowestReason | undefined,
  reasonText: string | undefined,
): string | null {
  if (rank <= 1) return null;
  if (!reason) return "This broker isn't the lowest (P1) — pick a reason";
  if (reason === 'other' && !reasonText?.trim()) return 'Type the reason';
  return null;
}

/** The price Super Admin is asked to approve: a bid Placement wants to send, the shipper's
 *  Negotiate price Placement wants to accept, or a rate agreed with the shipper on a call. */
export const FLOOR_APPROVAL_KINDS = ['send_bid', 'shipper_price', 'call_rate'] as const;
export type FloorApprovalKind = (typeof FLOOR_APPROVAL_KINDS)[number];

export const FLOOR_APPROVAL_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type FloorApprovalStatus = (typeof FLOOR_APPROVAL_STATUSES)[number];

export interface FloorApprovalRef {
  kind: FloorApprovalKind;
  partnerBidId: string | null;
  price: number;
  status: FloorApprovalStatus;
  usedAt: Date | null;
}

export type FloorCheck =
  | { ok: true; approvalId?: undefined }
  | { ok: true; approvalId: string }
  | {
      ok: false;
      reason: 'below_floor';
      marginPercent: number | null;
      lowestAllowed: number;
      pending: boolean;
    };

/** "The floor is a hard stop. Any price that would leave a margin below the floor can't be
 *  accepted, recorded or sent until Super Admin approves it." An approval counts once, for the
 *  same kind, broker bid and price. */
export function floorCheck(
  price: number,
  brokerRate: number,
  settings: MarginSettings,
  wanted: { kind: FloorApprovalKind; partnerBidId: string | null },
  approvals: readonly (FloorApprovalRef & { id: string })[],
): FloorCheck {
  if (!isBelowFloor(price, brokerRate, settings)) return { ok: true };
  const same = approvals.filter(
    (approval) =>
      approval.kind === wanted.kind &&
      approval.partnerBidId === wanted.partnerBidId &&
      approval.price === price &&
      !approval.usedAt,
  );
  const approved = same.find((approval) => approval.status === 'approved');
  if (approved) return { ok: true, approvalId: approved.id };
  return {
    ok: false,
    reason: 'below_floor',
    marginPercent: marginPercent(price, brokerRate),
    lowestAllowed: lowestPriceAllowed(brokerRate, settings),
    pending: same.some((approval) => approval.status === 'pending'),
  };
}

/** "Not confirmed by me … works until he accepts the memo." What a tap does now. */
export function disputeOutcome(facts: {
  callRateAt: Date | null;
  disputedAt: Date | null;
  memoAccepted: boolean;
}): 'disputed' | 'already_disputed' | 'confirmed_by_memo' | 'no_call_rate' {
  if (!facts.callRateAt) return 'no_call_rate';
  if (facts.memoAccepted) return 'confirmed_by_memo';
  if (facts.disputedAt) return 'already_disputed';
  return 'disputed';
}
