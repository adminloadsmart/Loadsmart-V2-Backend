import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import {
  PARTNER_PAYMENT_STATUSES,
  PARTNER_PAYMENT_TYPES,
  PartnerPaymentStatus,
  PartnerPaymentType,
} from '../loadsmart.types';
import { PaymentMode } from '../../loads/money/charge.types';

/** Money Loadsmart pays its partner on a load — the trucker advance once Loaded, the balance once
 *  the original POD is in. Kept apart from loads.load_payments, which is the shipper's side. */
@Entity({ schema: 'loads', name: 'ls_partner_payments' })
@Index('ls_partner_payments_sourcing_type_idx', ['sourcingId', 'paymentType'], { unique: true })
export class LsPartnerPaymentEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'sourcing_id', type: 'uuid' })
  sourcingId!: string;

  @Column({ name: 'load_id', type: 'uuid' })
  loadId!: string;

  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId!: string;

  @Column({ name: 'payment_type', type: 'enum', enum: [...PARTNER_PAYMENT_TYPES] })
  paymentType!: PartnerPaymentType;

  /** `ADV-…`, quoted by Super Admin, Tracking and accounts. */
  @Column({ name: 'payment_number', type: 'varchar', length: 20, nullable: true })
  paymentNumber!: string | null;

  /** Tracking's remarks to Super Admin when raising it. */
  @Column({ name: 'request_note', type: 'text', nullable: true })
  requestNote!: string | null;

  @Column({ name: 'gross_amount', type: 'numeric', precision: 12, scale: 2 })
  grossAmount!: string;

  @Column({ name: 'tds_amount', type: 'numeric', precision: 12, scale: 2 })
  tdsAmount!: string;

  /** Claims recovered from the partner (balance only). */
  @Column({ name: 'deduction_amount', type: 'numeric', precision: 12, scale: 2, default: 0 })
  deductionAmount!: string;

  @Column({ name: 'net_amount', type: 'numeric', precision: 12, scale: 2 })
  netAmount!: string;

  /** Set when Payables pays it. */
  @Column({ name: 'utr_reference', type: 'varchar', length: 100, nullable: true })
  utrReference!: string | null;

  /** The payment advice or screenshot Payables uploads (purpose loads/payment-proof) — Tracking
   *  passes it to the broker. A UTR, a proof, or both are recorded when it is paid. */
  @Column({ name: 'proof_file_key', type: 'varchar', length: 500, nullable: true })
  proofFileKey!: string | null;

  /** When Tracking tapped Forward to broker (LS_N_0112 — the advance goes to the broker once). */
  @Column({ name: 'forwarded_to_broker_at', type: 'timestamptz', nullable: true })
  forwardedToBrokerAt!: Date | null;

  /** What was actually paid (Tracking records it; defaults to the net amount) and how. */
  @Column({ name: 'paid_amount', type: 'numeric', precision: 12, scale: 2, nullable: true })
  paidAmount!: string | null;

  @Column({ name: 'payment_mode', type: 'varchar', length: 10, nullable: true })
  paymentMode!: PaymentMode | null;

  @Column({ name: 'paid_by', type: 'uuid', nullable: true })
  paidBy!: string | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  @Column({ type: 'enum', enum: [...PARTNER_PAYMENT_STATUSES], default: 'paid' })
  status!: PartnerPaymentStatus;

  /** "The amount worked out line by line": freight share, charges, TDS. */
  @Column({ type: 'jsonb', nullable: true })
  lines!: { label: string; amount: number }[] | null;

  @Column({ name: 'raised_by', type: 'uuid', nullable: true })
  raisedBy!: string | null;

  @Column({ name: 'raised_at', type: 'timestamptz', nullable: true })
  raisedAt!: Date | null;

  /** Super Admin's decision (approve, hold or reject) with the reason. */
  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
