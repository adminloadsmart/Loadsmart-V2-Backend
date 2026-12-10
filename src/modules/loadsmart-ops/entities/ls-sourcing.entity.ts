import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { LoadEntity } from '../../loads/entities/load.entity';
import { ApStatus, SOURCING_STATUSES, SourcingStatus } from '../loadsmart.types';
import { PLACEMENT_STATUSES, PlacementStatus } from '../placement-status';
import { LsPartnerEntity } from './ls-partner.entity';

/**
 * Loadsmart's side of one market load (one truck): its approval and posting on the load board,
 * the bid Placement sends the shipper, and — once won — the partner on the truck, the partner's
 * rate and the driver documents the Verification team checks. Created when the load is posted.
 */
@Entity({ schema: 'loads', name: 'ls_sourcings' })
@Index('ls_sourcings_status_idx', ['status'])
@Index('ls_sourcings_placement_status_idx', ['placementStatus'])
export class LsSourcingEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** The shipper's tenant. */
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'load_id', type: 'uuid', unique: true })
  loadId!: string;

  @OneToOne(() => LoadEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'load_id' })
  load!: LoadEntity;

  @Column({ type: 'enum', enum: [...SOURCING_STATUSES], default: 'pending_approval' })
  status!: SourcingStatus;

  /** Placement's own status (placement-status.ts): one queue bucket and next step each. Written
   *  through LsServiceBase.movePlacement, which records the event. */
  @Column({
    name: 'placement_status',
    type: 'enum',
    enum: [...PLACEMENT_STATUSES],
    default: 'to_send',
  })
  placementStatus!: PlacementStatus;

  /** The minimum cut Placement set for this load; null: ₹500 or 2% of the broker's previous rate,
   *  whichever is lower. */
  @Column({ name: 'min_cut_amount', type: 'numeric', precision: 12, scale: 2, nullable: true })
  minCutAmount!: string | null;

  @Column({ name: 'margin_percent', type: 'numeric', precision: 5, scale: 2 })
  marginPercent!: string;

  @Column({ name: 'trucker_advance_percent', type: 'numeric', precision: 5, scale: 2 })
  truckerAdvancePercent!: string;

  /** What the Approval team has to check ("flags anything missing"). */
  @Column({ name: 'missing_fields', type: 'jsonb', default: () => "'[]'" })
  missingFields!: string[];

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null;

  /** When it went on the load board — Placement's 5-minute call list counts from here. */
  @Column({ name: 'posted_at', type: 'timestamptz', nullable: true })
  postedAt!: Date | null;

  @Column({ name: 'rejection_reason', type: 'varchar', length: 500, nullable: true })
  rejectionReason!: string | null;

  /** The rate partners see — the shipper's target with the margin taken out. */
  @Column({ name: 'partner_target_rate', type: 'numeric', precision: 12, scale: 2, nullable: true })
  partnerTargetRate!: string | null;

  /** Loadsmart's price to the shipper on the bid Placement sent. */
  @Column({ name: 'shipper_price', type: 'numeric', precision: 12, scale: 2, nullable: true })
  shipperPrice!: string | null;

  @Column({
    name: 'effective_margin_percent',
    type: 'numeric',
    precision: 5,
    scale: 2,
    nullable: true,
  })
  effectiveMarginPercent!: string | null;

  @Column({ name: 'negotiation_note', type: 'varchar', length: 500, nullable: true })
  negotiationNote!: string | null;

  @Column({ name: 'bid_sent_by', type: 'uuid', nullable: true })
  bidSentBy!: string | null;

  @Column({ name: 'bid_sent_at', type: 'timestamptz', nullable: true })
  bidSentAt!: Date | null;

  /** The partner on the truck once the shipper accepted Loadsmart's bid. */
  @Column({ name: 'partner_id', type: 'uuid', nullable: true })
  partnerId!: string | null;

  @ManyToOne(() => LsPartnerEntity, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'partner_id' })
  partner!: LsPartnerEntity | null;

  @Column({ name: 'partner_bid_id', type: 'uuid', nullable: true })
  partnerBidId!: string | null;

  /** The partner's rate, in the load's freight basis. */
  @Column({ name: 'partner_rate', type: 'numeric', precision: 12, scale: 2, nullable: true })
  partnerRate!: string | null;

  // The driver's papers the partner sends: licence front and back, and the truck's RC copy.
  @Column({ name: 'licence_front_file_key', type: 'text', nullable: true })
  licenceFrontFileKey!: string | null;

  @Column({ name: 'licence_back_file_key', type: 'text', nullable: true })
  licenceBackFileKey!: string | null;

  @Column({ name: 'rc_copy_file_key', type: 'text', nullable: true })
  rcCopyFileKey!: string | null;

  @Column({ name: 'driver_named_at', type: 'timestamptz', nullable: true })
  driverNamedAt!: Date | null;

  @Column({ name: 'papers_approved_by', type: 'uuid', nullable: true })
  papersApprovedBy!: string | null;

  @Column({ name: 'original_pod_courier', type: 'varchar', length: 150, nullable: true })
  originalPodCourier!: string | null;

  @Column({ name: 'original_pod_tracking_number', type: 'varchar', length: 100, nullable: true })
  originalPodTrackingNumber!: string | null;

  /** The Placement member who owns the load: claimed by themselves, or moved by Super Admin. */
  @Column({ name: 'placement_owner_id', type: 'uuid', nullable: true })
  placementOwnerId!: string | null;

  @Column({ name: 'placement_assigned_at', type: 'timestamptz', nullable: true })
  placementAssignedAt!: Date | null;

  /** The Tracking member who runs the load — claimed by themselves, or moved by Super Admin. */
  @Column({ name: 'tracking_owner_id', type: 'uuid', nullable: true })
  trackingOwnerId!: string | null;

  @Column({ name: 'tracking_claimed_at', type: 'timestamptz', nullable: true })
  trackingClaimedAt!: Date | null;

  /** The Payables member who runs the load's carrier payment — claimed by themselves, or moved
   *  by Super Admin. A separate owner from Placement's and Tracking's. */
  @Column({ name: 'payables_owner_id', type: 'uuid', nullable: true })
  payablesOwnerId!: string | null;

  @Column({ name: 'payables_claimed_at', type: 'timestamptz', nullable: true })
  payablesClaimedAt!: Date | null;

  /** Payables' status for the load (payables-rules.ts), saved so the queue can filter on it. Null
   *  until the load has been delivered. */
  @Column({ name: 'ap_status', type: 'varchar', length: 30, nullable: true })
  apStatus!: ApStatus | null;

  /** Marked lost by Placement: a reason code from Settings, a note, and both rates. */
  @Column({ name: 'lost_reason_code', type: 'varchar', length: 50, nullable: true })
  lostReasonCode!: string | null;

  @Column({ name: 'lost_note', type: 'text', nullable: true })
  lostNote!: string | null;

  @Column({ name: 'lost_shipper_rate', type: 'numeric', precision: 12, scale: 2, nullable: true })
  lostShipperRate!: string | null;

  @Column({ name: 'lost_broker_rate', type: 'numeric', precision: 12, scale: 2, nullable: true })
  lostBrokerRate!: string | null;

  @Column({ name: 'lost_by', type: 'uuid', nullable: true })
  lostBy!: string | null;

  @Column({ name: 'lost_at', type: 'timestamptz', nullable: true })
  lostAt!: Date | null;

  /** When Placement last sent the requirement to brokers, and to how many. */
  @Column({ name: 'requirement_sent_at', type: 'timestamptz', nullable: true })
  requirementSentAt!: Date | null;

  @Column({ name: 'requirement_sent_count', type: 'integer', default: 0 })
  requirementSentCount!: number;

  /** Placement timers already fired on this load (placement-bidding.ts timerKey → when), so each
   *  fires once. */
  @Column({ name: 'placement_timers', type: 'jsonb', default: () => "'{}'" })
  placementTimers!: Record<string, string>;

  /** The rate agreed with the shipper on a call (LS_N_0137), in the load's basis. It counts as
   *  his acceptance; he can dispute it until he accepts the memo. */
  @Column({ name: 'call_rate', type: 'numeric', precision: 12, scale: 2, nullable: true })
  callRate!: string | null;

  @Column({ name: 'call_rate_at', type: 'timestamptz', nullable: true })
  callRateAt!: Date | null;

  /** He tapped Not confirmed by me (before accepting the memo). */
  @Column({ name: 'call_rate_disputed_at', type: 'timestamptz', nullable: true })
  callRateDisputedAt!: Date | null;

  /** Recreated: the truck was cancelled after the memo and the load went back to To send. The tag
   *  stays (doc §14.21), with the earlier broker and the reason. */
  @Column({ name: 'recreated_at', type: 'timestamptz', nullable: true })
  recreatedAt!: Date | null;

  @Column({ name: 'recreated_reason', type: 'varchar', length: 200, nullable: true })
  recreatedReason!: string | null;

  @Column({ name: 'recreated_partner_name', type: 'varchar', length: 200, nullable: true })
  recreatedPartnerName!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
