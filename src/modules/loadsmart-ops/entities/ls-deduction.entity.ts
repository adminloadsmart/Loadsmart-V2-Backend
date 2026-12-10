import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { DeductionSource } from '../loadsmart.types';

/** A deduction off the carrier balance (handover §8.4): whole rupees, with a reason. Payables adds,
 *  edits and removes them only while no balance request is pending. The deduction Customer
 *  Support agreed with the shipper is worked out from the claim, not stored here. */
@Entity({ schema: 'loads', name: 'ls_deductions' })
@Index('idx_ls_deductions_sourcing', ['sourcingId'])
export class LsDeductionEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'sourcing_id', type: 'uuid' })
  sourcingId!: string;

  @Column({ name: 'load_id', type: 'uuid' })
  loadId!: string;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  amount!: string;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'varchar', length: 20, default: 'ap' })
  source!: DeductionSource;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
