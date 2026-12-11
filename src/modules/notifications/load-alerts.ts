import type { TrackingClient } from '../../adapters/tracking.client';
import type { AssignmentCompliance, AssignmentTarget } from '../loads/utils/load.interface';
import {
  ARRIVED_AT_DELIVERY_STATUSES,
  DELIVERED_LOAD_STATUSES,
  LoadStatus,
  UNLOADED_LOAD_STATUSES,
} from '../loads/utils/loads.types';
import {
  AdvanceDueContext,
  AssignmentComplianceFailedContext,
  assignmentBlockKeyOf,
  DeliveryLateContext,
  RouteDeviationContext,
  SimDelayContext,
  SimNightDrivingContext,
  SimRouteDeviationContext,
  SimTrackingInactiveContext,
  TrackingSignalLostContext,
  InvoiceDueContext,
  LoadArrivalReminderContext,
  EwayBillExpiryContext,
  ChargeToApproveContext,
  DriverChangedContext,
  ElrReadyContext,
  TruckCancelledContext,
  LoadSummary,
  PodPendingContext,
  PodReviewedContext,
  PodUploadedContext,
  ShortageRecordedContext,
  VehicleAssignedContext,
  LicenceMismatchContext,
  DetentionAtLoadingContext,
  DetentionAtUnloadingContext,
  TripCompletedContext,
  VehicleHaltedContext,
  VehicleInTransitContext,
  StageChangedContext,
  LoadsmartBidAcceptedContext,
  LoadsmartBidContext,
  BiddingClosedContext,
  BiddingClosingContext,
  BidsReceivedContext,
  TransporterRepliedContext,
  LoadPostedContext,
  ReportingChangedContext,
  LoadCancelledContext,
  CallRateAgreedContext,
  NoTruckYetContext,
  MemoToAcceptContext,
  MemoTimedOutContext,
  IndentTransporterContext,
  TruckAssignedContext,
  TripStartedContext,
  AcceptResolutionContext,
  DeliveredContext,
  OriginalPodSentContext,
  WaitingOriginalPodContext,
  DeliveryIssueContext,
  InvoiceReadyContext,
  PaymentReminderContext,
  LoadsmartAdvanceDueContext,
  LoadClosedContext,
  PaymentMatchedContext,
  RecordPaymentContext,
  UploadInvoiceContext,
  UploadPodContext,
  AddReceiverContext,
  VehicleLoadedContext,
  VehicleNotReportedContext,
  VehicleReachedDropContext,
  VehicleNearingDropContext,
  DetentionDetectedContext,
  VehicleReachedPickupContext,
} from './catalog/notification-catalog';
import { findHaltExclusion } from './halt-exclusions';
import { LoadAlertRepository } from './load-alert.repository';
import { licenceMismatchOf } from './licence-check';
import {
  ASSIGNMENT_BLOCK_ALERT_WINDOW_MS,
  BANK_NAME_BY_IFSC_PREFIX,
  EWAY_BILL_ALERT_STEPS,
  MS_PER_DAY,
  MS_PER_HOUR,
  TRIP_COMPLETED_FALLBACK_MS,
  MEMO_EXPIRING_ALERT_LEAD_MS,
  MS_PER_MINUTE,
  RECORD_PAYMENT_REMINDER_DELAY_MS,
  SHIPPER_PAYS_ROUTES,
  POD_UPLOAD_REMINDER_DELAY_MS,
  SHIPPER_UPLOADS_POD_ROUTES,
  STAGE_CHANGED_CARD_LABELS,
  UPLOAD_INVOICE_REMINDER_DELAY_MS,
  VEHICLE_HALT_SAME_SPOT_M,
  VEHICLE_HALT_SAME_SPOT_SIM_M,
} from './notifications.constants';
import {
  DescribeLocation,
  HaltGeofences,
  LoadAlertSnapshot,
  LoadEventNotifier,
  NotificationTriggers,
  ShortageOrDamageSummary,
} from './notifications.interface';
import {
  distanceKmBetween,
  distanceMetresBetween,
  formatIndiaDateTime,
  promisedAtOf,
  reportingAtOf,
} from './utils/trip-time';

/**
 * Load-event notifications: reached the delivery point (LS_N_0031), trip completed (LS_N_0033, with
 * the E-POD), e-way bill expiry (LS_N_0025), E-POD uploaded, advance due, truck assigned (LS_N_0016), assignment blocked on compliance (LS_N_0017)
 * vehicle loaded (LS_N_0024) and vehicle in transit (LS_N_0026). LoadService calls the notifier after its own writes — it only
 * queues ids and never throws (same contract as breakdown-alerts.ts); the trigger worker's
 * resolvers below then read everything the message needs, and return null (nothing sent) once it
 * no longer applies. LS_N_0026 is also queued by tracking's geofence exit (see
 * tracking-events.consumer.ts); its resolver sends it once per load, whichever comes first.
 */
export function createLoadEventNotifier(
  triggers: NotificationTriggers,
  cards?: Pick<LoadAlertRepository, 'closeMemoCards' | 'clearLoadTodos' | 'closeBidCards'>,
): LoadEventNotifier {
  return async (event) => {
    const { tenantId } = event;
    const loadId = event.loadId ?? '';
    try {
      switch (event.kind) {
        case 'in_transit':
          // LS_N_0080 (was LS_N_0026's card) — "Truck left for destination" on any move to In
          // transit: tracking's geofence exit, or marked by hand / from the driver app for a load
          // with no GPS. Once per load.
          await triggers.enqueue('load.vehicle_in_transit', tenantId, {
            loadId,
            departedAt: event.at.toISOString(),
          });
          // LS_N_0081 — the resolver drops it when a receiver or appointment is on the load.
          await triggers.enqueue('load.add_receiver', tenantId, {
            loadId,
            departedAt: event.at.toISOString(),
          });
          return;
        case 'stage_changed':
          // LS_N_0072 — the trip started (driver's Start tap, 3 km moved, or marked by Loadsmart).
          // Not when the shipper marked it himself (LS_N_0073's Mark started; user, 2 Dec).
          if (event.to === 'in_transit_loading' && event.actorType !== 'shipper') {
            await triggers.enqueue('load.trip_started', tenantId, {
              loadId,
              startedAt: event.at.toISOString(),
            });
            return;
          }
          if (event.to === 'loaded') {
            // LS_N_0077 — every way into Loaded: papers complete, Tracking's approval on a
            // Loadsmart load, or the shipper releasing a Loadsmart truck.
            await triggers.enqueue('load.vehicle_loaded', tenantId, {
              loadId,
              loadedAt: event.at.toISOString(),
            });
            // LS_N_0094 — record the advance (own transporter and indent; the resolver decides).
            await triggers.enqueue('load.advance_due', tenantId, { loadId });
            return;
          }
          // LS_N_0086 — the truck reached the unloading point (own routes): "Upload the POD" on
          // arrival, and again after 6 hours if there is still no POD. It sits beside LS_N_0031
          // ('reached_delivery_point', an update), so this does not return.
          if (
            event.to === 'reached_unloading' &&
            event.loadRoute &&
            SHIPPER_UPLOADS_POD_ROUTES.includes(event.loadRoute)
          ) {
            const context = { loadId, arrivedAt: event.at.toISOString() };
            await triggers.enqueue('load.upload_pod', tenantId, context);
            await triggers.enqueue('load.upload_pod_reminder', tenantId, context, {
              delayMs: POD_UPLOAD_REMINDER_DELAY_MS,
            });
            return;
          }
          // LS_N_0096 — Delivered without issues (own transporter / indent): "Upload the
          // transporter's invoice" now, and again after 3 days if still not uploaded.
          if (
            event.to === 'delivered_ok' &&
            event.loadRoute &&
            SHIPPER_PAYS_ROUTES.includes(event.loadRoute)
          ) {
            const context = { loadId, deliveredAt: event.at.toISOString() };
            // LS_N_0095 — own transporter: wait for the transporter's original POD. LS_N_0096
            // follows when the shipper marks it received ('original_pod_received', below).
            if (event.loadRoute === 'own_transporter') {
              await triggers.enqueue('load.waiting_original_pod', tenantId, context);
              return;
            }
            await triggers.enqueue('load.upload_transporter_invoice', tenantId, context);
            await triggers.enqueue('load.upload_transporter_invoice_reminder', tenantId, context, {
              delayMs: UPLOAD_INVOICE_REMINDER_DELAY_MS,
            });
            return;
          }
          // LS_N_0097 — the transporter's invoice is up (own transporter / indent): "Record
          // payment" now, and again after 3 days if still unpaid. Replaces the generic card there.
          if (
            event.to === 'invoice_generated' &&
            event.loadRoute &&
            SHIPPER_PAYS_ROUTES.includes(event.loadRoute)
          ) {
            const context = { loadId, invoiceAt: event.at.toISOString() };
            await triggers.enqueue('load.record_payment', tenantId, context);
            await triggers.enqueue('load.record_payment_reminder', tenantId, context, {
              delayMs: RECORD_PAYMENT_REMINDER_DELAY_MS,
            });
            return;
          }
          // LS_N_0087 — Tracking approved a Loadsmart load's POD with nothing noted (stage 9).
          if (event.to === 'delivered_ok' && event.loadRoute === 'loadsmart') {
            await triggers.enqueue('load.delivered', tenantId, {
              loadId,
              deliveredAt: event.at.toISOString(),
            });
            return;
          }
          // LS_N_0088 — Tracking approved a Loadsmart load's POD with an issue noted (stage 10).
          if (event.to === 'delivered_with_issues' && event.loadRoute === 'loadsmart') {
            await triggers.enqueue('load.delivery_issue', tenantId, { loadId });
            return;
          }
          // LS_N_0090 — a Loadsmart load's invoice card ("Invoice ready") is queued by Receivables
          // when it issues the invoice, so the generic card is skipped for that route only.
          if (event.to === 'invoice_generated' && event.loadRoute === 'loadsmart') return;
          // LS_N_0098 — Closed has its own notification (once per load), not the generic card.
          if (event.to === 'closed') {
            // Its to-dos (Upload the POD, Add the receiver, ...) are done with the load.
            await cards?.clearLoadTodos(tenantId, loadId);
            await triggers.enqueue('load.closed', tenantId, {
              loadId,
              closedAt: event.at.toISOString(),
            });
            return;
          }
          if (event.to === 'cancelled') {
            // LS_N_0101 — the shipper cancelled (or Super Admin approved it on a Loadsmart load).
            await triggers.enqueue('load.load_cancelled', tenantId, {
              loadId,
              cancelledAt: event.at.toISOString(),
              cancelledBy:
                event.actorType === 'shipper'
                  ? 'shipper'
                  : event.actorType === 'ls_team'
                    ? 'loadsmart'
                    : undefined,
            });
            return;
          }
          // LS_N_0100 is the card for Placement's truck cancel on a Loadsmart load (the move back
          // to Bids received), so the generic card would be a second one.
          if (
            event.trigger?.startsWith('truck_cancelled') &&
            event.actorType === 'ls_team' &&
            event.loadRoute === 'loadsmart'
          ) {
            return;
          }
          if (!STAGE_CHANGED_CARD_LABELS[event.to]) return;
          await triggers.enqueue('load.stage_changed', tenantId, {
            loadId,
            stage: event.to,
            changedAt: event.at.toISOString(),
          });
          return;
        case 'loadsmart_bid_sent':
          // A revised bid replaces the earlier card (its tap would now say "updated").
          await cards?.closeBidCards(
            tenantId,
            loadId,
            ['load.loadsmart_bid'],
            'Replaced by a newer bid.',
          );
          await triggers.enqueue('load.loadsmart_bid', tenantId, { loadId, bidId: event.bidId });
          return;
        case 'bids_received':
          await triggers.enqueue('load.bids_received', tenantId, { loadId, bidId: event.bidId });
          return;
        case 'bid_rejected':
          await cards?.closeBidCards(
            tenantId,
            loadId,
            ['load.loadsmart_bid', 'load.transporter_replied'],
            'Rejected.',
          );
          return;
        case 'bidding_closing':
          await triggers.enqueue('load.bidding_closing', tenantId, {
            loadId,
            closesAt: event.closesAt.toISOString(),
          });
          return;
        case 'bidding_closed':
          await triggers.enqueue('load.bidding_closed', tenantId, {
            loadId,
            step: event.step,
            reportingAt: event.reportingAt.toISOString(),
          });
          return;
        case 'counter_replied':
          await triggers.enqueue('load.transporter_replied', tenantId, {
            loadId,
            bidId: event.bidId,
          });
          return;
        case 'loadsmart_bid_accepted':
          await cards?.closeBidCards(
            tenantId,
            loadId,
            [
              'load.loadsmart_bid',
              'load.bids_received',
              'load.bidding_closing',
              'load.bidding_closed',
              'load.transporter_replied',
            ],
            'Accepted.',
          );
          await triggers.enqueue('load.loadsmart_bid_accepted', tenantId, {
            loadId,
            bidId: event.bidId,
            acceptedAt: event.at.toISOString(),
          });
          return;
        case 'memo_sent': {
          // A newer version replaces the older ones: their cards stop offering Accept / Reject.
          await cards?.closeMemoCards(tenantId, { loadId, exceptMemoId: event.memoId }, 'replaced');
          const context = {
            loadId,
            memoId: event.memoId,
            version: event.version,
            expiresAt: event.expiresAt.toISOString(),
          };
          await triggers.enqueue('load.memo_to_accept', tenantId, context);
          // The P1 reminder 20 minutes before it expires; dropped then if it was answered.
          const delayMs = event.expiresAt.getTime() - MEMO_EXPIRING_ALERT_LEAD_MS - Date.now();
          if (delayMs > 0)
            await triggers.enqueue('load.memo_expiring', tenantId, context, { delayMs });
          return;
        }
        case 'memo_accepted':
          await cards?.closeMemoCards(tenantId, { memoId: event.memoId }, 'accepted');
          await triggers.enqueue('load.truck_assigned', tenantId, {
            loadId,
            memoId: event.memoId,
          });
          return;
        case 'indent_accepted':
          await triggers.enqueue('load.indent_accepted', tenantId, {
            loadId,
            transporterId: event.transporterId,
          });
          return;
        case 'truck_cancelled':
          await triggers.enqueue('load.truck_cancelled', tenantId, {
            loadId,
            cancellationId: event.cancellationId,
            vehicleNumber: event.vehicleNumber,
            next: event.next,
          });
          return;
        case 'driver_changed':
          await triggers.enqueue('load.driver_changed', tenantId, {
            loadId,
            changedAt: event.at.toISOString(),
            vehicleNo: event.vehicleNumber,
            oldDriverName: event.oldDriverName,
            newDriverName: event.newDriverName,
            newDriverPhone: event.newDriverPhone,
          });
          return;
        case 'elr_issued':
          await triggers.enqueue('load.elr_ready', tenantId, {
            loadId,
            elrNumber: event.elrNumber,
            revision: event.revision,
            fileKey: event.fileKey,
          });
          return;
        case 'indent_rejected':
          await triggers.enqueue('load.indent_rejected', tenantId, {
            loadId,
            transporterId: event.transporterId,
          });
          return;
        case 'memo_rejected':
          await cards?.closeMemoCards(tenantId, { memoId: event.memoId }, 'rejected');
          return;
        case 'memo_expired':
          await cards?.closeMemoCards(tenantId, { memoId: event.memoId }, 'expired');
          await triggers.enqueue('load.memo_timed_out', tenantId, {
            loadId,
            memoId: event.memoId,
          });
          return;
        case 'memo_truck_unavailable':
          await triggers.enqueue('load.memo_truck_unavailable', tenantId, {
            loadId,
            memoId: event.memoId,
          });
          return;
        case 'load_posted':
          await triggers.enqueue('load.load_posted', tenantId, {
            loadId,
            postedAt: event.at.toISOString(),
          });
          return;
        case 'no_truck_yet':
          await triggers.enqueue('load.no_truck_yet', tenantId, {
            loadId,
            reportingAt: event.reportingAt.toISOString(),
            closesAt: event.closesAt.toISOString(),
          });
          return;
        case 'load_cancelled':
          await triggers.enqueue('load.load_cancelled', tenantId, {
            loadId,
            cancelledBy: event.cancelledBy,
            reason: event.reason,
            cancelledAt: event.at.toISOString(),
          });
          return;
        case 'call_rate_agreed':
          await triggers.enqueue('load.call_rate_agreed', tenantId, {
            loadId,
            price: event.price,
            agreedAt: event.at.toISOString(),
          });
          return;
        case 'reporting_changed':
          await triggers.enqueue('load.reporting_changed', tenantId, {
            loadId,
            reportingAt: event.reportingAt.toISOString(),
            closesAt: event.closesAt.toISOString(),
          });
          return;
        case 'at_plant':
          await triggers.enqueue('load.vehicle_reached_pickup', tenantId, {
            loadId,
            arrivedAt: event.at.toISOString(),
          });
          return;
        case 'reached_delivery_point':
          await triggers.enqueue('load.vehicle_reached_drop', tenantId, {
            loadId,
            arrivedAt: event.at.toISOString(),
          });
          return;
        case 'eway_bill_generated': {
          // LS_N_0084 — a check at expiry − 12 h and − 4 h. Steps whose time has passed are
          // dropped, except the latest of them, which runs now (a bill uploaded 8 h before
          // expiry gets one check now and the 4 h one).
          const now = Date.now();
          const sendInMsOf = (leadMs: number) => event.expiresAt.getTime() - leadMs - now;
          const lastPast = EWAY_BILL_ALERT_STEPS.filter(({ leadMs }) => sendInMsOf(leadMs) <= 0).at(
            -1,
          );
          for (const alertStep of EWAY_BILL_ALERT_STEPS) {
            const sendInMs = sendInMsOf(alertStep.leadMs);
            if (sendInMs <= 0 && alertStep !== lastPast) continue;
            await triggers.enqueue(
              'load.eway_bill_expiry',
              tenantId,
              {
                loadId,
                generatedAt: event.generatedAt.toISOString(),
                expiresAt: event.expiresAt.toISOString(),
                step: alertStep.step,
              },
              { delayMs: Math.max(1, sendInMs) },
            );
          }
          return;
        }
        case 'pod_uploaded':
          await triggers.enqueue('load.pod_uploaded', tenantId, {
            loadId,
            uploadedAt: event.at.toISOString(),
          });
          // LS_N_0034 — sent only if this E-POD recorded a shortage or damage (once per load).
          await triggers.enqueue('load.shortage_recorded', tenantId, { loadId });
          // LS_N_0033 — unloading is confirmed. Sent now if the vehicle has already left the
          // delivery point (or there's no geofence exit to wait for), else on tracking's exit;
          // the later retry completes the trip even if that exit never comes.
          await triggers.enqueue('load.trip_completed', tenantId, { loadId });
          await triggers.enqueue(
            'load.trip_completed',
            tenantId,
            { loadId, fallback: true },
            { delayMs: TRIP_COMPLETED_FALLBACK_MS },
          );
          return;
        case 'original_pod_received': {
          // LS_N_0096 — the invoice step opens: "Upload the transporter's invoice" now, and again
          // after 3 days if still not uploaded.
          const context = { loadId, deliveredAt: event.at.toISOString() };
          await triggers.enqueue('load.upload_transporter_invoice', tenantId, context);
          await triggers.enqueue('load.upload_transporter_invoice_reminder', tenantId, context, {
            delayMs: UPLOAD_INVOICE_REMINDER_DELAY_MS,
          });
          return;
        }
        case 'pod_reviewed':
          // LS_N_0041 (accepted) / LS_N_0040 (rejected).
          await triggers.enqueue(
            event.decision === 'accepted' ? 'load.pod_verified' : 'load.pod_rejected',
            tenantId,
            { loadId, reviewedAt: event.at.toISOString() },
          );
          return;
        case 'assigned':
          await triggers.enqueue('load.vehicle_assigned', tenantId, {
            loadId,
            assignedAt: event.at.toISOString(),
            vehicleChecked: event.vehicleChecked,
            driverChecked: event.driverChecked,
            vehicleVerifiedOnVahan: event.vehicleVerifiedOnVahan ?? false,
          });
          // LS_N_0050 — sent only if the driver's licence doesn't cover the vehicle or cargo.
          await triggers.enqueue('load.licence_mismatch', tenantId, {
            loadId,
            assignedAt: event.at.toISOString(),
          });
          return;
        case 'assignment_blocked':
          await triggers.enqueue('load.assignment_compliance_failed', tenantId, {
            blockedAt: event.at.toISOString(),
            loadId: event.loadId ?? null,
            requisitionId: event.requisitionId ?? null,
            vehicleNo: event.vehicleNumber,
            vehicleId: event.vehicleId,
            driverId: event.driverId,
            driverName: event.driverName,
            subject: event.subject,
            docType: event.docType,
            expiryDate: event.expiryDate,
            transporterName: event.transporterName ?? null,
            origin: event.originCity ?? null,
            destination: event.destinationCity ?? null,
            pickupAt: event.pickupAt?.toISOString() ?? null,
          });
          return;
      }
    } catch (error) {
      const target =
        event.kind === 'assignment_blocked' ? (event.loadId ?? event.requisitionId) : event.loadId;
      console.warn(
        `Failed to queue ${event.kind} notification for ${target ?? 'a new load'}`,
        error,
      );
    }
  };
}

/** LS_N_0029's "running trip": at the loading point through to the unloading point (tracking
 *  watches the same statuses). */
const SIGNAL_WATCHED_STATUSES: readonly string[] = [
  'reached_loading',
  'loaded',
  'in_transit_unloading',
  'reached_unloading',
];

/** INACT-SIM: tracking watches a SIM trip from assignment until delivery. */
const SIM_WATCHED_STATUSES: readonly string[] = [
  'truck_assigned',
  'in_transit_loading',
  'reached_loading',
  'loaded',
  'in_transit_unloading',
  'reached_unloading',
];

/** LS_N_0021 — the truck is assigned but not yet at the loading point (started or not). */
const NOT_AT_PLANT_STATUSES: readonly LoadStatus[] = ['truck_assigned', 'in_transit_loading'];

const formatRupees = (amount: number) => `₹${Math.round(amount).toLocaleString('en-IN')}`;

/** "unloading_detention" → "Unloading detention". */
const chargeLabelOf = (head: string) =>
  head.charAt(0).toUpperCase() + head.slice(1).replace(/_/g, ' ');

function summaryOf(loadId: string, snapshot: LoadAlertSnapshot): LoadSummary {
  return {
    loadId,
    loadCode: snapshot.code,
    vehicleNo: snapshot.vehicleNumber,
    route: snapshot.route,
    transporterName: snapshot.transporterName,
    consignee: snapshot.consigneeName,
  };
}

/** The transporter's advance in rupees — same formula as load-payment.service.ts's
 *  computeShareAmount. Null when the load has no agreed freight yet. */
function advanceAmountOf(snapshot: LoadAlertSnapshot, advancePercentage: number): string | null {
  const freightTotal = freightTotalOf(snapshot);
  return freightTotal === null ? null : formatRupees((freightTotal * advancePercentage) / 100);
}

/** The transporter's freight for the trip — flat, or per tonne × planned tonnes. Null when no
 *  freight is agreed yet. */
function freightTotalOf(snapshot: LoadAlertSnapshot): number | null {
  if (snapshot.freightValue == null) return null;
  const freightValue = Number(snapshot.freightValue);
  return snapshot.freightType === 'flat'
    ? freightValue
    : freightValue * Number(snapshot.plannedCapacityTonnes ?? 0);
}

/** LS_N_0039/0041 — the transporter's freight as the amount to bill (no customer billing amount
 *  exists yet). Null for own-fleet loads or no agreed freight. */
function freightAmountOf(snapshot: LoadAlertSnapshot): string | null {
  if (snapshot.postingType === 'own_fleet') return null;
  const freightTotal = freightTotalOf(snapshot);
  return freightTotal === null || freightTotal <= 0 ? null : formatRupees(freightTotal);
}

/** LS_N_0038 — the transporter balance the POD review holds up: freight minus the advance share.
 *  Null for own-fleet loads (no transporter), no agreed freight, or a balance already paid. */
function balanceAmountOf(snapshot: LoadAlertSnapshot): string | null {
  if (snapshot.postingType === 'own_fleet' || snapshot.balancePaidAt) return null;
  const freightTotal = freightTotalOf(snapshot);
  if (freightTotal === null || freightTotal <= 0) return null;
  const advancePercentage = Number(snapshot.advancePercentage ?? 0);
  return formatRupees((freightTotal * (100 - advancePercentage)) / 100);
}

/** LS_N_0034 — what the E-POD recorded against the lorry receipt: a shortage (and how much, when
 *  it says), damage or wet cargo. */
function shortageOrDamageOf(snapshot: LoadAlertSnapshot): ShortageOrDamageSummary {
  const tonnesShort = Number(snapshot.numberOfTonnesShort ?? 0);
  const status = snapshot.shortageOrDamage;
  return {
    shortage: tonnesShort > 0 || status === 'shortage' || status === 'both',
    shortTonnes: tonnesShort > 0 ? String(tonnesShort) : null,
    damaged: status === 'damage' || status === 'wet' || status === 'both',
  };
}

/** The reporting time as the messages show it ("17 Oct, 10:00"), or null without a pickup. */
function reportingTimeOf(pickupAt: Date | null, pickupDate: string | null): string | null {
  const reportingAt = reportingAtOf(pickupAt, pickupDate);
  return reportingAt ? formatIndiaDateTime(reportingAt) : null;
}

/** Context resolvers for the trigger worker (wired in composition-root.ts). `checkCompliance` is
 *  the loads module's assignment-time check (AssignmentComplianceService.check) — LS_N_0017 re-runs
 *  it to tell whether the expired document has been renewed. `tracking` supplies the live ETA
 *  for LS_N_0025/0026/0027; `haltGeofences` the geofences LS_N_0027 checks a halt against;
 *  `describeLocation` turns a vehicle's position into words (utils/location.ts). */
export function createLoadAlertResolvers(
  loadAlertRepository: LoadAlertRepository,
  checkCompliance: (tenantId: string, target: AssignmentTarget) => Promise<AssignmentCompliance>,
  tracking: TrackingClient,
  haltGeofences: HaltGeofences,
  describeLocation: DescribeLocation,
  /** Called when LS_N_0084 is going out (the ETA is past the e-way bill's expiry, or unknown): the
   *  ops console tells Super Admin and the load's Tracking owner too, and the shipper users get
   *  the WhatsApp template. Best-effort. */
  onEwayBillAtRisk?: (tenantId: string, context: EwayBillExpiryContext) => Promise<void>,
  /** Called when LS_N_0078 is going out: the shipper users get the WhatsApp template. Best-effort. */
  onChargeToApprove?: (tenantId: string, context: ChargeToApproveContext) => Promise<void>,
) {
  return {
    /** LS_N_0084 (was LS_N_0025) — sent only when tracking's live ETA is later than the e-way
     *  bill's expiry. Null once the truck has reached the delivery point (or later), its bill was
     *  regenerated (a newer alert is queued for that one), tracking projects it to arrive before
     *  the expiry, or tracking has no live ETA (none, or stale; user, 3 Dec). */
    ewayBillExpiry: async (
      tenantId: string,
      context: EwayBillExpiryContext,
    ): Promise<EwayBillExpiryContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || ARRIVED_AT_DELIVERY_STATUSES.includes(snapshot.status as LoadStatus))
        return null;
      if (snapshot.ewayBillGeneratedAt?.toISOString() !== context.generatedAt) return null;
      const eta = await tracking.getTripEta(tenantId, context.loadId);
      // A stale ETA (no GPS for 60+ min) is not a live projection: no alert without a live one.
      if (!eta || eta.stale) return null;
      if (eta.etaAt.getTime() <= new Date(context.expiresAt).getTime()) return null;
      const alert = {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        ewayBillNumber: snapshot.ewayBillNumber,
        destination: snapshot.destinationCity,
        etaAt: eta.etaAt.toISOString(),
        createdBy: snapshot.createdBy,
      };
      try {
        await onEwayBillAtRisk?.(tenantId, alert);
      } catch (error) {
        console.warn('E-way bill staff alert failed', error);
      }
      return alert;
    },

    /** LS_N_0078 (and its 6 h / next-day sends) — null once the shipper has decided or queried the
     *  charge (it is no longer waiting for them), or the charge or load is gone. */
    chargeToApprove: async (
      tenantId: string,
      context: ChargeToApproveContext,
    ): Promise<ChargeToApproveContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      const charge = await loadAlertRepository.findCharge(
        tenantId,
        context.loadId,
        context.chargeId,
      );
      if (!charge || charge.status !== 'raised') return null;
      const alert = {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        chargeHead: chargeLabelOf(charge.chargeType),
        amount: charge.amount,
        remark: charge.note,
        createdBy: snapshot.createdBy,
      };
      try {
        await onChargeToApprove?.(tenantId, alert);
      } catch (error) {
        console.warn('Charge WhatsApp notice failed', error);
      }
      return alert;
    },

    /** load.stage_changed — the load's code / vehicle / route; null if the load moved on since
     *  (a quick double move sends only the card for where it is now). */
    stageChanged: async (
      tenantId: string,
      context: StageChangedContext,
    ): Promise<StageChangedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== context.stage) return null;
      return { ...context, ...summaryOf(context.loadId, snapshot) };
    },

    /** LS_N_0086 (and its reminder) — null once a POD is in (any upload, from the driver app or
     *  the shipper) or the load moved past the unloading point. A rejected POD is LS_N_0040's. */
    uploadPod: async (
      tenantId: string,
      context: UploadPodContext,
    ): Promise<UploadPodContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'reached_unloading' || snapshot.podStatus) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0096 (and its reminder) — null once the invoice is uploaded (the load left
     *  Delivered) or the load is gone. */
    uploadTransporterInvoice: async (
      tenantId: string,
      context: UploadInvoiceContext,
    ): Promise<UploadInvoiceContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'delivered_ok') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0097 (and its reminder) — null once the payment is recorded (the load left Invoice
     *  generated) or the load is gone. */
    recordPayment: async (
      tenantId: string,
      context: RecordPaymentContext,
    ): Promise<RecordPaymentContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'invoice_generated') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0090 — the load's code and route plus the poster; null once the load is gone. */
    invoiceReady: async (
      tenantId: string,
      context: InvoiceReadyContext,
    ): Promise<InvoiceReadyContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0089 (and its reminders) — the load, the issue and CS's summary; null once the claim
     *  is no longer waiting for the shipper (accepted) or is gone. */
    acceptResolution: async (
      tenantId: string,
      context: AcceptResolutionContext,
    ): Promise<AcceptResolutionContext | null> => {
      const claim = await loadAlertRepository.findClaim(tenantId, context.loadId);
      if (!claim || claim.status !== 'resolved') return null;
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        issueType: claim.issue,
        resolutionSummary: claim.resolutionNote,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0087 — the load, the poster and the POD files to attach; null when the load is gone. */
    delivered: async (
      tenantId: string,
      context: DeliveredContext,
    ): Promise<DeliveredContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        podFileKeys: [snapshot.podFileKey, snapshot.podBackFileKey].filter(
          (key): key is string => !!key,
        ),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0095 — the load, the transporter and the poster; null once the original POD is marked
     *  received or the load is gone. */
    waitingOriginalPod: async (
      tenantId: string,
      context: WaitingOriginalPodContext,
    ): Promise<WaitingOriginalPodContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.originalPodReceivedAt) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0092 (and its reminder) — the load and the poster; null once the shipper has marked the
     *  original POD received (or nothing is in transit) or the load is gone. */
    originalPodSent: async (
      tenantId: string,
      context: OriginalPodSentContext,
    ): Promise<OriginalPodSentContext | null> => {
      const status = await loadAlertRepository.findPayerPodStatus(tenantId, context.loadId);
      if (status !== 'in_transit') return null;
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0088 — the load's code, route and the issue the POD notes, plus the poster; null once
     *  the load has left Delivered with issues (the issue was settled) or is gone. */
    deliveryIssue: async (
      tenantId: string,
      context: DeliveryIssueContext,
    ): Promise<DeliveryIssueContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'delivered_with_issues') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        issueType: snapshot.shortageOrDamage,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0091 — the load's code and route plus the poster; null once the shipper has reported
     *  the payment (the load left Invoice generated) or the load is gone. */
    paymentReminder: async (
      tenantId: string,
      context: PaymentReminderContext,
    ): Promise<PaymentReminderContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'invoice_generated') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0079 — the load's code and route plus the poster; null once the shipper's advance is
     *  in or the load is gone. */
    loadsmartAdvanceDue: async (
      tenantId: string,
      context: LoadsmartAdvanceDueContext,
    ): Promise<LoadsmartAdvanceDueContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.advancePaidAt) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0098 — the load's code and route plus the poster; null unless the load is still
     *  Closed (it was reopened or is gone). */
    loadClosed: async (
      tenantId: string,
      context: LoadClosedContext,
    ): Promise<LoadClosedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'closed') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0093 — the load's code and route plus the poster; null once the load is gone. */
    paymentMatched: async (
      tenantId: string,
      context: PaymentMatchedContext,
    ): Promise<PaymentMatchedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0068 — the load's code and route; null once the load is gone. */
    loadsmartBidAccepted: async (
      tenantId: string,
      context: LoadsmartBidAcceptedContext,
    ): Promise<LoadsmartBidAcceptedContext | null> => {
      const [snapshot, bid] = await Promise.all([
        loadAlertRepository.findSnapshot(tenantId, context.loadId),
        loadAlertRepository.findBid(tenantId, context.bidId),
      ]);
      if (!snapshot) return null;
      // The truck on the bid the shipper accepted, not the load's.
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        vehicleNo: bid?.vehicleNumber ?? summaryOf(context.loadId, snapshot).vehicleNo,
      };
    },

    /** LS_N_0067 (in app) — Loadsmart's bid; null once it is no longer live (answered, replaced
     *  or withdrawn) or has no truck number yet (the send waits for one). */
    loadsmartBid: async (
      tenantId: string,
      context: LoadsmartBidContext,
    ): Promise<LoadsmartBidContext | null> => {
      const [snapshot, bid] = await Promise.all([
        loadAlertRepository.findSnapshot(tenantId, context.loadId),
        loadAlertRepository.findBid(tenantId, context.bidId),
      ]);
      if (!snapshot || !bid || bid.status !== 'received' || !bid.vehicleNumber) return null;
      if (bid.truckVerified === false) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        vehicleNo: bid.vehicleNumber,
        price: formatRupees(Number(bid.rate)),
        createdBy: snapshot.createdBy,
      } as LoadsmartBidContext;
    },

    /** LS_N_0103 (in app) — the live bids' count and lowest rate; null when none are live or the
     *  load is no longer taking bids. */
    bidsReceived: async (
      tenantId: string,
      context: BidsReceivedContext,
    ): Promise<BidsReceivedContext | null> => {
      const [snapshot, summary, bid] = await Promise.all([
        loadAlertRepository.findSnapshot(tenantId, context.loadId),
        loadAlertRepository.findLiveBidSummary(tenantId, context.loadId),
        loadAlertRepository.findBid(tenantId, context.bidId),
      ]);
      if (!snapshot || summary.count === 0 || summary.bestRate === null) return null;
      if (!['created', 'bids_received'].includes(snapshot.status)) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        bidCount: summary.count,
        bestRate: formatRupees(summary.bestRate),
        loadsmartOnTop: bid?.source === 'loadsmart' && Number(bid.rate) === summary.bestRate,
      };
    },

    /** BID-S1 / BID-S2 (in app) — the live bids' count and lowest rate; null when none are live
     *  or a bid is already accepted (the load left Bids received). */
    biddingWindow: async <T extends BiddingClosingContext | BiddingClosedContext>(
      tenantId: string,
      context: T,
    ): Promise<T | null> => {
      const [snapshot, summary] = await Promise.all([
        loadAlertRepository.findSnapshot(tenantId, context.loadId),
        loadAlertRepository.findLiveBidSummary(tenantId, context.loadId),
      ]);
      if (!snapshot || summary.count === 0 || summary.bestRate === null) return null;
      if (snapshot.status !== 'bids_received') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        bidCount: summary.count,
        bestRate: formatRupees(summary.bestRate),
      };
    },

    /** NEG-02 (in app) — the transporter's price and the offer it answers; null once the bid is
     *  no longer live or its counter was answered another way. */
    transporterReplied: async (
      tenantId: string,
      context: TransporterRepliedContext,
    ): Promise<TransporterRepliedContext | null> => {
      const [snapshot, bid] = await Promise.all([
        loadAlertRepository.findSnapshot(tenantId, context.loadId),
        loadAlertRepository.findBid(tenantId, context.bidId),
      ]);
      if (!snapshot || !bid || bid.status !== 'received' || !bid.transporterId) return null;
      if (snapshot.status !== 'bids_received') return null;
      const previousOffer = [...(bid.rateHistory ?? [])]
        .reverse()
        .find((step) => step.kind === 'counter');
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        transporterName: await loadAlertRepository.findTransporterName(tenantId, bid.transporterId),
        price: formatRupees(Number(bid.rate)),
        priceValue: bid.rate,
        counter: previousOffer ? formatRupees(Number(previousOffer.rate)) : null,
      };
    },

    /** LS_N_0069 (in app, and its reminder) — the memo's truck, driver and price; null once this
     *  version is no longer open (accepted, rejected, withdrawn, superseded or expired). */
    memoToAccept: async (
      tenantId: string,
      context: MemoToAcceptContext,
    ): Promise<MemoToAcceptContext | null> => {
      const [snapshot, memo] = await Promise.all([
        loadAlertRepository.findSnapshot(tenantId, context.loadId),
        loadAlertRepository.findMemo(tenantId, context.memoId),
      ]);
      if (!snapshot || !memo || memo.status !== 'sent' || memo.expiresAt <= new Date()) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        vehicleNo: memo.vehicleNumber,
        driverName: memo.driverName,
        driverPhone: memo.driverMobile,
        dlNo: memo.driverLicenceNumber,
        price: memo.freightValue ? formatRupees(Number(memo.freightValue)) : null,
      };
    },

    /** LS_N_0100 — the load's summary and its poster; the truck named is the one that came off. */
    truckCancelled: async (
      tenantId: string,
      context: TruckCancelledContext,
    ): Promise<TruckCancelledContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        vehicleNo: context.vehicleNumber,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0102 — the load's summary and its poster; null if the load is gone. */
    driverChanged: async (
      tenantId: string,
      context: DriverChangedContext,
    ): Promise<DriverChangedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        vehicleNo: context.vehicleNo ?? snapshot.vehicleNumber,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0076 — the load's summary and its poster; null if the load is gone. */
    elrReady: async (
      tenantId: string,
      context: ElrReadyContext,
    ): Promise<ElrReadyContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0104 — the rejecting transporter's name (it is off the load by now). */
    indentRejected: async (
      tenantId: string,
      context: IndentTransporterContext,
    ): Promise<IndentTransporterContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || !context.transporterId) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        transporterName: await loadAlertRepository.findTransporterName(
          tenantId,
          context.transporterId,
        ),
      };
    },

    /** IND-01 — only for an indent: the transporter, truck and agreed freight. */
    indentAccepted: async (
      tenantId: string,
      context: IndentTransporterContext,
    ): Promise<IndentTransporterContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.postingType !== 'indent') return null;
      const summary = summaryOf(context.loadId, snapshot);
      return {
        ...context,
        ...summary,
        agreedFreight: snapshot.freightValue ? formatRupees(Number(snapshot.freightValue)) : null,
      };
    },

    /** LS_N_0072 — null once the truck is past "In transit for loading" (it reached the loading
     *  point before the card went). */
    tripStarted: async (
      tenantId: string,
      context: TripStartedContext,
    ): Promise<TripStartedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'in_transit_loading') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        loadingPoint: snapshot.originPointName ?? snapshot.originCity,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0081 (first ask and reminder) — null once the load moved on from In-transit for
     *  unloading or the receiver / an appointment is on it. */
    addReceiver: async (
      tenantId: string,
      context: AddReceiverContext,
    ): Promise<AddReceiverContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'in_transit_unloading') return null;
      if (snapshot.hasUnloadingDetails) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        destination: snapshot.destinationCity,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0101 — null unless the load is still cancelled. */
    loadCancelled: async (
      tenantId: string,
      context: LoadCancelledContext,
    ): Promise<LoadCancelledContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'cancelled') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0071 — null unless this memo is the accepted one (a later memo version, or a memo
     *  answered differently, is not announced). The truck and driver come from the memo. */
    truckAssigned: async (
      tenantId: string,
      context: TruckAssignedContext,
    ): Promise<TruckAssignedContext | null> => {
      const [snapshot, memo] = await Promise.all([
        loadAlertRepository.findSnapshot(tenantId, context.loadId),
        loadAlertRepository.findMemo(tenantId, context.memoId),
      ]);
      if (!snapshot || !memo || memo.status !== 'accepted') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        vehicleNo: memo.vehicleNumber || snapshot.vehicleNumber,
        driverName: memo.driverName || snapshot.driverName,
        driverPhone: memo.driverMobile || snapshot.driverPhone,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0070 (in app) — the expired memo's truck; null once a newer memo went out or the
     *  memo isn't expired (answered in time). */
    memoTimedOut: async (
      tenantId: string,
      context: MemoTimedOutContext,
    ): Promise<MemoTimedOutContext | null> => {
      const [snapshot, memo] = await Promise.all([
        loadAlertRepository.findSnapshot(tenantId, context.loadId),
        loadAlertRepository.findMemo(tenantId, context.memoId),
      ]);
      if (!snapshot || !memo || memo.status !== 'expired') return null;
      return { ...context, ...summaryOf(context.loadId, snapshot), vehicleNo: memo.vehicleNumber };
    },

    /** MEMO-01 Not available — the truck from the memo (it is off the load by now). */
    memoTruckUnavailable: async (
      tenantId: string,
      context: MemoTimedOutContext,
    ): Promise<MemoTimedOutContext | null> => {
      const [snapshot, memo] = await Promise.all([
        loadAlertRepository.findSnapshot(tenantId, context.loadId),
        loadAlertRepository.findMemo(tenantId, context.memoId),
      ]);
      if (!snapshot || !memo) return null;
      return { ...context, ...summaryOf(context.loadId, snapshot), vehicleNo: memo.vehicleNumber };
    },

    /** LS_N_0066 — the lane and reporting time; null once the load is gone or cancelled, and for
     *  own-fleet loads (outside the spec's routes). A bid arriving first doesn't stop it: the
     *  card confirms the post went through. */
    loadPosted: async (
      tenantId: string,
      context: LoadPostedContext,
    ): Promise<LoadPostedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status === 'cancelled' || snapshot.postingType === 'own_fleet') {
        return null;
      }
      const reportingAt = reportingAtOf(snapshot.pickupAt, snapshot.pickupDate);
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        origin: snapshot.originCity,
        destination: snapshot.destinationCity,
        reportingAt: reportingAt ? reportingAt.toISOString() : null,
      };
    },

    /** LS_N_0138 (in app) — the load's code and lane; null once it is gone, cancelled or has a
     *  truck. */
    noTruckYet: async (
      tenantId: string,
      context: NoTruckYetContext,
    ): Promise<NoTruckYetContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status === 'cancelled') return null;
      return { ...context, ...summaryOf(context.loadId, snapshot) };
    },

    /** LS_N_0137 (in app) — the load's code and lane; null once the load is gone or cancelled. */
    callRateAgreed: async (
      tenantId: string,
      context: CallRateAgreedContext,
    ): Promise<CallRateAgreedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status === 'cancelled') return null;
      return { ...context, ...summaryOf(context.loadId, snapshot) };
    },

    /** LS_N_0139 — the load's code and lane; null once the load is gone or cancelled. */
    reportingChanged: async (
      tenantId: string,
      context: ReportingChangedContext,
    ): Promise<ReportingChangedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status === 'cancelled') return null;
      return { ...context, ...summaryOf(context.loadId, snapshot) };
    },

    /** LS_N_0024 — the load's documents and cargo, and who confirmed loading. */
    /** LS_N_0077 "Truck loaded" — every route. Not held back by a quick release: a Loadsmart
     *  truck the shipper released is marked Loaded and moved on in the same step. */
    vehicleLoaded: async (
      tenantId: string,
      context: VehicleLoadedContext,
    ): Promise<VehicleLoadedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        loadingPoint: snapshot.originPointName ?? snapshot.originCity,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0021 — null once the vehicle has reached the plant (the load is past "Truck
     *  assigned" / "In transit to loading") or this step already went out. "Last seen" is
     *  tracking's last position, when it has one. */
    vehicleNotReported: async (
      tenantId: string,
      context: VehicleNotReportedContext,
    ): Promise<VehicleNotReportedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || !NOT_AT_PLANT_STATUSES.includes(snapshot.status as LoadStatus)) return null;
      if (
        await loadAlertRepository.hasSentNotification(tenantId, 'load.vehicle_not_reported', {
          load_id: context.loadId,
          ladder_step: String(context.step),
        })
      ) {
        return null;
      }
      const { position } = await tracking.getTrip(tenantId, context.loadId);
      const hasOrigin = snapshot.originLat != null && snapshot.originLng != null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        origin: snapshot.originCity,
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
        isOwnFleet: snapshot.postingType === 'own_fleet',
        createdBy: snapshot.createdBy,
        lateMinutes: (Date.now() - new Date(context.reportingAt).getTime()) / MS_PER_MINUTE,
        lastSeenPlace: position ? await describeLocation(position, position.placeName) : null,
        distanceAwayKm:
          position && hasOrigin
            ? distanceKmBetween(position, { lat: snapshot.originLat!, lng: snapshot.originLng! })
            : null,
      };
    },

    /** LS_N_0022 — early/late against the reporting time, and when the free loading time ends. */
    vehicleReachedPickup: async (
      tenantId: string,
      context: VehicleReachedPickupContext,
    ): Promise<VehicleReachedPickupContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      const reportingAt = reportingAtOf(snapshot.pickupAt, snapshot.pickupDate);
      const { loadingFreeHours } = await loadAlertRepository.findDetentionTerms(tenantId);
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        origin: snapshot.originCity,
        // LS_N_0075 on own transporter, indent and own-fleet loads; LS_N_0074 on a Loadsmart load.
        ownRoute: !snapshot.isLoadsmartLoad,
        loadsmart: snapshot.isLoadsmartLoad,
        loadingPoint: snapshot.originPointName ?? snapshot.originCity,
        createdBy: snapshot.createdBy,
        reportingAt: reportingAt?.toISOString() ?? null,
        freeTimeEndsAt: new Date(
          new Date(context.arrivedAt).getTime() + loadingFreeHours * MS_PER_HOUR,
        ).toISOString(),
      };
    },

    /** LS_N_0023 — null once the vehicle has left the loading point or this step already went
     *  out. Left means: out of the geofence (tracking moved the load to "In transit to unloading") when the
     *  geofence saw it arrive; loading confirmed when its arrival was tapped by hand (no exit to
     *  wait for). The amount is the hours beyond the free time × the rate. */
    detentionAtLoading: async (
      tenantId: string,
      context: DetentionAtLoadingContext,
    ): Promise<DetentionAtLoadingContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot?.atPlantAt) return null;
      const stillAtOrigin =
        snapshot.status === 'reached_loading' ||
        (snapshot.status === 'loaded' &&
          (await loadAlertRepository.arrivedByTracking(
            tenantId,
            context.loadId,
            'reached_loading',
          )));
      if (!stillAtOrigin) return null;
      if (
        await loadAlertRepository.hasSentNotification(tenantId, 'load.detention_at_loading', {
          load_id: context.loadId,
          ladder_step: String(context.step),
        })
      ) {
        return null;
      }
      const { loadingFreeHours, ratePerHour } =
        await loadAlertRepository.findDetentionTerms(tenantId);
      const hoursAtOrigin = (Date.now() - snapshot.atPlantAt.getTime()) / MS_PER_HOUR;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        origin: snapshot.originCity,
        hoursAtOrigin: Math.floor(hoursAtOrigin),
        freeHours: loadingFreeHours,
        amount: formatRupees(Math.max(0, hoursAtOrigin - loadingFreeHours) * ratePerHour),
        ratePerHour: formatRupees(ratePerHour),
      };
    },

    /** LS_N_0031 — early/late against the promised delivery date (the end of that day), and when
     *  the free unloading time ends (the customer's free hours at drop, else the company's). */
    vehicleReachedDrop: async (
      tenantId: string,
      context: VehicleReachedDropContext,
    ): Promise<VehicleReachedDropContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      const terms = await loadAlertRepository.findDetentionTerms(tenantId);
      const freeHours = snapshot.customerFreeHoursAtDrop ?? terms.unloadingFreeHours;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        promisedAt:
          (
            promisedAtOf(snapshot.promisedDeliveryDate) ?? snapshot.postingDeliverByAt
          )?.toISOString() ?? null,
        freeTimeEndsAt: new Date(
          new Date(context.arrivedAt).getTime() + freeHours * MS_PER_HOUR,
        ).toISOString(),
      };
    },

    /** Tracking's drop-geofence entry — null once the load is past the drop (or gone). */
    vehicleNearingDrop: async (
      tenantId: string,
      context: VehicleNearingDropContext,
    ): Promise<VehicleNearingDropContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || ARRIVED_AT_DELIVERY_STATUSES.includes(snapshot.status as LoadStatus)) {
        return null;
      }
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        destination: snapshot.destinationCity,
        createdBy: snapshot.createdBy,
      };
    },

    /** Tracking's detention flag — null once the load has left the trip (delivered / closed). */
    detentionDetected: async (
      tenantId: string,
      context: DetentionDetectedContext,
    ): Promise<DetentionDetectedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || UNLOADED_LOAD_STATUSES.includes(snapshot.status as LoadStatus)) return null;
      if (snapshot.status === 'closed') return null;
      const sinceMs = new Date(context.enteredAt ?? context.detectedAt).getTime();
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        place: context.point === 'loading' ? snapshot.originCity : snapshot.destinationCity,
        hoursInside: (Date.now() - sinceMs) / MS_PER_HOUR,
      };
    },

    /** LS_N_0032 — null once the vehicle has left the delivery point or this step already went
     *  out. Left means: out of the geofence (tracking's exit) when the geofence saw it arrive —
     *  for as long as tracking follows a delivered load; the E-POD when its arrival was tapped by
     *  hand (no exit to wait for). Same rule as findUnloadingDetentionCandidates. */
    detentionAtUnloading: async (
      tenantId: string,
      context: DetentionAtUnloadingContext,
    ): Promise<DetentionAtUnloadingContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot?.reachedDeliveryPointAt || snapshot.departedDropAt) return null;
      const stillAtDestination =
        snapshot.status === 'reached_unloading' ||
        ((UNLOADED_LOAD_STATUSES.includes(snapshot.status as LoadStatus) ||
          snapshot.status === 'closed') &&
          !!snapshot.deliveredAt &&
          Date.now() - snapshot.deliveredAt.getTime() < TRIP_COMPLETED_FALLBACK_MS &&
          (await loadAlertRepository.arrivedByTracking(
            tenantId,
            context.loadId,
            'reached_unloading',
          )));
      if (!stillAtDestination) return null;
      if (
        await loadAlertRepository.hasSentNotification(tenantId, 'load.detention_at_unloading', {
          load_id: context.loadId,
          ladder_step: String(context.step),
        })
      ) {
        return null;
      }
      const terms = await loadAlertRepository.findDetentionTerms(tenantId);
      const freeHours = snapshot.customerFreeHoursAtDrop ?? terms.unloadingFreeHours;
      const hoursAtDestination =
        (Date.now() - snapshot.reachedDeliveryPointAt.getTime()) / MS_PER_HOUR;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        destination: snapshot.destinationCity,
        hoursAtDestination: Math.floor(hoursAtDestination),
        freeHours,
        amount: formatRupees(Math.max(0, hoursAtDestination - freeHours) * terms.ratePerHour),
      };
    },

    /** LS_N_0033 — once unloading is confirmed (E-POD in) and the vehicle has left the delivery
     *  point. When the geofence saw it arrive, that's tracking's exit (departedDropAt) — the
     *  post-E-POD retry (`fallback`) completes it anyway if the exit never came; a manual arrival
     *  has no exit to wait for. Once per trip (the catalog dedupes on the load). */
    tripCompleted: async (
      tenantId: string,
      context: TripCompletedContext,
    ): Promise<TripCompletedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (
        !snapshot ||
        !(
          UNLOADED_LOAD_STATUSES.includes(snapshot.status as LoadStatus) ||
          snapshot.status === 'closed'
        )
      ) {
        return null;
      }
      if (
        !snapshot.departedDropAt &&
        !context.fallback &&
        (await loadAlertRepository.arrivedByTracking(tenantId, context.loadId, 'reached_unloading'))
      ) {
        return null; // tracking's exit from the delivery point completes it
      }
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
        quantityTonnes: snapshot.podQuantityReceived,
        departedAt: snapshot.departedDropAt?.toISOString() ?? null,
      };
    },

    /** LS_N_0026 — null once the truck has already reached the delivery point (a late or
     *  replayed tracking event), or once the card already went out for this load (it's queued
     *  both on the move to In transit and on tracking's geofence exit, which can each come
     *  first). ETA and km left come from tracking when it has them. */
    vehicleInTransit: async (
      tenantId: string,
      context: VehicleInTransitContext,
    ): Promise<VehicleInTransitContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || ARRIVED_AT_DELIVERY_STATUSES.includes(snapshot.status as LoadStatus))
        return null;
      if (
        await loadAlertRepository.hasSentNotification(tenantId, 'load.vehicle_in_transit', {
          load_id: context.loadId,
        })
      ) {
        return null;
      }
      const eta = await tracking.getTripEta(tenantId, context.loadId);
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        origin: snapshot.originCity,
        destination: snapshot.destinationCity,
        etaAt: eta?.etaAt.toISOString() ?? null,
        remainingKm: eta?.remainingKm ?? null,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0027 — sends only if, at this step (2 h / 6 h into the halt), the load is still in
     *  transit, this step hasn't gone out, the truck is still standing where it stopped (a fresh
     *  position within VEHICLE_HALT_SAME_SPOT_M of the halt anchor), the spot isn't an expected
     *  stop (origin / destination / rest stop / toll plaza geofence — halt-exclusions.ts) and
     *  tracking's live ETA is behind the promised time. No ETA, or a stale one, can't show the
     *  risk, so nothing is sent. */
    vehicleHalted: async (
      tenantId: string,
      context: VehicleHaltedContext,
    ): Promise<VehicleHaltedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'in_transit_unloading') {
        return null; // load not in transit
      }
      // LS_N_0083 — own routes only; a Loadsmart load's halts go to Tracking.
      if (snapshot.isLoadsmartLoad) return null;
      if (
        await loadAlertRepository.hasSentNotification(tenantId, 'load.vehicle_halted', {
          load_id: context.loadId,
          halt_alert_id: context.haltAlertId,
          halt_step: context.step,
        })
      ) {
        return null; // already sent
      }

      const anchor = { lat: context.anchorLat, lng: context.anchorLng };
      const { position } = await tracking.getTrip(tenantId, context.loadId);
      if (
        !position ||
        position.stale ||
        distanceMetresBetween(anchor, position) >
          (context.sim ? VEHICLE_HALT_SAME_SPOT_SIM_M : VEHICLE_HALT_SAME_SPOT_M)
      ) {
        return null; // halt over or no fresh position
      }

      const exclusion = await findHaltExclusion({
        tenantId,
        anchor,
        origin: {
          loadingPointId: snapshot.originLoadingPointId,
          customerDeliveryPointId: null,
          pin:
            snapshot.originLat != null && snapshot.originLng != null
              ? {
                  lat: snapshot.originLat,
                  lng: snapshot.originLng,
                  radiusM: snapshot.originGeofenceRadiusM,
                }
              : null,
        },
        destination: {
          loadingPointId: snapshot.destinationLoadingPointId,
          customerDeliveryPointId: snapshot.destinationDeliveryPointId,
          pin:
            snapshot.destinationLat != null && snapshot.destinationLng != null
              ? {
                  lat: snapshot.destinationLat,
                  lng: snapshot.destinationLng,
                  radiusM: snapshot.destinationGeofenceRadiusM,
                }
              : null,
        },
        trackingStopPlaceKind: context.stopPlaceKind ?? null,
        geofences: haltGeofences,
      });
      if (exclusion) return null; // an expected stop (origin, destination, rest stop, toll)

      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        location: await describeLocation(position, position.placeName),
        haltDurationMin: (Date.now() - new Date(context.haltStartedAt).getTime()) / MS_PER_MINUTE,
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0028 — tracking already judged the deviation (far, long, heading away); null once
     *  the load is no longer in transit. Fills in where the truck is and the live ETA. */
    routeDeviation: async (
      tenantId: string,
      context: RouteDeviationContext,
    ): Promise<RouteDeviationContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'in_transit_unloading') return null;
      const { eta, position } = await tracking.getTrip(tenantId, context.loadId);
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        location: await describeLocation(
          { lat: context.lat, lng: context.lng },
          position?.placeName,
        ),
        revisedEtaAt: eta && !eta.stale ? eta.etaAt.toISOString() : null,
        deviationDurationMin:
          (Date.now() - new Date(context.deviationStartedAt).getTime()) / MS_PER_MINUTE,
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
      };
    },

    /** LS_N_0029 — null once the trip isn't running any more (delivered/closed, or back before
     *  At plant) or a newer position has come in since tracking sent the notice. */
    trackingSignalLost: async (
      tenantId: string,
      context: TrackingSignalLostContext,
    ): Promise<TrackingSignalLostContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || !SIGNAL_WATCHED_STATUSES.includes(snapshot.status)) return null;
      const lastSeenMs = new Date(context.lastSeenAt).getTime();
      const { position } = await tracking.getTrip(tenantId, context.loadId);
      if (position && position.recordedAt.getTime() > lastSeenMs + MS_PER_MINUTE) return null;
      const lastPoint =
        context.lastLat != null && context.lastLng != null
          ? { lat: context.lastLat, lng: context.lastLng }
          : null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        // No position on this trip at all → null; the catalog words that case (LS_N_0029).
        lastLocation: lastPoint ? await describeLocation(lastPoint, position?.placeName) : null,
        hoursSince: Math.floor((Date.now() - lastSeenMs) / MS_PER_HOUR),
        destination: snapshot.destinationCity,
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
      };
    },

    /** NIGHT-SIM — null once the load is delivered/closed. */
    simNightDriving: async (
      tenantId: string,
      context: SimNightDrivingContext,
    ): Promise<SimNightDrivingContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || !SIM_WATCHED_STATUSES.includes(snapshot.status)) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        destination: snapshot.destinationCity,
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
      };
    },

    /** DELAY-SIM — null once the load is no longer in transit. */
    simDelay: async (
      tenantId: string,
      context: SimDelayContext,
    ): Promise<SimDelayContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'in_transit_unloading') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        destination: snapshot.destinationCity,
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
      };
    },

    /** DEV-SIM — null once the load is no longer in transit. Fills in where the truck is. */
    simRouteDeviation: async (
      tenantId: string,
      context: SimRouteDeviationContext,
    ): Promise<SimRouteDeviationContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'in_transit_unloading') return null;
      const { position } = await tracking.getTrip(tenantId, context.loadId);
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        location: await describeLocation(
          { lat: context.lat, lng: context.lng },
          position?.placeName,
        ),
        destination: snapshot.destinationCity,
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
      };
    },

    /** INACT-SIM — null once the load is delivered/closed, or a newer position has come in since
     *  tracking raised the alert. */
    simTrackingInactive: async (
      tenantId: string,
      context: SimTrackingInactiveContext,
    ): Promise<SimTrackingInactiveContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || !SIM_WATCHED_STATUSES.includes(snapshot.status)) return null;
      const lastSeenMs = new Date(context.lastSeenAt).getTime();
      const { position } = await tracking.getTrip(tenantId, context.loadId);
      if (position && position.recordedAt.getTime() > lastSeenMs + MS_PER_MINUTE) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        destination: snapshot.destinationCity,
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
      };
    },

    /** LS_N_0082 — null once the load is no longer in transit. A fresher ETA from tracking, when
     *  it has one, replaces the one in the notice; the load's creator is added as a recipient. */
    deliveryLate: async (
      tenantId: string,
      context: DeliveryLateContext,
    ): Promise<DeliveryLateContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'in_transit_unloading') return null;
      const eta = await tracking.getTripEta(tenantId, context.loadId);
      const fresh = eta && !eta.stale && eta.projectedDelayMin != null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        etaAt: fresh ? eta.etaAt.toISOString() : context.etaAt,
        delayMin: fresh ? Math.max(context.delayMin, eta.projectedDelayMin!) : context.delayMin,
        destination: snapshot.destinationCity,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0073 "Has the truck started?" — own transporter, indent and own-fleet loads whose
     *  truck has no tracking. Null once the trip is started (the load left Truck assigned), when
     *  the truck is tracked, or on a Loadsmart load (that alert is Tracking's, not the shipper's). */
    pickupReminder: async (
      tenantId: string,
      context: LoadArrivalReminderContext,
    ): Promise<LoadArrivalReminderContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (
        !snapshot ||
        snapshot.status !== 'truck_assigned' ||
        snapshot.isLoadsmartLoad ||
        snapshot.trackingSource
      ) {
        return null;
      }
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        driverPhone: snapshot.driverPhone,
        createdBy: snapshot.createdBy,
      };
    },

    /** Null once the shipper has submitted the payment (or the load moved on). */
    invoiceDueReminder: async (
      tenantId: string,
      context: InvoiceDueContext,
    ): Promise<InvoiceDueContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.status !== 'invoice_generated') return null;
      return { ...context, ...summaryOf(context.loadId, snapshot) };
    },

    /** Null once the truck is marked at the unloading point (or the load moved on). */
    dropReminder: async (
      tenantId: string,
      context: LoadArrivalReminderContext,
    ): Promise<LoadArrivalReminderContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || !['loaded', 'in_transit_unloading'].includes(snapshot.status)) {
        return null;
      }
      return { ...context, ...summaryOf(context.loadId, snapshot) };
    },

    /** Null once the E-POD is no longer waiting for review. */
    podUploaded: async (
      tenantId: string,
      context: PodUploadedContext,
    ): Promise<PodUploadedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.podStatus !== 'pending') return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        receiverName: snapshot.podReceiverName,
        quantityReceived: snapshot.podQuantityReceived,
        tonnesShort: snapshot.numberOfTonnesShort,
        shortageOrDamage: snapshot.shortageOrDamage,
        createdBy: snapshot.createdBy,
        driverName: snapshot.driverName,
        lrNumber: snapshot.elrNumber,
        origin: snapshot.originCity,
        destination: snapshot.destinationCity,
        balanceAmount: balanceAmountOf(snapshot),
      };
    },

    /** LS_N_0039 — null once the POD is in (or the wait this step belongs to is over: a new
     *  arrival or a newer rejection). */
    podPending: async (
      tenantId: string,
      context: PodPendingContext,
    ): Promise<PodPendingContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      const rejected =
        DELIVERED_LOAD_STATUSES.includes(snapshot.status as LoadStatus) &&
        snapshot.podStatus === 'rejected';
      const since =
        snapshot.status === 'reached_unloading'
          ? snapshot.reachedDeliveryPointAt
          : rejected
            ? snapshot.podReviewedAt
            : null;
      if (since?.toISOString() !== context.since) return null;
      // The sweep re-queues a due step on every run inside TRIP_TIMING_GRACE_MINUTES, and BullMQ's
      // dedupe id is released once a job completes — so drop a step that already went out.
      if (
        await loadAlertRepository.hasSentNotification(tenantId, 'load.pod_pending', {
          load_id: context.loadId,
          pending_since: context.since,
          ladder_step: String(context.step),
        })
      ) {
        return null;
      }
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        rejected,
        hoursSince: Math.floor((Date.now() - since.getTime()) / MS_PER_HOUR),
        createdBy: snapshot.createdBy,
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
        amount: freightAmountOf(snapshot),
      };
    },

    /** LS_N_0040 — null unless the E-POD is still rejected by this review (not re-uploaded). */
    podRejected: async (
      tenantId: string,
      context: PodReviewedContext,
    ): Promise<PodReviewedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.podStatus !== 'rejected') return null;
      if (snapshot.podReviewedAt?.toISOString() !== context.reviewedAt) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
        verifierName: snapshot.podReviewedBy
          ? await loadAlertRepository.findPersonName({ userId: snapshot.podReviewedBy })
          : null,
        reason: snapshot.podRejectionReason,
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
      };
    },

    /** LS_N_0041 — null unless this review accepted the E-POD. */
    podVerified: async (
      tenantId: string,
      context: PodReviewedContext,
    ): Promise<PodReviewedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || snapshot.podStatus !== 'accepted') return null;
      if (snapshot.podReviewedAt?.toISOString() !== context.reviewedAt) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        createdBy: snapshot.createdBy,
        verifierName: snapshot.podReviewedBy
          ? await loadAlertRepository.findPersonName({ userId: snapshot.podReviewedBy })
          : null,
        lrNumber: snapshot.elrNumber,
        amount: freightAmountOf(snapshot),
        balanceDue: snapshot.postingType !== 'own_fleet' && !snapshot.balancePaidAt,
      };
    },

    /** LS_N_0034 — null unless the E-POD recorded a shortage or damage. The claim window runs
     *  from the first E-POD (deliveredAt) for the company's claim_window_days; the reminder is
     *  dropped once the window has closed. Value at risk = MT short × cargo value per MT. */
    shortageRecorded: async (
      tenantId: string,
      context: ShortageRecordedContext,
    ): Promise<ShortageRecordedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot?.deliveredAt) return null;
      const recorded = shortageOrDamageOf(snapshot);
      if (!recorded.shortage && !recorded.damaged) return null;
      const claimWindowDays = await loadAlertRepository.findClaimWindowDays(tenantId);
      const claimDeadline = new Date(snapshot.deliveredAt.getTime() + claimWindowDays * MS_PER_DAY);
      if (context.reminder && claimDeadline.getTime() <= Date.now()) return null;
      const claimValue =
        recorded.shortTonnes && snapshot.cargoValuePerTonne
          ? formatRupees(Number(recorded.shortTonnes) * Number(snapshot.cargoValuePerTonne))
          : null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        ...recorded,
        createdBy: snapshot.createdBy,
        lrNumber: snapshot.elrNumber,
        claimValue,
        claimWindowDays,
        claimDeadline: claimDeadline.toISOString(),
      };
    },

    /** Null for own-fleet loads, no advance share, or an advance already paid. */
    advanceDue: async (
      tenantId: string,
      context: AdvanceDueContext,
    ): Promise<AdvanceDueContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      const advancePercentage = Number(snapshot?.advancePercentage ?? 0);
      // LS_N_0094 — own transporter and indent loads only (not own fleet, not Loadsmart, which
      // pays its partner itself); null once the advance is recorded, also for the next-day
      // reminder.
      if (
        !snapshot ||
        snapshot.postingType === 'own_fleet' ||
        snapshot.isLoadsmartLoad ||
        snapshot.advancePaidAt ||
        advancePercentage <= 0
      ) {
        return null;
      }
      const bankCode = snapshot.transporterBankIfsc?.slice(0, 4).toUpperCase() ?? null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        advancePercentage: snapshot.advancePercentage,
        amount: advanceAmountOf(snapshot, advancePercentage),
        bankName: bankCode ? (BANK_NAME_BY_IFSC_PREFIX[bankCode] ?? bankCode) : null,
        accountLast4: snapshot.transporterBankAccountNumber?.slice(-4) ?? null,
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0050 — null unless the licence check (licence-check.ts) finds a confirmed mismatch. */
    licenceMismatch: async (
      tenantId: string,
      context: LicenceMismatchContext,
    ): Promise<LicenceMismatchContext | null> => {
      const check = await loadAlertRepository.findLicenceCheck(tenantId, context.loadId);
      if (!check?.driverId) return null;
      const mismatch = licenceMismatchOf(check);
      if (!mismatch) return null;
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        vehicleNo: check.vehicleNo ?? snapshot.vehicleNumber,
        driverName: check.driverName,
        licenceClass: check.licenceClass,
        grossVehicleWeightKg: check.grossVehicleWeightKg,
        hazardousProducts: check.hazardousProducts,
        ...mismatch,
      };
    },

    /** LS_N_0016 — the load's vehicle, driver, origin and pickup at send time. */
    vehicleAssigned: async (
      tenantId: string,
      context: VehicleAssignedContext,
    ): Promise<VehicleAssignedContext | null> => {
      const snapshot = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
      if (!snapshot || !snapshot.vehicleNumber) return null;
      return {
        ...context,
        ...summaryOf(context.loadId, snapshot),
        isOwnFleet: snapshot.postingType === 'own_fleet',
        driverName: snapshot.driverName,
        driverPhone: snapshot.driverPhone,
        origin: snapshot.originCity,
        reportingTime: reportingTimeOf(snapshot.pickupAt, snapshot.pickupDate),
        createdBy: snapshot.createdBy,
      };
    },

    /** LS_N_0017 — null once the expired document is renewed. The first send is skipped if the
     *  same blocked assignment already alerted within the hour (a user retrying); the 60-minute
     *  escalation is skipped once the load / requisition has been given another vehicle. */
    assignmentComplianceFailed: async (
      tenantId: string,
      context: AssignmentComplianceFailedContext & { isReminder?: boolean },
    ): Promise<AssignmentComplianceFailedContext | null> => {
      const { failure } = await checkCompliance(
        tenantId,
        context.subject === 'vehicle'
          ? { vehicleId: context.vehicleId }
          : { driverId: context.driverId },
      );
      if (!failure) return null;

      const blockedAt = new Date(context.blockedAt);
      if (context.isReminder) {
        if (context.loadId) {
          const load = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
          if (!load || load.status !== 'created') return null;
        } else if (
          context.requisitionId &&
          (await loadAlertRepository.hasLoadOnRequisitionSince(
            tenantId,
            context.requisitionId,
            blockedAt,
          ))
        ) {
          return null;
        }
      } else if (
        await loadAlertRepository.hasSentNotification(
          tenantId,
          'load.assignment_compliance_failed',
          { block_key: assignmentBlockKeyOf(context), ladder_step: 'initial' },
          new Date(Date.now() - ASSIGNMENT_BLOCK_ALERT_WINDOW_MS),
        )
      ) {
        return null;
      }

      if (context.loadId) {
        const load = await loadAlertRepository.findSnapshot(tenantId, context.loadId);
        return {
          ...context,
          referenceCode: load?.code ?? null,
          route: load?.route ?? null,
          origin: load?.originCity ?? null,
          reportingTime: load ? reportingTimeOf(load.pickupAt, load.pickupDate) : null,
        };
      }
      if (context.requisitionId) {
        const requisition = await loadAlertRepository.findRequisitionSummary(
          tenantId,
          context.requisitionId,
        );
        return {
          ...context,
          referenceCode: requisition?.code ?? null,
          route: requisition?.route ?? null,
          reportingTime: requisition ? reportingTimeOf(null, requisition.pickupDate) : null,
        };
      }
      return {
        ...context,
        route:
          context.origin && context.destination
            ? `${context.origin} to ${context.destination}`
            : null,
        reportingTime: reportingTimeOf(context.pickupAt ? new Date(context.pickupAt) : null, null),
      };
    },
  };
}
