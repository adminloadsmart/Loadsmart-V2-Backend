/**
 * Receivables tickets (handover §9, §10.5): the stage, the due and follow-up dates, what counts
 * as settled, how a combined payment is split, and the checks on what AR types. Pure — the
 * services feed it the facts, so the queue, the page and the drawers always agree.
 */

const round2 = (value: number) => Math.round(value * 100) / 100;

export const AR_TICKET_KINDS = ['advance', 'balance'] as const;
export type ArTicketKind = (typeof AR_TICKET_KINDS)[number];

/** How a ticket ended: paid in full, an advance paid with the balance, closed with excess or
 *  short, or written off. */
export const AR_CLOSED_HOW = [
  'paid',
  'paid_with_balance',
  'excess',
  'short',
  'written_off',
] as const;
export type ArClosedHow = (typeof AR_CLOSED_HOW)[number];

export const AR_STAGES = [
  'advance_due',
  'advance_paid',
  'pod_image_in',
  'invoice_generated',
  'awaiting_original_pod',
  'pod_in_transit',
  'pod_received_by_payer',
  'invoice_paid_closed',
  'short_excess',
] as const;
export type ArStage = (typeof AR_STAGES)[number];

export const AR_PAYMENT_MODES = ['neft', 'rtgs', 'imps', 'upi', 'cheque', 'other'] as const;
export type ArPaymentMode = (typeof AR_PAYMENT_MODES)[number];

export const AR_PAYERS = ['shipper', 'consignee'] as const;
export type ArPayer = (typeof AR_PAYERS)[number];

export const AR_CHEQUE_STATUSES = ['clearing', 'cleared', 'bounced'] as const;
export type ArChequeStatus = (typeof AR_CHEQUE_STATUSES)[number];

export const AR_CONTACT_MODES = ['call', 'email'] as const;
export type ArContactMode = (typeof AR_CONTACT_MODES)[number];

export const AR_INVOICE_STATUSES = ['draft', 'sent', 'cancelled'] as const;
export type ArInvoiceStatus = (typeof AR_INVOICE_STATUSES)[number];

export const AR_CANCEL_REASONS = [
  'wrong_gstin',
  'shipper_disputes_charge',
  'wrong_amount',
  'wrong_bill_to',
  'other',
] as const;
export type ArCancelReason = (typeof AR_CANCEL_REASONS)[number];

/** Bill-to / ship-to as the invoice shows it. */
export interface BillingParty {
  name: string;
  gstin: string | null;
  address: string | null;
}

/** Flags shown on queue rows where they apply (handover §9.3). */
export const AR_FLAGS = [
  'overdue',
  'follow_up_due',
  'not_requested',
  'collecting_with_balance',
  'reminder_today',
  'reminder_missed',
  'includes_advance',
  'consignee_pays',
  'consignee_contact_missing',
  'cheque_clearing',
  'cheque_bounced',
  'pod_late_from_broker',
  'courier_past_expected',
  'unclaimed_2_days',
] as const;
export type ArFlag = (typeof AR_FLAGS)[number];

/** The Needs attention group. */
export const AR_ATTENTION_VIEWS = [
  'overdue_invoices',
  'advances_overdue',
  'follow_ups_due_today',
  'reminders_due',
  'delivered_not_invoiced',
] as const;
export type ArAttentionView = (typeof AR_ATTENTION_VIEWS)[number];

export const INVOICE_NUMBER_PATTERN = /^[A-Za-z0-9/-]{4,20}$/;
export const INVOICE_NUMBER_MESSAGE = 'Invoice number: 4 to 20 letters, digits, / or -';
export const UTR_PATTERN = /^[A-Za-z0-9]{6,}$/;
export const UTR_MESSAGE = 'UTR should be at least 6 letters or digits';
export const CHEQUE_NUMBER_PATTERN = /^\d{6}$/;
export const AWB_PATTERN = /^[A-Za-z0-9]{5,20}$/;

/** Days late for a POD still with the broker, counted from delivery. */
export const POD_LATE_FROM_BROKER_DAYS = 20;

// --- Dates (IST `YYYY-MM-DD` strings, which compare as text) -----------------------------------

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const moved = new Date(Date.UTC(year!, month! - 1, day! + days));
  return moved.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** A back-dated business date: not in the future, not before the event it depends on. */
export function backDatedProblem(
  date: string,
  today: string,
  notBefore: string | null,
  notBeforeLabel: string,
): string | null {
  if (date > today) return 'The date cannot be in the future';
  if (notBefore && date < notBefore) return `The date cannot be before ${notBeforeLabel}`;
  return null;
}

/** "Due date: invoice receipt date + credit days; original POD shippers: the day the shipper
 *  receives the original POD + credit days." Null until that base date exists. */
export function dueDate(input: {
  needsOriginalPod: boolean;
  invoiceReceiptDate: string | null;
  podReceivedByShipperOn: string | null;
  creditDays: number;
}): string | null {
  const base = input.needsOriginalPod ? input.podReceivedByShipperOn : input.invoiceReceiptDate;
  return base ? addDays(base, input.creditDays) : null;
}

/** "Follow up date: 6 days before the due date; with credit days of 6 or fewer, the day after the
 *  base date." */
export function followUpDate(due: string | null, creditDays: number): string | null {
  if (!due) return null;
  return creditDays <= 6 ? addDays(due, -creditDays + 1) : addDays(due, -6);
}

/** Days overdue — only an open ticket past its due date. */
export function overdueDays(due: string | null, today: string, open: boolean): number {
  if (!open || !due || due >= today) return 0;
  return daysBetween(due, today);
}

// --- Money ------------------------------------------------------------------------------------

export interface CountablePayment {
  amount: number;
  tdsHeld: number;
  deductions: number;
  mode: ArPaymentMode;
  chequeStatus: ArChequeStatus | null;
}

/** "Cheques count only once cleared." */
export function counts(payment: Pick<CountablePayment, 'mode' | 'chequeStatus'>): boolean {
  return payment.mode !== 'cheque' || payment.chequeStatus === 'cleared';
}

/** "Settled on a ticket = sum of counted payments + TDS held + deductions." */
export function settled(payments: CountablePayment[]): number {
  return round2(
    payments
      .filter(counts)
      .reduce((sum, payment) => sum + payment.amount + payment.tdsHeld + payment.deductions, 0),
  );
}

/** What AR sees while recording: outstanding − settled, and which way it falls. */
export function outcomeOf(outstanding: number): 'exact' | 'short' | 'excess' {
  if (outstanding > 0.005) return 'short';
  if (outstanding < -0.005) return 'excess';
  return 'exact';
}

/** "Balance to invoice = amount chargeable − advance received" (an unpaid advance is therefore
 *  included automatically). */
export function balanceToInvoice(
  freight: number,
  approvedCharges: number,
  advanceReceived: number,
) {
  return round2(freight + approvedCharges - advanceReceived);
}

/** Splits TDS and deductions across the invoices of one combined payment in proportion to what
 *  each settles; the last invoice takes the rounding remainder. */
export function splitCombined(
  settles: number[],
  tdsHeld: number,
  deduction: number,
): { tds: number; deduction: number; cash: number }[] {
  const total = round2(settles.reduce((sum, amount) => sum + amount, 0));
  const out: { tds: number; deduction: number; cash: number }[] = [];
  let tdsLeft = round2(tdsHeld);
  let deductionLeft = round2(deduction);
  settles.forEach((amount, index) => {
    const last = index === settles.length - 1;
    const tds = last ? tdsLeft : round2((tdsHeld * amount) / total);
    const cut = last ? deductionLeft : round2((deduction * amount) / total);
    tdsLeft = round2(tdsLeft - tds);
    deductionLeft = round2(deductionLeft - cut);
    out.push({ tds, deduction: cut, cash: round2(amount - tds - cut) });
  });
  return out;
}

// --- Stage ------------------------------------------------------------------------------------

export interface ArStageInput {
  kind: ArTicketKind;
  closedHow: ArClosedHow | null;
  /** The balance ticket's live invoice is sent. */
  invoiceSent: boolean;
  /** Anything counted has been paid against the ticket. */
  anyPaid: boolean;
  /** The shipper is billed on the physical original POD. */
  needsOriginalPod: boolean;
  /** The original POD has been sent to the shipper (and when it reached them). */
  podDispatched: boolean;
  podReceivedByShipper: boolean;
}

/** The one stage a ticket shows, worked out from its facts (§9.3). */
export function arStage(input: ArStageInput): ArStage {
  if (input.kind === 'advance') return input.closedHow ? 'advance_paid' : 'advance_due';
  if (input.closedHow) {
    return input.closedHow === 'paid' ? 'invoice_paid_closed' : 'short_excess';
  }
  if (!input.invoiceSent) return 'pod_image_in';
  if (input.anyPaid) return 'short_excess';
  if (input.needsOriginalPod) {
    if (input.podReceivedByShipper) return 'pod_received_by_payer';
    if (input.podDispatched) return 'pod_in_transit';
    return 'awaiting_original_pod';
  }
  return 'invoice_generated';
}
