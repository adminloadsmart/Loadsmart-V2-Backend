import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { BalanceRequestStatus } from '../loadsmart.types';

/** A request for part (or all) of the carrier's balance (handover §8.5). Payables raises it with
 *  a BR number, Super Admin approves or rejects it, and Payables records the transfers against it;
 *  it is paid once they add up to its net. Several can exist on a load, one pending at a time. */
@Entity({ schema: 'loads', name: 'ls_balance_requests' })
@Index('idx_ls_balance_requests_sourcing', ['sourcingId'])
@Index('idx_ls_balance_requests_status', ['status'])
export class LsBalanceRequestEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'sourcing_id', type: 'uuid' })
  sourcingId!: string;

  @Column({ name: 'load_id', type: 'uuid' })
  loadId!: string;

  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId!: string;

  @Column({ name: 'request_number', type: 'varchar', length: 20, unique: true })
  requestNumber!: string;

  /** The balance before TDS being requested now. */
  @Column({ name: 'gross_amount', type: 'numeric', precision: 12, scale: 2 })
  grossAmount!: string;

  @Column({ name: 'tds_percent', type: 'numeric', precision: 5, scale: 2, default: 0 })
  tdsPercent!: string;

  @Column({ name: 'tds_amount', type: 'numeric', precision: 12, scale: 2 })
  tdsAmount!: string;

  /** What is transferred: gross less TDS. */
  @Column({ name: 'net_amount', type: 'numeric', precision: 12, scale: 2 })
  netAmount!: string;

  /** Payables' note for Super Admin. */
  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  lines!: { label: string; amount: number }[] | null;

  @Column({ type: 'varchar', length: 12, default: 'pending' })
  status!: BalanceRequestStatus;

  @Column({ name: 'raised_by', type: 'uuid', nullable: true })
  raisedBy!: string | null;

  @Column({ name: 'raised_at', type: 'timestamptz', nullable: true })
  raisedAt!: Date | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason!: string | null;

  @Column({ name: 'withdrawn_at', type: 'timestamptz', nullable: true })
  withdrawnAt!: Date | null;

  /** Set when the transfers recorded equal the net. */
  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  @VersionColumn()
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
