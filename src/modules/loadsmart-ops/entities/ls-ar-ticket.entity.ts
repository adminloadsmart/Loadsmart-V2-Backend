import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { ArClosedHow, ArStage, ArTicketKind } from '../ar-rules';

export interface ArReopen {
  at: string;
  by: string;
  reason: string;
  wasClosedHow: ArClosedHow | null;
}

/** A Receivables ticket (handover §9.1): the shipper's advance after loading, or the balance once
 *  the POD image is in. Claimed, worked and closed on its own. Amounts are worked out from the
 *  load, never stored; the stage is saved so the queue can filter on it. */
@Entity({ schema: 'loads', name: 'ls_ar_tickets' })
@Index('idx_ls_ar_tickets_owner', ['ownerId'])
@Index('idx_ls_ar_tickets_stage', ['stage'])
@Index('UQ_ls_ar_tickets_load_kind', ['loadId', 'kind'], { unique: true })
export class LsArTicketEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'ticket_number', type: 'varchar', length: 20, unique: true })
  ticketNumber!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'load_id', type: 'uuid' })
  loadId!: string;

  @Column({ name: 'sourcing_id', type: 'uuid' })
  sourcingId!: string;

  @Column({ type: 'varchar', length: 10 })
  kind!: ArTicketKind;

  @Column({ name: 'owner_id', type: 'uuid', nullable: true })
  ownerId!: string | null;

  @Column({ name: 'claimed_at', type: 'timestamptz', nullable: true })
  claimedAt!: Date | null;

  @Column({ name: 'released_at', type: 'timestamptz', nullable: true })
  releasedAt!: Date | null;

  @Column({ type: 'varchar', length: 30 })
  stage!: ArStage;

  @Column({ name: 'closed_how', type: 'varchar', length: 20, nullable: true })
  closedHow!: ArClosedHow | null;

  @Column({ name: 'closed_remark', type: 'text', nullable: true })
  closedRemark!: string | null;

  @Column({ name: 'closed_by', type: 'uuid', nullable: true })
  closedBy!: string | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @Column({ name: 'reopen_history', type: 'jsonb', default: () => "'[]'" })
  reopenHistory!: ArReopen[];

  /** AR emailed the shipper asking for the advance (Log advance request). */
  @Column({ name: 'advance_requested_at', type: 'timestamptz', nullable: true })
  advanceRequestedAt!: Date | null;

  @VersionColumn()
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
