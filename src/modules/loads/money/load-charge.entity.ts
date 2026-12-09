import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import {
  CHARGE_HEADS,
  CHARGE_RAISERS,
  CHARGE_STATUSES,
  ChargeHead,
  ChargePaidWith,
  ChargeRaiser,
  ChargeStatus,
  PaymentMode,
  ShipperApprovalVia,
} from './charge.types';

/** A charge on a load, under one of the heads (charge.types.ts).
 *  - Own transporter / indent: the shipper adds it with its proof (a photo or document), approved
 *    as entered; it is paid to the transporter with the balance.
 *  - Loadsmart: Loadsmart's team raises it and the shipper approves it; the shipper can also enter
 *    the unloading amount agreed with the receiver. An approved charge goes on the shipper's
 *    invoice and on the partner's balance. */
@Entity({ schema: 'loads', name: 'load_charges' })
@Index('load_charges_tenant_load_idx', ['tenantId', 'loadId'])
export class LoadChargeEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'load_id', type: 'uuid' })
  loadId!: string;

  @Column({ name: 'charge_type', type: 'enum', enum: [...CHARGE_HEADS] })
  chargeType!: ChargeHead;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  amount!: string;

  /** The remark — required with the `other` head. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  note!: string | null;

  /** The photo or document that proves it (required on own-transporter and indent loads). */
  @Column({ name: 'proof_file_key', type: 'text', nullable: true })
  proofFileKey!: string | null;

  @Column({ type: 'enum', enum: [...CHARGE_STATUSES], default: 'raised' })
  status!: ChargeStatus;

  @Column({ name: 'raised_by_party', type: 'enum', enum: [...CHARGE_RAISERS] })
  raisedByParty!: ChargeRaiser;

  @Column({ name: 'raised_by', type: 'uuid', nullable: true })
  raisedBy!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'rejection_reason', type: 'varchar', length: 500, nullable: true })
  rejectionReason!: string | null;

  /** Loadsmart loads: Super Admin's decision, after the shipper's (the second approval). */
  @Column({ name: 'admin_decided_by', type: 'uuid', nullable: true })
  adminDecidedBy!: string | null;

  @Column({ name: 'admin_decided_at', type: 'timestamptz', nullable: true })
  adminDecidedAt!: Date | null;

  /** The carrier advance this charge was sent with; null = paid with the balance. */
  @Column({ name: 'partner_payment_id', type: 'uuid', nullable: true })
  partnerPaymentId!: string | null;

  /** Loadsmart loads: the shipper pre-approved this head, so only Super Admin is left to decide. */
  @Column({ type: 'boolean', default: false })
  preapproved!: boolean;

  /** The shipper's question, and Loadsmart's answer. */
  @Column({ name: 'query_reason', type: 'varchar', length: 500, nullable: true })
  queryReason!: string | null;

  @Column({ name: 'queried_at', type: 'timestamptz', nullable: true })
  queriedAt!: Date | null;

  @Column({ name: 'query_reply', type: 'varchar', length: 1000, nullable: true })
  queryReply!: string | null;

  @Column({ name: 'replied_at', type: 'timestamptz', nullable: true })
  repliedAt!: Date | null;

  /** The shipper user who asked — Loadsmart's reply notifies them. */
  @Column({ name: 'queried_by', type: 'uuid', nullable: true })
  queriedBy!: string | null;

  /** A photo or document the shipper sent with the question (purpose loads/charge-proof). */
  @Column({ name: 'query_file_key', type: 'text', nullable: true })
  queryFileKey!: string | null;

  /** The Tracking member who answered. */
  @Column({ name: 'replied_by', type: 'uuid', nullable: true })
  repliedBy!: string | null;

  /** What kind of answer it is — CHARGE_REPLY_TAGS. */
  @Column({ name: 'reply_tag', type: 'varchar', length: 40, nullable: true })
  replyTag!: string | null;

  /** Proof Tracking sent with the answer (purpose loads/charge-proof). */
  @Column({ name: 'reply_file_key', type: 'text', nullable: true })
  replyFileKey!: string | null;

  /** Loadsmart loads: how the carrier is paid for it — null on charges raised before 8 Dec 2026
   *  (loading-side heads then went with the advance, the rest with the balance). */
  @Column({ name: 'paid_with', type: 'varchar', length: 10, nullable: true })
  paidWith!: ChargePaidWith | null;

  /** Loadsmart loads: how the shipper's approval came (decidedBy/decidedAt say who and when). */
  @Column({ name: 'shipper_approval_via', type: 'varchar', length: 20, nullable: true })
  shipperApprovalVia!: ShipperApprovalVia | null;

  /** A charge paid now: what Tracking paid the carrier, how, the UTR and the proof. */
  @Column({ name: 'paid_amount', type: 'numeric', precision: 12, scale: 2, nullable: true })
  paidAmount!: string | null;

  @Column({ name: 'payment_mode', type: 'varchar', length: 10, nullable: true })
  paymentMode!: PaymentMode | null;

  @Column({ name: 'payment_utr', type: 'varchar', length: 60, nullable: true })
  paymentUtr!: string | null;

  @Column({ name: 'payment_proof_file_key', type: 'text', nullable: true })
  paymentProofFileKey!: string | null;

  @Column({ name: 'paid_by', type: 'uuid', nullable: true })
  paidBy!: string | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  /** When Tracking tapped Forward to broker on a charge paid now (LS_N_0112) — goes once. */
  @Column({ name: 'forwarded_to_broker_at', type: 'timestamptz', nullable: true })
  forwardedToBrokerAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
