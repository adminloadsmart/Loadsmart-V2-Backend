import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { FloorApprovalKind, FloorApprovalStatus } from '../placement-offer';
import type { PlacementStatus } from '../placement-status';

/** A price below the margin floor sent to Super Admin (ADM-PLC-028, the Approvals queue). Money
 *  is in trip totals. An approval is used once — for the same kind, broker bid and price. */
@Entity({ schema: 'loads', name: 'ls_floor_approvals' })
@Index('ls_floor_approvals_status_idx', ['status', 'createdAt'])
@Index('ls_floor_approvals_sourcing_idx', ['sourcingId'])
export class LsFloorApprovalEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'sourcing_id', type: 'uuid' })
  sourcingId!: string;

  @Column({ name: 'load_id', type: 'uuid' })
  loadId!: string;

  @Column({ type: 'varchar', length: 20 })
  kind!: FloorApprovalKind;

  /** The broker bid the price is built on. */
  @Column({ name: 'partner_bid_id', type: 'uuid', nullable: true })
  partnerBidId!: string | null;

  /** The price to the shipper being approved. */
  @Column({ type: 'numeric', precision: 12, scale: 2 })
  price!: string;

  @Column({ name: 'broker_rate', type: 'numeric', precision: 12, scale: 2 })
  brokerRate!: string;

  @Column({ name: 'margin_percent', type: 'numeric', precision: 6, scale: 2, nullable: true })
  marginPercent!: string | null;

  /** "Note for Super Admin (required)." */
  @Column({ type: 'varchar', length: 1000 })
  note!: string;

  @Column({ type: 'varchar', length: 10, default: 'pending' })
  status!: FloorApprovalStatus;

  /** Where the load was before it waited for Super Admin — it goes back there on the decision. */
  @Column({ name: 'prior_placement_status', type: 'varchar', length: 30 })
  priorPlacementStatus!: PlacementStatus;

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy!: string;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'decision_note', type: 'varchar', length: 500, nullable: true })
  decisionNote!: string | null;

  /** When the approved price was sent, accepted or recorded — it can't be used again. */
  @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
  usedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
