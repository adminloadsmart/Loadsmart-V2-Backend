import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { PAYMENT_MODES, PaymentHeads, PaymentMode } from '../money/money-rules';
import { LoadEntity } from './load.entity';
import { TransporterEntity } from '../../masters/transporter/entities/transporter.entity';
import { LOAD_PAYMENT_TYPES, LoadPaymentType } from '../utils/loads.types';

/**
 * A recorded advance/balance payment against a market load — basic UTR/proof
 * capture only; GST invoicing, credit notes, aging reports and settlement runs are the separate,
 * MVP-gated Billing module, not this table. One row per (loadId, paymentType) — a load
 * has at most one advance and one balance payment.
 */
@Entity({ schema: 'loads', name: 'load_payments' })
@Index('load_payments_tenant_load_idx', ['tenantId', 'loadId'])
@Index('load_payments_tenant_transporter_idx', ['tenantId', 'transporterId'])
@Index('load_payments_load_type_unique', ['loadId', 'paymentType'], { unique: true })
export class LoadPaymentEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'load_id', type: 'uuid' })
  loadId!: string;

  @ManyToOne(() => LoadEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'load_id' })
  load!: LoadEntity;

  /** Denormalized snapshot of the load's transporter at payment time — keeps a future
   *  transporter-payables view queryable by transporterId without a join through loads. */
  @Column({ name: 'transporter_id', type: 'uuid', nullable: true })
  transporterId!: string | null;

  @ManyToOne(() => TransporterEntity, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'transporter_id' })
  transporter!: TransporterEntity | null;

  @Column({ name: 'payment_type', type: 'enum', enum: [...LOAD_PAYMENT_TYPES] })
  paymentType!: LoadPaymentType;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  amount!: string;

  /** The proof of payment is a UTR, a transaction ID, or an uploaded advice/screenshot — at
   *  least one on a balance (money-rules.ts paymentProofError). */
  @Column({ name: 'utr_reference', type: 'varchar', length: 100, nullable: true })
  utrReference!: string | null;

  @Column({ name: 'transaction_id', type: 'varchar', length: 100, nullable: true })
  transactionId!: string | null;

  @Column({ name: 'proof_file_key', type: 'text', nullable: true })
  proofFileKey!: string | null;

  @Column({ name: 'payment_mode', type: 'enum', enum: [...PAYMENT_MODES], nullable: true })
  paymentMode!: PaymentMode | null;

  /** The account it was paid from (as the shipper names it). */
  @Column({ type: 'varchar', length: 100, nullable: true })
  account!: string | null;

  /** Who paid it — the person or company, as the shipper names them (a cash payment above all). */
  @Column({ name: 'paid_by', type: 'varchar', length: 150, nullable: true })
  paidBy!: string | null;

  /** Balance: the amount under each head (freight, charges), before the deduction. */
  @Column({ type: 'jsonb', nullable: true })
  heads!: PaymentHeads | null;

  /** Balance: what came off for an issue on the POD. */
  @Column({ name: 'deduction_amount', type: 'numeric', precision: 12, scale: 2, nullable: true })
  deductionAmount!: string | null;

  @Column({ name: 'payment_date', type: 'date' })
  paymentDate!: string;

  /** Balance only — E-POD date + transporter.creditDays. */
  @Column({ name: 'due_date', type: 'date', nullable: true })
  dueDate!: string | null;

  /** Loadsmart loads only — Receivables matches the shipper's balance payment against the bank
   *  statement. Null on every other payment, which counts the moment it is recorded. */
  @Column({
    name: 'verification_status',
    type: 'enum',
    enum: ['pending', 'verified', 'rejected'],
    nullable: true,
  })
  verificationStatus!: 'pending' | 'verified' | 'rejected' | null;

  @Column({ name: 'verified_by', type: 'uuid', nullable: true })
  verifiedBy!: string | null;

  @Column({ name: 'verified_at', type: 'timestamptz', nullable: true })
  verifiedAt!: Date | null;

  @Column({ name: 'rejection_reason', type: 'varchar', length: 500, nullable: true })
  rejectionReason!: string | null;

  @Column({ name: 'recorded_by', type: 'uuid', nullable: true })
  recordedBy!: string | null;

  /** Set when a Receivables advance ticket keeps this row (Loadsmart loads): its amount is the
   *  ticket's own payments, so the ticket does not count it a second time. */
  @Column({ name: 'ar_ticket_id', type: 'uuid', nullable: true })
  arTicketId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
