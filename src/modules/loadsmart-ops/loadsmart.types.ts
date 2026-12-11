import type { PARTNER_LOAD_STATUSES, WHATSAPP_ONLY_BROKER_RESPONSES } from './loadsmart.constants';
/** Loadsmart ops value sets — const tuples shared by entities, validators and services. */

/** A Loadsmart sourcing per market load: Approval → load board → Placement sends one bid →
 *  the shipper accepts (won) or another bid wins (lost); cancelled when Approval rejects it. */
export const SOURCING_STATUSES = [
  'pending_approval',
  'posted',
  'bid_sent',
  'won',
  'lost',
  'cancelled',
] as const;
export type SourcingStatus = (typeof SOURCING_STATUSES)[number];

/** Loadsmart's partners — fleet owners and brokers. */
export const PARTNER_TYPES = ['fleet_owner', 'broker'] as const;
export type PartnerType = (typeof PARTNER_TYPES)[number];

export const PARTNER_STATUSES = ['active', 'inactive'] as const;
export type PartnerStatus = (typeof PARTNER_STATUSES)[number];

/** What happened when Placement sent a load's requirement to one broker: the WhatsApp offer
 *  went (`sent`), the broker isn't on WhatsApp so nothing went — Placement calls them
 *  (`not_on_whatsapp`), or WhatsApp couldn't take it (`failed`). */
export const REQUIREMENT_SEND_STATUSES = ['sent', 'not_on_whatsapp', 'failed'] as const;
export type RequirementSendStatus = (typeof REQUIREMENT_SEND_STATUSES)[number];

/** A broker answer that only comes in on WhatsApp (see WHATSAPP_ONLY_BROKER_RESPONSES). */
export type WhatsappOnlyBrokerResponse = (typeof WHATSAPP_ONLY_BROKER_RESPONSES)[number];

/** See PARTNER_LOAD_STATUSES. */
export type PartnerLoadStatus = (typeof PARTNER_LOAD_STATUSES)[number];

export const PARTNER_BID_STATUSES = ['received', 'sent', 'won', 'lost', 'withdrawn'] as const;
export type PartnerBidStatus = (typeof PARTNER_BID_STATUSES)[number];
/** What Placement sees on a bid withdrawn because its broker was blacklisted. */
export const WITHDRAWN_BID_NOTE = 'Withdrawn: broker blacklisted';

// Every charge head a Loadsmart load can report — the same set own-transporter and indent loads
// use (CHARGE_HEADS), plus the legacy single `detention` Loadsmart loads still carry.
export { CHARGE_HEADS as CHARGE_TYPES } from '../loads/money/charge.types';
export type { ChargeHead as ChargeType } from '../loads/money/charge.types';

export { CHARGE_STATUSES } from '../loads/money/charge.types';
export type { ChargeStatus } from '../loads/money/charge.types';

export { CHARGE_RAISERS } from '../loads/money/charge.types';
export type { ChargeRaiser } from '../loads/money/charge.types';

export const PARTNER_PAYMENT_TYPES = ['advance', 'balance'] as const;
export type PartnerPaymentType = (typeof PARTNER_PAYMENT_TYPES)[number];

/** Money going out to a carrier: Tracking raises the advance, Super Admin approves (or holds or
 *  rejects) it, Payables records the UTR — paid. */
export const PARTNER_PAYMENT_STATUSES = [
  'raised',
  'approved',
  'on_hold',
  'rejected',
  'paid',
] as const;
export type PartnerPaymentStatus = (typeof PARTNER_PAYMENT_STATUSES)[number];

/** Charge heads that go with the advance (loading side) — shared with the loads module. */
export { LOADING_SIDE_HEADS } from '../loads/money/charge.types';

/** Loadsmart-wide numbering (invoices, credit notes) — one sequence across every shipper. */
export const LOADSMART_SEQUENCE_SCOPE = '00000000-0000-0000-0000-000000000000';

/** The office the original POD is couriered to. */
export const ORIGINAL_POD_OFFICE = 'Mohali';

/** `resolved`: CS has agreed the outcome and the shipper has yet to accept it (LS_N_0089). */
export const CLAIM_STATUSES = ['open', 'resolved', 'settled'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** Who bears the agreed claim: the carrier's balance in full, split, or Loadsmart absorbs it. */
export const CLAIM_RECOVERY_MODES = ['carrier', 'split', 'loadsmart'] as const;
export type ClaimRecoveryMode = (typeof CLAIM_RECOVERY_MODES)[number];

// --- Receivables ---

/** How Loadsmart's invoice reached the shipper. Nothing is sent from here — the team records it. */
export const INVOICE_SEND_CHANNELS = ['app', 'email', 'whatsapp', 'courier'] as const;
export type InvoiceSendChannel = (typeof INVOICE_SEND_CHANNELS)[number];

/** `short_paid`: less came in, with the gap explained; `excess`: more came in than was due. */
export const INVOICE_STATUSES = ['issued', 'partly_paid', 'paid', 'short_paid', 'excess'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
/** The shipper's side is done once the invoice is in one of these. */
export const INVOICE_SETTLED_STATUSES: readonly InvoiceStatus[] = ['paid', 'short_paid', 'excess'];

/** R03 "paid through". */
/** What waits for Super Admin in the approvals inbox. */
export const APPROVAL_TYPES = ['advance', 'balance', 'cancellation', 'charge'] as const;
export type ApprovalType = (typeof APPROVAL_TYPES)[number];

export const RECEIPT_CHANNELS = ['company_account', 'individual', 'pdc'] as const;
export type ReceiptChannel = (typeof RECEIPT_CHANNELS)[number];

/** R03: why less came in than was billed (beyond the TDS the shipper cut). */
export const SHORTFALL_REASONS = [
  'rounded_down',
  'damage_or_shortage_deduction',
  'late_delivery_penalty',
  'tds_not_confirmed',
  'other',
] as const;
export type ShortfallReason = (typeof SHORTFALL_REASONS)[number];

/** Money in the bank that matches no customer or invoice. */
export const UNCLAIMED_STATUSES = ['unclaimed', 'under_review', 'matched', 'refunded'] as const;
export type UnclaimedStatus = (typeof UNCLAIMED_STATUSES)[number];

export const PAYMENT_MODES_IN = ['neft', 'rtgs', 'imps', 'upi', 'cheque', 'cash'] as const;
export type PaymentModeIn = (typeof PAYMENT_MODES_IN)[number];

/** Does the shipper bill on the POD image, or need the physical original first? */
export const POD_TYPES = ['image', 'original'] as const;
export type PodType = (typeof POD_TYPES)[number];

// --- Payables: original POD tracker (Y03) ---

export const ORIGINAL_POD_STATUSES = [
  'yet_to_dispatch',
  'dispatched',
  'received_filed',
  'not_contactable',
  'not_traceable',
] as const;
export type OriginalPodStatus = (typeof ORIGINAL_POD_STATUSES)[number];

/** How the carrier's original POD reaches Loadsmart (handover §8.3): the driver brings it, or a
 *  courier carries it. */
export const POD_METHODS = ['driver', 'courier'] as const;
export type PodMethod = (typeof POD_METHODS)[number];

/** Who lost the original POD on the way. */
export const POD_LOST_BY = ['courier', 'driver'] as const;
export type PodLostBy = (typeof POD_LOST_BY)[number];

/** A carrier balance request: Payables raises it, Super Admin approves or rejects it, Payables
 *  withdraws it before a decision. Paid is `paidAt` — the transfers recorded equal its net. */
export const BALANCE_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export type BalanceRequestStatus = (typeof BALANCE_REQUEST_STATUSES)[number];

/** A deduction off the carrier balance: typed by Payables, or the one Customer Support agreed
 *  with the shipper. */
export const DEDUCTION_SOURCES = ['ap', 'customer_support'] as const;
export type DeductionSource = (typeof DEDUCTION_SOURCES)[number];

/** Payables' saved status for a load, worked out in payables-rules.ts and kept in a column so
 *  the queue filters on it. */
export const AP_STATUSES = [
  'new',
  'delivered_with_issues',
  'delivered_without_issues',
  'original_pod_in_transit',
  'original_pod_received',
  'pod_lost',
  'payment_requested',
  'carrier_partially_paid',
  'carrier_fully_paid',
] as const;
export type ApStatus = (typeof AP_STATUSES)[number];

export const RATING_SUBJECTS = ['shipper', 'partner'] as const;
export type RatingSubject = (typeof RATING_SUBJECTS)[number];

/** A Loadsmart shipper payment's check — now `verified` when recorded; `pending` and `rejected`
 *  remain for payments recorded before that. */
export const PAYMENT_VERIFICATION_STATUSES = ['pending', 'verified', 'rejected'] as const;
export type PaymentVerificationStatus = (typeof PAYMENT_VERIFICATION_STATUSES)[number];

// A shipper without commercial terms of its own (ls_commercial_terms) gets Super Admin →
// Settings' central margin and default carrier advance (settings/settings.types.ts).
/** "If the margin is under 5%, the team negotiates with the shipper before sending." */
export const MIN_MARGIN_PERCENT = 5;
/** TDS on a partner's payments when the partner master has no rate of its own (194C, 1%). */
export const DEFAULT_TDS_PERCENT = 1;

/** How a shipper asked Loadsmart to post a load for them. */
export const ON_BEHALF_CHANNELS = ['whatsapp', 'call', 'email'] as const;
export type OnBehalfChannel = (typeof ON_BEHALF_CHANNELS)[number];

// --- Tracking: call log ---

/** Who Tracking called about a load. */
export const CALL_CONTACTS = [
  'driver',
  'broker',
  'other',
  // Placement's Log a call (placement-bidding.ts CALL_PARTIES).
  'shipper',
  'shipper_sales',
  'trucker_sales',
] as const;
export type CallContact = (typeof CALL_CONTACTS)[number];

export const CALL_OUTCOMES = [
  'connected',
  'no_answer',
  'busy',
  'switched_off',
  'wrong_number',
  // Placement's broker calls.
  'not_interested',
  'call_back_later',
  // Placement console v2 Log a call (placement-bidding.ts).
  'picked_up',
  'rate_agreed',
  'no_change',
  'revised_rate',
  'accepted_our_bid',
  'rejected_our_bid',
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/** Which stop an ETA given on a call is for. */
export const ETA_TARGETS = ['loading', 'unloading'] as const;
export type EtaTarget = (typeof ETA_TARGETS)[number];

/** Where a call's location came from: typed by Tracking, or read from SIM/GPS tracking. */
export const LOCATION_SOURCES = ['call', 'tracking'] as const;
export type LocationSource = (typeof LOCATION_SOURCES)[number];
