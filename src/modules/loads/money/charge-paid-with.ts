import { LoadEntity } from '../entities/load.entity';
import { LOADING_SIDE_HEADS } from './charge.types';
import { LoadChargeEntity } from './load-charge.entity';

export type PaidWith = 'advance' | 'balance';

type ChargeFacts = Pick<LoadChargeEntity, 'chargeType' | 'status' | 'amount' | 'decidedAt'>;

/** Does the shipper see this charge? A Loadsmart-raised charge reaches the shipper only once
 *  Super Admin (platform admin) approves it: not while it waits for them (`pending_admin`), and
 *  not when they rejected it before the shipper ever saw it. */
export function shownToShipper(
  charge: Pick<LoadChargeEntity, 'status' | 'adminDecidedBy' | 'decidedBy'>,
): boolean {
  if (charge.status === 'pending_admin') return false;
  return !(charge.status === 'rejected' && charge.adminDecidedBy && !charge.decidedBy);
}

/** Loading-side charges go with the advance, the rest with the balance — but only while that
 *  advance is still open. Nothing is promised before the charge is approved (null — it is not on
 *  either yet). The shipper's approval is final, so its time decides: a loading-side charge
 *  approved after the shipper paid the advance can no longer travel with it, so it is billed with
 *  the balance (and every screen says so). */
export function shipperPaidWith(
  charge: ChargeFacts,
  load: Pick<LoadEntity, 'advancePaidAt'>,
): PaidWith | null {
  if (charge.status !== 'approved') return null;
  if (!LOADING_SIDE_HEADS.includes(charge.chargeType)) return 'balance';
  if (!load.advancePaidAt) return 'advance';
  if (!charge.decidedAt) return 'balance';
  return charge.decidedAt <= load.advancePaidAt ? 'advance' : 'balance';
}

/** The approved charges the shipper's advance carries in full (on top of its share of freight). */
export function shipperAdvanceCharges(
  charges: ChargeFacts[],
  load: Pick<LoadEntity, 'advancePaidAt'>,
): number {
  const total = charges
    .filter((charge) => charge.status === 'approved' && shipperPaidWith(charge, load) === 'advance')
    .reduce((sum, charge) => sum + Number(charge.amount), 0);
  return Math.round(total * 100) / 100;
}

/** The carrier side: nothing before the charge is approved; then a charge goes with the carrier
 *  advance once it is attached to it, and a loading-side charge still can while that advance is
 *  not raised yet or waits for Super Admin (the shipper approving the charge re-raises it —
 *  LsTrackingService.attachChargeToWaitingAdvance). */
export function carrierPaidWith(
  charge: ChargeFacts & Pick<LoadChargeEntity, 'partnerPaymentId'>,
  /** The Loadsmart carrier advance (ls_partner_payments), if raised. */
  carrierAdvance: { status: string } | null | undefined,
): PaidWith | null {
  if (charge.status !== 'approved') return null;
  if (charge.partnerPaymentId) return 'advance';
  if (!LOADING_SIDE_HEADS.includes(charge.chargeType)) return 'balance';
  const open =
    !carrierAdvance ||
    carrierAdvance.status === 'raised' ||
    carrierAdvance.status === 'on_hold' ||
    carrierAdvance.status === 'rejected';
  return open ? 'advance' : 'balance';
}
