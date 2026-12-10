import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { PaymentMode } from '../../loads/money/charge.types';

/** One transfer to the carrier against a balance request (handover §8.6), recorded once it has
 *  gone through. Failed or returned transfers are never recorded. */
@Entity({ schema: 'loads', name: 'ls_balance_payments' })
@Index('idx_ls_balance_payments_request', ['requestId'])
export class LsBalancePaymentEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'request_id', type: 'uuid' })
  requestId!: string;

  @Column({ name: 'sourcing_id', type: 'uuid' })
  sourcingId!: string;

  @Column({ name: 'load_id', type: 'uuid' })
  loadId!: string;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  amount!: string;

  @Column({ name: 'utr_reference', type: 'varchar', length: 100 })
  utrReference!: string;

  @Column({ type: 'varchar', length: 10 })
  mode!: PaymentMode;

  /** The business date the money went out (back dating allowed). */
  @Column({ name: 'paid_on', type: 'date' })
  paidOn!: string;

  /** The payment advice — required. */
  @Column({ name: 'proof_file_key', type: 'varchar', length: 500 })
  proofFileKey!: string;

  @Column({ name: 'recorded_by', type: 'uuid', nullable: true })
  recordedBy!: string | null;

  /** The server time it was recorded. */
  @Column({ name: 'recorded_at', type: 'timestamptz', default: () => 'now()' })
  recordedAt!: Date;
}
