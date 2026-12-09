import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { PlacementBidSource } from '../placement-bidding';
import { PARTNER_BID_STATUSES, PartnerBidStatus } from '../loadsmart.types';
import { LsPartnerEntity } from './ls-partner.entity';
import { LsSourcingEntity } from './ls-sourcing.entity';

/** A partner's rate and truck for a load on Loadsmart's board, as Placement entered it. One live
 *  bid per partner per load — quoting again revises it. */
@Entity({ schema: 'loads', name: 'ls_partner_bids' })
@Index('ls_partner_bids_sourcing_idx', ['sourcingId'])
export class LsPartnerBidEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'sourcing_id', type: 'uuid' })
  sourcingId!: string;

  @ManyToOne(() => LsSourcingEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'sourcing_id' })
  sourcing!: LsSourcingEntity;

  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId!: string;

  @ManyToOne(() => LsPartnerEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'partner_id' })
  partner!: LsPartnerEntity;

  /** In the load's freight basis, with Loadsmart's margin already out (what the partner earns). */
  @Column({ type: 'numeric', precision: 12, scale: 2 })
  rate!: string;

  @Column({ name: 'vehicle_number', type: 'varchar', length: 20, nullable: true })
  vehicleNumber!: string | null;

  @Column({ name: 'truck_verified', type: 'boolean', nullable: true })
  truckVerified!: boolean | null;

  /** PLC-01: when Placement last asked this broker for the truck number on WhatsApp — at most once
   *  every 10 minutes. */
  @Column({ name: 'truck_asked_at', type: 'timestamptz', nullable: true })
  truckAskedAt!: Date | null;

  @Column({ type: 'enum', enum: [...PARTNER_BID_STATUSES], default: 'received' })
  status!: PartnerBidStatus;

  /** The shipper countered Loadsmart's bid built on this one and Placement took it to this
   *  broker: the rate offered (trip total — the counter less the margin), when, and by whom.
   *  Cleared once the counter is answered or a new price goes to the shipper. */
  @Column({
    name: 'broker_counter_rate',
    type: 'numeric',
    precision: 12,
    scale: 2,
    nullable: true,
  })
  brokerCounterRate!: string | null;

  @Column({ name: 'broker_counter_sent_at', type: 'timestamptz', nullable: true })
  brokerCounterSentAt!: Date | null;

  @Column({ name: 'broker_counter_sent_by', type: 'uuid', nullable: true })
  brokerCounterSentBy!: string | null;

  /** The broker's answer to Placement's offer: agreed (his bid moved to the offered rate) or
   *  declined. Null while it waits. */
  @Column({ name: 'broker_counter_answer', type: 'varchar', length: 10, nullable: true })
  brokerCounterAnswer!: 'agreed' | 'declined' | null;

  @Column({ name: 'broker_counter_answered_at', type: 'timestamptz', nullable: true })
  brokerCounterAnsweredAt!: Date | null;

  @Column({ name: 'entered_by', type: 'uuid', nullable: true })
  enteredBy!: string | null;

  /** How the latest rate came: the broker on WhatsApp, or Placement after a call. */
  @Column({ type: 'varchar', length: 10, default: 'whatsapp' })
  source!: PlacementBidSource;

  /** WhatsApp cuts after the first bid (placement-bidding.ts). A call rate is not a cut. */
  @Column({ name: 'cuts_used', type: 'integer', default: 0 })
  cutsUsed!: number;

  /** Three cuts used: further WhatsApp changes are refused and Placement calls him. */
  @Column({ type: 'boolean', default: false })
  locked!: boolean;

  /** "No, keep my bid" on BID-T5: no more position messages to him on this load. */
  @Column({ type: 'boolean', default: false })
  kept!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
