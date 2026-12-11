import { ChargePaidWith } from '../loads/money/charge.types';
import { LoadChargeEntity } from '../loads/money/load-charge.entity';
import { LoadStatus } from '../loads/utils/loads.types';

/**  Tracking raises a charge from Truck assigned on, delivery included
 *  (detention at the drop, unloading agreed at the gate…) — not once the invoice is out. */
export const TRACKING_CHARGE_STAGES: readonly LoadStatus[] = [
  'truck_assigned',
  'in_transit_loading',
  'reached_loading',
  'loaded',
  'in_transit_unloading',
  'reached_unloading',
  'delivered_ok',
  'delivered_with_issues',
];

/** The carrier advance as far as charges care — the Loadsmart ls_partner_payments row, if raised. */
type CarrierAdvance = { status: string } | null | undefined;

/** Can a charge still travel with the carrier advance? Yes while it is not raised yet or waits for
 *  Super Admin (raised, on hold, rejected and raised again); once approved or paid it is fixed. */
export function advanceStillOpen(advance: CarrierAdvance): boolean {
  return (
    !advance ||
    advance.status === 'raised' ||
    advance.status === 'on_hold' ||
    advance.status === 'rejected'
  );
}

/** "Paid with": now always; with the advance only while it is open, with the balance after. */
export function paidWithOptions(advance: CarrierAdvance): ChargePaidWith[] {
  return advanceStillOpen(advance) ? ['now', 'advance'] : ['now', 'balance'];
}

/** The carrier advance is at most this share of the carrier's freight. */
export const MAX_ADVANCE_PERCENT = 90;

export interface TdsFacts {
  /** A no-TDS declaration (194C(6)) is on file. */
  declarationOnFile: boolean;
  panNumber: string | null;
  aadhaarLinkedToPan: boolean;
}

/** 194C on the carrier's payments: a declaration on file → 0%; no PAN, or a PAN not linked to
 *  Aadhaar (inoperative) → 20%; an individual or HUF (the PAN's 4th letter P or H) → 1%; a company,
 *  firm or anyone else → 2%. */
export function tdsPercentFor(facts: TdsFacts): number {
  if (facts.declarationOnFile) return 0;
  const pan = facts.panNumber?.trim().toUpperCase() ?? '';
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(pan) || !facts.aadhaarLinkedToPan) return 20;
  return pan[3] === 'P' || pan[3] === 'H' ? 1 : 2;
}

/** Why the carrier is at that rate — shown beside it, so a 20% is never a surprise. */
export function tdsReasonFor(facts: TdsFacts): string {
  if (facts.declarationOnFile) return 'Declaration on file';
  const pan = facts.panNumber?.trim().toUpperCase() ?? '';
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) return 'No PAN on file';
  if (!facts.aadhaarLinkedToPan) return 'PAN not linked to Aadhaar';
  if (pan[3] === 'P') return 'Individual';
  if (pan[3] === 'H') return 'HUF';
  return pan[3] === 'C' ? 'Company' : pan[3] === 'F' ? 'Firm' : 'Other PAN category';
}

type ApprovalFacts = Pick<
  LoadChargeEntity,
  'status' | 'shipperApprovalVia' | 'decidedBy' | 'decidedAt' | 'adminDecidedBy' | 'adminDecidedAt'
>;

/** The two badges on a Loadsmart charge — the shipper's approval, then Super Admin's check.
 *  Charges from the old order (Super Admin first, before 8 Dec 2026) read the same way. */
export function chargeApprovals(charge: ApprovalFacts) {
  const adminRejected =
    charge.status === 'rejected' &&
    !!charge.adminDecidedAt &&
    (!!charge.shipperApprovalVia || !charge.decidedBy);
  const shipperApproved =
    !!charge.shipperApprovalVia ||
    (charge.status === 'approved' && !!charge.decidedBy) ||
    (charge.status === 'pending_admin' && !!charge.decidedBy);
  const shipper = shipperApproved
    ? 'approved'
    : charge.status === 'queried'
      ? 'queried'
      : charge.status === 'rejected' && !adminRejected
        ? 'rejected'
        : charge.status === 'raised'
          ? 'waiting'
          : 'not_asked';
  const admin = charge.adminDecidedAt
    ? adminRejected
      ? 'rejected'
      : 'approved'
    : charge.status === 'pending_admin'
      ? 'waiting'
      : 'not_yet';
  return {
    shipper: {
      status: shipper,
      via: shipperApproved ? (charge.shipperApprovalVia ?? 'shipper') : null,
      byId: shipper === 'approved' || shipper === 'rejected' ? charge.decidedBy : null,
      at: shipper === 'approved' || shipper === 'rejected' ? charge.decidedAt : null,
    },
    admin: { status: admin, byId: charge.adminDecidedBy, at: charge.adminDecidedAt },
  };
}
