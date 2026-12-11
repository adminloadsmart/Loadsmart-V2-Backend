import type {
  LoadStatus,
  AssignmentComplianceSubject,
  LoadIssueCategory,
} from '../../loads/utils/loads.types';
import {
  COMPLIANCE_MANAGE,
  CUSTOMERS_APPROVE,
  DISPATCH_PLANNING_MANAGE,
  LOADS_DOCUMENTS_MANAGE,
  MAINTENANCE_MANAGE,
  MASTERS_APPROVE,
  MASTERS_WRITE,
  PAYMENTS_MANAGE,
  TRIP_TRACK,
} from '../../../shared/constants/permissions';
import {
  ORG_ADMIN_ROLE,
  DISPATCH_ROLE,
  DOCUMENTS_OPS_ROLE,
  ORG_ASSIGNABLE_ROLES,
} from '../../../shared/constants/roles';
import { toInternationalIndianNumber } from '../../../shared/utils/phone-number';
import { NotificationTemplates, NotificationTypeDefinition } from './notification-catalog.types';
import { NextPlannedTrip } from '../notifications.interface';
import {
  ASSIGNMENT_BLOCK_ALERT_WINDOW_MS,
  CLAIM_REMINDER_DAYS_BEFORE,
  LMV_MAX_GROSS_WEIGHT_KG,
  MS_PER_HOUR,
  POD_PENDING_ALERT_HOURS,
  MS_PER_MINUTE,
  VehicleHaltStep,
  EwayBillAlertStep,
  FRONTEND_PATHS,
  NO_TRIP_POSITION_LOCATION,
  ADVANCE_REMINDER_AFTER_MS,
  STAGE_CHANGED_CARD_LABELS,
} from '../notifications.constants';
import type { HaltExpectedGeofenceType } from '../../geofences/utils/geofence.types';
import { mapLinkOf } from '../utils/location';
import { formatHoursSince, formatIndiaDateTime } from '../utils/trip-time';
import { DEFAULT_LOCALE } from '../../../shared/i18n/locales';
import { t } from '../../../shared/i18n/translate';

/**
 * Every notification type in the app, in one place — deliberately not split per domain: with a
 * small, fixed roster like this, one file is easier to scan than a "which catalog is this type
 * in" hunt across files. src/db/seed-notification-types.ts seeds notification_types straight from
 * this object.
 *
 * Every type currently lists all four channels as available — nothing is grayed out on the
 * settings screen. `defaultChannels` is what an org starts with before its admin has ever saved a
 * preference (matches the settings-screen mockup's shown toggle states); admins can turn any
 * channel on or off from there via PUT /notifications/preferences.
 *
 * Entries with a real trigger say so in a comment above them (LS_N_xxxx). The rest are
 * placeholders for notification types already shown on the settings screen mockup but with no
 * producer/trigger built yet — `buildContent` takes no context and returns generic copy from the
 * label/description below; recipientRoles are provisional best guesses pending each one's real
 * implementation, not confirmed product decisions.
 */

const ALL_CHANNELS = ['email', 'sms', 'push', 'whatsapp'] as const;

export interface VehicleDocumentExpiringContext {
  vehicleId: string;
  vehicleNo: string;
  /** e.g. "Insurance", "Fitness Certificate". */
  docType: string;
  expiryDate: string;
  daysLeft: number;
  /** Trips already planned on this vehicle with pickup after the expiry date. */
  plannedTripCount: number;
  /** Other vehicle documents in the organisation expiring within the next 30 days. */
  otherCount: number;
  /** The check date (YYYY-MM-DD, India time) — one message per vehicle per day. */
  runDate: string;
}

export interface VehicleDocumentExpiredContext {
  vehicleId: string;
  vehicleNo: string;
  docType: string;
  expiryDate: string;
  /** Trips planned on this vehicle from today on, which now need another vehicle. */
  affectedTripCount: number;
  /** The earliest of those trips, when there is one. */
  nextAffectedTrip?: NextPlannedTrip | null;
  runDate: string;
}

export interface DriverLicenceExpiringContext {
  /** A driver can belong to several organisations, and trigger dedupe keys are global — so the
   *  key carries the organisation too. */
  tenantId: string;
  driverId: string;
  driverName: string;
  dlNo: string | null;
  expiryDate: string;
  daysLeft: number;
  /** Upcoming (not yet started) trips the driver is rostered on. */
  tripCount: number;
  runDate: string;
}

export interface DriverLicenceExpiredContext {
  tenantId: string;
  driverId: string;
  driverName: string;
  dlNo: string | null;
  expiryDate: string;
  tripCount: number;
  runDate: string;
  /** 'initial' (9:00, reminded at 11:00) or 'escalation' (13:00, org admins only). */
  stage: 'initial' | 'escalation';
  /** Bring org admins in at 9:00 — driver has a pickup today, or nobody holds compliance.manage. */
  includeOrgAdmins: boolean;
}

/** "Licence DL0420… " or "Licence " when no number is on file. */
const licenceRef = (dlNo: string | null) => (dlNo ? `Licence ${dlNo}` : 'The licence');

export interface BreakdownReportedContext {
  issueId: string;
  loadId: string;
  // Filled in by the context resolver (breakdown-alerts.ts) from the issue report and its trip:
  vehicleNo?: string;
  driverName?: string;
  driverPhone?: string;
  breakdownType?: string;
  location?: string;
  reportTime?: string;
  destination?: string;
  loadCode?: string;
  consignee?: string;
}

/** LS_N_0054 tokens with no data source yet — delivery points carry no coordinates (no distance
 *  to destination) and there is no workshop master with locations. Static until those exist. */
export const BREAKDOWN_STATIC_TOKENS = {
  distanceToDestinationKm: 'N/A',
  workshopName: 'not available yet',
  workshopDistanceKm: 'N/A',
};

export interface VehicleBackInServiceContext {
  jobId: string;
  // Filled in by the context resolver (back-in-service.ts) from the closed workshop visit:
  vehicleId?: string;
  vehicleNo?: string;
  downtimeHours?: string;
  /** Formatted (e.g. "₹12,500"), or null when no cost was entered on the visit. */
  repairCost?: string | null;
  availableFrom?: string;
  /** Requisitions still waiting to be dispatched ("loads waiting on your lanes" — no lanes yet). */
  loadCount?: number;
  /** Recipients allowed to see the repair cost (maintenance.costs.view holders). */
  costViewerIds?: string[];
}

export interface ServiceDueSoonContext {
  vehicleId: string;
  vehicleNo: string;
  kmRemaining: number;
  serviceType: string;
  serviceDueKm: number;
  dailyAvgKm: number;
  daysRemaining: number;
  plannedTripCount: number;
  /** 'threshold' (10% of the interval left) or 'half' (5% left). */
  stage: string;
  runDate: string;
}

export interface ServiceOverdueContext {
  vehicleId: string;
  vehicleNo: string;
  kmOverdue: number;
  serviceType: string;
  serviceDueKm: number;
  currentOdometer: number;
  /** Org-wide 12-month averages; null when there is no costed job of that kind. */
  serviceCost: string | null;
  breakdownCost: string | null;
  /** 2+ weeks overdue (or nobody holds maintenance.manage) — org admins are added. */
  escalated: boolean;
  runDate: string;
}

const km = (value: number) => value.toLocaleString('en-IN');

export interface VehicleIdleWeeklyContext {
  /** The longest-idle vehicle headlines the roll-up; the rest are counted. */
  vehicleId: string;
  vehicleNo: string;
  idleDays: number;
  lastTripDate: string;
  /** Formatted; null when the vehicle has no fixed cost / EMI entered (cost sentence dropped). */
  fixedCostPerDay: string | null;
  idleCost: string | null;
  otherIdleCount: number;
  runDate: string;
}

/** LS_N_0060 — every count is already filtered to what this user can see; a count the user can't
 *  see is left undefined and its phrase is dropped. */
export interface DailyBriefContext {
  userId: string;
  orgName: string;
  tripsRunning: number;
  /** No GPS/ETA data yet — static placeholder, marked "(static)" (see DAILY_BRIEF_STATIC). */
  arrivingToday: string;
  /** Running trips already past their promised delivery time. */
  delayed: number;
  podsPending?: number;
  approvalsPending?: number;
  vehiclesBlocked?: number;
  emptyVehicles?: number;
  idleLocations?: string;
  needsAction: number;
  runDate: string;
}

/** LS_N_0060 tokens with no data source yet (no GPS, ETA or vehicle location). Each is marked
 *  "(static)" in the text and listed in the notification's `static_tokens` metadata. */
export const DAILY_BRIEF_STATIC = {
  arrivingToday: '0 (static)',
  idleLocations: 'location unavailable (static)',
};

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export interface TyreAttentionContext {
  vehicleId: string;
  vehicleNo: string;
  /** Every tyre on the vehicle in the maintenance tyres queue, by position. */
  tyres: {
    tyreId: string;
    position: string;
    km: number;
    /** 'retread' / 'replacement' / 'scrapping'. */
    action: string;
    /** Formatted cost per km; null when no cost is recorded for this tyre. */
    cpk: string | null;
    /** Current tread depth in mm (latest reading, else the wear estimate). */
    treadMm?: number | null;
  }[];
  fleetCpk: string | null;
  runDate: string;
}

export interface VehicleDocumentsRollupContext {
  /** Vehicle documents in the organisation expiring within the next 30 days. */
  docCount: number;
  /** "Insurance on MH12AB1234 — 2026-10-05; …" for the email template. */
  docList: string;
  runDate: string;
}

export interface OrganizationApprovedContext {
  orgName: string;
}

export interface OrganizationSignupReceivedContext {
  orgName: string;
}

export interface OrganizationNotApprovedContext {
  orgName: string;
  /** The reviewer's deny reason, sent verbatim (organization.decisionReason). */
  reason: string;
}

export interface TeamMemberInvitedContext {
  /** The invited user — the recipient. */
  userId: string;
  inviterName: string;
  orgName: string;
  /** What they can do, e.g. "manage load requisitions and create customers". */
  capabilitySummary: string;
  /** Set by the trigger worker on the 24-hour reminder. */
  isReminder?: boolean;
}

export interface AccessChangedContext {
  /** The user whose access changed — the recipient. */
  userId: string;
  adminUserId: string;
  /** Effective permission keys before the first change of the burst (see access-change.ts). */
  baselinePermissions: string[];
  // Filled in by the context resolver right before sending (access-change.ts):
  adminName?: string;
  orgName?: string;
  addedCapabilities?: string;
  removedCapabilities?: string;
  removedCount?: number;
}

export interface AccessRemovedContext {
  /** The removed user — LS_N_0007's main recipient (already soft-deleted when this sends). */
  userId: string;
  /** Their name, for the admin's confirmation. */
  userName: string;
  /** The org admin who removed them — the confirmation's recipient. */
  adminUserId: string;
  adminName: string;
  orgName: string;
  /** Where their open work went. Org users hold no loads of their own yet, so this is the
   *  removing admin's name. */
  reassignedTo: string;
}

/** LS_N_0006's two optional sentences — also sent whole to the email template as access_summary,
 *  since a template can't drop a sentence when its list is empty. */
function accessChangeSentences({
  addedCapabilities,
  removedCapabilities,
  removedCount,
}: AccessChangedContext): string {
  const sentences: string[] = [];
  if (addedCapabilities) sentences.push(`You can now ${addedCapabilities}.`);
  if (removedCapabilities) {
    const removed = removedCapabilities.charAt(0).toUpperCase() + removedCapabilities.slice(1);
    sentences.push(
      `${removed} ${(removedCount ?? 0) > 1 ? 'are' : 'is'} no longer available to you.`,
    );
  }
  return sentences.join(' ');
}

/** Master record types with a pending → approve flow (LS_N_0009/0010). Transporters and
 *  products have none (products' was removed 28 Nov). */
export type MasterKind = 'vehicle' | 'driver' | 'loading_point' | 'customer';

export const MASTER_KIND_LABELS: Record<MasterKind, string> = {
  vehicle: 'Vehicle',
  driver: 'Driver',
  loading_point: 'Loading point',
  customer: 'Customer',
};

/** Suggested frontend routes — the frontend owns routing, so every notification also carries
 *  record_kind + record_id for it to build its own link. */
const MASTER_RECORD_PATHS: Record<MasterKind, string> = {
  vehicle: '/masters/vehicles',
  driver: '/masters/drivers',
  loading_point: '/masters/loading-points',
  customer: '/customers',
};
const APPROVALS_PATH = '/settings/approvals';

/** Who can approve a kind — mirrors the route gates on approve/reject: masters.approve for the
 *  three masters, customers.approve for customers. */
export function masterApprovers(kind: MasterKind): { permission: string } {
  return { permission: kind === 'customer' ? CUSTOMERS_APPROVE : MASTERS_APPROVE };
}

export interface MasterApprovalRequestedContext {
  kind: MasterKind;
  recordId: string;
  /** The record as people know it — registration number, driver name, title, etc. */
  masterValue: string;
  createdByUserId: string;
  /** Filled in by the context resolver (master-approvals.ts). */
  userName?: string;
}

export interface MasterApprovalsWaitingContext {
  /** The approver — the recipient. */
  userId: string;
  /** Filled in by the context resolver: records still pending that they can approve. */
  waitingCount?: number;
}

export interface MasterApprovedContext {
  kind: MasterKind;
  recordId: string;
  masterValue: string;
  /** The creator — the recipient. */
  createdByUserId: string;
  approvedByUserId: string;
  /** Filled in by the context resolver (master-approvals.ts). */
  adminName?: string;
}

export interface MasterRejectedContext {
  kind: MasterKind;
  recordId: string;
  masterValue: string;
  /** The creator — the recipient. */
  createdByUserId: string;
  rejectedByUserId: string;
  /** The reviewer's rejection reason, as typed. */
  reason: string;
  /** Filled in by the context resolver (master-approvals.ts). */
  adminName?: string;
}

export interface VahanUnverifiedContext {
  vehicleId: string;
  vehicleNo: string;
  /** Who added the vehicle — notified alongside compliance.manage holders. */
  createdByUserId: string | null;
}

export interface OrganizationDocumentPendingContext {
  orgName: string;
  /** Human-readable name of the exact document, e.g. "GST certificate". */
  docType: string;
  documentId: string;
  /** Set by the trigger worker on the 48-hour reminder. */
  isReminder?: boolean;
}

export interface DriverLinkContext {
  /** masters.drivers id — set for join requests and accepted invites (the inbox card links to
   *  the driver). */
  driverId?: string;
  driverName: string;
  phoneNumber: string;
}

/** What load-alerts.ts's resolver reads off a load for every load-event card. Optional because
 *  the trigger site only queues the ids; the resolver fills the rest before sending. */
export interface LoadSummary {
  loadId: string;
  loadCode?: string;
  vehicleNo?: string | null;
  /** "Ludhiana to Bhiwandi"; null when neither end has a city. */
  route?: string | null;
  transporterName?: string | null;
  consignee?: string | null;
}

export interface EwayBillExpiryContext extends LoadSummary {
  /** The generation this alert is for — a regenerated bill makes this one stale (ISO). */
  generatedAt: string;
  expiresAt: string;
  ewayBillNumber?: string | null;
  destination?: string | null;
  /** Tracking's projected arrival (ISO); null when tracking has no ETA yet (no GPS / route). */
  etaAt?: string | null;
  /** Which LS_N_0084 check this is (12 h or 4 h before expiry). */
  step?: EwayBillAlertStep;
  createdBy?: string | null;
}

/** LS_N_0024 — what the load looked like when loading was confirmed. */
/** call.reminder — the reminder set on a logged call (Log a call, spec p.36), to the caller. */
export interface CallReminderContext {
  callId: string;
  loadId: string;
  userId: string;
  /** The reminder time it was queued for (ISO) — a changed or closed reminder makes it stale. */
  reminderAt: string;
  // Filled in by the resolver:
  loadCode?: string | null;
  notes?: string | null;
  parties?: string[];
}

/** LS_N_0069 (in app) — a load memo version for the shipper account to accept; the same context
 *  serves the P1 reminder 20 minutes before it expires. */
export interface MemoToAcceptContext extends LoadSummary {
  memoId: string;
  version: number;
  /** When this memo version expires (ISO). */
  expiresAt: string;
  // Filled in by the resolver:
  driverName?: string | null;
  driverPhone?: string | null;
  dlNo?: string | null;
  /** "45,000". */
  price?: string | null;
}

/** LS_N_0070 (in app) — a memo expired unanswered; also MEMO-01 Not available (the truck on it
 *  is no longer free). The resolver fills the truck from the memo. */
export interface MemoTimedOutContext extends LoadSummary {
  memoId: string;
}

/** LS_N_0072 — the trip started for the loading point. */
export interface TripStartedContext extends LoadSummary {
  /** When it started (ISO) — the stage move's time. */
  startedAt: string;
  // Filled in by the resolver:
  loadingPoint?: string | null;
  createdBy?: string | null;
}

/** LS_N_0101 — the shipper cancelled the load (or Super Admin approved the request). */
export interface LoadCancelledContext extends LoadSummary {
  /** When it was cancelled (ISO) — the stage move's time. */
  cancelledAt: string;
  /** Who cancelled it, when known (the stage move's actor). */
  cancelledBy?: 'shipper' | 'loadsmart';
  /** The reason's label, when known. */
  reason?: string | null;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0071 — the shipper accepted the load memo: the truck is assigned. */
export interface TruckAssignedContext extends LoadSummary {
  memoId: string;
  // Filled in by the resolver:
  driverName?: string | null;
  driverPhone?: string | null;
  createdBy?: string | null;
}

/** LS_N_0104 — the contracted transporter rejected the indent; IND-01 — it accepted (truck number
 *  in). */
export interface IndentTransporterContext extends LoadSummary {
  transporterId?: string | null;
  // Filled in by the resolver:
  agreedFreight?: string | null;
}

/** LS_N_0066 — a market-fleet or indent load was posted. */
export interface LoadPostedContext extends LoadSummary {
  /** When the load was posted (ISO). */
  postedAt: string;
  // Filled in by the resolver:
  origin?: string | null;
  destination?: string | null;
  /** When the truck must report at the loading point (ISO); null when the load has none. */
  reportingAt?: string | null;
}

/** LS_N_0138 — no truck confirmed yet. */
export interface NoTruckYetContext extends LoadSummary {
  reportingAt: string;
  closesAt: string;
}

/** LS_N_0137 — the rate agreed with the shipper on a call. */
export interface CallRateAgreedContext extends LoadSummary {
  /** The agreed trip total, in rupees. */
  price: string;
  /** When Placement recorded it (ISO). */
  agreedAt: string;
}

/** LS_N_0139 — Placement changed the reporting time, as agreed with the shipper on a call. */
export interface ReportingChangedContext extends LoadSummary {
  /** The new reporting time (ISO). */
  reportingAt: string;
  /** When bidding now closes (ISO). */
  closesAt: string;
}

/** load.stage_changed — a stage without a notification of its own (STAGE_CHANGED_CARD_LABELS). */
export interface StageChangedContext extends LoadSummary {
  stage: LoadStatus;
  /** When the load moved (ISO). */
  changedAt: string;
}

/** LS_N_0086 — the truck reached the unloading point; the shipper uploads the POD. */
export interface UploadPodContext extends LoadSummary {
  /** When the truck reached the unloading point (ISO). */
  arrivedAt: string;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0096 — the load is delivered; the shipper uploads the transporter's invoice. */
export interface UploadInvoiceContext extends LoadSummary {
  /** When the load reached Delivered (ISO). */
  deliveredAt: string;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0097 — the transporter's invoice is uploaded; the shipper records the payment to it. */
export interface RecordPaymentContext extends LoadSummary {
  /** When the invoice was uploaded (ISO). */
  invoiceAt: string;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0091 — Receivables tapped "Remind shipper" on a due or overdue Loadsmart invoice. */
export interface PaymentReminderContext extends LoadSummary {
  invoiceId: string;
  invoiceNumber: string;
  /** What is still open on the invoice, "₹1,25,000". */
  amount: string;
  /** Due date, YYYY-MM-DD. */
  dueDate: string | null;
  /** Whole days past the due date; 0 when it is due today or not yet due. */
  daysOverdue: number;
  /** When Receivables tapped Remind (epoch ms): each tap is its own card. */
  remindedAt: number;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0079 — the carrier advance is paid, so the shipper owes Loadsmart its advance. */
export interface LoadsmartAdvanceDueContext extends LoadSummary {
  /** What is still open on the advance, "₹1,25,000". */
  amount: string;
  /** Due date, YYYY-MM-DD (the loading date plus the shipper's advance days). */
  dueDate: string;
  /** Whole days past the due date; 0 when it is due today or not yet due. */
  daysOverdue: number;
  /** When Receivables tapped Remind (epoch ms); null on the first send, on creation. */
  remindedAt: number | null;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0088 — Tracking approved the POD of a Loadsmart load with an issue noted. */
export interface DeliveryIssueContext extends LoadSummary {
  /** What the POD notes: shortage, damage, wet, both, pilferage; null reads as "POD remark". */
  issueType?: string | null;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0087 — Tracking approved the POD of a Loadsmart load with nothing noted. */
export interface DeliveredContext extends LoadSummary {
  /** When the load reached Delivered without issues (ISO). */
  deliveredAt: string;
  // Filled in by the resolver:
  /** The POD's front and back in storage; attached to the email. */
  podFileKeys?: string[];
  createdBy?: string | null;
}

/** LS_N_0095 — an own-transporter load was delivered; the shipper waits for the original POD. */
export interface WaitingOriginalPodContext extends LoadSummary {
  /** When the load reached Delivered (ISO). */
  deliveredAt: string;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0092 — Payables sent the original POD on to the shipper who needs the hard copy. */
export interface OriginalPodSentContext extends LoadSummary {
  /** Show the card only: send nothing outside the app. */
  inAppOnly?: boolean;
  courierName: string | null;
  docketNumber: string | null;
  /** When it was sent (ISO). */
  sentAt: string;
  /** Set on the 5-day reminder. */
  reminder?: boolean;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0089 — Customer support marked the claim resolved; the shipper is asked to accept. */
export interface AcceptResolutionContext extends LoadSummary {
  claimId: string;
  resolvedAt: string;
  /** Set on the 24 h / 72 h reminders. */
  hours?: number;
  // Filled in by the resolver:
  issueType?: string | null;
  resolutionSummary?: string | null;
  createdBy?: string | null;
}

/** LS_N_0090 — Receivables issued the shipper's invoice (Loadsmart loads). */
export interface InvoiceReadyContext extends LoadSummary {
  /** Show the card only: send nothing outside the app. */
  inAppOnly?: boolean;
  invoiceId: string;
  /** "LSI-10042". */
  invoiceNumber: string;
  /** What the shipper pays on it (the balance after the advance), "₹1,25,000". */
  amount: string;
  /** Due date, YYYY-MM-DD (receipt date + credit days). */
  dueDate: string | null;
  /** The invoice PDF in storage; attached to the email. */
  invoiceFileKey?: string | null;
  /** The POD as one PDF in storage; attached to the email (null when it could not be built). */
  podFileKey?: string | null;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0098 — the load reached Closed: everything is settled. */
export interface LoadClosedContext extends LoadSummary {
  /** When the load closed (ISO). */
  closedAt: string;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0093 — Receivables matched a payment to the shipper's advance or invoice. */
export interface PaymentMatchedContext extends LoadSummary {
  /** Show the card only: send nothing outside the app. */
  inAppOnly?: boolean;
  /** The receipt (invoice) or load payment (advance) that was matched: one card per payment. */
  paymentId: string;
  /** "₹1,25,000". */
  amount: string;
  /** What it was matched to: "invoice INV-0042" or "the advance". */
  matchedTo: string;
  /** Where the money was matched (invoice receipt or advance). */
  paymentKind: 'advance' | 'invoice';
  /** When it was matched (ISO). */
  matchedAt: string;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** The sends LS_N_0078 makes for one charge: at once, then after 6 hours and the next day. */
export const CHARGE_TO_APPROVE_STEPS = ['first', '6h', '1d'] as const;
export type ChargeToApproveStep = (typeof CHARGE_TO_APPROVE_STEPS)[number];

/** LS_N_0102 — the driver on a running load was replaced. */
export interface DriverChangedContext extends LoadSummary {
  /** When it changed (ISO) — one card per change. */
  changedAt: string;
  oldDriverName: string | null;
  newDriverName: string | null;
  newDriverPhone: string;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0076 — Tracking issued the e-LR on a Loadsmart load, or edited it. */
export interface ElrReadyContext extends LoadSummary {
  /** The e-LR number (LSLR-000123). */
  elrNumber: string;
  /** The e-LR's revision: 1 for the issue, then one per edit — one card per revision. */
  revision: number;
  /** The e-LR PDF of this revision. */
  fileKey: string;
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0100 — Placement marked the truck cancelled on a Loadsmart load. */
export interface TruckCancelledContext extends LoadSummary {
  /** One card per cancellation. */
  cancellationId: string;
  /** The truck that came off (the load no longer names it). */
  vehicleNumber: string | null;
  /** `reopen`: the load is back at Created; otherwise at Bids received. */
  next: 'new_truck' | 'reopen';
  // Filled in by the resolver:
  createdBy?: string | null;
}

/** LS_N_0078 — Tracking added a charge the shipper master does not pre-approve. */
export interface ChargeToApproveContext extends LoadSummary {
  chargeId: string;
  /** Which send this is. */
  step: ChargeToApproveStep;
  // Filled in by the resolver:
  /** "Extra labour". */
  chargeHead?: string;
  /** Rupees, unformatted ("1200.00"). */
  amount?: string;
  remark?: string | null;
  createdBy?: string | null;
}

/** Loadsmart answered the shipper's question on a charge — the charge is back for a decision. */
export interface ChargeQueryAnsweredContext extends LoadSummary {
  chargeId: string;
  /** The shipper user who asked. */
  queriedBy: string;
  /** "Extra labour", from the charge head. */
  chargeLabel: string;
  /** "₹800". */
  amount: string;
  reply: string;
}

/** LS_N_0068 — Loadsmart's bid the shipper accepted. */
export interface LoadsmartBidAcceptedContext extends LoadSummary {
  bidId: string;
  /** When the shipper accepted it (ISO). */
  acceptedAt: string;
}

/** LS_N_0067 — Loadsmart's bid to the shipper (in app). */
export interface LoadsmartBidContext extends LoadSummary {
  bidId: string;
  // Filled in by the resolver:
  price?: string | null;
  truckType?: string | null;
}

/** LS_N_0103 — bids received on a load (in app). */
export interface BidsReceivedContext extends LoadSummary {
  bidId: string;
  // Filled in by the resolver:
  bidCount?: number;
  bestRate?: string | null;
  /** Loadsmart's bid is on top (the lowest). */
  loadsmartOnTop?: boolean;
}

/** BID-S1 — bidding closes in 15 minutes (in app). */
export interface BiddingClosingContext extends LoadSummary {
  /** When bidding closes (ISO). */
  closesAt: string;
  // Filled in by the resolver:
  bidCount?: number;
  bestRate?: string | null;
}

/** BID-S2 — bidding closed with no bid accepted (in app), and its reminder. */
export interface BiddingClosedContext extends LoadSummary {
  step: 'close' | 'reminder';
  /** When the truck must report (ISO). */
  reportingAt: string;
  // Filled in by the resolver:
  bidCount?: number;
  bestRate?: string | null;
}

/** NEG-02 — the transporter answered the shipper's counter with his own price (in app). */
export interface TransporterRepliedContext extends LoadSummary {
  bidId: string;
  // Filled in by the resolver:
  price?: string | null;
  counter?: string | null;
  /** The transporter's last price — one card per price he sends. */
  priceValue?: string | null;
}

/** LS_N_0077 — the load moved to Loaded (papers in, or approved by Tracking). */
export interface VehicleLoadedContext extends LoadSummary {
  /** When the load moved to Loaded (ISO). */
  loadedAt: string;
  // Filled in by the resolver:
  loadingPoint?: string | null;
  createdBy?: string | null;
}

/** LS_N_0021 — queued by the trip-timing sweep (trip-timing.ts) for one step of the ladder. */
export interface VehicleNotReportedContext extends LoadSummary {
  /** When the vehicle was due at the loading point (ISO). */
  reportingAt: string;
  /** 0, 1, 2 — the 60 min / 3 h / 5 h alert; org admins join from step 1. */
  step: number;
  // Filled in by the resolver:
  origin?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  isOwnFleet?: boolean;
  createdBy?: string | null;
  lateMinutes?: number;
  /** From tracking's last position for the vehicle, when it has one. */
  lastSeenPlace?: string | null;
  distanceAwayKm?: number | null;
}

/** LS_N_0075 (own routes) / LS_N_0074 (Loadsmart loads) — from the manual
 *  "Reached" step or tracking's geofence arrival (10 minutes inside). */
export interface VehicleReachedPickupContext extends LoadSummary {
  /** When the vehicle reached the loading point (ISO). */
  arrivedAt: string;
  // Filled in by the resolver:
  /** Own transporter, indent or own fleet — LS_N_0075's copy. */
  ownRoute?: boolean;
  /** A Loadsmart load — LS_N_0074's copy. */
  loadsmart?: boolean;
  loadingPoint?: string | null;
  createdBy?: string | null;
  origin?: string | null;
  reportingAt?: string | null;
  freeTimeEndsAt?: string | null;
}

/** LS_N_0023 — queued by the trip-timing sweep for each 4-hour step of detention. */
export interface DetentionAtLoadingContext extends LoadSummary {
  /** When the vehicle reached the loading point (ISO) — the detention clock's start. */
  arrivedAt: string;
  /** 0 at the free-time boundary, then one per DETENTION_REPEAT_HOURS. */
  step: number;
  // Filled in by the resolver:
  origin?: string | null;
  hoursAtOrigin?: number;
  freeHours?: number;
  /** "₹2,000" — billable hours beyond the free time × the rate. */
  amount?: string;
  ratePerHour?: string;
}

/** LS_N_0031 — from the manual "Reached delivery point" step or tracking's geofence entry. */
export interface VehicleReachedDropContext extends LoadSummary {
  /** When the vehicle reached the delivery point (ISO). */
  arrivedAt: string;
  // Filled in by the resolver:
  /** End of the promised delivery day, IST (ISO); null when the load has no promised date. */
  promisedAt?: string | null;
  freeTimeEndsAt?: string | null;
}

/** Tracking's drop-geofence entry: the vehicle is at the delivery point's gate, not yet arrived. */
export interface VehicleNearingDropContext extends LoadSummary {
  /** When the vehicle entered the drop's geofence (ISO). */
  enteredAt: string;
  // Filled in by the resolver:
  destination?: string | null;
  createdBy?: string | null;
}

/** Tracking's "Detention detected": inside the loading or unloading geofence for more than the
 *  detention time. */
export interface DetentionDetectedContext extends LoadSummary {
  point: 'loading' | 'unloading';
  /** When the vehicle entered the geofence (ISO), when tracking knows it. */
  enteredAt: string | null;
  /** When the detention time was passed (ISO). */
  detectedAt: string;
  // Filled in by the resolver:
  place?: string | null;
  hoursInside?: number;
}

/** LS_N_0032 — queued by the trip-timing sweep for each 4-hour step of unloading detention. */
export interface DetentionAtUnloadingContext extends LoadSummary {
  /** When the vehicle reached the delivery point (ISO) — the detention clock's start. */
  arrivedAt: string;
  /** 0 at the free-time boundary, then one per DETENTION_REPEAT_HOURS. */
  step: number;
  // Filled in by the resolver:
  destination?: string | null;
  hoursAtDestination?: number;
  freeHours?: number;
  /** "₹2,000" — billable hours beyond the free time × the rate. */
  amount?: string;
}

/** LS_N_0033 — queued on the E-POD (now, and once more after TRIP_COMPLETED_FALLBACK_MS) and on
 *  tracking's exit from the delivery point; the resolver sends it once both have happened. */
export interface TripCompletedContext extends LoadSummary {
  /** The post-E-POD retry: complete even though tracking never saw the vehicle leave. */
  fallback?: boolean;
  // Filled in by the resolver:
  createdBy?: string | null;
  quantityTonnes?: string | null;
  /** When the vehicle left the delivery point (ISO); null when tracking never saw it leave. */
  departedAt?: string | null;
}

/** "26 h" reads badly for a late delivery: "1 day 2 h" / "2 days" / else durationOf. */
function delayOf(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const days = Math.floor(total / 1440);
  if (!days) return durationOf(total);
  const hours = Math.floor((total % 1440) / 60);
  return `${days} ${days === 1 ? 'day' : 'days'}${hours ? ` ${hours} h` : ''}`;
}

/** " Check with Ramesh on 98765 00000" style driver line; '' when neither is known. */
/** LS_N_0081's card (first ask and reminder): Add contact opens the load's contacts. */
function addReceiverContent(
  context: AddReceiverContext,
): ReturnType<NotificationTypeDefinition<AddReceiverContext>['buildContent']> {
  const destination = context.destination ?? 'the destination';
  return {
    title: "Add the receiver's contact",
    body: `We'll send the receiver the truck details and live link. Add a name and number for ${destination}.`,
    highlights: [destination],
    metadata: {
      ...loadMetadataOf(context),
      cta_label: 'Add contact',
      cta_path: `/loads/${context.loadId}`,
    },
  };
}

function driverContactOf(name?: string | null, phone?: string | null): string {
  if (name && phone) return `${name} on ${phone}`;
  return name ?? phone ?? '';
}

/** "45 min" / "1 h 20 min" / "3 h". */
function durationOf(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/** LS_N_0026 — from tracking's `trip.departed_pickup` event (tracking-events.consumer.ts). */
export interface VehicleInTransitContext extends LoadSummary {
  /** When the vehicle left the loading point's geofence (ISO). */
  departedAt: string;
  // Filled in by the resolver:
  origin?: string | null;
  destination?: string | null;
  /** Tracking's projected arrival (ISO) and road km left; null when tracking has none yet. */
  etaAt?: string | null;
  remainingKm?: number | null;
  createdBy?: string | null;
}

/** LS_N_0081 — In-transit for unloading with no unloading contact or appointment on the load. */
export interface AddReceiverContext extends LoadSummary {
  /** When the load entered In-transit for unloading (ISO). */
  departedAt?: string;
  // Filled in by the resolver:
  destination?: string | null;
  createdBy?: string | null;
}

/** LS_N_0027 — queued from tracking's HALT-GPS alert (tracking-events.consumer.ts), one per
 *  step of VEHICLE_HALT_ALERT_STEPS. */
export interface VehicleHaltedContext extends LoadSummary {
  /** Tracking's HALT-GPS alert id — one halt. */
  haltAlertId: string;
  /** When the truck stopped (ISO). */
  haltStartedAt: string;
  /** Where the truck stopped (tracking's halt anchor). */
  anchorLat: number;
  anchorLng: number;
  /** Rest stop / toll plaza, when tracking itself tagged the halt; null otherwise. */
  stopPlaceKind?: HaltExpectedGeofenceType | null;
  /** The halt is tracked by SIM (HALT-SIM): its positions are coarse, so the "still at the same
   *  spot" check uses a wider radius. */
  sim?: boolean;
  /** '30m' — the one alert per halt (LS_N_0083). */
  step: VehicleHaltStep;
  // Filled in by the resolver:
  /** Tracking's place name for the truck's position, else "lat, lng". */
  location?: string | null;
  haltDurationMin?: number;
  driverName?: string | null;
  driverPhone?: string | null;
  createdBy?: string | null;
}

/** LS_N_0028 — from tracking's `trip.route_deviation` notice (tracking-events.consumer.ts): the
 *  truck has been over 15 km off every planned route for 45 min and is heading away from the drop. */
export interface RouteDeviationContext extends LoadSummary {
  /** When this deviation began (ISO) — one notification per deviation. */
  deviationStartedAt: string;
  /** How far off the route the truck was when it qualified. */
  distanceOffKm: number;
  lat: number;
  lng: number;
  // Filled in by the resolver:
  /** Tracking's place name for the truck's position, else "lat, lng". */
  location?: string | null;
  revisedEtaAt?: string | null;
  deviationDurationMin?: number;
  driverName?: string | null;
  driverPhone?: string | null;
}

/** LS_N_0029 — from tracking's `trip.signal_lost` notice: no position for 4 h, 12 h, then daily. */
export interface TrackingSignalLostContext extends LoadSummary {
  /** '4h' | '12h' | 'day_1', 'day_2', … — one notification per step of one silence. */
  step: string;
  /** The last position (ISO) — or when the trip started running, if none since. */
  lastSeenAt: string;
  lastLat: number | null;
  lastLng: number | null;
  // Filled in by the resolver:
  lastLocation?: string | null;
  hoursSince?: number;
  destination?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
}

/** From tracking's DELAY-SIM alert (`alert.opened`): the projected delivery is late, or already is. */
export interface SimDelayContext extends LoadSummary {
  alertId: string;
  /** Projected delay past the promised time, in minutes (at least the time already late). */
  delayMin: number;
  /** Past the promised time already (not just projected). */
  alreadyLate: boolean;
  severity: 'warning' | 'critical';
  // Filled in by the resolver:
  destination?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
}

/** From tracking's DEV-SIM alert (`alert.opened`): SIM pings show the truck off its planned route. */
export interface SimRouteDeviationContext extends LoadSummary {
  alertId: string;
  /** When the deviation began (ISO): the first ping outside the corridor. */
  deviationStartedAt: string;
  /** Furthest distance from the route seen so far. */
  distanceOffKm: number;
  lat: number;
  lng: number;
  // Filled in by the resolver:
  location?: string | null;
  destination?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
}

/** From tracking's NIGHT-SIM alert (`alert.opened`): SIM pings show the vehicle driving at night. */
export interface SimNightDrivingContext extends LoadSummary {
  alertId: string;
  /** When the night drive began (ISO): the earlier ping of the first moving pair. */
  startedAt: string;
  // Filled in by the resolver:
  destination?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
}

/** From tracking's INACT-SIM alert (`alert.opened`): no SIM location for the rule's 60 min. */
export interface SimTrackingInactiveContext extends LoadSummary {
  /** Tracking's INACT-SIM alert id — one silence. */
  alertId: string;
  /** The last SIM ping (ISO). */
  lastSeenAt: string;
  /** The silence limit that was crossed, in minutes (60). */
  thresholdMin: number;
  /** `phone_unreachable` (phone off / no coverage) or `vendor_error` (the provider's poll failed). */
  reason: 'phone_unreachable' | 'vendor_error';
  // Filled in by the resolver:
  destination?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
}

/** LS_N_0030 — from tracking's `trip.delivery_late` notice: the projected delay passed the
 *  company's limit (org setting, default one day); again each time the delay doubles. */
export interface DeliveryLateContext extends LoadSummary {
  /** 1 for the first notice on this load, 2 once the delay doubled, … */
  sequence: number;
  delayMin: number;
  /** Tracking's projected arrival (ISO); null when it has no fresh ETA (already past promised). */
  etaAt: string | null;
  promisedAt: string;
  // Filled in by the resolver:
  destination?: string | null;
  createdBy?: string | null;
}

export interface PodUploadedContext extends LoadSummary {
  /** Identifies this upload — a resubmission after rejection is a new alert (ISO). */
  uploadedAt: string;
  receiverName?: string | null;
  quantityReceived?: string | null;
  tonnesShort?: string | null;
  shortageOrDamage?: string | null;
  // LS_N_0038, filled in by the resolver:
  createdBy?: string | null;
  driverName?: string | null;
  lrNumber?: string | null;
  origin?: string | null;
  destination?: string | null;
  /** "₹28,000" — the transporter's balance this POD holds up (freight minus advance); null for
   *  own-fleet loads, no agreed freight, or a balance already paid. */
  balanceAmount?: string | null;
}

/** LS_N_0039 — queued by the trip-timing sweep POD_PENDING_ALERT_HOURS into a wait for the POD. */
export interface PodPendingContext extends LoadSummary {
  /** When the wait started (ISO): the arrival at the delivery point, or the E-POD's rejection. A
   *  new arrival or rejection makes this one stale. */
  since: string;
  /** Index into POD_PENDING_ALERT_HOURS — the last step goes to org admins only. */
  step: number;
  // Filled in by the resolver:
  /** The E-POD was rejected and hasn't been re-uploaded (the wait runs from the rejection). */
  rejected?: boolean;
  hoursSince?: number;
  createdBy?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  /** "₹24,000" — the transporter's freight; null for own-fleet loads or no agreed freight. */
  amount?: string | null;
}

/** LS_N_0040 (rejected) / LS_N_0041 (accepted) — queued by LoadService.reviewPod. */
export interface PodReviewedContext extends LoadSummary {
  /** The review this alert is for (ISO podReviewedAt) — a later review makes it stale. */
  reviewedAt: string;
  // Filled in by the resolver:
  createdBy?: string | null;
  verifierName?: string | null;
  reason?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  lrNumber?: string | null;
  /** "₹24,000" — the transporter's freight; null for own-fleet loads or no agreed freight. */
  amount?: string | null;
  /** A market load whose transporter balance isn't paid yet (LS_N_0041). */
  balanceDue?: boolean;
}

/** LS_N_0034 — queued on the E-POD (once), and by the trip-timing sweep CLAIM_REMINDER_DAYS_BEFORE
 *  days before the claim window closes (`reminder`). */
export interface ShortageRecordedContext extends LoadSummary {
  reminder?: boolean;
  // Filled in by the resolver:
  createdBy?: string | null;
  /** A shortage was recorded; `shortTonnes` is how much ("0.5"), when the E-POD says. */
  shortage?: boolean;
  shortTonnes?: string | null;
  /** Damage (or wet cargo) was recorded. */
  damaged?: boolean;
  lrNumber?: string | null;
  /** "₹3,000" — MT short × the cargo value per MT; null when either is unknown. */
  claimValue?: string | null;
  claimWindowDays?: number;
  /** When the claim window closes (ISO). */
  claimDeadline?: string;
}

/** LS_N_0037 — queued when a driver reports an accident, road block, police check, strike, bad
 *  weather or another problem (breakdown-alerts.ts). */
export interface DriverProblemReportedContext extends LoadSummary {
  issueId: string;
  // Filled in by the resolver (breakdown-alerts.ts) from the report and its trip:
  category?: LoadIssueCategory;
  driverName?: string | null;
  driverPhone?: string | null;
  location?: string | null;
  /** When the driver reported it (ISO). */
  reportedAt?: string;
  driverNote?: string | null;
  /** The report's expected delay; null until something estimates it. */
  etaImpactMinutes?: number | null;
}

/** "No tracking means alerts": 2 h and 1 h before the pickup or the drop ETA, while the truck
 *  hasn't been marked there yet. */
export interface LoadArrivalReminderContext extends LoadSummary {
  /** 120 or 60. */
  leadMinutes: number;
  /** The pickup time or drop ETA the reminder counts down to (ISO). */
  dueAt: string;
  // Filled in by the pickup resolver (LS_N_0073):
  driverPhone?: string | null;
  createdBy?: string | null;
}

/** Loadsmart's invoice falling due — the shipper's finance team is reminded before the date. */
export interface InvoiceDueContext extends LoadSummary {
  invoiceNumber: string;
  /** "₹1,23,456.00" */
  balanceDue: string;
  /** YYYY-MM-DD */
  dueDate: string;
}

/** LS_N_0094 — the load reached Loaded; the advance to the transporter is to be recorded. */
export interface AdvanceDueContext extends LoadSummary {
  createdBy?: string | null;
  advancePercentage?: string | null;
  /** "₹41,797"; null when the load has no agreed freight yet. */
  amount?: string | null;
  bankName?: string | null;
  accountLast4?: string | null;
}

/** LS_N_0050 — queued after every assignment; the resolver sends it only for a confirmed mismatch
 *  (licence-check.ts). */
export interface LicenceMismatchContext extends LoadSummary {
  /** Identifies the assignment — a reassignment is checked afresh (ISO). */
  assignedAt: string;
  // Filled in by the resolver:
  driverName?: string | null;
  licenceClass?: string | null;
  grossVehicleWeightKg?: number | null;
  needsTransportClass?: boolean;
  needsHazmatEndorsement?: boolean;
  hazardousProducts?: string[];
}

/** LS_N_0016 — queued with the assignment-time check's result; the rest is read off the load at
 *  send time (load-alerts.ts). */
export interface VehicleAssignedContext extends LoadSummary {
  /** Identifies this assignment (ISO). */
  assignedAt: string;
  /** Whether the masters had the vehicle / driver to check — a typed-in market vehicle or driver
   *  that isn't on file can't be. */
  vehicleChecked: boolean;
  driverChecked: boolean;
  /** The truck passed VAHAN (an accepted bid's truck): said as verified, matching the bid card's
   *  Verified mark. */
  vehicleVerifiedOnVahan?: boolean;
  isOwnFleet?: boolean;
  driverName?: string | null;
  driverPhone?: string | null;
  origin?: string | null;
  /** "17 Oct" / "17 Oct, 14:30" — the pickup; no reporting time is captured on a load yet. */
  reportingTime?: string | null;
  /** The user who created the load — notified alongside trip.track holders. */
  createdBy?: string | null;
}

/** LS_N_0017 — the refused assignment, as queued (nothing was saved), plus what the resolver
 *  reads at send time. */
export interface AssignmentComplianceFailedContext {
  /** When the assignment was refused (ISO). */
  blockedAt: string;
  /** Market Load Assignment. */
  loadId?: string | null;
  /** Own-fleet Dispatch Planning. Neither id → own-fleet Post a load. */
  requisitionId?: string | null;
  vehicleNo: string;
  vehicleId?: string | null;
  driverId?: string | null;
  driverName?: string | null;
  subject: AssignmentComplianceSubject;
  docType: string;
  expiryDate: string;
  transporterName?: string | null;
  origin?: string | null;
  destination?: string | null;
  /** Post a load's pickup time (ISO). */
  pickupAt?: string | null;
  // Filled in by the resolver:
  /** The load's or requisition's code. */
  referenceCode?: string | null;
  route?: string | null;
  reportingTime?: string | null;
}

/** One blocked assignment — the same vehicle refused for the same load/requisition/post for the
 *  same reason. Keys trigger dedupe and the "already alerted in the last hour" check. */
export function assignmentBlockKeyOf(context: AssignmentComplianceFailedContext): string {
  const target = context.loadId ?? context.requisitionId ?? 'post';
  const plate = context.vehicleNo.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return `${target}-${plate}-${context.subject}`;
}

/** LS_N_0016's "Compliance checked and clear." — says what couldn't be checked rather than
 *  claiming a clear result for a typed-in vehicle or driver that isn't in the masters.
 *  Market, indent and Loadsmart trucks and drivers come from the transporter, so they are never in
 *  the shipper's fleet or driver list: those loads say what VAHAN found and never mention the
 *  lists. Empty when there is nothing to say. */
function assignmentComplianceSentenceOf(context: VehicleAssignedContext): string {
  const hasDriver = Boolean(context.driverName || context.driverPhone);
  if (!context.isOwnFleet) {
    return [
      context.vehicleVerifiedOnVahan ? 'Truck verified on VAHAN.' : null,
      hasDriver ? null : 'The driver is named with the load memo.',
    ]
      .filter(Boolean)
      .join(' ');
  }
  if (context.vehicleChecked && (context.driverChecked || !hasDriver)) {
    return 'Compliance checked and clear.';
  }
  if (context.vehicleChecked) {
    return "Vehicle documents checked and clear. The driver isn't in your driver list, so their licence wasn't checked.";
  }
  if (context.driverChecked) {
    return "Driver's licence checked and clear. The vehicle isn't in your fleet list, so its documents weren't checked.";
  }
  return "The vehicle isn't in your fleet list, so its documents weren't checked.";
}

/** "HH:MM" in India time. */
const formatIndiaTime = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));

/** "21 Oct" in India time. */
const formatIndiaDate = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
  }).format(new Date(iso));

/** LS_N_0037's "{{issue_type}}" — how a driver's report reads in "Ramesh reported … on LD-1001". */
const DRIVER_PROBLEM_LABELS: Record<LoadIssueCategory, string> = {
  accident: 'an accident',
  road_blocked: 'a road block',
  police_rto_check: 'a police/RTO check',
  strike: 'a strike',
  weather: 'bad weather',
  other: 'a problem',
  breakdown: 'a breakdown',
  traffic_jam: 'a traffic jam',
  halt_rest_stop: 'a halt',
  flat_tyre: 'a flat tyre',
  no_entry: 'a no-entry stop',
  feeling_unwell: 'a health issue',
};

/** LS_N_0031's "{{early_late}}": "2 h early" / "1 day 3 h late" / "on time" against `due`. */
function earlyLateOf(at: string, due: string): string {
  const minutes = (new Date(at).getTime() - new Date(due).getTime()) / 60_000;
  if (Math.abs(minutes) < 1) return 'on time';
  return minutes < 0 ? `${delayOf(-minutes)} early` : `${delayOf(minutes)} late`;
}

/** Metadata every load-event card carries. */
/** LS_N_0069's in-app copy: "Accept the load memo" ("…updated…" for a new version), and the
 *  20-minute P1 reminder. */
function memoToAcceptContent(context: MemoToAcceptContext, reminder: boolean) {
  const loadName = context.loadCode ?? 'your load';
  const base = context.version > 1 ? 'Accept the updated load memo' : 'Accept the load memo';
  const driver = context.driverName ?? 'the driver';
  // "(9876543210, DL HR0619850034761)", leaving out what isn't known.
  const details = [context.driverPhone, context.dlNo ? `DL ${context.dlNo}` : null].filter(Boolean);
  const driverDetails = details.length ? ` (${details.join(', ')})` : '';
  return {
    title: reminder ? `${base}: 20 minutes left` : base,
    body: `Truck ${context.vehicleNo ?? '-'}, driver ${driver}${driverDetails}, ${context.price ?? '-'} for ${loadName}. The DL photo is in the memo. Accept by ${formatIndiaDateTime(context.expiresAt)} to confirm the truck.`,
    highlights: [loadName],
    metadata: {
      ...loadMetadataOf(context),
      memo_id: context.memoId,
      cta_label: 'Accept memo',
      secondary_cta_label: 'Reject memo',
      cta_path: `/loads/${context.loadId}`,
    },
  };
}

function loadMetadataOf(context: LoadSummary): Record<string, string> {
  return {
    load_id: context.loadId,
    load_code: context.loadCode ?? '',
    vehicle_no: context.vehicleNo ?? '',
    route: context.route ?? '',
    transporter_name: context.transporterName ?? '',
    consignee: context.consignee ?? '',
  };
}

/** " 0.50 t short." / " Damage reported." / "" for the POD card. */
function podExceptionSentenceOf(context: PodUploadedContext): string {
  if (context.tonnesShort && Number(context.tonnesShort) > 0) {
    return ` ${context.tonnesShort} t short.`;
  }
  switch (context.shortageOrDamage) {
    case 'both':
      return ' Shortage and damage reported.';
    case 'damage':
      return ' Damage reported.';
    case 'shortage':
      return ' Shortage reported.';
    default:
      return '';
  }
}

/** First word of the recipient's name for "Hi {{first_name}}" copy — the org-signup user's
 *  fullName is optional (saved in the onboarding user-details step), hence the fallback. */
function firstNameOf(fullName: string | null): string {
  return fullName?.trim().split(/\s+/)[0] || 'there';
}

function buildUploadPodContent(context: UploadPodContext) {
  const loadRef = context.loadCode ?? 'this load';
  return {
    title: `Upload the POD for ${loadRef}`,
    body: 'Front and back. Add a remark, even if nothing is noted.',
    highlights: [loadRef],
    metadata: {
      ...loadMetadataOf(context),
      arrived_at: context.arrivedAt,
      cta_label: 'Upload POD',
      cta_action: 'upload_pod',
      cta_path: `/loads/${context.loadId}`,
    },
  };
}

function buildUploadInvoiceContent(context: UploadInvoiceContext) {
  const loadRef = context.loadCode ?? 'this load';
  const transporter = context.transporterName ?? 'the transporter';
  return {
    title: `Upload ${transporter}'s invoice`,
    body: `Add the invoice they sent for ${loadRef} to move to payment.`,
    highlights: [transporter],
    metadata: {
      ...loadMetadataOf(context),
      delivered_at: context.deliveredAt,
      cta_label: 'Upload invoice',
      cta_action: 'upload_transporter_invoice',
      cta_path: `/loads/${context.loadId}`,
    },
  };
}

function buildRecordPaymentContent(context: RecordPaymentContext) {
  const loadRef = context.loadCode ?? 'this load';
  const transporter = context.transporterName ?? 'the transporter';
  return {
    title: `Record payment to ${transporter}`,
    body: `Add the amount and the UTR, payment advice or screenshot to close ${loadRef}.`,
    highlights: [transporter],
    metadata: {
      ...loadMetadataOf(context),
      invoice_at: context.invoiceAt,
      cta_label: 'Record payment',
      cta_action: 'record_payment',
      cta_path: `/loads/${context.loadId}`,
    },
  };
}

/** LS_N_0088 — how the POD's noted issue reads to the shipper ("Shortage", "POD remark"). */
/** LS_N_0092 — "Sent by <courier>, docket <no>. Mark it received when it reaches you." */
const buildOriginalPodSentContent = (context: OriginalPodSentContext) => {
  const sentBy = context.courierName ? `Sent by ${context.courierName}` : 'Sent by courier';
  const docket = context.docketNumber ? `, docket ${context.docketNumber}` : '';
  return {
    title: context.reminder ? 'Original POD: not marked received' : 'Original POD sent',
    body: `${sentBy}${docket}. Mark it received when it reaches you.`,
    highlights: [context.docketNumber ?? sentBy],
    metadata: {
      ...loadMetadataOf(context),
      courier_name: context.courierName ?? '',
      docket_number: context.docketNumber ?? '',
      cta_label: 'Mark received',
      cta_action: 'mark_original_pod_received',
      cta_path: `/loads/${context.loadId}`,
    },
  };
};

const DELIVERY_ISSUE_LABELS: Record<string, string> = {
  shortage: 'Shortage',
  damage: 'Damage',
  wet: 'Wet cargo',
  both: 'Shortage and damage',
  pilferage: 'Pilferage',
};
const deliveryIssueLabel = (issueType?: string | null) =>
  (issueType && DELIVERY_ISSUE_LABELS[issueType]) || 'POD remark';

/** LS_N_0089 — "Support has resolved the shortage issue on LD-1. Read it and accept, or reply." */
const buildAcceptResolutionContent = (context: AcceptResolutionContext) => {
  const issue = deliveryIssueLabel(context.issueType).toLowerCase();
  const loadRef = context.loadCode ?? 'your load';
  return {
    title: 'Accept the resolution',
    body: `Support has resolved the ${issue} issue on ${loadRef}. Read it and accept, or reply to support.`,
    highlights: [loadRef],
    metadata: {
      ...loadMetadataOf(context),
      issue_type: context.issueType ?? '',
      resolution_summary: context.resolutionSummary ?? '',
      cta_label: 'Accept resolution',
      cta_action: 'accept_resolution',
      cta_path: `/loads/${context.loadId}`,
      secondary_cta_label: 'Reply to support',
      secondary_cta_action: 'reply_to_support',
      secondary_cta_path: `/loads/${context.loadId}`,
    },
  };
};

/** LS_N_0091 — "Invoice LSI-1 is 3 days overdue", else "₹1,25,000 due on 12 Dec". */
const buildPaymentReminderContent = (context: PaymentReminderContext) => {
  const loadRef = context.loadCode ?? 'your load';
  const overdue = context.daysOverdue > 0;
  const dueLabel = context.dueDate ? formatIndiaDate(context.dueDate) : '';
  const days = `${context.daysOverdue} day${context.daysOverdue === 1 ? '' : 's'}`;
  return {
    title: overdue
      ? `Invoice ${context.invoiceNumber} is ${days} overdue`
      : `${context.amount}${dueLabel ? ` due on ${dueLabel}` : ' due'}`,
    body: `Invoice ${context.invoiceNumber} for ${loadRef}. Already paid? Record it so we can match it.`,
    highlights: [context.invoiceNumber, context.amount],
    metadata: {
      ...loadMetadataOf(context),
      invoice_id: context.invoiceId,
      invoice_number: context.invoiceNumber,
      amount: context.amount,
      due_date: context.dueDate ?? '',
      due_date_label: dueLabel,
      days_overdue: String(context.daysOverdue),
      cta_label: 'Record payment',
      cta_action: 'record_payment',
      cta_path: `/loads/${context.loadId}`,
    },
  };
};

/** LS_N_0079 — "Advance due: ₹1,25,000 by 12 Dec", else "Advance overdue by 3 days". */
const buildLoadsmartAdvanceDueContent = (context: LoadsmartAdvanceDueContext) => {
  const loadRef = context.loadCode ?? 'your load';
  const dueLabel = formatIndiaDate(context.dueDate);
  const days = `${context.daysOverdue} day${context.daysOverdue === 1 ? '' : 's'}`;
  return {
    title:
      context.daysOverdue > 0
        ? `Advance overdue by ${days}`
        : `Advance due: ${context.amount} by ${dueLabel}`,
    body: `For ${loadRef}. Pay to Loadsmart's bank or UPI, then record your payment.`,
    highlights: [context.amount],
    metadata: {
      ...loadMetadataOf(context),
      amount: context.amount,
      due_date: context.dueDate,
      due_date_label: dueLabel,
      days_overdue: String(context.daysOverdue),
      cta_label: 'Record payment',
      cta_action: 'record_payment',
      cta_path: `/loads/${context.loadId}`,
      secondary_cta_label: 'See bank details',
      secondary_cta_action: 'see_bank_details',
      secondary_cta_path: `/loads/${context.loadId}`,
    },
  };
};

export const NOTIFICATION_CATALOG = {
  // LS_N_0001 — fired once by admin.service.ts's approveOrganization. The WhatsApp/SMS/email
  // copy itself lives in MSG91 templates (DLT/Meta-approved); this app only sends the variables.
  // SMS always goes out; WhatsApp only when whatsappOptIn is true (the default) — null or
  // declined means SMS only (see notify-by-type.ts).
  'organization.account_approved': {
    label: 'Account approved',
    category: 'account',
    description: 'Your organisation has been approved on Loadsmart.',
    recipientRoles: [ORG_ADMIN_ROLE],
    channels: ['whatsapp', 'sms', 'email'],
    defaultChannels: ['whatsapp', 'sms', 'email'],
    severity: 'p2_action',
    emailCtaPath: () => FRONTEND_PATHS.home,
    frequency: 'once_per_tenant',
    requiresWhatsappOptIn: true,
    // LS_N_0001's channels are WhatsApp, SMS and Email only — stored (once_per_tenant needs the
    // row) but never shown in the bell.
    inApp: false,
    templates: {
      whatsapp: {
        templateKey: 'MSG91_WHATSAPP_TEMPLATE_ORG_APPROVED',
        variables: ['first_name', 'org_name'],
      },
      sms: { templateKey: 'MSG91_SMS_TEMPLATE_ORG_APPROVED', variables: { var1: 'org_name' } },
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_ORG_APPROVED',
        variables: { first_name: 'first_name', org_name: 'org_name' },
      },
    },
    buildContent: ({ orgName }: OrganizationApprovedContext, recipient) => {
      const firstName = firstNameOf(recipient.fullName);
      return {
        title: `${orgName} is live on Loadsmart`,
        body: `Welcome ${firstName}. Your account is approved. Add your vehicles and drivers, then create your first trip.`,
        metadata: {
          first_name: firstName,
          org_name: orgName,
          cta_label: 'Set up my fleet',
          cta_path: '/',
        },
      };
    },
  },

  // LS_N_0002 — fired by auth.service.ts's submitOrganization on the org's first submission for
  // review (not correction resubmits). SMS + email only: no WhatsApp opt-in exists yet at this
  // point. SMS/email copy lives in MSG91 templates; this app only sends the variables.
  'organization.signup_received': {
    label: 'Signup received',
    category: 'account',
    description: 'Your application has been received and is under review.',
    recipientRoles: [ORG_ADMIN_ROLE],
    channels: ['sms', 'email'],
    defaultChannels: ['sms', 'email'],
    severity: 'p3_info',
    emailCtaPath: () => FRONTEND_PATHS.root,
    frequency: 'once_per_tenant',
    // Spec: in-app "Not applicable, no app access yet" — stored for tracking, hidden in the app.
    inApp: false,
    templates: {
      sms: { templateKey: 'MSG91_SMS_TEMPLATE_SIGNUP_RECEIVED', variables: { var1: 'org_name' } },
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_SIGNUP_RECEIVED',
        variables: { first_name: 'first_name', org_name: 'org_name' },
      },
    },
    buildContent: ({ orgName }: OrganizationSignupReceivedContext, recipient) => {
      const firstName = firstNameOf(recipient.fullName);
      return {
        title: `We have your application for ${orgName}`,
        body: `${firstName}, we are verifying the GST and PAN details for ${orgName}. Most accounts are approved within one working day and we will message you as soon as it is done.`,
        metadata: { first_name: firstName, org_name: orgName },
      };
    },
  },

  // LS_N_0003 — fired by admin.service.ts's verifyOrganizationDocument when a reviewer marks a KYC
  // document invalid (unreadable/missing) while the org is under review. SMS + email only, not
  // in-app (no app access yet). One reminder after 48h, only if that exact document is still
  // invalid then (see AdminService.isDocumentReuploadPending), then stop.
  'organization.document_more_info_needed': {
    label: 'More information needed',
    category: 'account',
    description: 'A KYC document could not be verified and a clear copy is needed.',
    recipientRoles: [ORG_ADMIN_ROLE],
    channels: ['sms', 'email'],
    defaultChannels: ['sms', 'email'],
    severity: 'p2_action',
    emailCtaPath: () => FRONTEND_PATHS.root,
    inApp: false,
    dedupeKey: (context: OrganizationDocumentPendingContext) => context.documentId,
    reminderAfterMs: 48 * 60 * 60 * 1000,
    templates: {
      sms: { templateKey: 'MSG91_SMS_TEMPLATE_DOCUMENT_PENDING', variables: { var1: 'org_name' } },
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_DOCUMENT_PENDING',
        variables: { first_name: 'first_name', org_name: 'org_name', doc_type: 'doc_type' },
      },
    },
    buildContent: (
      { orgName, docType, documentId, isReminder }: OrganizationDocumentPendingContext,
      recipient,
    ) => {
      const firstName = firstNameOf(recipient.fullName);
      return {
        title: `One document pending for ${orgName}`,
        body: `${firstName}, we could not verify ${docType} for ${orgName}. Send a clear copy and we will approve the account the same day.`,
        metadata: {
          first_name: firstName,
          org_name: orgName,
          doc_type: docType,
          document_id: documentId,
          ...(isReminder ? { reminder: 'true' } : {}),
        },
      };
    },
  },

  // LS_N_0004 — fired by admin.service.ts's denyOrganization (POST .../deny only). Email only:
  // the spec rules out SMS for a rejection, and there's no app access (sessions are revoked on
  // deny). `reason` is the reviewer's text as typed. Once per organisation.
  'organization.account_not_approved': {
    label: 'Account not approved',
    category: 'account',
    description: 'Your organisation could not be approved.',
    recipientRoles: [ORG_ADMIN_ROLE],
    channels: ['email'],
    defaultChannels: ['email'],
    severity: 'p3_info',
    emailCtaPath: () => FRONTEND_PATHS.root,
    frequency: 'once_per_tenant',
    inApp: false,
    templates: {
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_ORG_NOT_APPROVED',
        variables: { first_name: 'first_name', org_name: 'org_name', reason: 'reason' },
      },
    },
    buildContent: ({ orgName, reason }: OrganizationNotApprovedContext, recipient) => {
      const firstName = firstNameOf(recipient.fullName);
      return {
        title: `About your Loadsmart application for ${orgName}`,
        body: `${firstName}, we are not able to open a Loadsmart account for ${orgName} at this time. Reason: ${reason}. If this looks wrong, reply to this mail and we will look again.`,
        metadata: { first_name: firstName, org_name: orgName, reason },
      };
    },
  },

  // LS_N_0005 — fired by auth.service.ts's inviteOrganizationUser, to the invited person only.
  // SMS (+ email only if they have one on file). Not in-app ("until the password is set") and no
  // WhatsApp (no opt-in captured yet). One reminder after 24h only if they still haven't signed in
  // (relevance check in composition-root.ts), then stop.
  'organization.team_member_invited': {
    label: 'Team member invited',
    category: 'account',
    description: 'You have been added to an organisation on Loadsmart.',
    recipientRoles: [],
    recipientUserId: (context: TeamMemberInvitedContext) => context.userId,
    channels: ['sms', 'email'],
    defaultChannels: ['sms', 'email'],
    severity: 'p2_action',
    emailCtaPath: () => FRONTEND_PATHS.login,
    inApp: false,
    dedupeKey: (context: TeamMemberInvitedContext) => context.userId,
    reminderAfterMs: 24 * 60 * 60 * 1000,
    templates: {
      sms: { templateKey: 'MSG91_SMS_TEMPLATE_TEAM_INVITE', variables: { var1: 'org_name' } },
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_TEAM_INVITE',
        variables: {
          first_name: 'first_name',
          inviter_name: 'inviter_name',
          org_name: 'org_name',
          capability_summary: 'capability_summary',
        },
      },
    },
    buildContent: (
      { inviterName, orgName, capabilitySummary, isReminder }: TeamMemberInvitedContext,
      recipient,
    ) => {
      const firstName = firstNameOf(recipient.fullName);
      return {
        title: `${inviterName} has added you to ${orgName} on Loadsmart`,
        body: `${firstName}, ${inviterName} has added you to ${orgName} on Loadsmart. You can ${capabilitySummary}. Set your password to get started.`,
        metadata: {
          first_name: firstName,
          inviter_name: inviterName,
          org_name: orgName,
          capability_summary: capabilitySummary,
          cta_label: 'Set my password',
          ...(isReminder ? { reminder: 'true' } : {}),
        },
      };
    },
  },

  // LS_N_0006 — fired (via RoleService's onCapabilitiesChanged hook, see access-change.ts) when an
  // org admin grants/revokes a capability or changes a teammate's role. In-app + email (if on
  // file). Debounced: a burst of changes becomes ONE message ~2 min after the last one, listing
  // the net additions/removals; nothing is sent when the net effect is nil.
  'user.access_changed': {
    label: 'Your access changed',
    category: 'account',
    description: 'What you can do in your organisation was updated.',
    recipientRoles: [],
    recipientUserId: (context: AccessChangedContext) => context.userId,
    channels: ['email'],
    defaultChannels: ['email'],
    severity: 'p3_info',
    emailCtaPath: () => FRONTEND_PATHS.home,
    dedupeKey: (context: AccessChangedContext) => context.userId,
    debounceMs: 2 * 60 * 1000,
    templates: {
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_ACCESS_CHANGED',
        variables: {
          first_name: 'first_name',
          admin_name: 'admin_name',
          org_name: 'org_name',
          added_capabilities: 'added_capabilities',
          removed_capabilities: 'removed_capabilities',
          access_summary: 'access_summary',
        },
      },
    },
    buildContent: (context: AccessChangedContext, recipient) => {
      const firstName = firstNameOf(recipient.fullName);
      const adminName = context.adminName ?? 'Your admin';
      const orgName = context.orgName ?? 'your organisation';
      const summary = accessChangeSentences(context);
      return {
        title: 'Your access has been updated',
        body: `${firstName}, ${adminName} updated what you can do in ${orgName}. ${summary}`.trim(),
        metadata: {
          first_name: firstName,
          admin_name: adminName,
          org_name: orgName,
          added_capabilities: context.addedCapabilities ?? '',
          removed_capabilities: context.removedCapabilities ?? '',
          access_summary: summary,
          cta_label: 'See what I can do',
          cta_path: '/',
        },
      };
    },
  },

  // LS_N_0007 — fired by auth.service.ts's removeOrganizationUser, to the removed user. Email
  // only: their session has already ended, so nothing in-app. Their user row is soft-deleted by
  // the time this sends, hence recipientMayBeRemoved.
  'user.access_removed': {
    label: 'Access removed',
    category: 'account',
    description: 'Your access to an organisation on Loadsmart was removed.',
    recipientRoles: [],
    recipientUserId: (context: AccessRemovedContext) => context.userId,
    recipientMayBeRemoved: true,
    channels: ['email'],
    defaultChannels: ['email'],
    severity: 'p3_info',
    emailCtaPath: () => null,
    inApp: false,
    dedupeKey: (context: AccessRemovedContext) => context.userId,
    templates: {
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_ACCESS_REMOVED',
        variables: {
          first_name: 'first_name',
          org_name: 'org_name',
          admin_name: 'admin_name',
          reassigned_to: 'reassigned_to',
        },
      },
    },
    buildContent: (context: AccessRemovedContext, recipient) => {
      const firstName = firstNameOf(recipient.fullName);
      return {
        title: `Your access to ${context.orgName} has been removed`,
        body: `${firstName}, your access to ${context.orgName} on Loadsmart has been removed by ${context.adminName}. Any trips assigned to you have moved to ${context.reassignedTo}.`,
        metadata: {
          first_name: firstName,
          org_name: context.orgName,
          admin_name: context.adminName,
          reassigned_to: context.reassignedTo,
        },
      };
    },
  },

  // LS_N_0007's confirmation to the org admin who removed the user — in-app, since there's no
  // admin email template (ls_n_0007's copy is addressed to the removed user).
  'user.access_removed_confirmation': {
    label: 'Teammate access removed',
    category: 'account',
    description: 'Confirms a teammate you removed no longer has access.',
    recipientRoles: [],
    recipientUserId: (context: AccessRemovedContext) => context.adminUserId,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: AccessRemovedContext) => context.userId,
    buildContent: (context: AccessRemovedContext, recipient) => {
      const firstName = firstNameOf(recipient.fullName);
      return {
        title: `${context.userName}'s access to ${context.orgName} has been removed`,
        body: `${firstName}, ${context.userName} no longer has access to ${context.orgName}. Any trips assigned to them have moved to ${context.reassignedTo}.`,
        metadata: {
          first_name: firstName,
          user_name: context.userName,
          org_name: context.orgName,
          reassigned_to: context.reassignedTo,
          cta_label: 'View team',
          cta_path: '/settings',
        },
      };
    },
  },

  // LS_N_0009 — fired (via master-approvals.ts) when a non-admin creates a vehicle, driver,
  // loading point or customer, which then waits as 'pending'. To everyone who can
  // approve that kind (not the creator), in-app + push. Each approver gets at most 3 individual
  // ones per hour; beyond that they get one 'organization.master_approvals_waiting' summary.
  'organization.master_approval_requested': {
    label: 'Master addition needs approval',
    category: 'approvals',
    description: 'A new vehicle, driver, loading point or customer is waiting for approval.',
    recipientRoles: [],
    recipientPermission: (context: MasterApprovalRequestedContext) => masterApprovers(context.kind),
    excludeUserId: (context: MasterApprovalRequestedContext) => context.createdByUserId,
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: MasterApprovalRequestedContext) => `${context.kind}-${context.recordId}`,
    recipientRateLimit: {
      max: 3,
      windowSeconds: 60 * 60,
      overflowType: 'organization.master_approvals_waiting',
    },
    buildContent: (context: MasterApprovalRequestedContext) => {
      const masterType = MASTER_KIND_LABELS[context.kind];
      const userName = context.userName || 'A teammate';
      return {
        title: `${masterType} waiting for your approval`,
        body: `${userName} added ${context.masterValue}. It cannot be used in a trip until you approve it.`,
        metadata: {
          master_type: masterType,
          master_value: context.masterValue,
          user_name: userName,
          record_kind: context.kind,
          record_id: context.recordId,
          cta_label: 'Review and approve',
          // Drivers are approved from the Invitations tab, which sends their invite.
          cta_path: context.kind === 'driver' ? FRONTEND_PATHS.driverInvitations : APPROVALS_PATH,
        },
      };
    },
  },

  // LS_N_0009's collapsed form — one per approver, debounced, counting what's still pending.
  'organization.master_approvals_waiting': {
    label: 'Master approvals waiting',
    category: 'approvals',
    description: 'Several master records are waiting for your approval.',
    recipientRoles: [],
    recipientUserId: (context: MasterApprovalsWaitingContext) => context.userId,
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: MasterApprovalsWaitingContext) => context.userId,
    debounceMs: 5 * 60 * 1000,
    buildContent: ({ waitingCount = 0 }: MasterApprovalsWaitingContext) => {
      const what = waitingCount === 1 ? '1 master record is' : `${waitingCount} master records are`;
      return {
        title: `${what} waiting for your approval`,
        body: `${what} waiting for your approval. They cannot be used in a trip until you approve them.`,
        metadata: {
          waiting_count: String(waitingCount),
          cta_label: 'Review and approve',
          cta_path: APPROVALS_PATH,
        },
      };
    },
  },

  // LS_N_0010 — fired (via master-approvals.ts) when someone approves a record another user
  // created. In-app only, to the creator; one per record.
  'organization.master_approved': {
    label: 'Master approved',
    category: 'approvals',
    description: 'A vehicle, driver, loading point or customer you added was approved.',
    recipientRoles: [],
    recipientUserId: (context: MasterApprovedContext) => context.createdByUserId,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: MasterApprovedContext) => `${context.kind}-${context.recordId}`,
    buildContent: (context: MasterApprovedContext, recipient) => {
      const masterType = MASTER_KIND_LABELS[context.kind];
      const firstName = firstNameOf(recipient.fullName);
      const adminName = context.adminName || 'Your admin';
      return {
        title: `${masterType} approved`,
        body: `${firstName}, ${adminName} approved ${context.masterValue}. You can use it in a trip now.`,
        metadata: {
          first_name: firstName,
          admin_name: adminName,
          master_type: masterType,
          master_value: context.masterValue,
          record_kind: context.kind,
          record_id: context.recordId,
          cta_label: 'Use it in a trip',
          cta_path: `${MASTER_RECORD_PATHS[context.kind]}/${context.recordId}`,
        },
      };
    },
  },

  // LS_N_0011 — fired (via master-approvals.ts) when someone rejects a pending vehicle, driver,
  // loading point, product or customer another user created. In-app + push to the creator; one
  // per record. Note: the masters have no resubmit flow yet — a rejected record stays rejected
  // after editing — so "send it again" relies on that being built.
  'organization.master_rejected': {
    label: 'Master rejected',
    category: 'approvals',
    description: 'A vehicle, driver, loading point or customer you added was not approved.',
    recipientRoles: [],
    recipientUserId: (context: MasterRejectedContext) => context.createdByUserId,
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: MasterRejectedContext) => `${context.kind}-${context.recordId}`,
    buildContent: (context: MasterRejectedContext, recipient) => {
      const masterType = MASTER_KIND_LABELS[context.kind];
      const firstName = firstNameOf(recipient.fullName);
      const adminName = context.adminName || 'Your admin';
      return {
        title: `${masterType} was not approved`,
        body: `${firstName}, ${adminName} did not approve ${context.masterValue}. Reason given: ${context.reason}. Edit the details and send it again.`,
        metadata: {
          first_name: firstName,
          admin_name: adminName,
          master_type: masterType,
          master_value: context.masterValue,
          reason: context.reason,
          record_kind: context.kind,
          record_id: context.recordId,
          cta_label: 'Edit and resubmit',
          cta_path: `${MASTER_RECORD_PATHS[context.kind]}/${context.recordId}`,
        },
      };
    },
  },

  // LS_N_0012 — the app records Vahan results (the backend does no lookup itself). When a vehicle
  // gets a not_found / manual_review result, this is scheduled 24h after the FIRST failure (the
  // window for the app/user to retry) and only sent if the vehicle still isn't verified then
  // (relevance check in composition-root.ts). To whoever added it + compliance.manage holders.
  'vehicle.vahan_unverified': {
    label: 'Vehicle could not be verified on Vahan',
    category: 'compliance',
    description: 'A newly added vehicle registration could not be verified on Vahan.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: COMPLIANCE_MANAGE }),
    alsoNotifyUserId: (context: VahanUnverifiedContext) => context.createdByUserId,
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: VahanUnverifiedContext) => context.vehicleId,
    delayMs: 24 * 60 * 60 * 1000,
    buildContent: ({ vehicleNo, vehicleId }: VahanUnverifiedContext) => ({
      title: `${vehicleNo} could not be verified`,
      body: `We could not find ${vehicleNo} on Vahan. Check the registration number. Until it is verified you cannot assign this vehicle to a trip.`,
      metadata: {
        vehicle_no: vehicleNo,
        vehicle_id: vehicleId,
        record_kind: 'vehicle',
        record_id: vehicleId,
        cta_label: 'Check the number',
        cta_path: `${MASTER_RECORD_PATHS.vehicle}/${vehicleId}`,
      },
    }),
  },

  // LS_N_0047 — the daily 9:00 IST check (vehicle-document-alerts.ts) sends this at 30, 15, 7, 3
  // and 1 days before a vehicle document's expiry date: in-app + SMS to compliance.manage holders
  // and org admins, at most one per vehicle per day. The sheet's email is the weekly roll-up
  // ('vehicle.documents_expiring_rollup'). Reuses the old placeholder's key so saved
  // notification settings for "Document expiry" carry over.
  'vehicle.document_expiry': {
    label: 'Vehicle document expiring',
    category: 'compliance',
    description:
      'Vehicle RC, insurance, permit, PUC and fitness renewals due in 30, 15, 7, 3 and 1 days.',
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: () => ({ permission: COMPLIANCE_MANAGE }),
    channels: ['sms'],
    defaultChannels: ['sms'],
    severity: 'p2_action',
    dedupeKey: (context: VehicleDocumentExpiringContext) =>
      `${context.vehicleId}-${context.runDate}`,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_DOC_EXPIRING',
        variables: { var1: 'doc_type', var2: 'vehicle_no' },
      },
    },
    buildContent: (context: VehicleDocumentExpiringContext, recipient) => {
      const firstName = firstNameOf(recipient.fullName);
      const days = `${context.daysLeft} day${context.daysLeft === 1 ? '' : 's'}`;
      return {
        title: `${context.docType} on ${context.vehicleNo} expires in ${days}`,
        body: `${firstName}, ${context.docType} on ${context.vehicleNo} expires on ${context.expiryDate} and ${context.plannedTripCount} trips are already planned after that date. ${context.otherCount} more documents come up this month.`,
        metadata: {
          first_name: firstName,
          doc_type: context.docType,
          vehicle_no: context.vehicleNo,
          days_left: String(context.daysLeft),
          expiry_date: context.expiryDate,
          planned_trip_count: String(context.plannedTripCount),
          other_count: String(context.otherCount),
          vehicle_id: context.vehicleId,
          run_date: context.runDate,
          cta_label: 'Renew documents',
          cta_path: `/masters/vehicles/${context.vehicleId}`,
        },
      };
    },
  },

  // LS_N_0047's weekly organisation roll-up — email only, every Monday 9:00 IST, to
  // compliance.manage holders + org admins; skipped when nothing expires in the next 30 days.
  'vehicle.documents_expiring_rollup': {
    label: 'Vehicle documents expiring (weekly summary)',
    category: 'compliance',
    description: 'Weekly email listing vehicle documents that expire in the next 30 days.',
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: () => ({ permission: COMPLIANCE_MANAGE }),
    channels: ['email'],
    defaultChannels: ['email'],
    severity: 'p2_action',
    emailCtaPath: () => FRONTEND_PATHS.fleet,
    inApp: false,
    dedupeKey: (context: VehicleDocumentsRollupContext) => context.runDate,
    templates: {
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_DOC_ROLLUP',
        variables: { first_name: 'first_name', doc_count: 'doc_count', doc_list: 'doc_list' },
      },
    },
    buildContent: (context: VehicleDocumentsRollupContext, recipient) => ({
      title: `${context.docCount} vehicle documents expiring in the next 30 days`,
      body: context.docList,
      metadata: {
        first_name: firstNameOf(recipient.fullName),
        doc_count: String(context.docCount),
        doc_list: context.docList,
        run_date: context.runDate,
      },
    }),
  },

  // LS_N_0048 — the daily check sends this on the expiry date, then every 7 days while the
  // document stays expired: in-app + push + email + SMS to compliance.manage and
  // dispatch.planning.manage holders and org admins, at most one per vehicle per day. Reuses the
  // retired masters alert's key so saved notification settings carry over. Wording is the
  // sheet's — note dispatch planning currently only WARNS on expired documents.
  'vehicle.compliance_expired': {
    label: 'Vehicle document expired',
    category: 'compliance',
    description: 'A vehicle RC, insurance, permit, PUC or fitness certificate has expired.',
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: () => [
      { permission: COMPLIANCE_MANAGE },
      { permission: DISPATCH_PLANNING_MANAGE },
    ],
    channels: ['push', 'email', 'sms'],
    defaultChannels: ['push', 'email', 'sms'],
    severity: 'p1_critical',
    emailCtaPath: (context: VehicleDocumentExpiredContext) =>
      FRONTEND_PATHS.vehicle(context.vehicleId),
    dedupeKey: (context: VehicleDocumentExpiredContext) =>
      `${context.vehicleId}-${context.runDate}`,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_DOC_EXPIRED',
        variables: { var1: 'vehicle_no', var2: 'doc_type' },
      },
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_DOC_EXPIRED',
        variables: {
          vehicle_no: 'vehicle_no',
          doc_type: 'doc_type',
          expiry_date: 'expiry_date',
          affected_trip_count: 'affected_trip_count',
        },
      },
    },
    buildContent: (context: VehicleDocumentExpiredContext) => {
      const nextTrip = context.nextAffectedTrip;
      const nextTripSentence = nextTrip
        ? ` First one is ${nextTrip.loadCode}${nextTrip.route ? `, ${nextTrip.route}` : ''} on ${nextTrip.pickupDate}${
            nextTrip.transporterName ? ` (${nextTrip.transporterName})` : ''
          }.`
        : '';
      return {
        title: `${context.vehicleNo} is blocked from dispatch`,
        body: `${context.docType} expired on ${context.expiryDate}. ${context.vehicleNo} cannot be assigned to a trip until it is renewed. ${context.affectedTripCount} planned trips need another vehicle.${nextTripSentence}`,
        highlights: [context.vehicleNo, ...(nextTrip ? [nextTrip.loadCode] : [])],
        metadata: {
          vehicle_no: context.vehicleNo,
          doc_type: context.docType,
          expiry_date: context.expiryDate,
          affected_trip_count: String(context.affectedTripCount),
          vehicle_id: context.vehicleId,
          next_load_id: nextTrip?.loadId ?? '',
          next_load_code: nextTrip?.loadCode ?? '',
          next_load_route: nextTrip?.route ?? '',
          next_load_pickup_date: nextTrip?.pickupDate ?? '',
          next_load_transporter: nextTrip?.transporterName ?? '',
          run_date: context.runDate,
          cta_label: 'Reassign those trips',
          cta_path: `/loads?vehicleId=${context.vehicleId}`,
          secondary_cta_label: 'View vehicle',
          secondary_cta_path: `/masters/vehicles/${context.vehicleId}`,
        },
      };
    },
  },

  // LS_N_0049 (expiring) — the daily 9:00 IST check sends this 30, 15 and 7 days before a
  // driver's licence expires: in-app + push to compliance.manage holders and org admins, at most
  // one per driver per day. Wording agreed separately (the sheet only gives the expired copy).
  // Reuses the old placeholder's key so saved settings for "Driver licence expiry" carry over.
  'driver.licence_expiry': {
    label: 'Driver licence expiring',
    category: 'compliance',
    description: 'Driver licence renewals due in 30, 15 and 7 days.',
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: () => ({ permission: COMPLIANCE_MANAGE }),
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: DriverLicenceExpiringContext) =>
      `${context.tenantId}-${context.driverId}-${context.runDate}`,
    buildContent: (context: DriverLicenceExpiringContext) => ({
      title: `${context.driverName}'s licence expires in ${context.daysLeft} days`,
      body: `${licenceRef(context.dlNo)} expires on ${context.expiryDate} and ${context.driverName} is rostered on ${context.tripCount} upcoming trips. Get it renewed or plan another driver.`,
      metadata: {
        driver_name: context.driverName,
        dl_no: context.dlNo ?? '',
        expiry_date: context.expiryDate,
        days_left: String(context.daysLeft),
        trip_count: String(context.tripCount),
        driver_id: context.driverId,
        run_date: context.runDate,
        cta_label: 'Renew licence',
        cta_path: `/masters/drivers/${context.driverId}`,
      },
    }),
  },

  // LS_N_0049 (expired) — on the expiry date only (LS_N_0018 ladder): 9:00 to compliance.manage
  // holders (+ org admins at once if the driver has a pickup today or nobody holds
  // compliance.manage), a reminder to the same people at 11:00, and an escalation to org admins
  // at 13:00 — the reminder and escalation only if the licence still hasn't been renewed.
  'driver.licence_expired': {
    label: 'Driver licence expired',
    category: 'compliance',
    description: 'A driver licence has expired and the driver cannot be assigned.',
    recipientRoles: [],
    recipientPermission: (context: DriverLicenceExpiredContext) =>
      context.stage === 'escalation' ? [] : [{ permission: COMPLIANCE_MANAGE }],
    extraRecipientRoles: (context: DriverLicenceExpiredContext) =>
      context.stage === 'escalation' || context.includeOrgAdmins ? [ORG_ADMIN_ROLE] : [],
    channels: ['push', 'sms'],
    defaultChannels: ['push', 'sms'],
    severity: 'p1_critical',
    dedupeKey: (context: DriverLicenceExpiredContext) =>
      `${context.tenantId}-${context.driverId}-${context.runDate}-${context.stage}`,
    reminderAfterMs: 2 * 60 * 60 * 1000,
    shouldRemind: (context: DriverLicenceExpiredContext) => context.stage === 'initial',
    templates: {
      sms: { templateKey: 'MSG91_SMS_TEMPLATE_DL_EXPIRED', variables: { var1: 'driver_name' } },
    },
    buildContent: (context: DriverLicenceExpiredContext & { isReminder?: boolean }) => ({
      title: `${context.driverName} cannot be assigned`,
      body: `${licenceRef(context.dlNo)} expired on ${context.expiryDate} and ${context.driverName} is rostered on ${context.tripCount} upcoming trips. Assign another driver or get the licence renewed.`,
      metadata: {
        driver_name: context.driverName,
        dl_no: context.dlNo ?? '',
        expiry_date: context.expiryDate,
        trip_count: String(context.tripCount),
        driver_id: context.driverId,
        run_date: context.runDate,
        ladder_step: context.isReminder ? 'reminder' : context.stage,
        cta_label: 'Reassign trips',
        cta_path: `/loads?driverId=${context.driverId}`,
      },
    }),
  },

  // LS_N_0054 — fired (via breakdown-alerts.ts) when a driver reports a 'breakdown' issue on a
  // trip from the driver app. Immediate (no quiet-hours feature exists to bypass). P1, in-app +
  // push + WhatsApp + SMS to maintenance.manage holders and org admins ("trip.track" skipped).
  'load.breakdown_reported': {
    label: 'Driver marked a breakdown',
    category: 'trip_execution',
    intent: 'action',
    description: 'A driver reported that the vehicle has broken down on a trip.',
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: () => ({ permission: MAINTENANCE_MANAGE }),
    channels: ['push', 'whatsapp', 'sms'],
    defaultChannels: ['push', 'whatsapp', 'sms'],
    severity: 'p1_critical',
    dedupeKey: (context: BreakdownReportedContext) => context.issueId,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_BREAKDOWN',
        variables: { var1: 'vehicle_no', var2: 'location' },
      },
      whatsapp: {
        templateKey: 'MSG91_WHATSAPP_TEMPLATE_BREAKDOWN',
        variables: [
          'first_name',
          'vehicle_no',
          'location',
          // The message shows the load code; load_id is the load's UUID (for the inbox card).
          'load_code',
          'driver_name',
          'driver_phone',
        ],
      },
    },
    buildContent: (context: BreakdownReportedContext, recipient) => {
      const t = BREAKDOWN_STATIC_TOKENS;
      const driverDialNumber = toInternationalIndianNumber(context.driverPhone);
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      return {
        title: `${vehicleNo} has broken down`,
        body: `${context.driverName} reported ${context.breakdownType} near ${context.location} at ${context.reportTime}, ${t.distanceToDestinationKm} km short of ${context.destination}. Load ${context.loadCode} for ${context.consignee} is on board. Nearest workshop is ${t.workshopName}, ${t.workshopDistanceKm} km away.`,
        metadata: {
          first_name: firstNameOf(recipient.fullName),
          vehicle_no: vehicleNo,
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          breakdown_type: context.breakdownType ?? '',
          location: context.location ?? '',
          report_time: context.reportTime ?? '',
          distance_to_destination: t.distanceToDestinationKm,
          destination: context.destination ?? '',
          load_id: context.loadId,
          load_code: context.loadCode ?? '',
          consignee: context.consignee ?? '',
          workshop_name: t.workshopName,
          workshop_distance: t.workshopDistanceKm,
          load_uuid: context.loadId,
          issue_id: context.issueId,
          cta_label: 'Call driver',
          cta_path: `/loads/${context.loadId}`,
          // "+919876500000"; left out when the driver has no valid number.
          ...(driverDialNumber ? { cta_phone: driverDialNumber } : {}),
          secondary_cta_label: 'View load details',
          secondary_cta_path: `/loads/${context.loadId}`,
        },
        highlights: [vehicleNo, context.breakdownType ?? ''].filter(Boolean),
      };
    },
  },

  // LS_N_0055 — fired (via the maintenance module's notifications gateway) whenever an open
  // breakdown or workshop/service visit is closed, which always returns the truck to dispatch.
  // In-app only, P3. The repair cost is shown only to recipients who can see maintenance costs.
  'vehicle.back_in_service': {
    label: 'Vehicle back in service',
    category: 'fleet_asset',
    description: 'A vehicle is out of the workshop and available for dispatch again.',
    recipientRoles: [],
    recipientPermission: () => [
      { permission: DISPATCH_PLANNING_MANAGE },
      { permission: MAINTENANCE_MANAGE },
    ],
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: VehicleBackInServiceContext) => context.jobId,
    buildContent: (context: VehicleBackInServiceContext, recipient) => {
      const canSeeCost = !!recipient.id && (context.costViewerIds ?? []).includes(recipient.id);
      const cost = canSeeCost ? `, repair cost ${context.repairCost ?? 'not recorded'}` : '';
      const loadCount = context.loadCount ?? 0;
      const waiting = loadCount === 1 ? '1 load is' : `${loadCount} loads are`;
      return {
        title: `${context.vehicleNo} is back on road`,
        body: `Down for ${context.downtimeHours} hours${cost}. Available for dispatch from ${context.availableFrom}. ${waiting} waiting on your lanes.`,
        metadata: {
          vehicle_id: context.vehicleId ?? '',
          vehicle_no: context.vehicleNo ?? '',
          downtime_hours: context.downtimeHours ?? '',
          available_from: context.availableFrom ?? '',
          load_count: String(loadCount),
          job_id: context.jobId,
          cta_label: 'Assign a load',
          cta_path: `/loads?vehicleId=${context.vehicleId}`,
        },
      };
    },
  },

  // LS_N_0056 — from the daily 9:00 IST check (service-alerts.ts): once with 10% of the
  // vehicle's service interval left, again at 5%. P3, in-app + SMS.
  'vehicle.service_due_soon': {
    label: 'Service due soon',
    category: 'fleet_asset',
    description: 'A vehicle is close to its service distance, converted into days of running.',
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: () => ({ permission: MAINTENANCE_MANAGE }),
    channels: ['sms'],
    defaultChannels: ['sms'],
    severity: 'p3_info',
    dedupeKey: (context: ServiceDueSoonContext) =>
      `${context.vehicleId}-${context.serviceDueKm}-${context.stage}`,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_SERVICE_DUE',
        variables: { var1: 'vehicle_no', var2: 'km_remaining' },
      },
    },
    buildContent: (context: ServiceDueSoonContext) => ({
      title: `${context.vehicleNo} is due for service`,
      body: `${km(context.kmRemaining)} km to the ${context.serviceType} service at ${km(context.serviceDueKm)} km. At its current run of ${km(context.dailyAvgKm)} km a day that is about ${context.daysRemaining} days, and ${context.plannedTripCount} trips are planned in that window.`,
      metadata: {
        vehicle_id: context.vehicleId,
        vehicle_no: context.vehicleNo,
        km_remaining: km(context.kmRemaining),
        service_type: context.serviceType,
        service_due_km: String(context.serviceDueKm),
        daily_avg_km: String(context.dailyAvgKm),
        days_remaining: String(context.daysRemaining),
        planned_trip_count: String(context.plannedTripCount),
        stage: context.stage,
        run_date: context.runDate,
        cta_label: 'Book service',
        cta_path: `/maintenance?vehicleId=${context.vehicleId}`,
      },
    }),
  },

  // LS_N_0057 — from the daily 9:00 IST check: weekly while past the service distance with no
  // service logged. maintenance.manage holders; org admins join after 2 weeks. P2, in-app + push
  // + SMS. The cost sentence is dropped when the org has no costed service/breakdown history.
  'vehicle.service_overdue': {
    label: 'Service overdue',
    category: 'fleet_asset',
    description: 'A vehicle has run past its service distance without a service logged.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: MAINTENANCE_MANAGE }),
    // Org admins hold maintenance.manage via their role — kept out until the 2-week escalation.
    excludeRolesFromPermission: () => [ORG_ADMIN_ROLE],
    extraRecipientRoles: (context: ServiceOverdueContext) =>
      context.escalated ? [ORG_ADMIN_ROLE] : [],
    channels: ['push', 'sms'],
    defaultChannels: ['push', 'sms'],
    severity: 'p2_action',
    dedupeKey: (context: ServiceOverdueContext) => `${context.vehicleId}-${context.runDate}`,
    templates: {
      sms: { templateKey: 'MSG91_SMS_TEMPLATE_SERVICE_OVERDUE', variables: { var1: 'vehicle_no' } },
    },
    buildContent: (context: ServiceOverdueContext) => {
      const costs =
        context.serviceCost && context.breakdownCost
          ? ` Running past service is what turns a ${context.serviceCost} job into a ${context.breakdownCost} breakdown.`
          : '';
      return {
        title: `${context.vehicleNo} has run ${km(context.kmOverdue)} km past service`,
        body: `The ${context.serviceType} service was due at ${km(context.serviceDueKm)} km and the vehicle is now at ${km(context.currentOdometer)} km.${costs}`,
        metadata: {
          vehicle_id: context.vehicleId,
          vehicle_no: context.vehicleNo,
          km_overdue: String(context.kmOverdue),
          service_type: context.serviceType,
          service_due_km: String(context.serviceDueKm),
          current_odometer: String(context.currentOdometer),
          service_cost: context.serviceCost ?? '',
          breakdown_cost: context.breakdownCost ?? '',
          escalated: String(context.escalated),
          run_date: context.runDate,
          cta_label: 'Book service now',
          cta_path: `/maintenance?vehicleId=${context.vehicleId}`,
        },
      };
    },
  },

  // LS_N_0059 — weekly (Monday 9:00 IST) roll-up from digests.ts, never an individual alert:
  // owned vehicles with no trip for more than IDLE_DAYS days, headlined by the longest idle.
  // P4, in-app only, to dispatch.planning.manage holders and org admins.
  'vehicle.idle_weekly': {
    label: 'Vehicle idle too long',
    category: 'fleet_asset',
    description: 'Weekly roll-up of owned vehicles that have had no trip for a while.',
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: () => ({ permission: DISPATCH_PLANNING_MANAGE }),
    channels: [],
    defaultChannels: [],
    severity: 'p4_digest',
    // Keys are global across tenants (notification-triggers.ts) — the headline vehicle makes it
    // one per organisation per run.
    dedupeKey: (context: VehicleIdleWeeklyContext) => `${context.vehicleId}-${context.runDate}`,
    buildContent: (context: VehicleIdleWeeklyContext) => {
      const cost =
        context.fixedCostPerDay && context.idleCost
          ? ` About ${context.fixedCostPerDay} a day in fixed cost is running against it, ${context.idleCost} so far.`
          : '';
      const others =
        context.otherIdleCount > 0
          ? ` ${plural(context.otherIdleCount, 'other vehicle is', 'other vehicles are')} also free.`
          : '';
      return {
        title: `${context.vehicleNo} has been idle for ${context.idleDays} days`,
        body: `No trip since ${context.lastTripDate}.${cost}${others}`,
        metadata: {
          vehicle_id: context.vehicleId,
          vehicle_no: context.vehicleNo,
          idle_days: String(context.idleDays),
          last_trip_date: context.lastTripDate,
          fixed_cost_per_day: context.fixedCostPerDay ?? '',
          idle_cost: context.idleCost ?? '',
          idle_vehicle_count: String(context.otherIdleCount),
          run_date: context.runDate,
          cta_label: 'See available loads',
          cta_path: '/loads',
        },
      };
    },
  },

  // LS_N_0060 — 07:30 IST Monday–Saturday from digests.ts, one per active org user, each count
  // filtered to that user's permissions; skipped when every count they can see is zero. P4,
  // in-app + WhatsApp (opted-in users only) + email.
  'digest.daily_brief': {
    label: 'Daily morning brief',
    category: 'digest',
    description: 'One morning summary of trips, approvals and vehicles that need you.',
    recipientRoles: [],
    recipientUserId: (context: DailyBriefContext) => context.userId,
    channels: ['whatsapp', 'email'],
    defaultChannels: ['whatsapp', 'email'],
    severity: 'p4_digest',
    emailCtaPath: () => FRONTEND_PATHS.home,
    requiresWhatsappOptIn: true,
    inAppLatestOnly: true,
    dedupeKey: (context: DailyBriefContext) => `${context.userId}-${context.runDate}`,
    templates: {
      whatsapp: {
        templateKey: 'MSG91_WHATSAPP_TEMPLATE_DAILY_BRIEF',
        variables: ['first_name', 'trips_running', 'delayed', 'needs_action'],
      },
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_DAILY_BRIEF',
        variables: {
          first_name: 'first_name',
          org_name: 'org_name',
          needs_action: 'needs_action',
          brief: 'brief',
        },
      },
    },
    buildContent: (context: DailyBriefContext, recipient) => {
      const firstName = firstNameOf(recipient.fullName);
      const tasks = [
        context.podsPending !== undefined && `${context.podsPending} PODs pending`,
        context.approvalsPending !== undefined && `${context.approvalsPending} approvals waiting`,
        context.vehiclesBlocked !== undefined &&
          `${context.vehiclesBlocked} vehicles blocked on compliance`,
      ].filter(Boolean);
      const body = [
        `${firstName}, ${context.tripsRunning} trips on road and ${context.arrivingToday} arriving today, ${context.delayed} running late.`,
        tasks.length ? `${tasks.join(', ')}.` : '',
        context.emptyVehicles !== undefined
          ? `${context.emptyVehicles} vehicles free at ${context.idleLocations}.`
          : '',
      ]
        .filter(Boolean)
        .join(' ');
      return {
        title: `Your day: ${context.tripsRunning} running, ${context.needsAction} need you`,
        body,
        metadata: {
          first_name: firstName,
          org_name: context.orgName,
          trips_running: String(context.tripsRunning),
          arriving_today: context.arrivingToday,
          delayed: String(context.delayed),
          needs_action: String(context.needsAction),
          pods_pending: context.podsPending?.toString() ?? '',
          approvals_pending: context.approvalsPending?.toString() ?? '',
          vehicles_blocked: context.vehiclesBlocked?.toString() ?? '',
          empty_vehicles: context.emptyVehicles?.toString() ?? '',
          idle_locations: context.idleLocations ?? '',
          static_tokens: 'arriving_today,idle_locations',
          brief: body,
          run_date: context.runDate,
          cta_label: 'Open my day',
          cta_path: '/',
        },
      };
    },
  },

  // LS_N_0058 — from the daily 9:00 IST check (tyre-alerts.ts): one message per vehicle rolling
  // up all its tyres in the maintenance tyres queue, when one of them is newly there. P3,
  // in-app + SMS to maintenance.manage holders.
  'vehicle.tyre_attention': {
    label: 'Tyre needs attention',
    category: 'fleet_asset',
    description: 'Tyres that have reached their wear threshold, rolled up per vehicle.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: MAINTENANCE_MANAGE }),
    channels: ['sms'],
    defaultChannels: ['sms'],
    severity: 'p3_info',
    dedupeKey: (context: TyreAttentionContext) => `${context.vehicleId}-${context.runDate}`,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_TYRE_ATTENTION',
        variables: { var1: 'vehicle_no', var2: 'action_type' },
      },
    },
    buildContent: (context: TyreAttentionContext) => {
      const positions = context.tyres.map((tyre) => tyre.position);
      const actions = [...new Set(context.tyres.map((tyre) => tyre.action))];
      const fleet = context.fleetCpk ? ` against a fleet average of ${context.fleetCpk}` : '';
      let body: string;
      const treadClauseOf = (tyre: TyreAttentionContext['tyres'][number]) =>
        tyre.treadMm != null ? `, tread ${tyre.treadMm}mm,` : '';
      if (context.tyres.length === 1) {
        const [tyre] = context.tyres;
        body = `It has run ${km(tyre.km)} km${treadClauseOf(tyre)} and is due for ${tyre.action}.${
          tyre.cpk ? ` Cost per km on this tyre is ${tyre.cpk}${fleet}.` : ''
        }`;
      } else {
        body = `${context.tyres
          .map(
            (tyre) =>
              `${tyre.position} has run ${km(tyre.km)} km${treadClauseOf(tyre)} and is due for ${tyre.action}${
                tyre.cpk ? ` (cost per km ${tyre.cpk})` : ''
              }.`,
          )
          .join(
            ' ',
          )}${context.fleetCpk ? ` Fleet average cost per km is ${context.fleetCpk}.` : ''}`;
      }
      return {
        title:
          context.tyres.length === 1
            ? `Tyre ${positions[0]} on ${context.vehicleNo} needs attention`
            : `Tyres ${positions.join(', ')} on ${context.vehicleNo} need attention`,
        body,
        metadata: {
          vehicle_id: context.vehicleId,
          vehicle_no: context.vehicleNo,
          tyre_position: positions.join(', '),
          tyre_km: context.tyres.map((tyre) => String(tyre.km)).join(','),
          action_type: actions.join(' and '),
          tyre_cpk: context.tyres.map((tyre) => tyre.cpk ?? '').join(','),
          tyre_tread_mm: context.tyres.map((tyre) => tyre.treadMm ?? '').join(','),
          fleet_tyre_cpk: context.fleetCpk ?? '',
          tyre_ids: context.tyres.map((tyre) => tyre.tyreId).join(','),
          run_date: context.runDate,
          cta_label: 'Plan replacement',
          cta_path: `/maintenance?vehicleId=${context.vehicleId}`,
          secondary_cta_label: 'View vehicle',
          secondary_cta_path: `/masters/vehicles/${context.vehicleId}`,
        },
        highlights: [context.vehicleNo],
      };
    },
  },

  // LS_N_0084 (reworked LS_N_0025; user, 3 Dec) — queued by LoadService when the e-way bill is
  // uploaded, for 12 h and 4 h before its expiry (the validity typed with the upload, else the
  // 2-hour placeholder). At send time the resolver asks tracking for the ETA: skipped if the truck
  // is projected to arrive before the expiry or has no live ETA, sent only if after it. Also
  // skipped once delivered or the bill was regenerated (extended). P1, in app to the account and
  // the poster; the WhatsApp (ls_n_0084_ewb_expiring) and Tracking's console alert go from the
  // resolver's at-risk hook.
  'load.eway_bill_expiry': {
    label: 'E-way bill ends before delivery',
    category: 'compliance',
    intent: 'action',
    description: 'The e-way bill expires before the truck is projected to reach the destination.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: EwayBillExpiryContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p1_critical',
    dedupeKey: (context: EwayBillExpiryContext) =>
      `${context.loadId}-${context.generatedAt}-${context.step ?? '12h'}`,
    buildContent: (context: EwayBillExpiryContext) => {
      const ewayBillLabel = context.ewayBillNumber
        ? `E-way bill ${context.ewayBillNumber}`
        : 'The e-way bill';
      const expiry = formatIndiaDateTime(context.expiresAt);
      // The resolver sends only with a live ETA past the expiry.
      const eta = context.etaAt ? formatIndiaDateTime(context.etaAt) : null;
      return {
        title: 'E-way bill ends before delivery',
        body: `${ewayBillLabel} ends ${expiry}. Truck reaches destination around ${eta ?? '-'}. Extend it to avoid a fine.`,
        highlights: [context.ewayBillNumber ?? '', context.vehicleNo ?? ''].filter(Boolean),
        metadata: {
          ...loadMetadataOf(context),
          eway_bill_number: context.ewayBillNumber ?? '',
          eway_bill_expires_at: context.expiresAt,
          eway_bill_expiry: expiry,
          destination: context.destination ?? '',
          eta: eta ?? '',
          eta_at: context.etaAt ?? '',
          eway_step: context.step ?? '',
          cta_label: 'Extend e-way bill',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0024 — fired by LoadService.confirmLoading once loading is confirmed (all mandatory
  // documents in), whether by the driver app or staff. One card folding the lorry receipt and
  // e-way bill facts together. In-app only, P3, to trip.track holders. Quantity is the cargo
  // planned on the truck (no loaded weight is captured); the e-way bill validity is the 2-hour
  // placeholder. The button opens the load's documents.
  // Log a call (spec p.36): the optional reminder, to the user who logged the call.
  'call.reminder': {
    label: 'Call reminder',
    category: 'trip_execution',
    intent: 'action',
    description: 'The reminder you set when you logged a call on a load.',
    recipientRoles: [],
    recipientUserId: (context: CallReminderContext) => context.userId,
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: CallReminderContext) => `${context.callId}-${context.reminderAt}`,
    buildContent: (context: CallReminderContext) => {
      const loadName = context.loadCode ?? 'your load';
      const who = context.parties?.length
        ? ` (${context.parties.join(', ').replace(/_/g, ' ')})`
        : '';
      const notes = context.notes ? `: ${context.notes.slice(0, 140)}` : '';
      return {
        title: `Call reminder — ${loadName}`,
        body: `Follow up on your call${who}${notes}`,
        highlights: [loadName],
        metadata: {
          load_id: context.loadId,
          call_id: context.callId,
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0069 (in app) — the load memo to accept, to every user on the shipper account (load-flow
  // spec §13; user, 30 Nov 2026). Its button opens the load, where Accept / Reject are.
  'load.memo_to_accept': {
    label: 'Load memo to accept',
    category: 'trip_execution',
    intent: 'action',
    description: 'A load memo is ready: accept it to confirm the truck, or reject it.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: MemoToAcceptContext) => context.memoId,
    buildContent: (context: MemoToAcceptContext) => memoToAcceptContent(context, false),
  },
  // LS_N_0069 reminder — the same card at P1 when 20 minutes are left and it is still open.
  'load.memo_expiring': {
    label: 'Load memo expiring',
    category: 'trip_execution',
    intent: 'action',
    description: 'A load memo expires in 20 minutes and is not answered yet.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p1_critical',
    dedupeKey: (context: MemoToAcceptContext) => context.memoId,
    buildContent: (context: MemoToAcceptContext) => memoToAcceptContent(context, true),
  },
  // LS_N_0070 (in app) — the memo expired unanswered, once per memo version, to every user on the
  // shipper account. I still want the truck is answered on WhatsApp; the button opens the load.
  'load.memo_timed_out': {
    label: 'Truck confirmation timed out',
    category: 'trip_execution',
    intent: 'action',
    description: 'A load memo expired before anyone accepted it.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: MemoTimedOutContext) => context.memoId,
    buildContent: (context: MemoTimedOutContext) => ({
      title: 'Truck confirmation timed out',
      body: `You did not confirm truck ${context.vehicleNo ?? '-'} for ${context.loadCode ?? 'your load'} in time. Still want it? We'll check it is free.`,
      highlights: [context.loadCode ?? 'your load'],
      metadata: {
        ...loadMetadataOf(context),
        memo_id: context.memoId,
        cta_label: 'I still want the truck',
        cta_path: `/loads/${context.loadId}`,
      },
    }),
  },
  // LS_N_0100 "Truck cancelled" — Placement marked the truck cancelled on a Loadsmart load (stages
  // 3–6). In app plus WhatsApp (ls_n_0100_truck_cancelled, sent by messaging from the same load
  // event), P1 Critical, once per cancellation. View load opens the load at its current stage.
  'load.truck_cancelled': {
    label: 'Truck cancelled',
    category: 'trip_execution',
    intent: 'action',
    description: 'The transporter cancelled the truck; Loadsmart is arranging another.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: TruckCancelledContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p1_critical',
    dedupeKey: (context: TruckCancelledContext) => context.cancellationId,
    buildContent: (context: TruckCancelledContext) => ({
      title: `Truck ${context.vehicleNumber ?? ''} cancelled`.replace(/\s+/g, ' '),
      body:
        'The transporter cancelled this truck. ' +
        (context.next === 'reopen'
          ? "We're finding a new truck."
          : "We're arranging another and will send a new load memo."),
      highlights: [context.vehicleNumber ?? context.loadCode ?? ''].filter(Boolean),
      metadata: {
        ...loadMetadataOf(context),
        cta_label: 'View load',
        cta_path: `/loads/${context.loadId}`,
      },
    }),
  },
  // LS_N_0102 "Driver changed" — Tracking replaced the driver on a running load (stages 3–8, every
  // route). In app only, P2 Action, once per change. (Before the memo is accepted a new driver is a
  // new memo version, LS_N_0069.) The new driver gets LS_N_0127 / LS_N_0128 separately.
  'load.driver_changed': {
    label: 'Driver changed',
    category: 'trip_execution',
    intent: 'action',
    description: 'The driver on the load was replaced.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: DriverChangedContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: DriverChangedContext) => `${context.loadId}:${context.changedAt}`,
    buildContent: (context: DriverChangedContext) => {
      const vehicleNo = context.vehicleNo ?? context.loadCode ?? 'the load';
      const newDriver = [context.newDriverName, context.newDriverPhone].filter(Boolean).join(', ');
      return {
        title: `New driver on ${vehicleNo}`,
        body: `${newDriver} replaces ${context.oldDriverName ?? 'the previous driver'}.`,
        highlights: [vehicleNo],
        metadata: {
          ...loadMetadataOf(context),
          driver_name: context.newDriverName ?? '',
          driver_phone: context.newDriverPhone,
          old_driver_name: context.oldDriverName ?? '',
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0076 "e-LR ready" — Tracking issued the e-LR on a Loadsmart load (and again when it is
  // edited). In app to the account and the poster, P2 Action, once per e-LR revision. The same
  // notice goes on WhatsApp (messaging, template ls_n_0076_elr_ready) with the PDF attached.
  // Download e-LR opens the load, where the e-LR sits under Documents.
  'load.elr_ready': {
    label: 'e-LR ready',
    category: 'trip_execution',
    intent: 'action',
    description: 'Tracking issued the e-LR: print it and give it to the driver.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: ElrReadyContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: ElrReadyContext) => `${context.loadId}:${context.revision}`,
    buildContent: (context: ElrReadyContext) => ({
      title: `e-LR ready: ${context.elrNumber}`,
      body: 'Print it and give it to the driver before the truck leaves.',
      highlights: [context.elrNumber],
      metadata: {
        ...loadMetadataOf(context),
        elr_number: context.elrNumber,
        elr_revision: String(context.revision),
        elr_file_key: context.fileKey,
        cta_label: 'Download e-LR',
        cta_action: 'download_elr',
        cta_path: `/loads/${context.loadId}`,
      },
    }),
  },
  // LS_N_0104 (in app) — the contracted transporter rejected the indent; the load is open to the
  // market. Once per rejection. View bids opens the load.
  'load.indent_rejected': {
    label: 'Indent rejected',
    category: 'trip_execution',
    intent: 'action',
    description: 'The contracted transporter rejected the indent; the load is open to others.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: IndentTransporterContext) =>
      `${context.loadId}:${context.transporterId ?? ''}`,
    buildContent: (context: IndentTransporterContext) => ({
      title: `${context.transporterName ?? 'The transporter'} rejected the indent`,
      body: `${context.loadCode ?? 'Your load'} is now open to other transporters.`,
      highlights: [context.loadCode ?? 'Your load'],
      metadata: {
        ...loadMetadataOf(context),
        cta_label: 'View bids',
        cta_path: `/loads/${context.loadId}`,
      },
    }),
  },
  // IND-01 (in app only) — the contracted transporter accepted the indent with a truck number.
  'load.indent_accepted': {
    label: 'Indent accepted',
    category: 'trip_execution',
    intent: 'update',
    description: 'The contracted transporter accepted the indent and sent the truck number.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: IndentTransporterContext) =>
      `${context.loadId}:${context.transporterId ?? ''}`,
    buildContent: (context: IndentTransporterContext) => ({
      title: `${context.transporterName ?? 'The transporter'} accepted ${context.loadCode ?? 'your load'}`,
      body: `Truck ${context.vehicleNo ?? '-'} at the agreed freight of ${context.agreedFreight ?? '-'}. Driver details and the load memo come next.`,
      highlights: [context.loadCode ?? 'your load'],
      metadata: {
        ...loadMetadataOf(context),
        cta_label: 'View load',
        cta_path: `/loads/${context.loadId}`,
      },
    }),
  },
  // LS_N_0072 — the trip started for the loading point (driver's Start tap, 3 km moved, or marked
  // by Loadsmart; not when the shipper marked it — load-alerts.ts). All routes. In app to the
  // account and the poster, once per trip. It replaces the generic "On the way to loading" stage
  // card. The spec's "ETA {{eta}}" is left out: tracking's ETA is to the drop, not the loading
  // point (user, 2 Dec).
  'load.trip_started': {
    label: 'Truck started for loading',
    category: 'trip_execution',
    intent: 'update',
    description: 'The truck started for the loading point.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: TripStartedContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: TripStartedContext) => context.loadId,
    buildContent: (context: TripStartedContext) => {
      const vehicleLabel = context.vehicleNo ?? context.loadCode ?? 'The truck';
      return {
        title: 'Truck on the way to loading',
        body: `${vehicleLabel} has started for ${context.loadingPoint ?? 'the loading point'}.`,
        highlights: [vehicleLabel],
        metadata: {
          ...loadMetadataOf(context),
          started_at: context.startedAt,
          cta_label: 'Track truck',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0101 — the load was cancelled (every route): in app to the account and the poster, once.
  // Brokers / transporters hear on WhatsApp (LS_N_0118), the driver separately (LS_N_0133).
  'load.load_cancelled': {
    label: 'Load cancelled',
    category: 'trip_execution',
    intent: 'update',
    description: 'A load was cancelled.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: LoadCancelledContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: LoadCancelledContext) => context.loadId,
    buildContent: (context: LoadCancelledContext) => {
      const loadRef = context.loadCode ?? 'Your load';
      const why = context.reason ? ` Reason: ${context.reason}.` : '';
      return {
        title: 'Load cancelled',
        body:
          context.cancelledBy === 'loadsmart'
            ? `Loadsmart cancelled ${loadRef}.${why} Call us if this is unexpected.`
            : `${loadRef} is cancelled. We've told the transporter and stopped tracking.${why}`,
        highlights: [loadRef],
        metadata: {
          ...loadMetadataOf(context),
          cancelled_at: context.cancelledAt,
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0071 — the shipper accepted the load memo (Loadsmart, own transporter and indent loads):
  // in app to the account and the poster. Once per accepted memo. Track truck opens the load's
  // live map. The spec's email (accepted memo PDF attached) is skipped for now — no MSG91 email
  // template yet (user, 2 Dec).
  'load.truck_assigned': {
    label: 'Truck assigned',
    category: 'trip_execution',
    intent: 'update',
    description: 'The load memo was accepted and the truck is assigned.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: TruckAssignedContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: TruckAssignedContext) => context.memoId,
    buildContent: (context: TruckAssignedContext) => {
      const vehicleNo = context.vehicleNo ?? '-';
      return {
        title: `Truck assigned: ${vehicleNo}`,
        body: `Driver ${context.driverName ?? '-'}, ${context.driverPhone ?? '-'}. See where the truck is now.`,
        highlights: [vehicleNo],
        metadata: {
          ...loadMetadataOf(context),
          memo_id: context.memoId,
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          cta_label: 'Track truck',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // MEMO-01 Not available — the shipper is told the truck is no longer free and can pick another.
  'load.memo_truck_unavailable': {
    label: 'Truck no longer available',
    category: 'trip_execution',
    intent: 'action',
    description: 'The truck on an expired load memo is no longer free.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: MemoTimedOutContext) => context.memoId,
    buildContent: (context: MemoTimedOutContext) => ({
      title: 'Truck no longer available',
      body: `Truck ${context.vehicleNo ?? '-'} is no longer free for ${context.loadCode ?? 'your load'}. Pick another truck for this load.`,
      highlights: [context.loadCode ?? 'your load'],
      metadata: {
        ...loadMetadataOf(context),
        memo_id: context.memoId,
        cta_label: 'View load',
        cta_path: `/loads/${context.loadId}`,
      },
    }),
  },
  // LS_N_0066 — confirms the post went through (load-flow spec §13). In app only, once per load,
  // to every user on the shipper account: every one of them can see the load (user, 27 Nov).
  // It replaced load.no_transporter_on_lane, which is not in the spec (user, 27 Nov).
  'load.load_posted': {
    label: 'Load posted',
    category: 'trip_execution',
    intent: 'update',
    description: "Your load is posted and we're finding a truck. Bids show on the load.",
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: LoadPostedContext) => context.loadId,
    buildContent: (context: LoadPostedContext) => {
      const loadName = context.loadCode ?? 'Your load';
      const lane =
        context.origin && context.destination
          ? `${context.origin} to ${context.destination}`
          : (context.route ?? loadName);
      const forWhen = context.reportingAt ? ` for ${formatIndiaDateTime(context.reportingAt)}` : '';
      return {
        title: `Load posted: ${lane}`,
        body: `We're finding a truck${forWhen}. Bids will show here.`,
        highlights: [loadName],
        metadata: {
          ...loadMetadataOf(context),
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0138 — "No truck confirmed yet" (Placement console spec), in app; the WhatsApp half goes
  // from modules/messaging. The app shows Placed elsewhere / Still need it on the load.
  'load.no_truck_yet': {
    label: 'No truck confirmed yet',
    category: 'trip_execution',
    intent: 'action',
    description: 'Bidding closes soon and no truck is confirmed. Tell us if you still need it.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: NoTruckYetContext) => `${context.loadId}:${context.closesAt}`,
    buildContent: (context: NoTruckYetContext) => ({
      title: `No truck confirmed yet: ${context.loadCode ?? 'your load'}`,
      body: `Reporting ${formatIndiaDateTime(context.reportingAt)}; bidding closes ${formatIndiaDateTime(context.closesAt)}. Has it been placed elsewhere, or do you still need it?`,
      highlights: [context.loadCode ?? 'Your load'],
      metadata: {
        ...loadMetadataOf(context),
        cta_label: 'Answer',
        cta_path: `/loads/${context.loadId}`,
      },
    }),
  },
  // LS_N_0137 — "Rate agreed on call" (Placement console spec, 30 Nov 2026), in app; the WhatsApp
  // half goes from modules/messaging. The app shows Not confirmed by me on the load until he
  // accepts the memo.
  'load.call_rate_agreed': {
    label: 'Rate agreed on call',
    category: 'trip_execution',
    intent: 'action',
    description: 'Loadsmart recorded the rate you agreed on a call.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: CallRateAgreedContext) => `${context.loadId}:${context.agreedAt}`,
    buildContent: (context: CallRateAgreedContext) => {
      const price = Number(context.price).toLocaleString('en-IN');
      return {
        title: `Rate agreed on call: ₹${price}`,
        body: `As discussed on call, the revised rate for ${context.loadCode ?? 'your load'} is ₹${price}. If this is not what you agreed, tap Not confirmed by me on the load.`,
        highlights: [context.loadCode ?? 'Your load'],
        metadata: {
          ...loadMetadataOf(context),
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0139 — "Reporting time changed" (Placement console spec, 30 Nov 2026). Information only,
  // so in app only, to every user on the shipper account.
  'load.reporting_changed': {
    label: 'Reporting time changed',
    category: 'trip_execution',
    intent: 'update',
    description: 'Loadsmart changed the truck reporting time, as agreed with you on a call.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: ReportingChangedContext) => `${context.loadId}:${context.reportingAt}`,
    buildContent: (context: ReportingChangedContext) => {
      const reporting = formatIndiaDateTime(context.reportingAt);
      return {
        title: `Reporting time changed to ${reporting}`,
        body: `As agreed on call, the truck for ${context.loadCode ?? 'your load'} now reports at ${reporting}. Bidding closes at ${formatIndiaDateTime(context.closesAt)}.`,
        highlights: [context.loadCode ?? 'Your load'],
        metadata: {
          ...loadMetadataOf(context),
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // "Every stage change sends the shipper an in-app notification" (load module spec p.30) — for
  // the stages without a type of their own. In-app only: an update.
  'load.stage_changed': {
    label: 'Load stage changed',
    category: 'trip_execution',
    intent: 'update',
    description: 'A load moved to its next stage.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: StageChangedContext) => `${context.loadId}-${context.stage}`,
    buildContent: (context: StageChangedContext) => {
      const stageLabel = STAGE_CHANGED_CARD_LABELS[context.stage] ?? context.stage;
      const loadName = context.loadCode ?? 'Your load';
      return {
        title: `${loadName}: ${stageLabel}`,
        body: `${loadName}${context.route ? ` (${context.route})` : ''} is now at "${stageLabel}" since ${formatIndiaDateTime(context.changedAt)}.`,
        highlights: [loadName],
        metadata: {
          ...loadMetadataOf(context),
          stage: context.stage,
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0086 — the truck reached the unloading point (own transporter, indent and own fleet,
  // stage 8): the shipper uploads the POD — front and back photos, a required remark ("no
  // remarks" allowed) and an issue type if any. In app only, to the account and the poster; on
  // arrival, then the reminder below after 6 hours if there is still no POD. Sits beside LS_N_0031
  // (the "reached" update). The transporter is told by LS_N_0124 (WhatsApp, messaging module).
  'load.upload_pod': {
    label: 'Upload the POD',
    category: 'trip_execution',
    intent: 'action',
    description: 'The truck reached the unloading point; upload the POD.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: UploadPodContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: UploadPodContext) => context.loadId,
    buildContent: buildUploadPodContent,
  },
  // LS_N_0086 reminder — 6 hours after arrival; dropped once a POD is in.
  'load.upload_pod_reminder': {
    label: 'Upload the POD (reminder)',
    category: 'trip_execution',
    intent: 'action',
    description: 'Reminder: the truck is at the unloading point and no POD is in.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: UploadPodContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: UploadPodContext) => `${context.loadId}-reminder`,
    buildContent: buildUploadPodContent,
  },
  // LS_N_0096 — the load is Delivered without issues (own transporter and indent, stage 9): the
  // shipper uploads the transporter's invoice, which moves the load to Invoice generated and
  // triggers LS_N_0097. In app only, to the account and the poster; once, then the reminder below
  // after 3 days. (The spec also waits for the original POD on own-transporter loads; the app has
  // no way to record that there yet, so it fires on Delivered.)
  'load.upload_transporter_invoice': {
    label: "Upload the transporter's invoice",
    category: 'money',
    intent: 'action',
    description: "The load is delivered; upload the transporter's invoice to move to payment.",
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: UploadInvoiceContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: UploadInvoiceContext) => context.loadId,
    buildContent: buildUploadInvoiceContent,
  },
  // LS_N_0096 reminder — 3 days after delivery; dropped once the invoice is uploaded.
  'load.upload_transporter_invoice_reminder': {
    label: "Upload the transporter's invoice (reminder)",
    category: 'money',
    intent: 'action',
    description: "Reminder: the transporter's invoice is still not uploaded.",
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: UploadInvoiceContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: UploadInvoiceContext) => `${context.loadId}-reminder`,
    buildContent: buildUploadInvoiceContent,
  },
  // LS_N_0097 — the transporter's invoice was uploaded (own transporter and indent loads, stage
  // 11): the shipper records the payment — amount and UTR, advice or screenshot. In app only, to
  // the account and the poster; once, then the reminder below after 3 days. Replaces the generic
  // "Invoice generated" card on these routes (load-alerts.ts notifier).
  'load.record_payment': {
    label: 'Record the payment',
    category: 'money',
    intent: 'action',
    description: "The transporter's invoice is uploaded; record the payment to close the load.",
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: RecordPaymentContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: RecordPaymentContext) => context.loadId,
    buildContent: buildRecordPaymentContent,
  },
  // LS_N_0097 reminder — 3 days after the invoice upload; dropped once the payment is recorded.
  'load.record_payment_reminder': {
    label: 'Record the payment (reminder)',
    category: 'money',
    intent: 'action',
    description: "Reminder: the transporter's invoice is still waiting for its payment.",
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: RecordPaymentContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: RecordPaymentContext) => `${context.loadId}-reminder`,
    buildContent: buildRecordPaymentContent,
  },
  // LS_N_0090 — Receivables issued the invoice on a Loadsmart load (stage 11, Invoice generated):
  // to the account and the poster, once per invoice. In app and email always (the invoice PDF and
  // the POD PDF attached separately); the WhatsApp copy (one merged PDF, template
  // ls_n_0090_invoice_ready) goes only when Receivables ticks it, from the messaging module.
  // View invoice opens the invoice with the POD and papers; Record payment opens the payment
  // form. Replaces the generic "Invoice generated" stage card.
  'load.invoice_ready': {
    label: 'Invoice ready',
    category: 'money',
    intent: 'action',
    description: 'Loadsmart issued the invoice: view it with the POD and papers, then pay.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: InvoiceReadyContext) => context.createdBy ?? null,
    channels: ['email'],
    defaultChannels: ['email'],
    severity: 'p2_action',
    emailCtaPath: (context: InvoiceReadyContext) => FRONTEND_PATHS.load(context.loadId),
    dedupeKey: (context: InvoiceReadyContext) => context.invoiceId,
    templates: {
      email: {
        // Subject "Invoice {{invoice_no}} for {{load_ref}}, due {{due_date}}".
        templateKey: 'MSG91_EMAIL_TEMPLATE_INVOICE_READY',
        variables: {
          invoice_no: 'invoice_number',
          load_ref: 'load_code',
          due_date: 'due_date_label',
          amount: 'amount',
        },
      },
    },
    buildContent: (context: InvoiceReadyContext) => {
      const loadRef = context.loadCode ?? 'your load';
      const dueLabel = context.dueDate ? formatIndiaDate(context.dueDate) : '';
      const due = dueLabel ? `, due ${dueLabel}` : '';
      const attachments = [
        context.invoiceFileKey
          ? { key: context.invoiceFileKey, name: `Invoice ${context.invoiceNumber}.pdf` }
          : null,
        context.podFileKey ? { key: context.podFileKey, name: `POD ${loadRef}.pdf` } : null,
      ].filter((file): file is { key: string; name: string } => file !== null);
      return {
        title: `Invoice ${context.invoiceNumber}: ${context.amount}`,
        body: `For ${loadRef}${due}. The POD and papers are attached.`,
        highlights: [context.invoiceNumber, context.amount],
        metadata: {
          ...loadMetadataOf(context),
          invoice_id: context.invoiceId,
          invoice_number: context.invoiceNumber,
          amount: context.amount,
          due_date: context.dueDate ?? '',
          due_date_label: dueLabel,
          // JSON: the email channel turns each key into a fresh signed link at send time.
          email_attachments: JSON.stringify(attachments),
          cta_label: 'View invoice',
          cta_action: 'view_invoice',
          cta_path: `/loads/${context.loadId}`,
          secondary_cta_label: 'Record payment',
          secondary_cta_action: 'record_payment',
          secondary_cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0087 — Tracking approved the POD of a Loadsmart load with nothing noted (stage 9,
  // Delivered without issues). In app and email (the POD attached), P3, once per load, to the
  // account and the poster. No WhatsApp or SMS template. View POD opens the load. The generic
  // trip-completed card (LS_N_0033, a tracking event) is separate and still fires.
  'load.delivered': {
    label: 'Delivered',
    category: 'trip_execution',
    intent: 'update',
    description: 'The load was delivered with nothing noted: the POD is attached.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: DeliveredContext) => context.createdBy ?? null,
    channels: ['email'],
    defaultChannels: ['email'],
    severity: 'p3_info',
    emailCtaPath: (context: DeliveredContext) => FRONTEND_PATHS.load(context.loadId),
    dedupeKey: (context: DeliveredContext) => context.loadId,
    templates: {
      email: {
        // Subject "Delivered: {{load_ref}}, POD attached".
        templateKey: 'MSG91_EMAIL_TEMPLATE_DELIVERED',
        variables: { load_ref: 'load_code', delivered_at: 'delivered_at_label' },
      },
    },
    buildContent: (context: DeliveredContext) => {
      const loadRef = context.loadCode ?? 'your load';
      const at = formatIndiaDateTime(context.deliveredAt);
      const attachments = (context.podFileKeys ?? []).map((key, index) => ({
        key,
        name: `POD ${loadRef}${index === 0 ? '' : ' (back)'}`,
      }));
      return {
        title: `Delivered: ${loadRef}`,
        body: `Delivered at destination on ${at}. The POD is attached.`,
        highlights: [loadRef],
        metadata: {
          ...loadMetadataOf(context),
          delivered_at: context.deliveredAt,
          delivered_at_label: at,
          // JSON: the email channel turns each key into a fresh signed link at send time.
          email_attachments: JSON.stringify(attachments),
          cta_label: 'View POD',
          cta_action: 'view_pod',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0095 — an own-transporter load was delivered (stage 9). In app only, P3, once per load, to
  // the account and the poster. Mark received records that the transporter's original POD arrived
  // (POST /loads/loads/:id/original-pod/received). LS_N_0096 (Upload the transporter's invoice) is
  // sent on Delivered as before, not held back by this card.
  'load.waiting_original_pod': {
    label: 'Waiting for the original POD',
    category: 'pod_billing',
    intent: 'update',
    description:
      "An own-transporter load was delivered: mark the transporter's original POD received.",
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: WaitingOriginalPodContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: WaitingOriginalPodContext) => context.loadId,
    buildContent: (context: WaitingOriginalPodContext) => {
      const transporter = context.transporterName ?? 'the transporter';
      return {
        title: 'Waiting for the original POD',
        body: `Mark it received when ${transporter} sends it. Then upload their invoice.`,
        highlights: [transporter],
        metadata: {
          ...loadMetadataOf(context),
          cta_label: 'Mark received',
          cta_action: 'mark_original_pod_received',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0092 — Payables couriered the original POD to a shipper who needs the hard copy (stage 9
  // or 10, Loadsmart loads). In app to the account and the poster, P2 Action, once; the WhatsApp
  // copy (ls_n_0092_original_pod_sent) goes with it from the messaging module. Reminded after 5
  // days while it is not marked received. Mark received sets the original POD to Received by
  // shipper (the shipper endpoint, POST /loadsmart/loads/:id/original-pod/received).
  'load.original_pod_sent': {
    label: 'Original POD on its way',
    category: 'pod_billing',
    intent: 'action',
    description:
      'Loadsmart sent you the original POD by courier: mark it received when it arrives.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: OriginalPodSentContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: OriginalPodSentContext) => context.loadId,
    buildContent: buildOriginalPodSentContent,
  },
  'load.original_pod_sent_reminder': {
    label: 'Original POD on its way (reminder)',
    category: 'pod_billing',
    intent: 'action',
    description: 'Reminder: the original POD was sent to you and is not marked received yet.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: OriginalPodSentContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: OriginalPodSentContext) => `${context.loadId}-reminder`,
    buildContent: buildOriginalPodSentContent,
  },
  // LS_N_0088 — Tracking approved the POD of a Loadsmart load with damage, shortage, pilferage or
  // another issue noted (stage 10, Delivered with issues; a CS claim opens with it). In app only,
  // P1, once per load, to the account and the poster. No WhatsApp: Customer Support phones the
  // shipper (the old ls_n_0088 template is not used). Add claim details opens the load's claim:
  // deduct yes or no, amount, debit note. The broker is told separately (LS_N_0114).
  'load.delivery_issue': {
    label: 'Issue on delivery',
    category: 'pod_billing',
    intent: 'action',
    description:
      'The POD notes an issue on delivery: tell us if you will deduct, add your debit note.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: DeliveryIssueContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p1_critical',
    dedupeKey: (context: DeliveryIssueContext) => context.loadId,
    buildContent: (context: DeliveryIssueContext) => {
      const issue = deliveryIssueLabel(context.issueType);
      const loadRef = context.loadCode ?? 'your load';
      return {
        title: `Issue on delivery: ${issue}`,
        body: `The POD for ${loadRef} notes ${issue.toLowerCase()}. Tell us if you'll deduct, and add your debit note.`,
        highlights: [issue],
        metadata: {
          ...loadMetadataOf(context),
          issue_type: context.issueType ?? '',
          cta_label: 'Add claim details',
          cta_action: 'add_claim_details',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0089 — Customer support marked the claim resolved (stage 10, Delivered with issues,
  // Loadsmart loads): in app only for now (the WhatsApp template is on hold, and the old
  // ls_n_0089 must not be used), P2 Action, to the account and the poster. Accept resolution
  // closes the claim and posts the deduction; Reply to support opens the load. Reminded after 24
  // and 72 hours while it is still waiting.
  'load.accept_resolution': {
    label: 'Accept the resolution',
    category: 'pod_billing',
    intent: 'action',
    description: 'Support resolved the delivery issue: read it and accept, or reply to support.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: AcceptResolutionContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: AcceptResolutionContext) => context.claimId,
    buildContent: buildAcceptResolutionContent,
  },
  'load.accept_resolution_reminder': {
    label: 'Accept the resolution (reminder)',
    category: 'pod_billing',
    intent: 'action',
    description: 'Reminder: support resolved the delivery issue and is waiting for you to accept.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: AcceptResolutionContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: AcceptResolutionContext) => `${context.claimId}-${context.hours ?? 0}h`,
    buildContent: buildAcceptResolutionContent,
  },
  // LS_N_0091 — Receivables tapped "Remind shipper" on a due or overdue Loadsmart invoice
  // (stage 11, Invoice generated): in app to the account and the poster, one card per tap. The
  // WhatsApp copy (template ls_n_0091_payment_reminder, the merged invoice + POD PDF, a Record
  // payment Flow button) goes with it from the messaging module. P2 Action, P1 once overdue (a
  // second type, since severity is fixed per type). No automatic reminders. Dropped once the
  // shipper has reported the payment (the load left Invoice generated).
  'load.payment_reminder': {
    label: 'Payment reminder',
    category: 'money',
    intent: 'action',
    description: 'Loadsmart reminds you an invoice is due: record the payment so we can match it.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: PaymentReminderContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: PaymentReminderContext) => `${context.invoiceId}-${context.remindedAt}`,
    buildContent: buildPaymentReminderContent,
  },
  'load.payment_overdue_reminder': {
    label: 'Payment overdue',
    category: 'money',
    intent: 'action',
    description:
      'Loadsmart reminds you an invoice is overdue: record the payment so we can match it.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: PaymentReminderContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p1_critical',
    dedupeKey: (context: PaymentReminderContext) => `${context.invoiceId}-${context.remindedAt}`,
    buildContent: buildPaymentReminderContent,
  },
  // LS_N_0079 — Payables recorded the carrier advance paid (a Loadsmart load): the shipper owes
  // Loadsmart its advance, due the loading date plus the shipper's advance days. In app on
  // creation (WhatsApp template ls_n_0079_advance_due goes with it from the messaging module),
  // then again only when Receivables taps Remind shipper. P2 Action; the overdue type is P1 with
  // the title "Advance overdue by N days" (severity is fixed per type). Dropped once the shipper's
  // advance is in (advancePaidAt) or the load is gone.
  'load.ls_advance_due': {
    label: 'Advance due',
    category: 'money',
    intent: 'action',
    description: 'Loadsmart has paid the broker the advance: pay yours and record the payment.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: LoadsmartAdvanceDueContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: LoadsmartAdvanceDueContext) =>
      `${context.loadId}-advance-${context.remindedAt ?? 'first'}`,
    buildContent: buildLoadsmartAdvanceDueContent,
  },
  'load.ls_advance_overdue': {
    label: 'Advance overdue',
    category: 'money',
    intent: 'action',
    description: 'Your advance to Loadsmart is overdue: pay it and record the payment.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: LoadsmartAdvanceDueContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p1_critical',
    dedupeKey: (context: LoadsmartAdvanceDueContext) =>
      `${context.loadId}-advance-${context.remindedAt ?? 'first'}`,
    buildContent: buildLoadsmartAdvanceDueContent,
  },
  // LS_N_0098 — the load is Closed (both sides settled on a Loadsmart load; payment recorded on
  // own routes). In app only, once per load, to the account and the poster. Download files
  // fetches the memo, papers, POD and invoice. No WhatsApp / SMS / email template exists.
  'load.closed': {
    label: 'Load closed',
    category: 'trip_execution',
    intent: 'update',
    description: 'The load is closed: everything is settled and the files can be downloaded.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: LoadClosedContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: LoadClosedContext) => context.loadId,
    buildContent: (context: LoadClosedContext) => {
      const loadRef = context.loadCode ?? 'Your load';
      return {
        title: `Load closed: ${loadRef}`,
        body: 'Everything is settled. Download the memo, papers and invoice any time.',
        highlights: [loadRef],
        metadata: {
          ...loadMetadataOf(context),
          closed_at: context.closedAt,
          cta_label: 'Download files',
          cta_action: 'download_files',
          cta_path: `/loads/${context.loadId}`,
          // One zip of every current file on the load, whatever its type or format (memo, papers,
          // POD, invoices, photos, proofs) — the shipper "Download all" endpoint.
          download_path: `/v1/loads/loads/${context.loadId}/documents-bundle/zip`,
        },
      };
    },
  },
  // LS_N_0067 (in app) — Loadsmart's bid: Review bid opens the load, where Accept / Negotiate /
  // Reject are. A revised bid replaces the card; it is closed once the bid is answered.
  'load.loadsmart_bid': {
    label: "Loadsmart's bid",
    category: 'trip_execution',
    intent: 'action',
    description: 'Loadsmart sent a bid for your load: accept it, negotiate or reject it.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: LoadsmartBidContext) => context.bidId,
    buildContent: (context: LoadsmartBidContext) => {
      const loadName = context.loadCode ?? 'your load';
      return {
        title: "Loadsmart's bid",
        body: `Truck ${context.vehicleNo ?? '-'}, ${context.price ?? '-'} for ${loadName}${context.route ? ` (${context.route})` : ''}. Accept it and we'll send the load memo with the driver details.`,
        highlights: [loadName],
        metadata: {
          ...loadMetadataOf(context),
          bid_id: context.bidId,
          cta_label: 'Review bid',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0103 (in app) — bids received, in real time; Compare bids opens the load's bids.
  'load.bids_received': {
    label: 'Bids received',
    category: 'trip_execution',
    intent: 'action',
    description: 'Transporters bid on your load.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    // One card per bid count and lowest rate: a revised bid shows up only when it changes them.
    dedupeKey: (context: BidsReceivedContext) =>
      `${context.loadId}-${context.bidCount ?? 0}-${context.bestRate ?? ''}`,
    buildContent: (context: BidsReceivedContext) => {
      const loadName = context.loadCode ?? 'your load';
      return {
        title: 'Bids received',
        body: `${context.bidCount ?? 0} bids on ${loadName}. Lowest is ${context.bestRate ?? '-'}.${context.loadsmartOnTop ? " Loadsmart's bid is on top." : ''}`,
        highlights: [loadName],
        metadata: {
          ...loadMetadataOf(context),
          bid_id: context.bidId,
          cta_label: 'Compare bids',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // BID-S1 (in app) — bidding closes in 15 minutes, with bids in and none accepted. Once per load.
  'load.bidding_closing': {
    label: 'Bidding closes soon',
    category: 'trip_execution',
    intent: 'action',
    description: 'Bidding on your load closes in 15 minutes: pick a bid.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: BiddingClosingContext) => context.loadId,
    buildContent: (context: BiddingClosingContext) => {
      const loadName = context.loadCode ?? 'your load';
      return {
        title: `Bidding closes at ${formatIndiaDateTime(context.closesAt)}`,
        body: `${context.bidCount ?? 0} bids on ${loadName}, lowest ${context.bestRate ?? '-'}. Pick one before bidding closes.`,
        highlights: [loadName],
        metadata: {
          ...loadMetadataOf(context),
          cta_label: 'Compare bids',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // BID-S2 (in app) — bidding closed with no bid accepted; once at close, one reminder 20 minutes
  // later. Transporters are not told at close.
  'load.bidding_closed': {
    label: 'Bidding closed',
    category: 'trip_execution',
    intent: 'action',
    description: 'Bidding on your load has closed and no bid is accepted yet.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p1_critical',
    dedupeKey: (context: BiddingClosedContext) => `${context.loadId}-${context.step}`,
    buildContent: (context: BiddingClosedContext) => {
      const loadName = context.loadCode ?? 'your load';
      return {
        title: 'Bidding closed: pick a bid',
        body: `Reporting is at ${formatIndiaDateTime(context.reportingAt)}. Pick a bid now so the truck reaches on time.`,
        highlights: [loadName],
        metadata: {
          ...loadMetadataOf(context),
          cta_label: 'Compare bids',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // NEG-02 (in app) — the transporter's price after the shipper's counter; Accept and Counter
  // open the load, where the bid is. One card per price he sends.
  'load.transporter_replied': {
    label: 'Transporter replied',
    category: 'trip_execution',
    intent: 'action',
    description: 'A transporter replied to your counter offer with his own price.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: TransporterRepliedContext) =>
      `${context.bidId}-${context.priceValue ?? ''}`,
    buildContent: (context: TransporterRepliedContext) => {
      const loadName = context.loadCode ?? 'your load';
      return {
        title: `${context.transporterName ?? 'The transporter'} replied: ${context.price ?? '-'}`,
        body: `Your offer was ${context.counter ?? '-'} for ${loadName}. Accept, counter again or reject.`,
        highlights: [loadName],
        metadata: {
          ...loadMetadataOf(context),
          bid_id: context.bidId,
          cta_label: 'Accept',
          cta_path: `/loads/${context.loadId}`,
          secondary_cta_label: 'Counter',
          secondary_cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0093 — Receivables matched a payment to the shipper's advance or invoice (Loadsmart loads,
  // Payment stage). In app only, one card per payment, to the account and the poster. View receipt
  // opens the load's money view. No WhatsApp / SMS / email template exists.
  'load.payment_matched': {
    label: 'Payment matched',
    category: 'money',
    intent: 'update',
    description: 'Loadsmart matched your payment to the advance or the invoice.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: PaymentMatchedContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: PaymentMatchedContext) => context.paymentId,
    buildContent: (context: PaymentMatchedContext) => ({
      title: `Payment received: ${context.amount}`,
      body: `Matched to ${context.matchedTo}. Thank you.`,
      highlights: [context.amount],
      metadata: {
        ...loadMetadataOf(context),
        payment_id: context.paymentId,
        payment_kind: context.paymentKind,
        matched_at: context.matchedAt,
        cta_label: 'View receipt',
        cta_action: 'view_receipt',
        cta_path: `/loads/${context.loadId}`,
      },
    }),
  },
  // LS_N_0068 — accepting Loadsmart's bid is not the confirmation; the load memo is.
  'load.loadsmart_bid_accepted': {
    label: "Loadsmart's bid accepted",
    category: 'trip_execution',
    intent: 'update',
    description:
      "The shipper accepted Loadsmart's bid; the truck and driver details and the load memo follow.",
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: LoadsmartBidAcceptedContext) => `${context.loadId}-${context.bidId}`,
    buildContent: (context: LoadsmartBidAcceptedContext) => {
      const loadName = context.loadCode ?? 'Your load';
      return {
        title: 'Bid accepted',
        body: `Truck ${context.vehicleNo ?? '-'} is lined up. Check the load memo with the driver details when it comes, and accept it to send the truck to the loading point.`,
        highlights: [loadName],
        metadata: {
          ...loadMetadataOf(context),
          bid_id: context.bidId,
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // Tracking answered the shipper's "Ask about it" on a Loadsmart charge — to the person who
  // asked, in-app + push. (WhatsApp needs an approved MSG91 template before it can be added.)
  'load.charge_query_answered': {
    label: 'Charge question answered',
    category: 'money',
    intent: 'action',
    description: 'Loadsmart answered your question on a charge; it is back with you to approve.',
    recipientRoles: [],
    recipientUserId: (context: ChargeQueryAnsweredContext) => context.queriedBy,
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: ChargeQueryAnsweredContext) => context.chargeId,
    buildContent: (context: ChargeQueryAnsweredContext) => {
      const loadName = context.loadCode ?? 'your load';
      return {
        title: `Loadsmart answered your question on ${loadName}`,
        body: `${context.chargeLabel} (${context.amount}): ${context.reply}`,
        highlights: [context.amount],
        metadata: {
          ...loadMetadataOf(context),
          charge_id: context.chargeId,
          cta_label: 'Review charge',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0078 "Charge to approve" — Tracking added a charge the shipper master does not pre-approve
  // (a head and amount within the pre-approved limits is approved on its own and sends nothing).
  // In app plus WhatsApp (ls_n_0078_charge_to_approve, sent from the resolver's hook like
  // LS_N_0084), at once, after 6 hours and the next day while the charge is still with the shipper.
  'load.charge_to_approve': {
    label: 'Charge to approve',
    category: 'money',
    intent: 'action',
    description: 'Loadsmart added a charge on your load. Approve it or raise a query.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: ChargeToApproveContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: ChargeToApproveContext) => `${context.chargeId}-${context.step}`,
    buildContent: (context: ChargeToApproveContext) => {
      const loadName = context.loadCode ?? 'your load';
      const head = context.chargeHead ?? 'Charge';
      const amount = `₹${Number(context.amount ?? 0).toLocaleString('en-IN')}`;
      return {
        title: `Approve charge: ${amount}`,
        body: `${head} on ${loadName}${context.remark ? `: ${context.remark}` : ''}. Approve it or raise a query.`,
        highlights: [amount, loadName],
        metadata: {
          ...loadMetadataOf(context),
          charge_id: context.chargeId,
          cta_label: 'Approve charge',
          cta_action: 'approve_charge',
          cta_path: `/loads/${context.loadId}`,
          secondary_cta_label: 'Raise query',
          secondary_cta_action: 'raise_charge_query',
        },
      };
    },
  },
  // LS_N_0077 "Truck loaded" — the load moved to Loaded on any route: own routes once the LR,
  // e-way bill and goods invoice are in; a Loadsmart load once Tracking approves the papers (or
  // the shipper releases the truck). In app to the account and the poster, once. View papers
  // opens the load's papers.
  'load.vehicle_loaded': {
    label: 'Truck loaded',
    category: 'trip_execution',
    intent: 'update',
    description: 'The truck is loaded and the loading papers are in.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: VehicleLoadedContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: VehicleLoadedContext) => context.loadId,
    buildContent: (context: VehicleLoadedContext) => {
      const vehicleLabel = context.vehicleNo ?? context.loadCode ?? 'The truck';
      const loadingPoint = context.loadingPoint ?? 'the loading point';
      return {
        title: 'Truck loaded',
        body: `${vehicleLabel} is loaded at ${loadingPoint}. Papers are in.`,
        highlights: [vehicleLabel],
        metadata: {
          ...loadMetadataOf(context),
          loading_point: context.loadingPoint ?? '',
          loaded_at: context.loadedAt,
          cta_label: 'View papers',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0073 "Has the truck started?" — queued when a truck is assigned, for 2 h and 1 h before
  // the reporting time. Own transporter, indent and own-fleet loads with no tracking on the truck;
  // the resolver drops it once the trip is started (Mark started, source shipper), when the
  // truck is tracked, and on Loadsmart loads (there the alert is Tracking's). In app only.
  'load.pickup_reminder': {
    label: 'Has the truck started?',
    category: 'trip_execution',
    intent: 'action',
    description:
      "Trip not started 2 hours and 1 hour before the reporting time, on a truck we can't track.",
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: LoadArrivalReminderContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: LoadArrivalReminderContext) =>
      `${context.loadId}-${context.leadMinutes}-${context.dueAt}`,
    buildContent: (context: LoadArrivalReminderContext) => {
      const vehicleLabel = context.vehicleNo ?? context.loadCode ?? 'the truck';
      return {
        title: `Has ${vehicleLabel} started?`,
        body: `We can't track this truck. It reports at ${formatIndiaTime(context.dueAt)}.`,
        highlights: [vehicleLabel],
        metadata: {
          ...loadMetadataOf(context),
          due_at: context.dueAt,
          driver_phone: context.driverPhone ?? '',
          cta_label: 'Mark started',
          cta_path: `/loads/${context.loadId}`,
          secondary_cta_label: context.driverPhone ? 'Call driver' : '',
        },
      };
    },
  },

  // 2 h and 1 h before the drop ETA with no tracking — queued when the load is Loaded.
  'load.drop_reminder': {
    label: 'Drop reminder',
    category: 'trip_execution',
    intent: 'update',
    description: 'Truck not yet marked at the unloading point 2 hours and 1 hour before the ETA.',
    recipientRoles: [DISPATCH_ROLE, DOCUMENTS_OPS_ROLE],
    channels: [...ALL_CHANNELS],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: LoadArrivalReminderContext) =>
      `${context.loadId}-${context.leadMinutes}-${context.dueAt}`,
    buildContent: (context: LoadArrivalReminderContext) => {
      const vehicleLabel = context.vehicleNo ?? context.loadCode ?? 'The truck';
      const hours = context.leadMinutes >= 120 ? '2 hours' : '1 hour';
      return {
        title: `Drop ETA in ${hours}: is ${vehicleLabel} close?`,
        body: `Load ${context.loadCode} is due at the unloading point at ${formatIndiaTime(context.dueAt)}${
          context.consignee ? ` for ${context.consignee}` : ''
        }. Call the driver, then mark the truck reached the unloading point.`,
        highlights: [vehicleLabel],
        metadata: {
          ...loadMetadataOf(context),
          due_at: context.dueAt,
          cta_label: 'Mark reached',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // Loadsmart invoice due in 2 days — queued when Receivables raises it; dropped once the shipper
  // has submitted the payment.
  'load.invoice_due_reminder': {
    label: 'Loadsmart invoice due',
    category: 'money',
    intent: 'action',
    description: "A Loadsmart invoice falls due in 2 days and isn't paid yet.",
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: () => ({ permission: PAYMENTS_MANAGE }),
    channels: [...ALL_CHANNELS],
    defaultChannels: ['push', 'email'],
    severity: 'p2_action',
    dedupeKey: (context: InvoiceDueContext) => `${context.loadId}-${context.invoiceNumber}`,
    buildContent: (context: InvoiceDueContext) => ({
      title: `Invoice ${context.invoiceNumber} is due on ${context.dueDate}`,
      body: `${context.balanceDue} is due to Loadsmart for load ${context.loadCode ?? ''}. Pay by UPI QR or bank transfer and add the UTR on the load.`,
      highlights: [context.balanceDue],
      metadata: {
        ...loadMetadataOf(context),
        invoice_number: context.invoiceNumber,
        due_date: context.dueDate,
        cta_label: 'Pay invoice',
        cta_path: `/loads/${context.loadId}`,
      },
    }),
  },

  // LS_N_0021 — the trip-timing sweep (every 5 min, trip-timing.ts) sends this when a load is
  // not at the loading point 60 min after its reporting time, then at 3 h and 5 h (3 alerts at most);
  // org admins are added from the 3 h one. The reporting time is the posting's pickup time, or the
  // pickup date at DEFAULT_REPORTING_TIME_IST. Stops as soon as the vehicle reaches the plant
  // (manual "Reached loading point" or tracking's geofence entry). "Last seen" comes from tracking's last
  // position, left out when it has none. P1 (pings through quiet hours): in-app + push + WhatsApp
  // + SMS to trip.track holders plus the user who created the load.
  'load.vehicle_not_reported': {
    label: 'Vehicle not reported for loading',
    category: 'trip_execution',
    intent: 'update',
    description: 'The vehicle is over an hour late reaching the loading point.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    extraRecipientRoles: (context: VehicleNotReportedContext) =>
      context.step >= 1 ? [ORG_ADMIN_ROLE] : [],
    alsoNotifyUserId: (context: VehicleNotReportedContext) => context.createdBy,
    channels: ['push', 'whatsapp', 'sms'],
    defaultChannels: ['push', 'whatsapp', 'sms'],
    severity: 'p1_critical',
    dedupeKey: (context: VehicleNotReportedContext) => `${context.loadId}-${context.step}`,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_NOT_REPORTED',
        variables: { var1: 'vehicle_no' },
      },
      whatsapp: {
        templateKey: 'MSG91_WHATSAPP_TEMPLATE_NOT_REPORTED',
        variables: [
          'first_name',
          'vehicle_no',
          'delay_duration',
          'origin',
          'load_code',
          'driver_name',
          'driver_phone',
        ],
      },
    },
    buildContent: (context: VehicleNotReportedContext, recipient) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const origin = context.origin ?? 'the loading point';
      const late = durationOf(context.lateMinutes ?? 0);
      const lastSeen =
        context.distanceAwayKm != null || context.lastSeenPlace
          ? ` Last seen${context.distanceAwayKm != null ? ` ${context.distanceAwayKm} km away` : ''}${
              context.lastSeenPlace ? ` near ${context.lastSeenPlace}` : ''
            }.`
          : '';
      const standby =
        context.isOwnFleet || !context.transporterName
          ? 'arrange a standby vehicle'
          : `ask ${context.transporterName} for a standby vehicle`;
      const callDriver = context.driverName
        ? `Call ${context.driverName}${context.driverPhone ? ` on ${context.driverPhone}` : ''} or `
        : context.driverPhone
          ? `Call the driver on ${context.driverPhone} or `
          : '';
      const action = `${callDriver}${standby}.`;
      const driverDialNumber = toInternationalIndianNumber(context.driverPhone);
      return {
        title: `${vehicleNo} has not reported at ${origin}`,
        body: `${firstNameOf(recipient.fullName)}, ${vehicleNo} was due at ${origin} by ${formatIndiaDateTime(context.reportingAt)} and is ${late} late.${lastSeen} ${action.charAt(0).toUpperCase()}${action.slice(1)}`,
        highlights: [vehicleNo, late],
        metadata: {
          ...loadMetadataOf(context),
          first_name: firstNameOf(recipient.fullName),
          origin: context.origin ?? '',
          reporting_time: formatIndiaDateTime(context.reportingAt),
          reporting_at: context.reportingAt,
          delay_duration: late,
          distance_away_km: context.distanceAwayKm != null ? String(context.distanceAwayKm) : '',
          last_location: context.lastSeenPlace ?? '',
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          ladder_step: String(context.step),
          cta_label: 'Call driver',
          cta_path: `/loads/${context.loadId}`,
          ...(driverDialNumber ? { cta_phone: driverDialNumber } : {}),
        },
      };
    },
  },

  // LS_N_0075 "Truck reached loading point" (own transporter, indent, own fleet) — the manual
  // "Reached" step or tracking's geofence arrival (10 minutes inside), whichever comes first; once
  // per trip. In app to the account and the poster; Upload papers opens the load, where the LR,
  // e-way bill and goods invoice go. A Loadsmart load gets LS_N_0074's copy (plus WhatsApp from
  // messaging); the older early/late copy stays for loads with no `loadsmart` flag.
  'load.vehicle_reached_pickup': {
    label: 'Truck reached loading point',
    category: 'trip_execution',
    intent: 'update',
    description: 'The truck has reached the loading point.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: VehicleReachedPickupContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: VehicleReachedPickupContext) => context.loadId,
    buildContent: (context: VehicleReachedPickupContext) => {
      if (context.ownRoute) {
        const loadingPoint = context.loadingPoint ?? 'the loading point';
        return {
          title: `Truck reached ${loadingPoint}`,
          body: 'Load it, then upload the LR, e-way bill and goods invoice.',
          highlights: [loadingPoint],
          metadata: {
            ...loadMetadataOf(context),
            loading_point: context.loadingPoint ?? '',
            arrived_at: context.arrivedAt,
            cta_label: 'Upload papers',
            cta_path: `/loads/${context.loadId}`,
          },
        };
      }
      if (context.loadsmart) {
        // LS_N_0074 — a Loadsmart load: papers are sent here or on WhatsApp; Not reached disputes
        // the arrival.
        const loadingPoint = context.loadingPoint ?? context.origin ?? 'the loading point';
        const vehicle = context.vehicleNo ?? 'The vehicle';
        return {
          title: `Truck reached ${loadingPoint}`,
          body:
            `As per our tracking, ${vehicle} reached at ${formatIndiaTime(context.arrivedAt)}. ` +
            'Upload the goods invoice and e-way bill, or request an e-LR.',
          highlights: [vehicle],
          metadata: {
            ...loadMetadataOf(context),
            loading_point: loadingPoint,
            arrived_at: context.arrivedAt,
            cta_label: 'Upload papers',
            cta_path: `/loads/${context.loadId}`,
            secondary_cta_label: 'Not reached',
            secondary_cta_action: 'not_reached',
            secondary_cta_path: `/loads/${context.loadId}`,
          },
        };
      }
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      let earlyLate = '';
      if (context.reportingAt) {
        const minutes =
          (new Date(context.arrivedAt).getTime() - new Date(context.reportingAt).getTime()) /
          60_000;
        const timing =
          Math.abs(minutes) < 1
            ? 'on time'
            : minutes < 0
              ? `${durationOf(-minutes)} early`
              : `${durationOf(minutes)} late`;
        earlyLate = `, ${timing} against a reporting time of ${formatIndiaDateTime(context.reportingAt)}`;
      }
      const freeTime = context.freeTimeEndsAt
        ? ` Free loading time ends at ${formatIndiaDateTime(context.freeTimeEndsAt)}.`
        : '';
      return {
        title: `${vehicleNo} has reached ${context.origin ?? 'the loading point'}`,
        body: `Arrived at ${formatIndiaTime(context.arrivedAt)}${earlyLate}.${freeTime}`,
        highlights: [vehicleNo],
        metadata: {
          ...loadMetadataOf(context),
          origin: context.origin ?? '',
          arrived_at: context.arrivedAt,
          reporting_at: context.reportingAt ?? '',
          free_time_ends_at: context.freeTimeEndsAt ?? '',
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0023 — the trip-timing sweep sends this once the vehicle has been at the loading point
  // for the company's loading free hours, then every DETENTION_REPEAT_HOURS while it stays. The clock runs from
  // "At plant" (the geofence entry, or the manual tap) until the vehicle leaves: its geofence exit
  // (tracking's departure moves the load to "In transit to unloading") when the geofence saw it arrive, else
  // loading confirmed. Free hours and the rate are the company's (auth.organizations — 4 h and
  // ₹500/h by default). No reason-recording feature exists, so
  // the button opens the load. In-app + push + WhatsApp, P2, to trip.track and payments holders
  // (the sheet's "payment.view").
  'load.detention_at_loading': {
    label: 'Detention started at loading',
    category: 'trip_execution',
    intent: 'update',
    description: 'The vehicle has been at the loading point beyond the free hours.',
    recipientRoles: [],
    recipientPermission: () => [{ permission: TRIP_TRACK }, { permission: PAYMENTS_MANAGE }],
    channels: ['push', 'whatsapp'],
    defaultChannels: ['push', 'whatsapp'],
    severity: 'p2_action',
    dedupeKey: (context: DetentionAtLoadingContext) => `${context.loadId}-${context.step}`,
    templates: {
      whatsapp: {
        templateKey: 'MSG91_WHATSAPP_TEMPLATE_DETENTION_LOADING',
        variables: ['first_name', 'vehicle_no', 'origin', 'detention_amount'],
      },
    },
    buildContent: (context: DetentionAtLoadingContext, recipient) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const origin = context.origin ?? 'the loading point';
      return {
        title: `Detention started at ${origin}`,
        body: `${vehicleNo} has been at ${origin} for ${context.hoursAtOrigin} hours against ${context.freeHours} free. ${context.amount} is accruing at ${context.ratePerHour} an hour. Clear the vehicle to stop detention running.`,
        highlights: [vehicleNo, context.amount ?? ''].filter(Boolean),
        metadata: {
          ...loadMetadataOf(context),
          first_name: firstNameOf(recipient.fullName),
          origin: context.origin ?? '',
          arrived_at: context.arrivedAt,
          detention_hrs: String(context.hoursAtOrigin ?? ''),
          free_hours: String(context.freeHours ?? ''),
          detention_amount: context.amount ?? '',
          rate_per_hour: context.ratePerHour ?? '',
          ladder_step: String(context.step),
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0031 — the vehicle reached the delivery point: fired by the manual "Reached delivery
  // point" step (LoadService.updateStatus) or tracking's `trip.arrived_at_drop` geofence entry
  // (which also moves the load there), whichever comes first — once per trip. Early/late is
  // against the promised delivery: the requisition's expected delivery date (the end of that day —
  // only a date is recorded) or a posted load's "deliver by" time; left out when there's neither.
  // Free time is the customer's free hours at drop, else the
  // company's. In-app + push + SMS, P3, to trip.track holders. Replaces the old generic
  // 'load.stage_handoff' card.
  'load.vehicle_reached_drop': {
    label: 'Vehicle reached unloading point',
    category: 'trip_execution',
    intent: 'update',
    description: 'The vehicle has arrived at the delivery point.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: ['push', 'sms'],
    defaultChannels: ['push', 'sms'],
    severity: 'p3_info',
    dedupeKey: (context: VehicleReachedDropContext) => context.loadId,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_REACHED_DROP',
        variables: { var1: 'vehicle_no', var2: 'consignee' },
      },
    },
    buildContent: (context: VehicleReachedDropContext) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const consignee = context.consignee ?? 'the delivery point';
      const earlyLate = context.promisedAt
        ? `, ${earlyLateOf(context.arrivedAt, context.promisedAt)} against ${formatIndiaDate(context.promisedAt)}`
        : '';
      const freeTime = context.freeTimeEndsAt
        ? ` Free unloading time ends at ${formatIndiaDateTime(context.freeTimeEndsAt)}.`
        : '';
      return {
        title: `${vehicleNo} reached ${consignee}`,
        body: `Arrived at ${formatIndiaTime(context.arrivedAt)}${earlyLate}.${freeTime}`,
        highlights: [vehicleNo],
        metadata: {
          ...loadMetadataOf(context),
          arrival_time: formatIndiaTime(context.arrivedAt),
          arrived_at: context.arrivedAt,
          early_late: context.promisedAt ? earlyLateOf(context.arrivedAt, context.promisedAt) : '',
          promised_date: context.promisedAt ? formatIndiaDate(context.promisedAt) : '',
          promised_at: context.promisedAt ?? '',
          free_time_end: context.freeTimeEndsAt ? formatIndiaDateTime(context.freeTimeEndsAt) : '',
          free_time_ends_at: context.freeTimeEndsAt ?? '',
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0085 (reworked; user, 4 Dec) — tracking's `trip.entered_drop_geofence`: the truck
  // entered the unloading point's geofence. Once per load; the arrival (LS_N_0031) comes only after
  // it has stood there 10 minutes. P3, in app to the account and the poster (was push to
  // trip.track holders). Track truck opens the load's live map.
  'load.vehicle_nearing_drop': {
    label: 'Truck reaching soon',
    category: 'trip_execution',
    intent: 'update',
    description: 'The truck entered the unloading point’s geofence and will reach it soon.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: VehicleNearingDropContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: VehicleNearingDropContext) => context.loadId,
    buildContent: (context: VehicleNearingDropContext) => {
      const vehicleNo = context.vehicleNo ?? 'The truck';
      const destination = context.destination ?? 'destination';
      return {
        title: `Truck reaching ${destination} soon`,
        body: `${vehicleNo} is near the unloading point.`,
        highlights: [vehicleNo],
        metadata: {
          ...loadMetadataOf(context),
          destination: context.destination ?? '',
          entered_at: context.enteredAt,
          cta_label: 'Track truck',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // Tracking's `trip.detention_detected` — the vehicle has been inside the loading or unloading
  // geofence for more than the detention time (24 h by default). The load is flagged "Detention
  // detected" (loads.detention_detected_at) by the same event, so this goes out once per load.
  // It is a tracking alert, separate from the free-hours billing alerts (LS_N_0023 / LS_N_0032).
  // Push only, P2, to trip.track holders.
  'load.detention_detected': {
    label: 'Detention detected',
    category: 'trip_execution',
    description:
      'A vehicle has been inside a loading or unloading geofence for more than the detention time.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: DetentionDetectedContext) => context.loadId,
    buildContent: (context: DetentionDetectedContext) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const place =
        context.place ??
        (context.point === 'loading'
          ? 'the loading point'
          : (context.consignee ?? 'the delivery point'));
      const hours = context.hoursInside ? ` for ${Math.round(context.hoursInside)} hours` : '';
      return {
        title: `Detention detected at ${place}`,
        body: `${vehicleNo} has been inside ${place}'s geofence${hours}.`,
        highlights: [vehicleNo],
        metadata: {
          ...loadMetadataOf(context),
          point: context.point,
          place,
          entered_at: context.enteredAt ?? '',
          detected_at: context.detectedAt,
          hours_inside: String(context.hoursInside ?? ''),
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0032 — the trip-timing sweep sends this once the vehicle has been at the delivery point
  // for its free hours (the customer's free hours at drop, else the company's), then every
  // DETENTION_REPEAT_HOURS while it stays, up to DETENTION_ALERT_MAX_HOURS. The clock runs from
  // reaching the delivery point until the vehicle leaves: tracking's exit from the drop geofence
  // when the geofence saw it arrive (tracking follows a delivered load until then), else the
  // E-POD. The amount is the hours beyond the free time × the company's rate. The sheet's "Record
  // the reason" button waits for a reason-recording feature — it opens the load for now.
  // In-app + push + WhatsApp, P2, to trip.track and payments holders (the sheet's "payment.view").
  'load.detention_at_unloading': {
    label: 'Detention started at unloading',
    category: 'trip_execution',
    intent: 'update',
    description: 'The vehicle has been at the delivery point beyond the free hours.',
    recipientRoles: [],
    recipientPermission: () => [{ permission: TRIP_TRACK }, { permission: PAYMENTS_MANAGE }],
    channels: ['push', 'whatsapp'],
    defaultChannels: ['push', 'whatsapp'],
    severity: 'p2_action',
    dedupeKey: (context: DetentionAtUnloadingContext) => `${context.loadId}-${context.step}`,
    templates: {
      whatsapp: {
        templateKey: 'MSG91_WHATSAPP_TEMPLATE_DETENTION_UNLOADING',
        variables: ['first_name', 'vehicle_no', 'consignee', 'detention_amount'],
      },
    },
    buildContent: (context: DetentionAtUnloadingContext, recipient) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const consignee = context.consignee ?? 'the consignee';
      const destination = context.destination ?? context.consignee ?? 'the delivery point';
      return {
        title: `Detention started at ${context.consignee ?? destination}`,
        body: `${vehicleNo} has been at ${destination} for ${context.hoursAtDestination} hours against ${context.freeHours} free. ${context.amount} is billable to ${consignee}.`,
        highlights: [vehicleNo, context.amount ?? ''].filter(Boolean),
        metadata: {
          ...loadMetadataOf(context),
          first_name: firstNameOf(recipient.fullName),
          destination: context.destination ?? '',
          arrived_at: context.arrivedAt,
          detention_hrs: String(context.hoursAtDestination ?? ''),
          free_hours: String(context.freeHours ?? ''),
          detention_amount: context.amount ?? '',
          ladder_step: String(context.step),
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0033 — the trip is done at the drop: unloading confirmed (the E-POD) and the vehicle has
  // left the delivery point (tracking's exit from the drop geofence), whichever comes last. When
  // there's no exit to wait for (a manual arrival), the E-POD alone completes it; when tracking
  // never reports the exit, TRIP_COMPLETED_FALLBACK_MS after the E-POD. Not the load's "Closed"
  // status (that waits on E-POD review and payments). The sheet's cost line ("Trip closed at
  // {{actual_cost}} against a plan of {{planned_cost}}") waits for trip expenses, which aren't
  // recorded yet. In-app only, P3, to trip.track holders plus the user who created the load.
  'load.trip_completed': {
    label: 'Unloading complete, trip closed',
    category: 'trip_execution',
    intent: 'update',
    description: 'The vehicle has unloaded and left the delivery point.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    alsoNotifyUserId: (context: TripCompletedContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: TripCompletedContext) => context.loadId,
    buildContent: (context: TripCompletedContext) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const unloaded = context.quantityTonnes
        ? `unloaded ${Number(context.quantityTonnes)} MT`
        : 'unloaded';
      const at = context.consignee ? ` at ${context.consignee}` : '';
      const left = context.departedAt ? ` and left at ${formatIndiaTime(context.departedAt)}` : '';
      return {
        title: `${context.loadCode ?? 'Load'} delivered`,
        body: `${vehicleNo} ${unloaded}${at}${left}.`,
        highlights: [vehicleNo],
        metadata: {
          ...loadMetadataOf(context),
          quantity: context.quantityTonnes ?? '',
          uom: context.quantityTonnes ? 'MT' : '',
          departure_time: context.departedAt ? formatIndiaTime(context.departedAt) : '',
          departed_at: context.departedAt ?? '',
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0080 (replaces LS_N_0026's card; user, 3 Dec) — fired by tracking's
  // `trip.departed_pickup` event (tracking-events.consumer.ts) or the load being moved to
  // In-transit for unloading by hand / from the driver app, once per load: "Truck left for
  // destination" to the account and the poster, with tracking's ETA when it has one. The WhatsApp
  // side sends the live link; Track truck opens the load until the public link exists.
  'load.vehicle_in_transit': {
    label: 'Truck left for destination',
    category: 'trip_execution',
    intent: 'update',
    description: 'The truck left the loading point for the destination.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: VehicleInTransitContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: VehicleInTransitContext) => context.loadId,
    buildContent: (context: VehicleInTransitContext) => {
      const share = 'Share the live link with anyone who needs it.';
      return {
        title: 'Truck left for destination',
        body: context.etaAt ? `ETA ${formatIndiaDateTime(context.etaAt)}. ${share}` : share,
        highlights: context.vehicleNo ? [context.vehicleNo] : [],
        metadata: {
          ...loadMetadataOf(context),
          origin: context.origin ?? '',
          destination: context.destination ?? '',
          departed_at: context.departedAt,
          eta_at: context.etaAt ?? '',
          cta_label: 'Track truck',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },
  // LS_N_0081 — no unloading contact or appointment as the load enters In-transit for unloading:
  // the account and the poster are asked for the receiver, once; the reminder goes 4 h before
  // the ETA (else the deliver-by time) with the WhatsApp one, while still missing.
  'load.add_receiver': {
    label: "Add the receiver's contact",
    category: 'trip_execution',
    intent: 'action',
    description: 'A load on its way to the drop has no receiver contact.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: AddReceiverContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: AddReceiverContext) => context.loadId,
    buildContent: (context: AddReceiverContext) => addReceiverContent(context),
  },
  'load.add_receiver_reminder': {
    label: "Add the receiver's contact (reminder)",
    category: 'trip_execution',
    intent: 'action',
    description: 'Still no receiver contact, 4 hours before the ETA.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: AddReceiverContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: AddReceiverContext) => context.loadId,
    buildContent: (context: AddReceiverContext) => addReceiverContent(context),
  },

  // LS_N_0083 (reworked LS_N_0027; user, 3 Dec) — tracking's HALT-GPS / HALT-SIM alert
  // (`alert.opened`, tracking-events.consumer.ts) queues one check 30 minutes into the halt. It
  // sends if the truck is still standing there and the spot is outside the trip's origin /
  // destination geofences and any rest stop / toll plaza geofence (halt-exclusions.ts; kept, user
  // 3 Dec). Own transporter, indent and own fleet only — Loadsmart-load halts go to Tracking. P3,
  // in app to the account and the poster, once per halt.
  'load.vehicle_halted': {
    label: 'Truck stopped',
    category: 'trip_execution',
    intent: 'update',
    description: 'A truck on its way to the drop has stopped for over 30 minutes.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: VehicleHaltedContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: VehicleHaltedContext) =>
      `${context.loadId}-${context.haltAlertId}-${context.step}`,
    buildContent: (context: VehicleHaltedContext) => {
      const vehicleNo = context.vehicleNo ?? 'The truck';
      const haltDuration = durationOf(context.haltDurationMin ?? 0);
      const location = context.location ?? 'its last reported spot';
      const driverDialNumber = toInternationalIndianNumber(context.driverPhone);
      return {
        title: `${vehicleNo} stopped for ${haltDuration}`,
        body: `Near ${location}. The ETA may change.`,
        highlights: [vehicleNo, haltDuration],
        metadata: {
          ...loadMetadataOf(context),
          halt_duration: haltDuration,
          location: context.location ?? '',
          halt_started_at: context.haltStartedAt,
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          halt_alert_id: context.haltAlertId,
          halt_step: context.step,
          cta_label: 'Call driver',
          cta_path: `/loads/${context.loadId}`,
          // "+919876500000"; left out when the driver has no valid number.
          ...(driverDialNumber ? { cta_phone: driverDialNumber } : {}),
        },
      };
    },
  },

  // LS_N_0028 — tracking's `trip.route_deviation` notice (tracking-events.consumer.ts): more than
  // 15 km off every planned route for 45 min AND heading away from the drop (further from it than
  // 15 min earlier) — so service roads, toll bypasses and diversions closing in on the drop don't
  // fire. One per deviation; tracking re-arms it only after the truck rejoins the corridor. Sent
  // only while the load is still in transit. P2, in-app + push to trip.track holders.
  'load.route_deviation': {
    label: 'Route deviation',
    category: 'trip_execution',
    intent: 'update',
    description: 'A vehicle is far off its planned route and heading away from the destination.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: RouteDeviationContext) =>
      `${context.loadId}-${context.deviationStartedAt}`,
    buildContent: (context: RouteDeviationContext) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const distanceOff = `${Math.round(context.distanceOffKm)}`;
      const location = context.location ?? mapLinkOf({ lat: context.lat, lng: context.lng });
      const duration = durationOf(
        context.deviationDurationMin ??
          (Date.now() - new Date(context.deviationStartedAt).getTime()) / MS_PER_MINUTE,
      );
      const revisedEta = context.revisedEtaAt ? formatIndiaDateTime(context.revisedEtaAt) : '';
      const driver = driverContactOf(context.driverName, context.driverPhone);
      const driverDialNumber = toInternationalIndianNumber(context.driverPhone);
      return {
        title: `${vehicleNo} is off route`,
        body:
          `${distanceOff} km off the planned route near ${location} for ${duration}.` +
          (revisedEta ? ` ETA is now ${revisedEta}.` : '') +
          ` Check with ${driver || 'the driver'} whether this is a planned diversion.`,
        highlights: [vehicleNo, `${distanceOff} km`],
        metadata: {
          ...loadMetadataOf(context),
          distance_off: distanceOff,
          location,
          deviation_duration: duration,
          deviation_started_at: context.deviationStartedAt,
          revised_eta: revisedEta,
          revised_eta_at: context.revisedEtaAt ?? '',
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          cta_label: 'Call driver',
          cta_path: `/loads/${context.loadId}`,
          ...(driverDialNumber ? { cta_phone: driverDialNumber } : {}),
        },
      };
    },
  },

  // LS_N_0029 — tracking's `trip.signal_lost` notice: a running trip (At plant to delivery) with
  // no position from any source for 4 h; again at 12 h, then once a day. Silence is the failure
  // mode — a dead device otherwise looks like a smooth trip. Sent only while the load is still
  // running and no newer position has arrived. P2, in-app + push + WhatsApp to trip.track holders.
  'load.tracking_signal_lost': {
    label: 'Tracking signal lost',
    category: 'trip_execution',
    intent: 'update',
    description: 'No position has been received from a vehicle on a running trip for hours.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: ['push', 'whatsapp'],
    defaultChannels: ['push', 'whatsapp'],
    severity: 'p2_action',
    templates: {
      whatsapp: {
        templateKey: 'MSG91_WHATSAPP_TEMPLATE_TRACKING_SIGNAL_LOST',
        variables: ['first_name', 'vehicle_no', 'time_since', 'last_location'],
      },
    },
    dedupeKey: (context: TrackingSignalLostContext) =>
      `${context.loadId}-${context.lastSeenAt}-${context.step}`,
    buildContent: (context: TrackingSignalLostContext, recipient) => {
      const vehicleNo = context.vehicleNo ?? 'the vehicle';
      const hoursSince =
        context.hoursSince ??
        Math.floor((Date.now() - new Date(context.lastSeenAt).getTime()) / MS_PER_HOUR);
      const timeSince = formatHoursSince(hoursSince);
      const lastLocation =
        context.lastLocation ??
        (context.lastLat != null && context.lastLng != null
          ? mapLinkOf({ lat: context.lastLat, lng: context.lastLng })
          : NO_TRIP_POSITION_LOCATION);
      const lastPingTime = formatIndiaDateTime(context.lastSeenAt);
      const loadCode = context.loadCode ?? 'the load';
      const destination = context.destination ?? 'the destination';
      const driver = driverContactOf(context.driverName, context.driverPhone);
      const transporter = context.transporterName ?? 'the transporter';
      const driverDialNumber = toInternationalIndianNumber(context.driverPhone);
      return {
        title: `No tracking signal from ${vehicleNo}`,
        body:
          `Last position ${lastLocation} at ${lastPingTime}, ${timeSince} ago, on ${loadCode} to ${destination}.` +
          ` Call ${driver || 'the driver'} or ask ${transporter} to check the device.`,
        highlights: [vehicleNo, timeSince],
        metadata: {
          ...loadMetadataOf(context),
          first_name: firstNameOf(recipient.fullName),
          hours_since: String(hoursSince),
          time_since: timeSince,
          last_location: lastLocation,
          last_ping_time: lastPingTime,
          last_seen_at: context.lastSeenAt,
          signal_step: context.step,
          destination: context.destination ?? '',
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          cta_label: 'Call driver',
          cta_path: `/loads/${context.loadId}`,
          ...(driverDialNumber ? { cta_phone: driverDialNumber } : {}),
        },
      };
    },
  },

  // INACT-SIM — tracking's alert (`alert.opened`, tracking-events.consumer.ts) when a SIM-tracked
  // trip has had no SIM location for 60 min (the rule sheet's INACT-SIM; the phone is off or out
  // of coverage, or the provider failed). Sent only while the load is still running and no newer
  // position has arrived. P2, in-app + push to trip.track holders (WhatsApp once a template is
  // provisioned).
  'load.sim_tracking_inactive': {
    label: 'SIM tracking inactive',
    category: 'trip_execution',
    intent: 'update',
    description: 'No SIM location has been received from a vehicle on a running trip for an hour.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: SimTrackingInactiveContext) => `${context.loadId}-${context.alertId}`,
    buildContent: (context: SimTrackingInactiveContext) => {
      const vehicleNo = context.vehicleNo ?? 'the vehicle';
      const lastPingTime = formatIndiaDateTime(context.lastSeenAt);
      const loadCode = context.loadCode ?? 'the load';
      const destination = context.destination ?? 'the destination';
      const driver = driverContactOf(context.driverName, context.driverPhone);
      const driverDialNumber = toInternationalIndianNumber(context.driverPhone);
      const vendorError = context.reason === 'vendor_error';
      const action = vendorError
        ? ' The tracking provider is not returning locations; check with the provider.'
        : ` The driver's phone may be off or out of coverage. Call ${driver || 'the driver'}.`;
      return {
        title: `No SIM location from ${vehicleNo}`,
        body:
          `No SIM location for ${context.thresholdMin}+ minutes on ${loadCode} to ${destination}.` +
          ` Last location at ${lastPingTime}.${action}`,
        highlights: [vehicleNo, `${context.thresholdMin} minutes`],
        metadata: {
          ...loadMetadataOf(context),
          last_ping_time: lastPingTime,
          last_seen_at: context.lastSeenAt,
          threshold_min: String(context.thresholdMin),
          inactive_reason: context.reason,
          destination: context.destination ?? '',
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          alert_id: context.alertId,
          cta_label: 'Call driver',
          cta_path: `/loads/${context.loadId}`,
          ...(driverDialNumber ? { cta_phone: driverDialNumber } : {}),
        },
      };
    },
  },

  // DELAY-SIM — tracking's alert (`alert.opened`) when a SIM-tracked trip is projected to arrive
  // an hour or more late (or already is). Basic notice: the LS_N_0030 "delivery will be late"
  // notice still comes separately once the delay passes the company's limit. Sent only while the
  // load is still in transit. P2, in-app + push to trip.track holders.
  'load.sim_delay': {
    label: 'SIM delivery delay',
    category: 'trip_execution',
    intent: 'update',
    description: 'A SIM-tracked load is projected to reach its destination late.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: SimDelayContext) => `${context.loadId}-${context.alertId}`,
    buildContent: (context: SimDelayContext) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const loadCode = context.loadCode ?? 'the load';
      const destination = context.destination ?? 'the destination';
      const delay = durationOf(context.delayMin);
      const driver = driverContactOf(context.driverName, context.driverPhone);
      const driverDialNumber = toInternationalIndianNumber(context.driverPhone);
      return {
        title: context.alreadyLate
          ? `${vehicleNo} is already late`
          : `${vehicleNo} is running ${delay} late`,
        body:
          (context.alreadyLate
            ? `${loadCode} to ${destination} is past its promised delivery time (${delay} late).`
            : `${loadCode} to ${destination} is projected to arrive about ${delay} late.`) +
          ` Position is from the driver's SIM, so it is approximate.` +
          ` Check with ${driver || 'the driver'}.`,
        highlights: [vehicleNo, delay],
        metadata: {
          ...loadMetadataOf(context),
          delay,
          delay_min: String(Math.round(context.delayMin)),
          already_late: context.alreadyLate ? 'true' : 'false',
          alert_severity: context.severity,
          destination: context.destination ?? '',
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          alert_id: context.alertId,
          cta_label: 'Call driver',
          cta_path: `/loads/${context.loadId}`,
          ...(driverDialNumber ? { cta_phone: driverDialNumber } : {}),
        },
      };
    },
  },

  // NIGHT-SIM — tracking's alert (`alert.opened`): SIM pings show the vehicle driving inside the
  // night window (opt-in per tenant in tracking; off by default). One per night per vehicle. Sent
  // only while the load is still running. P2, in-app + push to trip.track holders.
  'load.sim_night_driving': {
    label: 'SIM night driving',
    category: 'trip_execution',
    intent: 'update',
    description: 'A SIM-tracked vehicle is driving during the night window.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: SimNightDrivingContext) => `${context.loadId}-${context.alertId}`,
    buildContent: (context: SimNightDrivingContext) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const loadCode = context.loadCode ?? 'the load';
      const destination = context.destination ?? 'the destination';
      const since = formatIndiaDateTime(context.startedAt);
      const driver = driverContactOf(context.driverName, context.driverPhone);
      const driverDialNumber = toInternationalIndianNumber(context.driverPhone);
      return {
        title: `${vehicleNo} is driving at night`,
        body:
          `SIM location shows it moving since about ${since} on ${loadCode} to ${destination}.` +
          ` SIM positions are approximate. Check with ${driver || 'the driver'}.`,
        highlights: [vehicleNo],
        metadata: {
          ...loadMetadataOf(context),
          night_started_at: context.startedAt,
          destination: context.destination ?? '',
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          alert_id: context.alertId,
          cta_label: 'Call driver',
          cta_path: `/loads/${context.loadId}`,
          ...(driverDialNumber ? { cta_phone: driverDialNumber } : {}),
        },
      };
    },
  },

  // DEV-SIM — tracking's alert (`alert.opened`) when two SIM pings in a row are more than 5 km
  // from the planned route. Basic notice: LS_N_0028 "off route" still comes separately for a
  // large, lasting deviation. Sent only while the load is still in transit. P2, in-app + push to
  // trip.track holders.
  'load.sim_route_deviation': {
    label: 'SIM route deviation',
    category: 'trip_execution',
    intent: 'update',
    description: 'A SIM-tracked vehicle is well off its planned route.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: SimRouteDeviationContext) => `${context.loadId}-${context.alertId}`,
    buildContent: (context: SimRouteDeviationContext) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const distanceOff = `${Math.round(context.distanceOffKm)}`;
      const location = context.location ?? mapLinkOf({ lat: context.lat, lng: context.lng });
      const since = formatIndiaDateTime(context.deviationStartedAt);
      const driver = driverContactOf(context.driverName, context.driverPhone);
      const driverDialNumber = toInternationalIndianNumber(context.driverPhone);
      return {
        title: `${vehicleNo} may be off route`,
        body:
          `SIM location shows it about ${distanceOff} km from the planned route near ${location},` +
          ` since ${since}. SIM positions are approximate.` +
          ` Check with ${driver || 'the driver'} whether this is a planned diversion.`,
        highlights: [vehicleNo, `${distanceOff} km`],
        metadata: {
          ...loadMetadataOf(context),
          distance_off: distanceOff,
          location,
          deviation_started_at: context.deviationStartedAt,
          destination: context.destination ?? '',
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          alert_id: context.alertId,
          cta_label: 'Call driver',
          cta_path: `/loads/${context.loadId}`,
          ...(driverDialNumber ? { cta_phone: driverDialNumber } : {}),
        },
      };
    },
  },

  // LS_N_0082 (reworked LS_N_0030; user, 3 Dec) — the 15-minute late-delivery check
  // (late-delivery/late-delivery-check.ts) compares tracking's ETA with the promised delivery
  // time: once the ETA passes it, then again only each time the delay doubles. Sent only while
  // the load is in In-transit for unloading. P2, in app to the account and the poster.
  'load.delivery_late': {
    label: 'Truck running late',
    category: 'trip_execution',
    intent: 'action',
    description: 'A truck is projected to reach the destination after the promised time.',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: DeliveryLateContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    dedupeKey: (context: DeliveryLateContext) => `${context.loadId}-${context.sequence}`,
    buildContent: (context: DeliveryLateContext) => {
      const loadRef = context.loadCode ?? 'Your load';
      const revisedEta = context.etaAt ? formatIndiaDateTime(context.etaAt) : 'not yet known';
      const promisedDate = formatIndiaDateTime(context.promisedAt);
      return {
        title: `${loadRef} is running late`,
        body: `New ETA ${revisedEta}. Promised ${promisedDate}.`,
        highlights: [loadRef],
        metadata: {
          ...loadMetadataOf(context),
          destination: context.destination ?? '',
          delay: delayOf(context.delayMin),
          delay_minutes: String(Math.round(context.delayMin)),
          revised_eta: revisedEta,
          revised_eta_at: context.etaAt ?? '',
          promised_date: promisedDate,
          promised_at: context.promisedAt,
          late_sequence: String(context.sequence),
          cta_label: 'Track truck',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0038 — E-POD uploaded (driver app or staff) and waiting for review: fired by
  // LoadService.uploadPod, including a resubmission after rejection (one per upload). Names the
  // transporter balance the review holds up (freight minus advance — market loads only); the
  // sheet's "{{page_count}} pages" is left out (the E-POD is one file; its pages aren't known).
  // P2, in-app + push + SMS + email to E-POD reviewers (loads.documents.manage — the sheet's
  // "pod.verify") plus the user who created the load.
  'load.pod_uploaded': {
    label: 'POD uploaded',
    category: 'pod_billing',
    intent: 'update',
    description: 'An E-POD is waiting for your review.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: LOADS_DOCUMENTS_MANAGE }),
    alsoNotifyUserId: (context: PodUploadedContext) => context.createdBy ?? null,
    channels: ['push', 'sms', 'email'],
    defaultChannels: ['push', 'sms', 'email'],
    severity: 'p2_action',
    emailCtaPath: (context: PodUploadedContext) => FRONTEND_PATHS.load(context.loadId),
    dedupeKey: (context: PodUploadedContext) => `${context.loadId}-${context.uploadedAt}`,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_POD_UPLOADED',
        variables: { var1: 'load_code' },
      },
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_POD_UPLOADED',
        variables: {
          load_id: 'load_code',
          origin: 'origin',
          destination: 'destination',
          driver_name: 'driver_name',
          lr_no: 'lr_no',
          upload_time: 'upload_time',
          amount: 'amount',
        },
      },
    },
    buildContent: (context: PodUploadedContext) => {
      const uploader = context.driverName ?? 'The driver';
      const lr = context.lrNumber ?? 'the lorry receipt';
      const uploadTime = formatIndiaTime(context.uploadedAt);
      const action = context.balanceAmount
        ? `Verify it to release the ${context.balanceAmount} balance${
            context.transporterName ? ` to ${context.transporterName}` : ''
          }.`
        : 'Verify it to close the trip.';
      return {
        title: `POD uploaded for ${context.loadCode}`,
        body: `${uploader} uploaded the POD against ${lr} at ${uploadTime}.${podExceptionSentenceOf(context)} ${action}`,
        highlights: [context.loadCode ?? '', context.balanceAmount ?? ''].filter(Boolean),
        metadata: {
          ...loadMetadataOf(context),
          driver_name: context.driverName ?? '',
          lr_no: context.lrNumber ?? '',
          upload_time: uploadTime,
          uploaded_at: context.uploadedAt,
          amount: context.balanceAmount ?? '',
          origin: context.origin ?? '',
          destination: context.destination ?? '',
          receiver_name: context.receiverName ?? '',
          quantity_received: context.quantityReceived ?? '',
          tonnes_short: context.tonnesShort ?? '',
          shortage_or_damage: context.shortageOrDamage ?? '',
          cta_label: 'Verify POD',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0039 — no POD in yet: the trip-timing sweep sends this 24 h and 48 h after the vehicle
  // reached the delivery point (in this app the E-POD is what marks a load Delivered), or after a
  // rejected E-POD that hasn't been re-uploaded; at 72 h it goes to org admins only, and after
  // that the daily brief's "PODs pending" count carries it. The amount is the transporter's
  // freight (no customer billing amount exists yet), left out for own-fleet loads. "Chase POD"
  // has no action behind it yet (no cta_path). P2, in-app + push + WhatsApp to E-POD reviewers
  // (loads.documents.manage — the sheet's "pod.verify") and trip.track holders.
  'load.pod_pending': {
    label: 'POD still pending',
    category: 'pod_billing',
    intent: 'action',
    description: 'A delivered load still has no POD, so it cannot be billed.',
    recipientRoles: [],
    recipientPermission: (context: PodPendingContext) =>
      context.step >= POD_PENDING_ALERT_HOURS.length - 1
        ? []
        : [{ permission: LOADS_DOCUMENTS_MANAGE }, { permission: TRIP_TRACK }],
    extraRecipientRoles: (context: PodPendingContext) =>
      context.step >= POD_PENDING_ALERT_HOURS.length - 1 ? [ORG_ADMIN_ROLE] : [],
    channels: ['push', 'whatsapp'],
    defaultChannels: ['push', 'whatsapp'],
    severity: 'p2_action',
    dedupeKey: (context: PodPendingContext) => `${context.loadId}-${context.since}-${context.step}`,
    templates: {
      whatsapp: {
        templateKey: 'MSG91_WHATSAPP_TEMPLATE_POD_PENDING',
        // The message shows the load code; load_id is the load's UUID (for the inbox card).
        variables: ['first_name', 'load_code', 'hours_since', 'amount'],
      },
    },
    buildContent: (context: PodPendingContext, recipient) => {
      const vehicleNo = context.vehicleNo ?? 'The vehicle';
      const at = context.consignee ? ` at ${context.consignee}` : '';
      const hours = context.hoursSince ?? POD_PENDING_ALERT_HOURS[context.step];
      const waiting = context.rejected
        ? `The POD from ${vehicleNo}${at} was sent back ${hours} hours ago and no new copy is in.`
        : `${vehicleNo} delivered${at} ${hours} hours ago and no POD is in.`;
      const billing = context.amount ? ` ${context.amount} cannot be billed until it is.` : '';
      const driver = context.driverName
        ? `call ${context.driverName}${context.driverPhone ? ` on ${context.driverPhone}` : ''}`
        : null;
      const chase = [context.transporterName && `chase ${context.transporterName}`, driver]
        .filter(Boolean)
        .join(' or ');
      const chaseSentence = chase ? ` ${chase.charAt(0).toUpperCase()}${chase.slice(1)}.` : '';
      return {
        title: `POD still pending on ${context.loadCode}`,
        body: `${waiting}${billing}${chaseSentence}`,
        highlights: [context.loadCode ?? '', context.amount ?? ''].filter(Boolean),
        metadata: {
          ...loadMetadataOf(context),
          first_name: firstNameOf(recipient.fullName),
          hours_since: String(hours),
          amount: context.amount ?? '',
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          pod_rejected: context.rejected ? 'true' : 'false',
          pending_since: context.since,
          ladder_step: String(context.step),
          cta_label: 'Chase POD',
        },
      };
    },
  },

  // LS_N_0040 — staff rejected the E-POD (LoadService.reviewPod), one per rejection. The reason is
  // the reviewer's own text. "Request a new POD" has no action behind it yet (no cta_path). P2,
  // in-app + push to the user who created the load and trip.track holders.
  'load.pod_rejected': {
    label: 'POD rejected',
    category: 'pod_billing',
    intent: 'action',
    description: 'An E-POD was sent back and the driver needs to upload a clear copy.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    alsoNotifyUserId: (context: PodReviewedContext) => context.createdBy ?? null,
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p2_action',
    dedupeKey: (context: PodReviewedContext) => `${context.loadId}-${context.reviewedAt}`,
    buildContent: (context: PodReviewedContext) => {
      const driver = context.driverName
        ? `${context.driverName}${context.driverPhone ? ` on ${context.driverPhone}` : ''}`
        : 'the driver';
      return {
        title: `POD on ${context.loadCode} sent back`,
        body: `${context.verifierName ?? 'The reviewer'} rejected the POD. Reason: ${context.reason ?? 'not given'}. Ask ${driver} to upload a clear copy with the consignee stamp and date.`,
        highlights: context.loadCode ? [context.loadCode] : [],
        metadata: {
          ...loadMetadataOf(context),
          verifier_name: context.verifierName ?? '',
          reason: context.reason ?? '',
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          reviewed_at: context.reviewedAt,
          cta_label: 'Request a new POD',
        },
      };
    },
  },

  // LS_N_0041 — staff accepted the E-POD (LoadService.reviewPod), one per verification. The
  // amount is the transporter's freight (no customer billing amount exists yet), left out for
  // own-fleet loads; the balance line only while a market load's balance is unpaid. "Generate
  // invoice" has no action behind it yet (no invoicing; no cta_path). P3, in-app only, to the
  // user who created the load and payments holders (the sheet's "payment.view").
  'load.pod_verified': {
    label: 'POD verified, clear to bill',
    category: 'pod_billing',
    intent: 'update',
    description: 'An E-POD was approved and the load can be invoiced.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: PAYMENTS_MANAGE }),
    alsoNotifyUserId: (context: PodReviewedContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p3_info',
    dedupeKey: (context: PodReviewedContext) => `${context.loadId}-${context.reviewedAt}`,
    buildContent: (context: PodReviewedContext) => {
      const against = context.lrNumber ? ` against ${context.lrNumber}` : '';
      const clear = context.amount
        ? `${context.amount} is clear to invoice`
        : 'The load is clear to invoice';
      const balance = context.balanceDue ? ' and the transporter balance can be released' : '';
      return {
        title: `POD verified on ${context.loadCode}`,
        body: `${context.verifierName ?? 'The reviewer'} approved the POD${against}. ${clear}${balance}.`,
        highlights: [context.loadCode ?? '', context.amount ?? ''].filter(Boolean),
        metadata: {
          ...loadMetadataOf(context),
          verifier_name: context.verifierName ?? '',
          lr_no: context.lrNumber ?? '',
          amount: context.amount ?? '',
          reviewed_at: context.reviewedAt,
          cta_label: 'Generate invoice',
        },
      };
    },
  },

  // LS_N_0034 — the E-POD recorded a shortage and/or damage against the lorry receipt: once (on
  // the first E-POD that records it), then a reminder CLAIM_REMINDER_DAYS_BEFORE days before the
  // claim window closes (the trip-timing sweep). The window is the company's
  // (auth.organizations.claim_window_days, default 7) from the E-POD; the value at risk is MT
  // short × the cargo value per MT on the requisition/posting, left out when either is unknown
  // (always, for damage only). No claims feature exists yet, so "Raise a claim" opens the load.
  // P1, in-app + push + email to the load's creator, payments holders (the sheet's
  // "payment.view") and org admins.
  'load.shortage_recorded': {
    label: 'Shortage or damage recorded',
    category: 'pod_billing',
    intent: 'action',
    description: 'A short quantity or damage was recorded at unloading — raise a claim in time.',
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: () => ({ permission: PAYMENTS_MANAGE }),
    alsoNotifyUserId: (context: ShortageRecordedContext) => context.createdBy ?? null,
    channels: ['push', 'email'],
    defaultChannels: ['push', 'email'],
    severity: 'p1_critical',
    emailCtaPath: (context: ShortageRecordedContext) => FRONTEND_PATHS.load(context.loadId),
    dedupeKey: (context: ShortageRecordedContext) =>
      `${context.loadId}-${context.reminder ? 'reminder' : 'recorded'}`,
    templates: {
      email: {
        templateKey: 'MSG91_EMAIL_TEMPLATE_SHORTAGE_RECORDED',
        variables: {
          load_id: 'load_code',
          consignee: 'consignee',
          shortage_qty: 'shortage_qty',
          uom: 'uom',
          lr_no: 'lr_no',
          claim_value: 'claim_value',
          transporter_name: 'transporter_name',
          claim_window_days: 'claim_window_days',
          claim_deadline: 'claim_deadline',
        },
      },
    },
    buildContent: (context: ShortageRecordedContext) => {
      const shortTonnes = context.shortTonnes ? Number(context.shortTonnes) : null;
      const shortage = shortTonnes ? `${shortTonnes} MT short` : 'a shortage';
      const what = context.shortage
        ? `${shortage}${context.damaged ? ' and damage' : ''}`
        : 'damage';
      const lr = context.lrNumber ?? 'the lorry receipt';
      const consignee = context.consignee ?? 'The consignee';
      const withTransporter = context.transporterName ? ` with ${context.transporterName}` : '';
      const atRisk = context.claimValue ? ` Value at risk ${context.claimValue}.` : '';
      const deadline = context.claimDeadline ? formatIndiaDate(context.claimDeadline) : '';
      const title = context.reminder
        ? `Claim window closes in ${CLAIM_REMINDER_DAYS_BEFORE} days on ${context.loadCode}`
        : `${context.shortage ? 'Shortage' : 'Damage'} recorded on ${context.loadCode}`;
      const body = context.reminder
        ? `${CLAIM_REMINDER_DAYS_BEFORE} days left to raise a claim${withTransporter} for the ${what} recorded against ${lr}${context.consignee ? ` at ${context.consignee}` : ''}. The window closes on ${deadline}.${atRisk}`
        : `${consignee} recorded ${what} against ${lr}.${atRisk} Raise a claim${withTransporter} within ${context.claimWindowDays} days or the recovery lapses.`;
      return {
        title,
        body,
        highlights: [context.loadCode ?? '', context.claimValue ?? ''].filter(Boolean),
        metadata: {
          ...loadMetadataOf(context),
          shortage_qty: shortTonnes ? String(shortTonnes) : '',
          uom: shortTonnes ? 'MT' : '',
          damaged: context.damaged ? 'true' : 'false',
          lr_no: context.lrNumber ?? '',
          claim_value: context.claimValue ?? '',
          claim_window_days: String(context.claimWindowDays ?? ''),
          claim_deadline: deadline,
          claim_deadline_at: context.claimDeadline ?? '',
          reminder: context.reminder ? 'true' : 'false',
          cta_label: 'Raise a claim',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0037 — the driver reported an accident, road block, police/RTO check, strike, bad
  // weather or another problem from the driver app (breakdown-alerts.ts; a breakdown is LS_N_0054,
  // traffic jams and rest stops stay on the timeline). Immediate — P1 rings through quiet hours.
  // The ETA impact is named once something fills the report's eta_impact_minutes (nothing
  // estimates it yet). P1, in-app + push + WhatsApp + SMS to trip.track holders and org admins.
  'load.driver_problem_reported': {
    label: 'Driver reported a problem',
    category: 'trip_execution',
    intent: 'action',
    description:
      'A driver reported a problem on a trip — accident, road block, police check and more.',
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    channels: ['push', 'whatsapp', 'sms'],
    defaultChannels: ['push', 'whatsapp', 'sms'],
    severity: 'p1_critical',
    dedupeKey: (context: DriverProblemReportedContext) => context.issueId,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_DRIVER_PROBLEM',
        variables: { var1: 'load_code' },
      },
      whatsapp: {
        templateKey: 'MSG91_WHATSAPP_TEMPLATE_DRIVER_PROBLEM',
        variables: ['first_name', 'driver_name', 'issue_type', 'load_code', 'location'],
      },
    },
    buildContent: (context: DriverProblemReportedContext, recipient) => {
      const driverName = context.driverName ?? 'The driver';
      const issueType = DRIVER_PROBLEM_LABELS[context.category ?? 'other'] ?? 'a problem';
      const location = context.location ?? 'an unknown location';
      const reportTime = context.reportedAt ? formatIndiaTime(context.reportedAt) : '';
      const note = context.driverNote
        ? ` ${context.driverNote}${/[.!?]$/.test(context.driverNote) ? '' : '.'}`
        : '';
      const etaImpact =
        context.etaImpactMinutes != null
          ? ` ETA impact about ${durationOf(context.etaImpactMinutes)}.`
          : '';
      const phone = context.driverPhone ? ` Driver on ${context.driverPhone}.` : '';
      const driverDialNumber = toInternationalIndianNumber(context.driverPhone);
      return {
        title: `${driverName} reported ${issueType} on ${context.loadCode}`,
        body: `Reported near ${location}${reportTime ? ` at ${reportTime}` : ''}.${note}${etaImpact}${phone}`,
        highlights: [issueType, context.loadCode ?? ''].filter(Boolean),
        metadata: {
          ...loadMetadataOf(context),
          first_name: firstNameOf(recipient.fullName),
          issue_id: context.issueId,
          issue_type: issueType,
          issue_category: context.category ?? '',
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          location: context.location ?? '',
          report_time: reportTime,
          reported_at: context.reportedAt ?? '',
          driver_note: context.driverNote ?? '',
          eta_impact: context.etaImpactMinutes != null ? durationOf(context.etaImpactMinutes) : '',
          cta_label: 'Call driver',
          cta_path: `/loads/${context.loadId}`,
          // "+919876500000"; left out when the driver has no valid number.
          ...(driverDialNumber ? { cta_phone: driverDialNumber } : {}),
        },
      };
    },
  },

  // LS_N_0094 "Record the advance" — the load reached Loaded on an own transporter or indent load
  // (the resolver drops own fleet, Loadsmart loads, no advance share, or an advance already
  // recorded). In app to the account and the poster, P2; one reminder the next day if nothing is
  // recorded. Record advance opens the load (amount, UTR, proof); recording it sends the
  // transporter LS_N_0126. It replaces the older LS_N_0042 alert (user, 2 Dec).
  'load.advance_due': {
    label: 'Record the advance',
    category: 'money',
    intent: 'action',
    description: 'Record the advance you paid the transporter once the truck is loaded.',
    ctaStyle: 'primary',
    recipientRoles: [ORG_ADMIN_ROLE, ...ORG_ASSIGNABLE_ROLES],
    alsoNotifyUserId: (context: AdvanceDueContext) => context.createdBy ?? null,
    channels: [],
    defaultChannels: [],
    severity: 'p2_action',
    reminderAfterMs: ADVANCE_REMINDER_AFTER_MS,
    dedupeKey: (context: AdvanceDueContext) => context.loadId,
    buildContent: (context: AdvanceDueContext) => {
      const transporter = context.transporterName ?? 'the transporter';
      const loadRef = context.loadCode ?? 'this load';
      return {
        title: `Record the advance to ${transporter}`,
        body: `Once you've paid, add the amount and UTR for ${loadRef}.`,
        highlights: [loadRef],
        metadata: {
          ...loadMetadataOf(context),
          advance_percentage: context.advancePercentage ?? '',
          advance_amount: context.amount ?? '',
          bank_name: context.bankName ?? '',
          bank_account_last4: context.accountLast4 ?? '',
          cta_label: 'Record advance',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0050 — after any assignment (the same 'assigned' event as LS_N_0016): the driver's licence
  // doesn't cover the vehicle (over 7,500 kg needs a transport class — TRANS / HGMV / HMV / HTV /
  // HPMV / MGV) or the cargo (a hazardous product needs the 'hazmat' endorsement). Rules and
  // sources in licence-check.ts. Only a confirmed mismatch alerts: no Sarathi class or no vehicle
  // weight on file skips the class check. Doesn't change whether the assignment is allowed. P1,
  // in-app + push to dispatch planners (the sheet's "dispatch.plan") and masters writers (who can
  // add a driver — the sheet's "driver.manage"). One per assignment.
  'load.licence_mismatch': {
    label: 'Licence class does not match the vehicle',
    category: 'compliance',
    intent: 'action',
    description: "The assigned driver's licence doesn't cover the vehicle or the cargo.",
    recipientRoles: [],
    recipientPermission: () => [
      { permission: DISPATCH_PLANNING_MANAGE },
      { permission: MASTERS_WRITE },
    ],
    channels: ['push'],
    defaultChannels: ['push'],
    severity: 'p1_critical',
    dedupeKey: (context: LicenceMismatchContext) => `${context.loadId}-${context.assignedAt}`,
    buildContent: (context: LicenceMismatchContext) => {
      const driverName = context.driverName ?? 'The driver';
      const vehicleNo = context.vehicleNo ?? 'the vehicle';
      const products = (context.hazardousProducts ?? []).join(', ');
      const heldClass = context.licenceClass ?? 'a licence';
      const transportRequirement = `a transport licence (it is over ${LMV_MAX_GROSS_WEIGHT_KG.toLocaleString('en-IN')} kg)`;
      const hazmatRequirement = `a hazardous goods endorsement for ${products}`;
      const licenceRequirement =
        context.needsTransportClass && context.needsHazmatEndorsement
          ? `${transportRequirement} and ${hazmatRequirement}`
          : context.needsTransportClass
            ? transportRequirement
            : hazmatRequirement;
      const body = context.needsTransportClass
        ? `${driverName} holds ${heldClass}${
            context.needsHazmatEndorsement ? ' with no hazardous goods endorsement' : ''
          } and ${vehicleNo} needs ${licenceRequirement}.`
        : `${driverName} has no hazardous goods endorsement and ${vehicleNo} is carrying ${products}.`;
      return {
        title: `${driverName} is not licensed for ${vehicleNo}`,
        body: `${body} Assign a driver with the right class before the vehicle moves.`,
        highlights: [driverName, vehicleNo],
        metadata: {
          ...loadMetadataOf(context),
          driver_name: context.driverName ?? '',
          licence_class: context.licenceClass ?? '',
          licence_requirement: licenceRequirement,
          gross_vehicle_weight_kg:
            context.grossVehicleWeightKg != null ? String(context.grossVehicleWeightKg) : '',
          needs_transport_class: context.needsTransportClass ? 'true' : 'false',
          needs_hazmat_endorsement: context.needsHazmatEndorsement ? 'true' : 'false',
          hazardous_products: products,
          cta_label: 'Change driver',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0016 — fired after any assignment: market Load Assignment (LoadService.assign), own-fleet
  // Dispatch Planning and own-fleet Post a load. A vehicle or driver with an expired document is
  // refused before this (LS_N_0017), so the compliance line only ever says clear or not checked.
  // In-app + push + SMS to trip.track holders plus the user who created the load, P3. No load memo
  // exists yet, so the button opens the load.
  'load.vehicle_assigned': {
    label: 'Truck and driver assigned',
    category: 'trip_execution',
    intent: 'update',
    description: 'A vehicle and driver have been assigned to a load.',
    recipientRoles: [],
    recipientPermission: () => ({ permission: TRIP_TRACK }),
    alsoNotifyUserId: (context: VehicleAssignedContext) => context.createdBy,
    channels: ['push', 'sms'],
    defaultChannels: ['push', 'sms'],
    severity: 'p3_info',
    dedupeKey: (context: VehicleAssignedContext) => `${context.loadId}-${context.assignedAt}`,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_VEHICLE_ASSIGNED',
        variables: { var1: 'vehicle_no', var2: 'load_code' },
      },
    },
    buildContent: (context: VehicleAssignedContext) => {
      const vehicleNo = context.vehicleNo ?? 'A vehicle';
      const driverPart = context.driverName
        ? ` with driver ${context.driverName}${context.driverPhone ? ` on ${context.driverPhone}` : ''}`
        : context.driverPhone
          ? ` with driver on ${context.driverPhone}`
          : '';
      const givenBy = context.isOwnFleet
        ? `${vehicleNo} from your fleet is assigned${driverPart}.`
        : `${context.transporterName ?? 'The transporter'} has given ${vehicleNo}${driverPart}.`;
      const reporting = context.reportingTime
        ? ` Reporting at ${context.origin ?? 'the loading point'} by ${context.reportingTime}.`
        : '';
      return {
        title: `${vehicleNo} assigned to ${context.loadCode}`,
        body: [`${givenBy}${reporting}`, assignmentComplianceSentenceOf(context)]
          .filter(Boolean)
          .join(' '),
        highlights: [vehicleNo, context.loadCode ?? ''].filter(Boolean),
        metadata: {
          ...loadMetadataOf(context),
          driver_name: context.driverName ?? '',
          driver_phone: context.driverPhone ?? '',
          origin: context.origin ?? '',
          reporting_time: context.reportingTime ?? '',
          vehicle_checked: String(context.vehicleChecked),
          vehicle_verified_on_vahan: String(context.vehicleVerifiedOnVahan ?? false),
          driver_checked: String(context.driverChecked),
          assigned_at: context.assignedAt,
          cta_label: 'View load',
          cta_path: `/loads/${context.loadId}`,
        },
      };
    },
  },

  // LS_N_0017 — fired when an assignment is refused because the vehicle has an expired RC,
  // insurance, permit, PUC, fitness or road tax, or the driver's licence has expired, per the
  // masters (no live ULIP Vahan/Sarathi lookup exists): market Load Assignment, own-fleet Dispatch
  // Planning or own-fleet Post a load. P1, so it pings through quiet hours: in-app + push +
  // WhatsApp + SMS to trip.track and compliance.manage holders and org admins. One reminder after
  // 60 minutes escalates to org admins only, unless the document was renewed or the load (or
  // requisition) has since been given another vehicle. Retrying the same blocked vehicle within
  // the hour doesn't send it again.
  'load.assignment_compliance_failed': {
    label: 'Assigned vehicle fails compliance',
    category: 'compliance',
    intent: 'action',
    description:
      'A vehicle or driver with an expired document was stopped from being assigned to a load.',
    recipientRoles: [ORG_ADMIN_ROLE],
    recipientPermission: (context: AssignmentComplianceFailedContext & { isReminder?: boolean }) =>
      context.isReminder ? [] : [{ permission: TRIP_TRACK }, { permission: COMPLIANCE_MANAGE }],
    channels: ['push', 'whatsapp', 'sms'],
    defaultChannels: ['push', 'whatsapp', 'sms'],
    severity: 'p1_critical',
    dedupeKey: (context: AssignmentComplianceFailedContext) => assignmentBlockKeyOf(context),
    reminderAfterMs: ASSIGNMENT_BLOCK_ALERT_WINDOW_MS,
    templates: {
      sms: {
        templateKey: 'MSG91_SMS_TEMPLATE_ASSIGNMENT_COMPLIANCE',
        variables: { var1: 'vehicle_no' },
      },
      whatsapp: {
        templateKey: 'MSG91_WHATSAPP_TEMPLATE_ASSIGNMENT_COMPLIANCE',
        variables: ['first_name', 'vehicle_no', 'reference_code', 'doc_type', 'transporter_name'],
      },
    },
    buildContent: (
      context: AssignmentComplianceFailedContext & { isReminder?: boolean },
      recipient,
    ) => {
      const isDriver = context.subject === 'driver';
      const expiredWhat = isDriver
        ? `${context.driverName ? `${context.driverName}'s` : "The driver's"} driving licence for ${context.vehicleNo}`
        : `${context.docType} on ${context.vehicleNo}`;
      const heldWhat = context.referenceCode
        ? `${context.referenceCode}${context.route ? `, ${context.route}` : ''}`
        : `the new load${context.route ? ` from ${context.route}` : ''}`;
      const replacement = isDriver ? 'driver' : 'vehicle';
      const ask = context.transporterName
        ? `Ask ${context.transporterName} for a replacement ${replacement}`
        : `Assign another ${replacement}`;
      const deadline = context.reportingTime ? ` before ${context.reportingTime}` : '';
      const ctaPath = context.loadId
        ? `/loads/${context.loadId}`
        : context.requisitionId
          ? `/requisitions/${context.requisitionId}`
          : '/loads';
      return {
        title: `${context.vehicleNo} cannot be dispatched`,
        body: `${context.isReminder ? 'Still not resolved after an hour. ' : ''}${expiredWhat} expired on ${context.expiryDate}. We have held the assignment for ${heldWhat}. ${ask}${deadline}.`,
        highlights: [context.vehicleNo, context.referenceCode ?? ''].filter(Boolean),
        metadata: {
          first_name: firstNameOf(recipient.fullName),
          load_id: context.loadId ?? '',
          requisition_id: context.requisitionId ?? '',
          reference_code: context.referenceCode ?? '',
          vehicle_no: context.vehicleNo,
          vehicle_id: context.vehicleId ?? '',
          driver_id: context.driverId ?? '',
          driver_name: context.driverName ?? '',
          compliance_subject: context.subject,
          doc_type: context.docType,
          expiry_date: context.expiryDate,
          transporter_name: context.transporterName ?? '',
          route: context.route ?? '',
          origin: context.origin ?? '',
          destination: context.destination ?? '',
          reporting_time: context.reportingTime ?? '',
          blocked_at: context.blockedAt,
          block_key: assignmentBlockKeyOf(context),
          ladder_step: context.isReminder ? 'escalation' : 'initial',
          cta_label: 'Ask for a replacement',
          cta_path: ctaPath,
        },
      };
    },
  },

  'driver.link_requested': {
    label: 'Driver join request',
    category: 'drivers',
    description: 'A driver has requested to join your fleet.',
    recipientRoles: [ORG_ADMIN_ROLE, DISPATCH_ROLE],
    channels: [...ALL_CHANNELS],
    defaultChannels: ['push', 'email'],
    severity: 'p2_action',
    buildContent: (
      { driverId, driverName, phoneNumber }: DriverLinkContext,
      _recipient,
      locale = DEFAULT_LOCALE,
    ) => ({
      title: t(locale, 'notifications.driverLinkRequested.title'),
      body: t(locale, 'notifications.driverLinkRequested.body', { driverName, phoneNumber }),
      ...(driverId ? { metadata: { driver_id: driverId } } : {}),
    }),
  },
  'driver.link_accepted': {
    label: 'Driver invite accepted',
    category: 'drivers',
    description: 'A driver has accepted your invitation to join your fleet.',
    recipientRoles: [ORG_ADMIN_ROLE, DISPATCH_ROLE],
    channels: [...ALL_CHANNELS],
    defaultChannels: ['push', 'email'],
    severity: 'p3_info',
    buildContent: (
      { driverId, driverName, phoneNumber }: DriverLinkContext,
      _recipient,
      locale = DEFAULT_LOCALE,
    ) => ({
      title: t(locale, 'notifications.driverLinkAccepted.title'),
      body: t(locale, 'notifications.driverLinkAccepted.body', { driverName, phoneNumber }),
      ...(driverId ? { metadata: { driver_id: driverId } } : {}),
    }),
  },
  'driver.account_deleted': {
    label: 'Driver account deleted',
    category: 'drivers',
    description: 'A linked driver has deleted their account and been disconnected from your fleet.',
    recipientRoles: [ORG_ADMIN_ROLE, DISPATCH_ROLE],
    channels: [...ALL_CHANNELS],
    defaultChannels: ['push', 'email'],
    severity: 'p3_info',
    buildContent: (
      { driverName, phoneNumber }: DriverLinkContext,
      _recipient,
      locale = DEFAULT_LOCALE,
    ) => ({
      title: t(locale, 'notifications.driverAccountDeleted.title'),
      body: t(locale, 'notifications.driverAccountDeleted.body', { driverName, phoneNumber }),
    }),
  },
} satisfies Record<string, NotificationTypeDefinition<any>>;

/** Per-type MSG91 template config for the channels (see channels/*.channel.ts) — undefined for a
 *  type with none, which keeps each channel on its env-level default template. */
export function getNotificationTemplates(type: string): NotificationTemplates | undefined {
  return (NOTIFICATION_CATALOG as Record<string, { templates?: NotificationTemplates }>)[type]
    ?.templates;
}

/** Types stored but never shown in the app (`inApp: false`) — excluded by the in-app read
 *  endpoints (see notifications.service.ts). */
export const IN_APP_HIDDEN_TYPES: string[] = Object.entries(
  NOTIFICATION_CATALOG as Record<string, { inApp?: boolean }>,
)
  .filter(([, definition]) => definition.inApp === false)
  .map(([key]) => key);

/** Types the inbox shows only the newest of, per recipient (see inAppLatestOnly). */
export const IN_APP_LATEST_ONLY_TYPES: string[] = Object.entries(
  NOTIFICATION_CATALOG as Record<string, { inAppLatestOnly?: boolean }>,
)
  .filter(([, definition]) => definition.inAppLatestOnly === true)
  .map(([key]) => key);

/** Builds a template's `{ templateVar: value }` payload from the notification's metadata. */
export function mapTemplateVariables(
  mapping: Record<string, string>,
  metadata: Record<string, unknown> | null,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(mapping).map(([templateVar, key]) => [
      templateVar,
      String(metadata?.[key] ?? ''),
    ]),
  );
}
