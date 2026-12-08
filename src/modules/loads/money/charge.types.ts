/**
 * Charge heads on a load — the spec's list for own-transporter and indent loads ("loading, loading
 * detention, tarpaulin, overloading, parking, godown, unloading, unloading detention, other with
 * remark"), plus toll/gate (added after the Figma review). `detention` is the older single head Loadsmart loads still use; Loadsmart's own subset
 * is loadsmart-ops CHARGE_TYPES.
 */
export const CHARGE_HEADS = [
  'loading',
  'loading_detention',
  'tarpaulin',
  'overloading',
  'parking',
  'godown',
  'unloading',
  'unloading_detention',
  // Tolls and gate fees on the way — paid with the balance.
  'toll',
  'other',
  'detention',
] as const;
export type ChargeHead = (typeof CHARGE_HEADS)[number];

/** Charge heads that go with the advance (loading side); the rest go with the balance. */
export const LOADING_SIDE_HEADS: readonly string[] = [
  'loading',
  'loading_detention',
  'tarpaulin',
  'overloading',
];

/** What the shipper adds on an own-transporter or indent load — `detention` is Loadsmart's. */
export const TRANSPORTER_CHARGE_HEADS = CHARGE_HEADS.filter(
  (head): head is Exclude<ChargeHead, 'detention'> => head !== 'detention',
);
export type TransporterChargeHead = (typeof TRANSPORTER_CHARGE_HEADS)[number];

/** `raised`: waiting for the shipper. `queried`: the shipper asked about it (with a reason);
 *  Loadsmart's reply puts it back to `raised`. `pending_admin`: the shipper approved it (or Tracking
 *  did on their behalf, or their terms pre-approve the head) and Super Admin checks it. `approved`
 *  is final — only it counts toward the invoice and the carrier's pay. The shipper always approves
 *  first: without it the broker isn't paid and the shipper isn't billed. */
export const CHARGE_STATUSES = [
  'raised',
  'queried',
  'pending_admin',
  'approved',
  'rejected',
] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];

/** Who raised the charge — Loadsmart's team, or the shipper (approved as it is entered). */
export const CHARGE_RAISERS = ['loadsmart', 'shipper'] as const;
export type ChargeRaiser = (typeof CHARGE_RAISERS)[number];

/** What kind of answer Tracking gives to the shipper's question on a charge. */
export const CHARGE_REPLY_TAGS = [
  'clarification',
  'proof_shared',
  'amount_revised',
  'other',
] as const;
export type ChargeReplyTag = (typeof CHARGE_REPLY_TAGS)[number];

/** How the carrier is paid for a Loadsmart charge: on its own now, with the carrier advance (only
 *  while that is unpaid) or with the balance (only once the advance is paid). */
export const CHARGE_PAID_WITH = ['now', 'advance', 'balance'] as const;
export type ChargePaidWith = (typeof CHARGE_PAID_WITH)[number];

/** How the shipper's approval came: the shipper, Tracking on their behalf (after a call), or the
 *  shipper's pre-approved heads (within the cap). */
export const SHIPPER_APPROVAL_VIA = ['shipper', 'on_behalf', 'preapproved'] as const;
export type ShipperApprovalVia = (typeof SHIPPER_APPROVAL_VIA)[number];

/** How Tracking paid the carrier. */
export const PAYMENT_MODES = ['neft', 'upi', 'rtgs'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];
