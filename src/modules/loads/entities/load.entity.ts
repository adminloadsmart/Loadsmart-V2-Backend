import {
  Check,
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
  OneToMany,
} from 'typeorm';
import { RequisitionEntity } from './requisition.entity';
import { LoadPostingEntity } from '../load-posting/entities/load-posting.entity';
import { LoadCargoItemEntity } from './load-cargo-item.entity';
import { TruckTypeEntity } from '../../masters/truck-type/entities/truck-type.entity';
import { VehicleEntity } from '../../masters/vehicle/entities/vehicle.entity';
import { DriverEntity } from '../../driver/entities/driver.entity';
import { TransporterEntity } from '../../masters/transporter/entities/transporter.entity';
import { LoadingPointEntity } from '../../masters/loading-point/entities/loading-point.entity';
import {
  FREIGHT_MODES,
  FREIGHT_TYPES,
  FreightMode,
  FreightType,
  AWARD_PARTIES,
  AwardParty,
  LOAD_POSTING_TYPES,
  LOAD_ROUTES,
  LOAD_STATUSES,
  LoadPostingType,
  LoadRoute,
  LoadStatus,
  POD_STATUSES,
  PodStatus,
  SEAL_STATUSES,
  SealStatus,
  SHORTAGE_OR_DAMAGE_STATUSES,
  ShortageOrDamageStatus,
  ManualEtaTarget,
  ManualLocation,
  TRACKING_SOURCES,
  TrackingSource,
} from '../utils/loads.types';

/**
 * One truck's worth of movement, split off a Requisition at Dispatch Planning
 * (1 truck = 1 load). This is the "trip" object — there is no separate
 * trip-status model, "trip" and "load" refer to the same row.
 *
 * `status` tracks movement only — the 13-stage lifecycle in loads.types.ts's LOAD_STATUSES,
 * written only by load-stage.service.ts. Advance/balance payment
 * are tracked separately via `advancePaidAt`/`balancePaidAt` rather than folded into `status`,
 * since they run in parallel with movement and don't block it — a single linear enum can't
 * represent both at once. `closed` requires Delivered without issues, `podStatus === 'accepted'`
 * (staff has reviewed the E-POD) and, for market loads, both payment timestamps set — see
 * LoadStageService.closeIfReady.
 */
@Entity({ schema: 'loads', name: 'loads' })
@Index('loads_tenant_id_idx', ['tenantId'])
@Index('loads_tenant_status_idx', ['tenantId', 'status'])
// Route invariants (migration LoadThirteenStages): a load past Bids received has a route (one
// cancelled before any award has none); own fleet is routed own_fleet from posting; only an
// indent posting can be on the indent route.
@Check(
  'loads_route_known_after_award',
  `"route" IS NOT NULL OR "status" IN ('created', 'bids_received', 'cancelled')`,
)
@Check(
  'loads_own_fleet_route',
  `("posting_type" = 'own_fleet') = ("route" IS NOT DISTINCT FROM 'own_fleet')`,
)
@Check('loads_indent_route', `"route" IS DISTINCT FROM 'indent' OR "posting_type" = 'indent'`)
@Index('loads_tenant_posting_type_idx', ['tenantId', 'postingType'])
@Index('loads_tenant_route_idx', ['tenantId', 'route'])
@Index('loads_tenant_requisition_idx', ['tenantId', 'requisitionId'])
@Index('loads_tenant_vehicle_idx', ['tenantId', 'vehicleId'])
@Index('loads_tenant_covers_vehicle_idx', ['tenantId', 'coversVehicleId'])
@Index('loads_tenant_vehicle_number_idx', ['tenantId', 'vehicleNumber'])
@Index('loads_tenant_code_unique', ['tenantId', 'code'], { unique: true })
export class LoadEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  /** Display code `LOAD-nnnn` — one platform-wide sequential number (unique across tenants for
   *  every load created since 1795600000000; older codes may repeat across tenants) handed out by
   *  CodeSequenceRepository at Post a load / Dispatch Planning, unrelated to the parent requisition's own
   *  `REQ-nnnn` code. The UUID `id` stays the FK/lookup key everywhere else. */
  @Column({ type: 'varchar', length: 20 })
  code!: string;

  /** Null for loads created straight from the shipper's Post a load form (see postingId). */
  @Column({ name: 'requisition_id', type: 'uuid', nullable: true })
  requisitionId!: string | null;

  @ManyToOne(() => RequisitionEntity, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'requisition_id' })
  requisition!: RequisitionEntity | null;

  /** Set when the load came from Post a load (load-posting/) — links back to the posting that
   *  holds the form answers and recipients. No FK: keeps loads independent of the posting table. */
  @Column({ name: 'posting_id', type: 'uuid', nullable: true })
  postingId!: string | null;

  /** The Super Admin settings version the load was posted under (settings/). Every timer and
   *  threshold on the load reads it, so a later save only affects loads posted after it. Null for
   *  loads created before settings existed — they follow the latest version. */
  @Column({ name: 'settings_version_id', type: 'uuid', nullable: true })
  settingsVersionId!: string | null;

  /** Read-only join for loads posted without a requisition — the customer, route and dates live
   *  on the posting. createForeignKeyConstraints:false keeps the column FK-less, as above. */
  @ManyToOne(() => LoadPostingEntity, { nullable: true, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'posting_id' })
  posting!: LoadPostingEntity | null;

  /** How the shipper posted it (loads.types.ts LOAD_POSTING_TYPES). */
  @Column({ name: 'posting_type', type: 'enum', enum: [...LOAD_POSTING_TYPES] })
  postingType!: LoadPostingType;

  /** Who carries it — null only while a market load has no winner (stages 1–2; DB CHECK
   *  loads_route_known_after_award). Written only by LoadStageService, through the trigger table. */
  @Column({ type: 'enum', enum: [...LOAD_ROUTES], nullable: true })
  route!: LoadRoute | null;

  /** Whose bid the shipper awarded on a market or indent load, and which bid. A Loadsmart award
   *  becomes route 'loadsmart' when its memo is accepted. */
  @Column({ name: 'awarded_party', type: 'enum', enum: [...AWARD_PARTIES], nullable: true })
  awardedParty!: AwardParty | null;

  @Column({ name: 'awarded_bid_id', type: 'uuid', nullable: true })
  awardedBidId!: string | null;

  @Column({ type: 'enum', enum: [...LOAD_STATUSES], default: 'created' })
  status!: LoadStatus;

  /** Planned capacity of this truck, captured at Dispatch Planning. */
  @Column({ name: 'planned_capacity_tonnes', type: 'numeric', precision: 10, scale: 2 })
  plannedCapacityTonnes!: string;

  /** What this load actually carries — the "cargo mix", identical across every load spawned from
   *  the same truck line (Plan Dispatch v2.0 R-08). */
  @OneToMany(() => LoadCargoItemEntity, (item) => item.load)
  cargoItems!: LoadCargoItemEntity[];

  /** Market lines only — own-fleet capacity/type comes from the linked VehicleEntity. */
  @Column({ name: 'truck_type_id', type: 'uuid', nullable: true })
  truckTypeId!: string | null;

  @ManyToOne(() => TruckTypeEntity, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'truck_type_id' })
  truckType!: TruckTypeEntity | null;

  @Column({ name: 'feet_wheels', type: 'varchar', length: 50, nullable: true })
  feetWheels!: string | null;

  /** Own-fleet only — market vehicles are not necessarily in the Vehicle master (see vehicleNumber). */
  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true })
  vehicleId!: string | null;

  @ManyToOne(() => VehicleEntity, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'vehicle_id' })
  vehicle!: VehicleEntity | null;

  /** Own fleet: resolved from the vehicle's linked driver, editable. Market / indent: the driver
   *  account whose mobile number is driverNumber, when exactly one has it (so the app can track
   *  the load — tracking-source.hook.ts); null otherwise. */
  @Column({ name: 'driver_id', type: 'uuid', nullable: true })
  driverId!: string | null;

  @ManyToOne(() => DriverEntity, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'driver_id' })
  driver!: DriverEntity | null;

  /** Display value shown/edited on the Assign Load screen — own-fleet autofill or market free text. */
  @Column({ name: 'vehicle_number', type: 'varchar', length: 20, nullable: true })
  vehicleNumber!: string | null;

  @Column({ name: 'driver_number', type: 'varchar', length: 20, nullable: true })
  driverNumber!: string | null;

  /** Market only — free-text name of an external driver not in the Driver master, entered at
   *  Assignment. Optional; independent of driverNumber (their phone number). Own-fleet loads
   *  never populate this. */
  /** Market/indent only — the licence the transporter named, checked on Sarathi (loads/memo/). */
  @Column({ name: 'driver_licence_number', type: 'varchar', length: 30, nullable: true })
  driverLicenceNumber!: string | null;

  /** Sarathi needs it with the licence number — kept so the driver check can be run again. */
  @Column({ name: 'driver_date_of_birth', type: 'date', nullable: true })
  driverDateOfBirth!: string | null;

  @Column({ name: 'driver_name', type: 'varchar', length: 150, nullable: true })
  driverName!: string | null;

  /** Market only — the own-fleet truck (in the workshop) this market load was bought to cover.
   *  Drives the maintenance screen's "loads bought from the market because trucks are off the
   *  road" line. Set at Dispatch Planning, validated in buildMarketLine. */
  @Column({ name: 'covers_vehicle_id', type: 'uuid', nullable: true })
  coversVehicleId!: string | null;

  @ManyToOne(() => VehicleEntity, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'covers_vehicle_id' })
  coversVehicle!: VehicleEntity | null;

  /** Market only. */
  @Column({ name: 'transporter_id', type: 'uuid', nullable: true })
  transporterId!: string | null;

  @ManyToOne(() => TransporterEntity, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'transporter_id' })
  transporter!: TransporterEntity | null;

  /** Optional title given when the load was posted (Post a load) — searchable, null otherwise. */
  @Column({ type: 'varchar', length: 100, nullable: true })
  title!: string | null;

  @Column({ name: 'freight_type', type: 'enum', enum: [...FREIGHT_TYPES], nullable: true })
  freightType!: FreightType | null;

  /** Market only, set at Dispatch Planning (Plan Dispatch v2.0 R-16): "set expected price" carries
   *  `expectedRate`, "ask for quotes" leaves it null until Assignment negotiates a rate. */
  @Column({ name: 'freight_mode', type: 'enum', enum: [...FREIGHT_MODES], nullable: true })
  freightMode!: FreightMode | null;

  /** The target/starting rate captured at planning — distinct from `freightValue`, the *agreed*
   *  rate confirmed at Assignment. */
  @Column({ name: 'expected_rate', type: 'numeric', precision: 12, scale: 2, nullable: true })
  expectedRate!: string | null;

  /** The agreed rate — market only, confirmed at Assignment (defaults to `expectedRate` if the
   *  caller doesn't override it). */
  @Column({ name: 'freight_value', type: 'numeric', precision: 12, scale: 2, nullable: true })
  freightValue!: string | null;

  @Column({ name: 'advance_percentage', type: 'numeric', precision: 5, scale: 2, nullable: true })
  advancePercentage!: string | null;

  @Column({ name: 'balance_percentage', type: 'numeric', precision: 5, scale: 2, nullable: true })
  balancePercentage!: string | null;

  // --- Loading & Documents — file references are storage `key` text columns, same
  // convention as VehicleDocumentEntity.fileUrl, not a FK to storage.files.id.

  @Column({ name: 'invoice_number', type: 'varchar', length: 50, nullable: true })
  invoiceNumber!: string | null;

  @Column({ name: 'invoice_file_key', type: 'text', nullable: true })
  invoiceFileKey!: string | null;

  /** Typed with the invoice number when no invoice file is uploaded (own fleet may) — e-LR. */
  @Column({ name: 'invoice_date', type: 'date', nullable: true })
  invoiceDate!: string | null;

  @Column({ name: 'invoice_value', type: 'numeric', precision: 14, scale: 2, nullable: true })
  invoiceValue!: string | null;

  @Column({ name: 'eway_bill_number', type: 'varchar', length: 50, nullable: true })
  ewayBillNumber!: string | null;

  @Column({ name: 'eway_bill_file_key', type: 'text', nullable: true })
  ewayBillFileKey!: string | null;

  /** Drives the computed 2-hour expiry flag — see load.service.ts's getEwayBillExpiry. No
   *  scheduler exists in this repo yet, so expiry is computed on read, not pushed. */
  @Column({ name: 'eway_bill_generated_at', type: 'timestamptz', nullable: true })
  ewayBillGeneratedAt!: Date | null;

  /** The e-way bill's validity date, typed when it is uploaded. When set it drives the expiry
   *  alert (the ETA past it alerts the admin team and the shipper); null falls back to the
   *  generated-at placeholder. */
  @Column({ name: 'eway_bill_expires_at', type: 'timestamptz', nullable: true })
  ewayBillExpiresAt!: Date | null;

  @Column({ name: 'elr_number', type: 'varchar', length: 50, nullable: true })
  elrNumber!: string | null;

  @Column({ name: 'elr_file_key', type: 'text', nullable: true })
  elrFileKey!: string | null;

  /** Non-mandatory Loading Confirmation uploads — never gate the at_plant -> loading_confirmed
   *  flip, unlike invoice/eway-bill/elr above. See load.service.ts's confirmLoading. */
  // --- The generated e-LR (loads/elr/). Separate from elrFileKey, which is the *signed* LR that
  // completes the loading papers.
  @Column({ name: 'elr_document_file_key', type: 'text', nullable: true })
  elrDocumentFileKey!: string | null;

  @Column({ name: 'elr_generated_at', type: 'timestamptz', nullable: true })
  elrGeneratedAt!: Date | null;

  @Column({ name: 'elr_packages', type: 'int', nullable: true })
  elrPackages!: number | null;

  /** E-LR weighbridge weight: gross minus tare, in tonnes (Shipper Analytics §5). */
  @Column({
    name: 'elr_net_weight_tonnes',
    type: 'numeric',
    precision: 10,
    scale: 3,
    nullable: true,
  })
  elrNetWeightTonnes!: string | null;

  @Column({ name: 'elr_seal_number', type: 'varchar', length: 50, nullable: true })
  elrSealNumber!: string | null;

  /** Freight stays hidden on the e-LR unless the shipper ticks it. */
  @Column({ name: 'elr_show_freight', type: 'boolean', default: false })
  elrShowFreight!: boolean;

  @Column({ name: 'loading_photo_file_keys', type: 'text', array: true, nullable: true })
  loadingPhotoFileKeys!: string[] | null;

  @Column({ name: 'weighing_slip_file_key', type: 'text', nullable: true })
  weighingSlipFileKey!: string | null;

  @Column({ name: 'loading_confirmed_at', type: 'timestamptz', nullable: true })
  loadingConfirmedAt!: Date | null;

  @Column({ name: 'loading_confirmed_by', type: 'uuid', nullable: true })
  loadingConfirmedBy!: string | null;

  /** How the truck is tracked — gps | driver_app | sim | fastag. Set when a truck is assigned
   *  (tracking-source.hook.ts) and updated by the tracking service as it switches methods. Null
   *  until a truck is on the load. */
  @Column({ name: 'tracking_source', type: 'enum', enum: [...TRACKING_SOURCES], nullable: true })
  trackingSource!: TrackingSource | null;

  // --- Tracking (manual in this build — see MANUAL_TRACKING_STATUSES) ---

  // --- Stage timestamps — one per stage (load-stage.service.ts's STAGE_TIMESTAMP_FIELD). The
  // older columns keep their names: at_plant_at is Reached loading point, loading_confirmed_at
  // Loaded, in_transit_at In-transit for unloading, reached_delivery_point_at Reached unloading
  // point.
  @Column({ name: 'bids_received_at', type: 'timestamptz', nullable: true })
  bidsReceivedAt!: Date | null;

  @Column({ name: 'truck_assigned_at', type: 'timestamptz', nullable: true })
  truckAssignedAt!: Date | null;

  @Column({ name: 'in_transit_loading_at', type: 'timestamptz', nullable: true })
  inTransitLoadingAt!: Date | null;

  @Column({ name: 'at_plant_at', type: 'timestamptz', nullable: true })
  atPlantAt!: Date | null;

  @Column({ name: 'in_transit_at', type: 'timestamptz', nullable: true })
  inTransitAt!: Date | null;

  @Column({ name: 'reached_delivery_point_at', type: 'timestamptz', nullable: true })
  reachedDeliveryPointAt!: Date | null;

  @Column({ name: 'delivered_at', type: 'timestamptz', nullable: true })
  deliveredAt!: Date | null;

  /** When the vehicle left the delivery point's geofence (tracking's `trip.departed_drop`) — ends
   *  unloading detention (LS_N_0032) and completes the trip (LS_N_0033). Null without GPS. */
  @Column({ name: 'departed_drop_at', type: 'timestamptz', nullable: true })
  departedDropAt!: Date | null;

  /** Tracking's "Detention detected" flag: the truck has been inside the loading or unloading
   *  geofence for more than the detention time (`trip.detention_detected`). Set once. */
  @Column({ name: 'detention_detected_at', type: 'timestamptz', nullable: true })
  detentionDetectedAt!: Date | null;

  /** Which geofence the detention was at. */
  @Column({ name: 'detention_point', type: 'varchar', length: 16, nullable: true })
  detentionPoint!: 'loading' | 'unloading' | null;

  // --- E-POD — podFileKey, podReceiverName, podReceiverMobile, podReceiverDesignation,
  // podQuantityReceived and sealStatus are all captured together at uploadPod; only podRemarks
  // is optional. ---

  @Column({ name: 'pod_file_key', type: 'text', nullable: true })
  podFileKey!: string | null;

  /** The POD's back side, where the receiver writes damage/shortage remarks. Required with the
   *  front on every new upload; null on PODs recorded before it existed. */
  @Column({ name: 'pod_back_file_key', type: 'text', nullable: true })
  podBackFileKey!: string | null;

  @Column({ name: 'pod_receiver_name', type: 'varchar', length: 150, nullable: true })
  podReceiverName!: string | null;

  /** 10-digit mobile number the delivery receipt is copied to. Storage only for now — there's no
   *  notification/SMS delivery infra in this build yet (notifications module is a stub) to
   *  actually send that copy. */
  @Column({ name: 'pod_receiver_mobile', type: 'varchar', length: 10, nullable: true })
  podReceiverMobile!: string | null;

  /** When the receiver's 4-digit code was verified at E-POD submission. Null when the receiver
   *  had no phone (the POD photo alone is the proof) or the POD was recorded by staff. */
  @Column({ name: 'pod_receiver_verified_at', type: 'timestamptz', nullable: true })
  podReceiverVerifiedAt!: Date | null;

  @Column({ name: 'pod_receiver_designation', type: 'varchar', length: 150, nullable: true })
  podReceiverDesignation!: string | null;

  @Column({
    name: 'pod_quantity_received',
    type: 'numeric',
    precision: 10,
    scale: 2,
    nullable: true,
  })
  podQuantityReceived!: string | null;

  /** See SEAL_STATUSES' doc comment (loads.types.ts) — advisory, never blocks. */
  @Column({ name: 'seal_status', type: 'enum', enum: [...SEAL_STATUSES], nullable: true })
  sealStatus!: SealStatus | null;

  /** See SHORTAGE_OR_DAMAGE_STATUSES' doc comment (loads.types.ts) — advisory, never blocks. */
  @Column({
    name: 'shortage_or_damage',
    type: 'enum',
    enum: [...SHORTAGE_OR_DAMAGE_STATUSES],
    nullable: true,
  })
  shortageOrDamage!: ShortageOrDamageStatus | null;

  @Column({
    name: 'number_of_tonnes_short',
    type: 'numeric',
    precision: 10,
    scale: 2,
    nullable: true,
  })
  numberOfTonnesShort!: string | null;

  // Required by load.validators.ts's uploadPodBody whenever shortageOrDamage is 'damage'/'both'.
  @Column({ name: 'damage_photo_key', type: 'text', nullable: true })
  damagePhotoKey!: string | null;

  @Column({ name: 'pod_remarks', type: 'varchar', nullable: true })
  podRemarks!: string | null;

  /** null until the first uploadPod call, which sets it to 'pending'. Only 'accepted' lets the
   *  load reach 'closed' — see class doc comment and LoadService.reviewPod/closeLoad. 'rejected'
   *  lets the driver resubmit via the same uploadPod endpoint, which resets this to 'pending'. */
  @Column({ name: 'pod_status', type: 'enum', enum: [...POD_STATUSES], nullable: true })
  podStatus!: PodStatus | null;

  /** Staff's reason for rejecting the E-POD, shown to the driver so they know what to fix on
   *  resubmission. Cleared (null) whenever podStatus isn't 'rejected'. */
  @Column({ name: 'pod_rejection_reason', type: 'text', nullable: true })
  podRejectionReason!: string | null;

  @Column({ name: 'pod_reviewed_at', type: 'timestamptz', nullable: true })
  podReviewedAt!: Date | null;

  @Column({ name: 'pod_reviewed_by', type: 'uuid', nullable: true })
  podReviewedBy!: string | null;

  // --- Payments — market only; run in parallel with movement, see class doc comment. ---

  /** When the shipper accepted the load memo (loads/memo/). Market and indent loads can't start
   *  the trip before this; own fleet has no memo. */
  @Column({ name: 'memo_accepted_at', type: 'timestamptz', nullable: true })
  memoAcceptedAt!: Date | null;

  // --- Delivered with issues -> settled (LoadService.settleDeliveryIssue). Null unless the load
  // took the issues branch and it has been settled.
  @Column({ name: 'delivery_issue_settled_at', type: 'timestamptz', nullable: true })
  deliveryIssueSettledAt!: Date | null;

  @Column({ name: 'delivery_issue_settled_by', type: 'uuid', nullable: true })
  deliveryIssueSettledBy!: string | null;

  @Column({ name: 'delivery_issue_settlement_note', type: 'text', nullable: true })
  deliveryIssueSettlementNote!: string | null;

  /** Own transporter / indent: the deduction the shipper took from the transporter for the issue
   *  ("deduction yes/no and amount") — null for no deduction. Comes off the balance due. */
  @Column({
    name: 'delivery_issue_deduction_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    nullable: true,
  })
  deliveryIssueDeductionAmount!: string | null;

  /** The issue as whoever decided the POD described it (shipper, or Loadsmart's Tracking team). */
  @Column({ name: 'delivery_issue_details', type: 'text', nullable: true })
  deliveryIssueDetails!: string | null;

  // --- Loadsmart loads (loadsmart-ops/). Stage timestamps for 11–13, the ops teams' approvals the
  // memo and Loaded wait on, and the partner's balance the close waits on.
  @Column({ name: 'original_pod_received_at', type: 'timestamptz', nullable: true })
  originalPodReceivedAt!: Date | null;

  @Column({ name: 'invoice_generated_at', type: 'timestamptz', nullable: true })
  invoiceGeneratedAt!: Date | null;

  /** Own transporter / indent, stage 11: the transporter's invoice the shipper uploaded. Moves to
   *  the documents register in Phase 2. */
  @Column({ name: 'transporter_invoice_file_key', type: 'varchar', nullable: true })
  transporterInvoiceFileKey!: string | null;

  @Column({ name: 'transporter_invoice_number', type: 'varchar', length: 50, nullable: true })
  transporterInvoiceNumber!: string | null;

  @Column({
    name: 'transporter_invoice_amount',
    type: 'numeric',
    precision: 14,
    scale: 2,
    nullable: true,
  })
  transporterInvoiceAmount!: string | null;

  /** When the shipper recorded the payment (stage 12). */
  @Column({ name: 'payment_submitted_at', type: 'timestamptz', nullable: true })
  paymentSubmittedAt!: Date | null;

  /** LS_N_0074 Not reached: the shipper says the truck is not at the loading point. Set until
   *  Tracking confirms or reverts the arrival. */
  @Column({ name: 'arrival_disputed_at', type: 'timestamptz', nullable: true })
  arrivalDisputedAt!: Date | null;

  @Column({ name: 'arrival_disputed_by', type: 'uuid', nullable: true })
  arrivalDisputedBy!: string | null;

  /** LS_N_0074: the shipper asked Loadsmart to issue the e-LR instead of uploading an LR. */
  @Column({ name: 'elr_requested_at', type: 'timestamptz', nullable: true })
  elrRequestedAt!: Date | null;

  @Column({ name: 'elr_requested_by', type: 'uuid', nullable: true })
  elrRequestedBy!: string | null;

  /** Tracking team approved the loading papers — Loaded waits on it. */
  @Column({ name: 'ls_papers_approved_at', type: 'timestamptz', nullable: true })
  lsPapersApprovedAt!: Date | null;

  @Column({ name: 'partner_balance_paid_at', type: 'timestamptz', nullable: true })
  partnerBalancePaidAt!: Date | null;

  @Column({ name: 'partner_advance_paid_at', type: 'timestamptz', nullable: true })
  partnerAdvancePaidAt!: Date | null;

  /** The truck left the loading point's geofence while the advance was unpaid: the load stayed
   *  Loaded, and moves on (stamped with this time) once the advance is paid. */
  @Column({ name: 'departed_pickup_at', type: 'timestamptz', nullable: true })
  departedPickupAt!: Date | null;

  @Column({ name: 'manual_eta_at', type: 'timestamptz', nullable: true })
  manualEtaAt!: Date | null;

  @Column({ name: 'manual_eta_target', type: 'varchar', length: 12, nullable: true })
  manualEtaTarget!: ManualEtaTarget | null;

  @Column({ name: 'manual_eta_set_by', type: 'uuid', nullable: true })
  manualEtaSetBy!: string | null;

  @Column({ name: 'manual_eta_set_at', type: 'timestamptz', nullable: true })
  manualEtaSetAt!: Date | null;

  /** The truck's location as Tracking last entered it (one Google Places pick). */
  @Column({ name: 'manual_location', type: 'jsonb', nullable: true })
  manualLocation!: ManualLocation | null;

  /** This load's own loading point, when the shipper changed it on the load page — null means the
   *  requisition's or posting's applies. See utils/load-origin.ts. */
  @Column({ name: 'loading_point_id', type: 'uuid', nullable: true })
  loadingPointId!: string | null;

  @ManyToOne(() => LoadingPointEntity, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'loading_point_id' })
  loadingPoint!: LoadingPointEntity | null;

  /** Who meets the truck at the loading point, when changed for this load — null means the
   *  loading point's own contact person. */
  @Column({ name: 'loading_contact_name', type: 'varchar', length: 150, nullable: true })
  loadingContactName!: string | null;

  @Column({ name: 'loading_contact_phone', type: 'varchar', length: 20, nullable: true })
  loadingContactPhone!: string | null;

  /** Who receives the truck — the shipper adds it, often a day before. */
  @Column({ name: 'unloading_contact_name', type: 'varchar', length: 150, nullable: true })
  unloadingContactName!: string | null;

  @Column({ name: 'unloading_contact_phone', type: 'varchar', length: 20, nullable: true })
  unloadingContactPhone!: string | null;

  /** Unloading details (M before arrival): the receiver above, or a warehouse appointment. */
  @Column({ name: 'unloading_appointment_id', type: 'varchar', length: 60, nullable: true })
  unloadingAppointmentId!: string | null;

  @Column({ name: 'unloading_appointment_date', type: 'date', nullable: true })
  unloadingAppointmentDate!: string | null;

  @Column({ name: 'unloading_appointment_slot', type: 'varchar', length: 40, nullable: true })
  unloadingAppointmentSlot!: string | null;

  @Column({ name: 'unloading_details_added_by', type: 'uuid', nullable: true })
  unloadingDetailsAddedBy!: string | null;

  @Column({ name: 'unloading_details_added_at', type: 'timestamptz', nullable: true })
  unloadingDetailsAddedAt!: Date | null;

  @Column({ name: 'advance_paid_at', type: 'timestamptz', nullable: true })
  advancePaidAt!: Date | null;

  @Column({ name: 'balance_paid_at', type: 'timestamptz', nullable: true })
  balancePaidAt!: Date | null;

  /** The load was cancelled (loads.load_cancellations has the reason and who). */
  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  /** The stage it was cancelled from — the stepper stops there. */
  @Column({ name: 'cancelled_from_stage', type: 'varchar', length: 32, nullable: true })
  cancelledFromStage!: LoadStatus | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
