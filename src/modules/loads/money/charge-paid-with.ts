import { LoadEntity } from '../entities/load.entity';
import { ChargePaidWith, LOADING_SIDE_HEADS } from './charge.types';
import { LoadChargeEntity } from './load-charge.entity';

export type PaidWith = 'advance' | 'balance';

type ChargeFacts = Pick<LoadChargeEntity, 'chargeType' | 'status' | 'amount' | 'decidedAt'>;

/** Does the shipper see this charge? Every one Loadsmart raises goes to the shipper first — except
 *  one Super Admin rejected under the old order (before 8 Dec 2026), before the shipper ever saw it
 *  (rejected by Super Admin with no shipper approval of any kind). */
export function shownToShipper(
  charge: Pick<LoadChargeEntity, 'status' | 'adminDecidedBy' | 'decidedBy' | 'shipperApprovalVia'>,
): boolean {
  return !(
    charge.status === 'rejected' &&
    charge.adminDecidedBy &&
    !charge.decidedBy &&
    !charge.shipperApprovalVia
  );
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

/** The carrier side: nothing before the charge is approved (shipper, then Super Admin). Then what
 *  Tracking chose when raising it: paid now on its own, with the advance (once it is attached to
 *  it, or while that advance is still open — LsTrackingService.attachChargeToWaitingAdvance), or with
 *  the balance. Charges raised before the choice existed follow the head: loading-side ones with an
 *  open advance, the rest with the balance. */
export function carrierPaidWith(
  charge: ChargeFacts & Pick<LoadChargeEntity, 'partnerPaymentId' | 'paidWith'>,
  /** The Loadsmart carrier advance (ls_partner_payments), if raised. */
  carrierAdvance: { status: string } | null | undefined,
): ChargePaidWith | null {
  if (charge.status !== 'approved') return null;
  if (charge.paidWith === 'now') return 'now';
  if (charge.partnerPaymentId) return 'advance';
  if (charge.paidWith === 'balance') return 'balance';
  if (charge.paidWith !== 'advance' && !LOADING_SIDE_HEADS.includes(charge.chargeType)) {
    return 'balance';
  }
  const open =
    !carrierAdvance ||
    carrierAdvance.status === 'raised' ||
    carrierAdvance.status === 'on_hold' ||
    carrierAdvance.status === 'rejected';
  return open ? 'advance' : 'balance';
}
