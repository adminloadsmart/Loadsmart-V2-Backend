import type { PaymentHeads, PaymentMode } from '../money/money-rules';

/** The advance — "amount, UTR, account, NEFT or UPI, proof (optional)". */
export interface RecordAdvanceInput {
  /** Defaults to the advance share of the agreed freight. */
  amount?: number;
  utrReference: string;
  paymentMode: PaymentMode;
  /** The account it was paid from. */
  account: string;
  transactionId?: string;
  /** Payment advice or screenshot — uploaded for purpose loads/payment-proof. */
  proofFileKey?: string;
  /** Who paid it (the person or company). */
  paidBy?: string;
  paymentDate: string;
}

/** The balance (stage 12) — at least one proof: UTR, transaction ID, or advice/screenshot. A
 *  Loadsmart load's payment needs the UTR. */
export interface RecordBalanceInput {
  utrReference?: string;
  transactionId?: string;
  proofFileKey?: string;
  paymentMode?: PaymentMode;
  account?: string;
  /** The amount under each head; defaults to what is due. The deduction comes off their sum. */
  heads?: PaymentHeads;
  /** Why less than what is owed is paid — required then; the gap is recorded as a deduction. */
  shortfallReason?: string;
  /** Who paid it (the person or company). */
  paidBy?: string;
  paymentDate: string;
}

/** U94: correcting a recorded payment from the ledger. Null clears an optional field. */
export interface UpdatePaymentInput {
  paymentDate?: string;
  paymentMode?: PaymentMode | null;
  utrReference?: string | null;
  transactionId?: string | null;
  account?: string | null;
  paidBy?: string | null;
  proofFileKey?: string | null;
  /** The advance on an own-transporter / indent load only. */
  amount?: number;
  /** Why it was changed — kept with the edit. */
  reason?: string;
}

/** Loadsmart's invoice lookup — set by the Loadsmart ops module, which owns the invoices. */
export interface LoadsmartBilling {
  balanceDueOf(tenantId: string, loadId: string): Promise<string | null>;
}
