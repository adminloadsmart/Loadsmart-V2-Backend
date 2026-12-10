import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { ArChequeStatus, ArPayer, ArPaymentMode } from '../ar-rules';

export interface ArDeduction {
  amount: number;
  reason: string;
}

export interface ArPaymentEdit {
  at: string;
  by: string;
  reason: string;
  changes: Record<string, { from: unknown; to: unknown }>;
}

/** Money the payer sent against a ticket (handover §9.7). `paidOn` is the business date (back
 *  dating allowed), `recordedAt` the server time. A cheque counts only once cleared. */
@Entity({ schema: 'loads', name: 'ls_ar_payments' })
@Index('idx_ls_ar_payments_ticket', ['ticketId'])
@Index('idx_ls_ar_payments_utr', ['utrReference'])
export class LsArPaymentEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'ticket_id', type: 'uuid' })
  ticketId!: string;

  @Column({ name: 'load_id', type: 'uuid' })
  loadId!: string;

  @Column({ type: 'numeric', precision: 14, scale: 2 })
  amount!: string;

  @Column({ name: 'paid_on', type: 'date' })
  paidOn!: string;

  @Column({ type: 'varchar', length: 10 })
  mode!: ArPaymentMode;

  /** Describes mode "other". */
  @Column({ name: 'mode_note', type: 'varchar', length: 200, nullable: true })
  modeNote!: string | null;

  @Column({ name: 'paid_from', type: 'varchar', length: 200, nullable: true })
  paidFrom!: string | null;

  @Column({ type: 'varchar', length: 10, default: 'shipper' })
  payer!: ArPayer;

  @Column({ name: 'utr_reference', type: 'varchar', length: 100, nullable: true })
  utrReference!: string | null;

  @Column({ name: 'proof_file_key', type: 'varchar', length: 500, nullable: true })
  proofFileKey!: string | null;

  /** TDS the payer held back — settles part of the invoice. */
  @Column({ name: 'tds_held', type: 'numeric', precision: 14, scale: 2, default: 0 })
  tdsHeld!: string;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  deductions!: ArDeduction[];

  @Column({ type: 'text', nullable: true })
  remark!: string | null;

  @Column({ name: 'cheque_number', type: 'varchar', length: 6, nullable: true })
  chequeNumber!: string | null;

  @Column({ name: 'cheque_bank', type: 'varchar', length: 150, nullable: true })
  chequeBank!: string | null;

  @Column({ name: 'cheque_branch', type: 'varchar', length: 150, nullable: true })
  chequeBranch!: string | null;

  @Column({ name: 'cheque_date', type: 'date', nullable: true })
  chequeDate!: string | null;

  @Column({ name: 'cheque_status', type: 'varchar', length: 10, nullable: true })
  chequeStatus!: ArChequeStatus | null;

  @Column({ name: 'cheque_cleared_on', type: 'date', nullable: true })
  chequeClearedOn!: string | null;

  @Column({ name: 'cheque_bounced_on', type: 'date', nullable: true })
  chequeBouncedOn!: string | null;

  @Column({ name: 'cheque_bounce_reason', type: 'text', nullable: true })
  chequeBounceReason!: string | null;

  /** Set when one payment settles several invoices of a combined invoice. */
  @Column({ name: 'combined_payment_id', type: 'uuid', nullable: true })
  combinedPaymentId!: string | null;

  /** The advance collected with the balance: the UTR carried over from the balance payment. */
  @Column({ name: 'paid_with_balance', type: 'boolean', default: false })
  paidWithBalance!: boolean;

  @Column({ name: 'edit_history', type: 'jsonb', default: () => "'[]'" })
  editHistory!: ArPaymentEdit[];

  @Column({ name: 'recorded_by', type: 'uuid', nullable: true })
  recordedBy!: string | null;

  @Column({ name: 'recorded_at', type: 'timestamptz', default: () => 'now()' })
  recordedAt!: Date;
}
