import type { StorageService } from '../storage/storage.service';
import { DataSource, In, IsNull, Not } from 'typeorm';
import { ConflictError, NotFoundError, ServiceUnavailableError } from '../../shared/errors';
import { PermissionHolder } from '../../shared/middleware/require-permission.middleware';
import { TrackingClient } from '../../adapters/tracking.client';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadStageHistoryEntity } from '../loads/entities/load-stage-history.entity';
import { LoadCancellationEntity } from '../loads/entities/load-cancellation.entity';
import type { StageActorType } from '../loads/core/stage-rules';
import type { LoadCancelService } from '../loads/sourcing/load-cancel.service';
import { LoadPaymentRepository } from '../loads/payments/load-payment.repository';
import { LoadStatus } from '../loads/utils/loads.types';
import { istDateOf } from '../loads/verification/verification-rules';
import { SettingsReader } from '../settings/settings.types';
import { AllLoadsFilter, AllLoadsRow, ConsoleRepository, LoadAlertRow } from './console.repository';
import { SHIPPER_PRECEDENCE_TYPES } from '../loads/documents/load-document.types';
import {
  ConsoleTeam,
  LiveStatus,
  changePercent,
  liveStatus,
  moneyVisibility,
  previousPeriod,
  seesEveryTrackingLoad,
  onTrackingDesk,
  teamHolding,
  deliveryTiming,
  trackingNextAction,
  trackingPaymentStatus,
  trackingTag,
  TRACKING_DESK_STAGES,
  TrackingDeskStage,
  TrackingDeskView,
} from './console-rules';
import { AGEING_BUCKETS, AgeingBucket, ageingBucket } from './billing-rules';
import { tripAmount } from './loadsmart-rules';
import { carrierPaidWith, shipperPaidWith } from '../loads/money/charge-paid-with';
import { LoadsmartRepository } from './loadsmart.repository';
import { manualEtaView } from './ls-tracking-location.service';
import { env } from '../../config/env';
import { chargeHeadLabel } from './ls-tracking.service';
import { chargeApprovals } from './ls-charge-rules';
import { LoadChargeEntity } from '../loads/money/load-charge.entity';
import { dropPlace, loadingContacts, pickupPlace, unloadingContacts } from './ls-load-panel';
import { truckTypeDisplayLabel } from '../masters/transporter/transporter-truck.constants';
import type { ChargeStatus } from '../loads/money/charge.types';
import type { LsPartnerEntity } from './entities/ls-partner.entity';
import type { ApprovalType } from './loadsmart.types';
import { balanceStatusOf } from './payables-rules';

const round2 = (value: number) => Math.round(value * 100) / 100;
const marginPercent = (shipper: number, carrier: number) =>
  shipper ? Math.round(((shipper - carrier) / shipper) * 1000) / 10 : null;

const LIVE_STAGES: LoadStatus[] = [
  'truck_assigned',
  'in_transit_loading',
  'reached_loading',
  'loaded',
  'in_transit_unloading',
  'reached_unloading',
];
const isDelivered = (status: LoadStatus) =>
  status === 'delivered_ok' || status === 'delivered_with_issues';

/** A cancelled load's canceller as the console names it: the shipper, else Loadsmart. */
function cancelledByOf(actor: StageActorType | null): 'shipper' | 'loadsmart' {
  return actor === 'shipper' ? 'shipper' : 'loadsmart';
}

/** The newest of the positions known (each with its own time), or null. */
export function latestPosition<T extends { recordedAt: Date }>(
  candidates: ReadonlyArray<T | null>,
): T | null {
  return candidates.reduce<T | null>(
    (best, next) =>
      next && (!best || next.recordedAt.getTime() > best.recordedAt.getTime()) ? next : best,
    null,
  );
}

/** How many trips the live map asks tracking about at once. */
const TRACKING_CONCURRENCY = 8;
/** The truck is expected after the e-way bill runs out. */
export function etaPastExpiry(expiresAt: Date | null, etaAt: Date | null): boolean {
  return Boolean(expiresAt && etaAt && etaAt.getTime() > expiresAt.getTime());
}

/** GET /tracking/inbox. */
export interface TrackingInboxQuery extends Omit<AllLoadsFilter, 'status'> {
  /** Super Admin's member filter on `mine` and its stage counts; ignored for a member. */
  ownerId?: string;
  view?: TrackingDeskView;
  stage?: TrackingDeskStage;
  /** Older name for view=mine. */
  mine?: boolean;
  /** Older name for view=new. */
  unclaimed?: boolean;
  status?: LoadStatus[];
  page?: number;
  limit?: number;
}

export interface AllLoadsQuery extends AllLoadsFilter {
  team?: ConsoleTeam;
  page?: number;
  limit?: number;
}

/**
 * The console's cross-team read views:
 * - All loads (L01): every Loadsmart load, whichever team holds it, and one load's panel;
 * - Super Admin approvals (S01): carrier advances and balances waiting for a decision, worked out
 *   line by line, with the charges Tracking raised lately;
 * - Analytics (S02): a period against the previous one;
 * - Live map (T07): every live load with its last position from the tracking service.
 * Money is shown as each team may see it (console-rules.ts moneyVisibility).
 */
/** Platform admin's list of charges Tracking raised (default: those waiting for them). */
export interface ChargeApprovalsQuery {
  status?: ChargeStatus[];
  loadId?: string;
  page?: number;
  limit?: number;
}

export class LsConsoleService {
  private readonly history;
  private readonly cancellations;

  constructor(
    dataSource: DataSource,
    private readonly repository: LoadsmartRepository,
    private readonly consoleRepository: ConsoleRepository,
    private readonly loadActivityService: LoadActivityService,
    private readonly loadPaymentRepository: LoadPaymentRepository,
    private readonly trackingClient: TrackingClient,
    private readonly settings: SettingsReader,
    private readonly loadCancel: Pick<
      LoadCancelService,
      'listPending' | 'decide' | 'cancelByLoadsmart' | 'options'
    >,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.history = dataSource.getRepository(LoadStageHistoryEntity);
    this.cancellations = dataSource.getRepository(LoadCancellationEntity);
  }

  /** Links to charge proofs and query attachments on the load panel — optional, set at wiring. */
  private storage?: Pick<StorageService, 'getPresignedDownloadUrlForKey'>;
  setStorage(storage: Pick<StorageService, 'getPresignedDownloadUrlForKey'>): void {
    this.storage = storage;
  }

  private async fileUrl(key: string | null): Promise<string | null> {
    if (!key || !this.storage) return null;
    return this.storage.getPresignedDownloadUrlForKey(key).catch(() => null);
  }

  /** "loads/charge-proof/…/stacking-slip.jpg" → "stacking-slip.jpg". */
  private static fileName(key: string | null): string | null {
    return key ? (key.split('/').pop() ?? key) : null;
  }

  // --- All loads (L01) -----------------------------------------------------------------------

  async allLoads(actor: PermissionHolder, query: AllLoadsQuery) {
    const rows = await this.consoleRepository.allLoads(query);
    const see = moneyVisibility(actor);
    const withTeam = rows
      .map((row) => ({ row, team: this.teamOf(row) }))
      .filter((item) => !query.team || item.team === query.team);
    const counts: Partial<Record<ConsoleTeam, number>> = {};
    for (const item of withTeam) counts[item.team] = (counts[item.team] ?? 0) + 1;
    const limit = Math.min(query.limit ?? 50, 200);
    const page = Math.max(query.page ?? 1, 1);
    return {
      total: withTeam.length,
      counts,
      page,
      limit,
      items: withTeam
        .slice((page - 1) * limit, page * limit)
        .map(({ row, team }) => this.loadItem(row, team, see)),
    };
  }

  /** New loads (nobody has claimed them), My loads
   *  with its eight stage filters, and Alerts (my loads with an open tracking alert). A Tracking
   *  member sees New loads and their own; Super Admin sees every Tracking load: their "mine" is
   *  every claimed load, and their Alerts every load with an open alert, claimed or not.
   *  `undelivered` counts the "mine" loads not yet delivered (the console's sidebar badge).
   *  `mine` / `unclaimed` are the older names for view=mine / view=new.
   *  Tracking sees carrier money only (moneyVisibility). */
  async trackingInbox(actor: PermissionHolder & { id: string }, query: TrackingInboxQuery) {
    const { mine, unclaimed, stage, ownerId, ...filter } = query;
    const view: TrackingDeskView | undefined =
      query.view ?? (mine ? 'mine' : unclaimed ? 'new' : undefined);
    const now = this.now();
    const everyLoad = seesEveryTrackingLoad(actor);
    const rows = (await this.consoleRepository.allLoads(filter)).filter(
      (row) =>
        onTrackingDesk({
          sourcingStatus: row.sourcingStatus,
          loadStatus: row.status,
          loadRoute: row.route,
        }) &&
        (everyLoad || !row.trackingOwnerId || row.trackingOwnerId === actor.id),
    );
    const signals = await this.consoleRepository.trackingSignals(rows, now);
    const isMine = (row: AllLoadsRow) =>
      everyLoad
        ? !!row.trackingOwnerId && (!ownerId || row.trackingOwnerId === ownerId)
        : row.trackingOwnerId === actor.id;
    const hasAlert = (row: AllLoadsRow) => (signals.get(row.loadId)?.openAlerts ?? 0) > 0;
    const inAlerts = (row: AllLoadsRow) => hasAlert(row) && (everyLoad || isMine(row));

    const myLoads = rows.filter(isMine);
    const stages = Object.fromEntries(
      TRACKING_DESK_STAGES.map((value) => [
        value,
        myLoads.filter((row) => row.status === value).length,
      ]),
    ) as Record<TrackingDeskStage, number>;
    const counts = {
      new: rows.filter((row) => !row.trackingOwnerId).length,
      mine: myLoads.length,
      undelivered: myLoads.filter((row) => !isDelivered(row.status)).length,
      alerts: everyLoad
        ? await this.consoleRepository.countAlertsOnLoadsmartLoads(['open', 'acknowledged'])
        : rows
            .filter(inAlerts)
            .reduce((sum, row) => sum + (signals.get(row.loadId)?.openAlerts ?? 0), 0),
      stages,
      // Older names, kept for the console until it moves to new / mine.
      all: rows.length,
      unclaimed: rows.filter((row) => !row.trackingOwnerId).length,
    };

    const shown = rows.filter((row) => {
      if (view === 'new' && row.trackingOwnerId) return false;
      if (view === 'mine' && !isMine(row)) return false;
      if (view === 'alerts' && !inAlerts(row)) return false;
      return !stage || row.status === stage;
    });
    const see = moneyVisibility(actor);
    const limit = Math.min(query.limit ?? 50, 200);
    const page = Math.max(query.page ?? 1, 1);
    return {
      total: shown.length,
      counts,
      page,
      limit,
      items: shown.slice((page - 1) * limit, page * limit).map((row) => {
        const signal = signals.get(row.loadId);
        return {
          ...this.loadItem(row, 'tracking', see),
          lrNumber: row.lrNumber,
          // The LR number replaces the load ID as the main reference once it exists.
          reference: row.lrNumber ?? row.code,
          paymentStatus: trackingPaymentStatus(row.advanceStatus),
          location: {
            destination: row.dropLabel ?? row.toCity,
            deliverByAt: row.deliverByAt,
            appointment: row.appointmentDate
              ? { date: row.appointmentDate, slot: row.appointmentSlot }
              : null,
            timing: deliveryTiming(
              {
                loadStatus: row.status,
                deliverByAt: row.deliverByAt ? new Date(row.deliverByAt) : null,
                delayAlertOpen: signal?.delayAlertOpen ?? false,
              },
              now,
            ),
          },
          trackingTag: trackingTag(
            {
              source: row.trackingSource,
              simConsentValid: signal?.simConsentValid ?? false,
              lastPointAt: signal?.lastPointAt ?? null,
            },
            now,
          ),
          openAlerts: signal?.openAlerts ?? 0,
          nextAction: trackingNextAction({
            claimed: !!row.trackingOwnerId,
            loadStatus: row.status,
            advance: row.advanceStatus,
          }),
        };
      }),
    };
  }

  private loadItem(row: AllLoadsRow, team: ConsoleTeam, see: ReturnType<typeof moneyVisibility>) {
    return {
      loadId: row.loadId,
      code: row.code,
      shipper: { tenantId: row.tenantId, name: row.shipperName },
      route: { fromCity: row.fromCity, toCity: row.toCity },
      loadingAt: row.pickupAt,
      truck: {
        vehicleNumber: row.vehicleNumber,
        driverName: row.driverName,
        carrier: row.partnerName,
      },
      movement: { status: row.status, since: row.lastStageAt },
      money: this.money(see, row.shipperTrip, row.carrierTrip),
      carrierAdvance: see.carrier ? (row.advanceStatus ?? 'not_raised') : undefined,
      // A load Loadsmart doesn't run is never billed by Loadsmart — not "not issued".
      invoice: see.shipper
        ? (row.invoiceStatus ?? (team === 'off_loadsmart' ? 'not_applicable' : 'not_issued'))
        : undefined,
      owners: { placement: row.placementOwnerId, tracking: row.trackingOwnerId },
      team,
      // "Cancelled by shipper" / "Cancelled by Loadsmart" on a cancelled load.
      cancelledBy: row.status === 'cancelled' ? cancelledByOf(row.cancelledByActor) : null,
    };
  }

  /** Open alerts for the Alerts view. A Tracking member sees those on their own Loadsmart loads
   *  (or on one load they can see); Super Admin sees alerts on every Loadsmart load, claimed or not.
   *  `onDesk` says whether the load is still on the Tracking desk (it opens there and can be
   *  closed); a Loadsmart load past the desk (payment, closed) is view-only. */
  async trackingAlerts(
    actor: PermissionHolder & { id: string },
    query: { loadId?: string; status?: string[]; limit?: number } = {},
  ) {
    const everyLoad = seesEveryTrackingLoad(actor);
    const statuses = query.status?.length ? query.status : ['open', 'acknowledged'];
    const limit = Math.min(query.limit ?? 100, 500);
    const loadsmartLoads = await this.consoleRepository.allLoads({});
    const routeOf = new Map(
      loadsmartLoads.map((row) => [row.loadId, { fromCity: row.fromCity, toCity: row.toCity }]),
    );
    const rows = loadsmartLoads.filter(
      (row) =>
        onTrackingDesk({
          sourcingStatus: row.sourcingStatus,
          loadStatus: row.status,
          loadRoute: row.route,
        }) &&
        (query.loadId
          ? row.loadId === query.loadId &&
            (everyLoad || !row.trackingOwnerId || row.trackingOwnerId === actor.id)
          : everyLoad || row.trackingOwnerId === actor.id),
    );
    if (query.loadId && !rows.length) {
      throw new NotFoundError(`Loadsmart load ${query.loadId} not found on your desk`);
    }
    const deskLoad = new Map(rows.map((row) => [row.loadId, row]));

    const found: LoadAlertRow[] =
      everyLoad && !query.loadId
        ? await this.consoleRepository.alertsOnLoadsmartLoads(statuses, limit)
        : (await this.consoleRepository.trackingAlerts([...deskLoad.keys()], statuses, limit)).map(
            (alert) => {
              const row = deskLoad.get(alert.tripId!)!;
              return {
                alert,
                load: {
                  id: row.loadId,
                  code: row.code,
                  status: row.status,
                  route: row.route,
                  vehicleNumber: row.vehicleNumber,
                  lrNumber: row.lrNumber,
                  shipperName: row.shipperName,
                },
              };
            },
          );
    // The owner's name, for Super Admin's list ("Shipper · From → To · owner").
    const owners = await this.consoleRepository.staffContacts(
      found.map(({ load }) => deskLoad.get(load.id)?.trackingOwnerId ?? null),
    );
    return found.map(({ alert, load }) => ({
      id: alert.id,
      ruleId: alert.ruleId,
      severity: alert.severity,
      status: alert.status,
      title: alert.title,
      payload: alert.payload,
      repeatCount: alert.repeatCount,
      openedAt: alert.openedAt,
      closedAt: alert.closedAt,
      closeRemark: alert.closeReason,
      load: {
        ...load,
        fromCity: routeOf.get(load.id)?.fromCity ?? null,
        toCity: routeOf.get(load.id)?.toCity ?? null,
        trackingOwnerId: deskLoad.get(load.id)?.trackingOwnerId ?? null,
        trackingOwnerName: owners.get(deskLoad.get(load.id)?.trackingOwnerId ?? '')?.name ?? null,
        onDesk: deskLoad.has(load.id),
      },
    }));
  }

  /** Tracking closes an alert with a remark (what the call found) — through the tracking service,
   *  which owns alerts; a member closes only alerts on loads they can see. */
  async closeTrackingAlert(
    actor: PermissionHolder & { id: string },
    alertId: string,
    remark: string,
  ) {
    const alert = await this.consoleRepository.findTrackingAlert(alertId);
    if (!alert?.tripId) throw new NotFoundError(`Alert ${alertId} not found`);
    await this.trackingAlerts(actor, { loadId: alert.tripId, status: [alert.status], limit: 1 });
    if (alert.status === 'closed') throw new ConflictError('This alert is already closed');
    const result = await this.trackingClient.closeAlert(alert.tenantId, actor.id, alertId, remark);
    if (!result.ok) {
      if (result.status === 404) throw new NotFoundError(result.message);
      if (result.status === 400 || result.status === 409) throw new ConflictError(result.message);
      throw new ServiceUnavailableError(result.message, 'TRACKING_UNAVAILABLE');
    }
    await this.loadActivityService.record(
      alert.tenantId,
      alert.tripId,
      actor.id,
      'LOADSMART_STEP',
      null,
      'tracking_alert_closed',
      { alertId, ruleId: alert.ruleId, remark },
    );
    return { id: alertId, status: 'closed', closeRemark: remark };
  }

  /** One load's panel: milestones, money on both sides, goods and e-way bill, people, latest
   *  events, and the team holding it. */
  /** "Send consent link": asks tracking to send the driver the SIM-consent SMS again. Tracking
   *  decides whether it can (a SIM load being tracked, no valid consent on file). */
  async resendSimConsent(loadId: string) {
    const sourcing = await this.repository.sourcings.findOne({
      where: { loadId },
      select: { id: true, tenantId: true, loadId: true },
    });
    if (!sourcing) throw new NotFoundError(`Loadsmart load ${loadId} not found`);
    const result = await this.trackingClient.resendSimConsent(sourcing.tenantId, loadId);
    if (result.ok) return result.consent;
    if (result.status === 404) throw new NotFoundError(result.message);
    if (result.status === 400 || result.status === 409) throw new ConflictError(result.message);
    // 401/403 mean this server's token isn't accepted there, 5xx that tracking can't send.
    throw new ServiceUnavailableError(result.message, 'SIM_CONSENT_UNAVAILABLE');
  }

  async loadPanel(actor: PermissionHolder, loadId: string) {
    const sourcing = await this.repository.sourcings.findOne({
      where: { loadId },
      relations: {
        load: {
          posting: {
            pickupLoadingPoint: true,
            dropCustomerDeliveryPoint: true,
            dropLoadingPoint: true,
          },
          loadingPoint: true,
          truckType: true,
        },
        partner: true,
      },
    });
    if (!sourcing) throw new NotFoundError(`Loadsmart load ${loadId} not found`);
    const load = sourcing.load;
    const see = moneyVisibility(actor);
    const [
      milestones,
      events,
      shipperPayments,
      partnerPayments,
      claim,
      invoice,
      originalPod,
      simConsent,
      trip,
      simConsentLive,
      publicLink,
      lastCallWithLocation,
      lastCallWithEta,
      currentDocuments,
      charges,
      terms,
    ] = await Promise.all([
      this.history.find({ where: { loadId }, order: { enteredAt: 'ASC' } }),
      this.loadActivityService.listByLoad(sourcing.tenantId, loadId),
      this.loadPaymentRepository.listByLoad(sourcing.tenantId, loadId),
      this.repository.partnerPayments.findBy({ sourcingId: sourcing.id }),
      this.repository.findClaim(loadId),
      this.repository.findInvoice(sourcing.tenantId, loadId),
      this.repository.originalPods.findOneBy({ loadId }),
      this.consoleRepository.simConsentOf(loadId),
      // No address here: it is looked up only when someone clicks refresh (it costs money).
      this.trackingClient
        .getTrip(sourcing.tenantId, loadId, { address: false })
        .catch(() => ({ eta: null, position: null })),
      this.trackingClient.getSimConsent(sourcing.tenantId, loadId).catch(() => null),
      // The public tracking link comes from tracking's share-links (one per trip, reused).
      this.trackingClient.getShareLinkUrl(sourcing.tenantId, loadId).catch(() => null),
      this.repository.callLogs.findOne({
        where: { loadId, locationSource: Not(IsNull()) },
        order: { calledAt: 'DESC' },
      }),
      this.repository.callLogs.findOne({
        where: { loadId, etaAt: Not(IsNull()) },
        order: { calledAt: 'DESC' },
      }),
      this.repository.loadDocuments.find({
        where: { loadId, supersededAt: IsNull() },
        order: { createdAt: 'ASC' },
      }),
      this.repository.listCharges(sourcing.tenantId, loadId),
      this.repository.findTerms(sourcing.tenantId),
    ]);
    const manualEta = manualEtaView(load);
    // The drop ETA the e-way bill is checked against: tracking's, Tracking's entry, else a call's.
    const dropEtaAt =
      trip.eta?.etaAt ??
      (manualEta?.target === 'unloading' ? manualEta.etaAt : null) ??
      lastCallWithEta?.etaAt ??
      null;
    const tonnes = Number(load.plannedCapacityTonnes);
    const shipperTrip = load.freightValue
      ? tripAmount(Number(load.freightValue), load.freightType, tonnes)
      : null;
    const carrierTrip = sourcing.partnerRate
      ? tripAmount(Number(sourcing.partnerRate), load.freightType, tonnes)
      : null;
    const advance = partnerPayments.find((payment) => payment.paymentType === 'advance');
    const balanceStatus = balanceStatusOf(sourcing.apStatus);
    const posting = load.posting;
    const shipper = await this.consoleRepository.shipperDetails(sourcing.tenantId);
    const shipperName = shipper?.name ?? null;
    const staff = await this.consoleRepository.staffContacts([
      sourcing.placementOwnerId,
      sourcing.trackingOwnerId,
      shipper?.salesUserId ?? null,
    ]);
    const contactOf = (id: string | null) => (id ? (staff.get(id) ?? null) : null);
    // Who asked about a charge (a shipper user), who answered (a Tracking member) and the
    // Super Admin who decided it.
    const threadPeople = await this.consoleRepository.staffContacts(
      charges.flatMap((charge) => [
        charge.queriedBy,
        charge.repliedBy,
        charge.adminDecidedBy,
        charge.decidedBy,
        charge.paidBy,
      ]),
    );
    const nameOf = (id: string | null) => (id ? (threadPeople.get(id)?.name ?? null) : null);
    const chargeRows = await Promise.all(
      charges.map(async (charge) => ({
        id: charge.id,
        type: charge.chargeType,
        amount: charge.amount,
        status: charge.status,
        raisedByParty: charge.raisedByParty,
        withAdvance: charge.partnerPaymentId !== null,
        // What each side pays it with — one rule for every screen (charge-paid-with.ts).
        paidWith: shipperPaidWith(charge, load),
        carrierPaidWith: carrierPaidWith(charge, advance),
        // How Tracking asked for the carrier to be paid, before it is approved too.
        requestedPaidWith: charge.paidWith,
        note: charge.note,
        createdAt: charge.createdAt,
        proof: charge.proofFileKey
          ? {
              name: LsConsoleService.fileName(charge.proofFileKey),
              url: await this.fileUrl(charge.proofFileKey),
            }
          : null,
        // The shipper's latest question and Tracking's answer, when there is one.
        query: charge.queryReason
          ? {
              reason: charge.queryReason,
              askedAt: charge.queriedAt,
              askedBy: nameOf(charge.queriedBy),
              attachment: charge.queryFileKey
                ? {
                    name: LsConsoleService.fileName(charge.queryFileKey),
                    url: await this.fileUrl(charge.queryFileKey),
                  }
                : null,
              reply: charge.queryReply,
              repliedAt: charge.repliedAt,
              repliedBy: nameOf(charge.repliedBy),
              replyTag: charge.replyTag,
              replyAttachment: charge.replyFileKey
                ? {
                    name: LsConsoleService.fileName(charge.replyFileKey),
                    url: await this.fileUrl(charge.replyFileKey),
                  }
                : null,
            }
          : null,
        // The shipper's approval (theirs, on their behalf, or pre-approved), then Super Admin's.
        approvals: approvalsView(charge, nameOf),
        adminDecision: charge.adminDecidedAt
          ? {
              decision: chargeApprovals(charge).admin.status,
              by: nameOf(charge.adminDecidedBy),
              at: charge.adminDecidedAt,
              reason:
                chargeApprovals(charge).admin.status === 'rejected' ? charge.rejectionReason : null,
            }
          : null,
        // A charge paid now: Tracking records the payment once it is approved.
        payment: paymentView(charge, nameOf),
      })),
    );
    return {
      load: {
        id: load.id,
        code: load.code,
        status: load.status,
        route: load.route,
        // Where the truck loads and unloads, in full (the posting holds the addresses).
        source: posting?.pickupAddress ?? null,
        destination: posting?.dropAddress ?? null,
        loadingAt: posting?.pickupAt ?? null,
        // The same two ends as shown on Tracking's page: the full address (copy icon) and the
        // Google Maps link. A point changed on the load wins over the posting's.
        pickup: pickupPlace(load, posting ?? null),
        drop: dropPlace(posting ?? null),
        reportingAt: posting?.pickupAt ?? null,
        deliverByAt: posting?.deliverByAt ?? null,
        // The delivery or appointment slot (Scope of Work change 18).
        appointment: load.unloadingAppointmentDate
          ? {
              id: load.unloadingAppointmentId,
              date: load.unloadingAppointmentDate,
              slot: load.unloadingAppointmentSlot,
            }
          : null,
        truckType: truckTypeDisplayLabel(load.truckType?.name) ?? load.feetWheels ?? null,
      },
      // The loading and unloading charges the shipper agreed at onboarding (shipper terms) —
      // the only shipper rules the page shows.
      preapprovedCharges: (terms?.preapprovedCharges ?? []).map((charge) => ({
        head: charge.head,
        label: chargeHeadLabel(charge.head),
        maxAmount: charge.maxAmount ?? null,
      })),
      team: teamHolding({
        sourcingStatus: sourcing.status,
        loadStatus: load.status,
        loadRoute: load.route,
        claimOpen: claim?.status === 'open',
        invoiceStatus: invoice?.status ?? null,
        carrierBalancePaid: load.partnerBalancePaidAt !== null,
      }),
      milestones: milestones.map((row) => ({
        stage: row.stage,
        enteredAt: row.enteredAt,
        exitedAt: row.exitedAt,
        // What moved it: stage-rules.ts StageTrigger (geofence, driver app, marked after a call…).
        trigger: row.trigger,
        by: row.actorType,
        channel: row.channel,
      })),
      cancellation: await this.cancellationOf(load, milestones),
      money: {
        ...this.money(see, shipperTrip, carrierTrip),
        shipperAdvance: see.shipper
          ? shipperPayments.some((payment) => payment.paymentType === 'advance')
            ? 'paid'
            : load.advancePercentage
              ? 'due'
              : 'none'
          : undefined,
        carrierAdvance: see.carrier ? (advance?.status ?? 'not_raised') : undefined,
        carrierBalance: see.carrier ? (balanceStatus ?? 'not_raised') : undefined,
        invoice:
          see.shipper && invoice
            ? { number: invoice.invoiceNumber, status: invoice.status, open: invoice.openAmount }
            : undefined,
      },
      goods: {
        commodity: posting?.commodityName ?? null,
        packaging: posting?.packaging ?? null,
        weightTonnes: posting?.weightTonnes ?? load.plannedCapacityTonnes,
        invoiceNumber: load.invoiceNumber,
        invoiceValue: see.shipper ? load.invoiceValue : undefined,
        ewayBillNumber: load.ewayBillNumber,
        ewayBillGeneratedAt: load.ewayBillGeneratedAt,
        // The validity date typed with the e-way bill; at risk when the truck's ETA (tracking's,
        // else the one Tracking heard on a call) is past it.
        ewayBillExpiresAt: load.ewayBillExpiresAt,
        ewayBillAtRisk: etaPastExpiry(load.ewayBillExpiresAt, dropEtaAt),
        elrNumber: load.elrNumber,
      },
      // What is on the load's register now, who put it there and where it stands.
      documents: currentDocuments.map((doc) => ({
        id: doc.id,
        docType: doc.docType,
        version: doc.version,
        source: doc.source,
        reviewStatus: doc.reviewStatus,
        referenceOnly: doc.source === 'console' && SHIPPER_PRECEDENCE_TYPES.includes(doc.docType),
      })),
      charges: chargeRows,
      // "Contact details are never masked in the console."
      people: {
        driver: {
          name: load.driverName,
          phone: load.driverNumber,
          licenceNumber: load.driverLicenceNumber,
        },
        truck: { vehicleNumber: load.vehicleNumber },
        carrier: sourcing.partner
          ? { name: sourcing.partner.name, phone: sourcing.partner.phone }
          : null,
        truckerSales: sourcing.partner?.truckerSalesName
          ? { name: sourcing.partner.truckerSalesName, phone: sourcing.partner.truckerSalesPhone }
          : null,
        shipper: {
          tenantId: sourcing.tenantId,
          name: shipperName,
          legalName: shipper?.legalName ?? null,
          contactName: shipper?.contactName ?? null,
          contactPhone: shipper?.contactPhone ?? null,
          city: shipper?.city ?? null,
          state: shipper?.state ?? null,
        },
        // The sales member whose referral code the shipper signed up with.
        shipperSales: contactOf(shipper?.salesUserId ?? null),
        // Who runs the load: the Placement owner (round robin or claimed) and the Tracking owner.
        placement: contactOf(sourcing.placementOwnerId),
        tracking: contactOf(sourcing.trackingOwnerId),
        loadingContact: { name: load.loadingContactName, phone: load.loadingContactPhone },
        receiver: { name: load.unloadingContactName, phone: load.unloadingContactPhone },
        // The contacts card: the one set on the load first, then the point's own people.
        loadingContacts: loadingContacts(load, posting ?? null),
        unloadingContacts: unloadingContacts(load, posting ?? null),
      },
      claim: claim
        ? { status: claim.status, issue: claim.issue, agreedAmount: claim.agreedAmount }
        : null,
      originalPod: originalPod
        ? { status: originalPod.status, penalty: originalPod.penaltyAmount }
        : null,
      // The truck now: SIM/GPS tracking when it has a fresh fix, otherwise what Tracking last
      // heard on a call. Consent is the driver's answer to the SIM-tracking SMS.
      tracking: {
        simConsent,
        // Tracking's own view of the consent: whether the link can be sent again, and why not.
        simConsentActions: simConsentLive
          ? {
              applicable: simConsentLive.applicable,
              status: simConsentLive.status,
              canResend: simConsentLive.canResend,
              resendBlockedReason: simConsentLive.resendBlockedReason,
              sentAt: simConsentLive.sentAt,
              suggestion: simConsentLive.suggestion,
            }
          : load.trackingSource === 'sim'
            ? // Tracking couldn't be reached: a SIM load still offers the resend, and the click
              // reports why it can't go.
              {
                applicable: true,
                status: null,
                canResend: true,
                resendBlockedReason: null,
                sentAt: null,
                suggestion: null,
              }
            : null,
        // The newest of: the device position (no address until refresh), Tracking's own entry
        // (Update location), and a location given on a call.
        position: latestPosition([
          trip.position ? { source: 'tracking' as const, ...trip.position, placeName: null } : null,
          load.manualLocation
            ? {
                source: 'manual' as const,
                lat: load.manualLocation.lat,
                lng: load.manualLocation.lng,
                placeName: load.manualLocation.label,
                recordedAt: new Date(load.manualLocation.setAt),
                setBy: load.manualLocation.setBy,
              }
            : null,
          lastCallWithLocation
            ? {
                source: 'call' as const,
                lat: lastCallWithLocation.latitude ? Number(lastCallWithLocation.latitude) : null,
                lng: lastCallWithLocation.longitude ? Number(lastCallWithLocation.longitude) : null,
                placeName: lastCallWithLocation.locationLabel,
                recordedAt: lastCallWithLocation.calledAt,
              }
            : null,
        ]),
        // To the drop: tracking's own ETA once the truck moves, else Tracking's revised entry
        // (FASTag-only), else one given on a call.
        eta: trip.eta
          ? { source: 'tracking', ...trip.eta }
          : manualEta?.target === 'unloading'
            ? {
                source: 'manual',
                etaAt: manualEta.etaAt,
                target: 'unloading',
                recordedAt: manualEta.setAt,
              }
            : lastCallWithEta
              ? {
                  source: 'call',
                  etaAt: lastCallWithEta.etaAt,
                  target: lastCallWithEta.etaTarget,
                  recordedAt: lastCallWithEta.calledAt,
                }
              : null,
        // Tracking's ETA to the loading point, entered at Truck assigned (shown on the shipper
        // portal too), until the truck reaches it.
        etaToLoading:
          manualEta?.target === 'loading'
            ? { etaAt: manualEta.etaAt, setAt: manualEta.setAt, setBy: manualEta.setBy }
            : null,
        publicLink,
        lastCall: lastCallWithLocation ?? lastCallWithEta ?? null,
      },
      latestEvents: events.slice(-15).reverse(),
    };
  }

  // --- Super Admin approvals (S01) -----------------------------------------------------------

  async approvals(query: { type?: ApprovalType[] } = {}) {
    const wants = (type: ApprovalType) => !query.type || query.type.includes(type);
    const payments = !wants('advance')
      ? []
      : await this.repository.partnerPayments.find({
          where: { status: In(['raised', 'on_hold']), paymentType: 'advance' },
          order: { raisedAt: 'ASC' },
          take: 200,
        });
    const requests = !wants('balance')
      ? []
      : await this.repository.balanceRequests.find({
          where: { status: 'pending' },
          order: { raisedAt: 'ASC' },
          take: 200,
        });
    const now = this.now();
    const waiting = (raisedAt: Date | null) =>
      raisedAt ? Math.floor((now.getTime() - raisedAt.getTime()) / 3_600_000) : null;
    const payTo = (partner: LsPartnerEntity | null) =>
      partner
        ? {
            name: partner.name,
            bankAccountNumber: partner.bankAccountNumber,
            bankIfsc: partner.bankIfsc,
            upiId: partner.upiId,
            // No penny-drop check on carriers in this build.
            pennyDrop: null,
          }
        : null;
    // Charges the shipper approved (or Tracking for them, or pre-approved) wait for Super Admin.
    const charges = !wants('charge')
      ? []
      : await this.repository.charges.find({
          where: { raisedByParty: 'loadsmart', status: 'pending_admin' },
          order: { createdAt: 'ASC' },
          take: 200,
        });
    const trackingRows = await this.approvalContext(
      [...payments.map((p) => p.loadId), ...charges.map((c) => c.loadId)],
      [...payments.map((p) => p.raisedBy), ...charges.map((c) => c.raisedBy)],
    );
    const advances = [];
    for (const payment of payments) {
      const context = trackingRows.of(payment.loadId, payment.raisedBy);
      if (!context) continue;
      advances.push({
        ...context.row,
        payment,
        lines: payment.lines ?? [],
        why: 'Carrier advance raised by Tracking once the loading papers were approved',
        payTo: payTo(context.sourcing.partner),
        waitingHours: waiting(payment.raisedAt),
      });
    }
    const pendingCharges = [];
    for (const charge of charges) {
      const context = trackingRows.of(charge.loadId, charge.raisedBy);
      if (!context) continue;
      pendingCharges.push({
        ...charge,
        ...context.row,
        label: chargeHeadLabel(charge.chargeType),
      });
    }
    // Carrier balance requests raised by Payables, decided on POST /balance-requests/{id}/decision.
    const balances = [];
    const raisers = await this.repository.staffNames(
      requests.flatMap((request) => request.raisedBy ?? []),
    );
    for (const request of requests) {
      const sourcing = await this.repository.findSourcingByLoad(request.loadId);
      if (!sourcing) continue;
      const [shipper] = await this.repository.organizationNames([sourcing.tenantId]);
      balances.push({
        request,
        shipperName: shipper?.name ?? null,
        carrierName: sourcing.partner?.name ?? null,
        raisedByName: request.raisedBy ? (raisers.get(request.raisedBy) ?? null) : null,
        lines: request.lines ?? [],
        why: 'Carrier balance requested by Payables on the original POD',
        payTo: payTo(sourcing.partner),
        load: {
          id: sourcing.loadId,
          code: sourcing.load.code,
          lrNumber: sourcing.load.elrNumber,
          tenantId: sourcing.tenantId,
          status: sourcing.load.status,
        },
        waitingHours: waiting(request.raisedAt),
      });
    }
    return {
      advances,
      balances,
      cancellations: wants('cancellation') ? await this.cancellationRequests() : [],
      pendingCharges,
    };
  }

  /** What an approval row shows about its load: LR, shipper, carrier and who raised it. */
  private async approvalContext(loadIds: string[], raiserIds: (string | null)[]) {
    const ids = [...new Set(loadIds)];
    const sourcings = ids.length
      ? await this.repository.sourcings.find({
          where: { loadId: In(ids) },
          relations: { load: true, partner: true },
        })
      : [];
    const [shippers, raisers] = await Promise.all([
      this.repository.organizationNames([...new Set(sourcings.map((s) => s.tenantId))]),
      this.repository.staffNames(raiserIds.filter((id): id is string => !!id)),
    ]);
    return {
      of: (loadId: string, raisedBy: string | null) => {
        const sourcing = sourcings.find((s) => s.loadId === loadId);
        if (!sourcing) return null;
        return {
          sourcing,
          row: {
            load: {
              id: sourcing.loadId,
              code: sourcing.load.code,
              lrNumber: sourcing.load.elrNumber,
              tenantId: sourcing.tenantId,
              status: sourcing.load.status,
            },
            shipperName: shippers.find((o) => o.id === sourcing.tenantId)?.name ?? null,
            carrier: sourcing.partner
              ? { name: sourcing.partner.name, type: sourcing.partner.partnerType }
              : null,
            raisedByName: raisedBy ? (raisers.get(raisedBy) ?? null) : null,
          },
        };
      },
    };
  }

  /** Charges Loadsmart raised (with their proof), for Super Admin (platform admin) to check once the
   *  shipper approved them, on POST /loads/{loadId}/ls-charges/{chargeId}/admin-decision. Default:
   *  the ones waiting (`pending_admin`), oldest first; other statuses for history. */
  async chargeApprovals(query: ChargeApprovalsQuery = {}) {
    const statuses: ChargeStatus[] = query.status?.length ? query.status : ['pending_admin'];
    const limit = Math.min(query.limit ?? 50, 200);
    const page = Math.max(query.page ?? 1, 1);
    const [charges, total] = await this.repository.charges.findAndCount({
      where: {
        raisedByParty: 'loadsmart',
        status: In(statuses),
        ...(query.loadId ? { loadId: query.loadId } : {}),
      },
      order: { createdAt: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    const loadIds = [...new Set(charges.map((charge) => charge.loadId))];
    const sourcings = loadIds.length
      ? await this.repository.sourcings.find({
          where: { loadId: In(loadIds) },
          relations: { load: true },
        })
      : [];
    const loadOf = new Map(sourcings.map((sourcing) => [sourcing.loadId, sourcing.load]));
    const tenantIds = [...new Set(charges.map((charge) => charge.tenantId))];
    const shippers = new Map(
      await Promise.all(
        tenantIds.map(
          async (tenantId) =>
            [
              tenantId,
              (await this.consoleRepository.shipperDetails(tenantId))?.name ?? null,
            ] as const,
        ),
      ),
    );
    const people = await this.consoleRepository.staffContacts(
      charges.flatMap((charge) => [charge.raisedBy, charge.adminDecidedBy, charge.decidedBy]),
    );
    const person = (id: string | null) => (id ? { id, name: people.get(id)?.name ?? null } : null);
    const now = this.now();
    const items = await Promise.all(
      charges.map(async (charge) => {
        const load = loadOf.get(charge.loadId);
        return {
          id: charge.id,
          chargeType: charge.chargeType,
          label: chargeHeadLabel(charge.chargeType),
          amount: charge.amount,
          note: charge.note,
          status: charge.status,
          preapproved: charge.preapproved,
          createdAt: charge.createdAt,
          waitingHours: Math.floor((now.getTime() - charge.createdAt.getTime()) / 3_600_000),
          raisedBy: person(charge.raisedBy),
          proof: charge.proofFileKey
            ? {
                name: LsConsoleService.fileName(charge.proofFileKey),
                url: await this.fileUrl(charge.proofFileKey),
              }
            : null,
          load: {
            id: charge.loadId,
            code: load?.code ?? null,
            status: load?.status ?? null,
            tenantId: charge.tenantId,
          },
          shipper: { name: shippers.get(charge.tenantId) ?? null },
          paidWith: charge.paidWith,
          approvals: approvalsView(charge, (id) => person(id)?.name ?? null),
          adminDecision: charge.adminDecidedAt
            ? {
                by: person(charge.adminDecidedBy),
                at: charge.adminDecidedAt,
                reason:
                  chargeApprovals(charge).admin.status === 'rejected'
                    ? charge.rejectionReason
                    : null,
              }
            : null,
        };
      }),
    );
    return { total, page, limit, items };
  }

  /** Shippers' cancellations of loads Loadsmart has won, waiting for Super Admin. */
  async cancellationRequests() {
    const rows = await this.loadCancel.listPending();
    const now = this.now();
    return rows.map((row) => ({
      cancellation: { ...row, load: undefined },
      load: row.load
        ? {
            id: row.load.id,
            code: row.load.code,
            tenantId: row.load.tenantId,
            status: row.load.status,
            vehicleNumber: row.load.vehicleNumber,
          }
        : null,
      waitingHours: Math.floor((now.getTime() - row.createdAt.getTime()) / 3_600_000),
    }));
  }

  /** The console's cancel form for a Loadsmart load: whether it can be cancelled now and the
   *  shipper's active reason codes. */
  async cancellationOptions(loadId: string) {
    const sourcing = await this.sourcingOf(loadId);
    return this.loadCancel.options(sourcing.tenantId, loadId);
  }

  /** Loadsmart's admin cancels a Loadsmart load (until Loaded) — at once, like the shipper. */
  async cancelLoad(actorId: string, loadId: string, input: { reasonCode: string; note?: string }) {
    const sourcing = await this.sourcingOf(loadId);
    return this.loadCancel.cancelByLoadsmart(sourcing.tenantId, actorId, loadId, input);
  }

  private async sourcingOf(loadId: string) {
    const sourcing = await this.repository.sourcings.findOne({
      where: { loadId },
      select: { id: true, tenantId: true, loadId: true },
    });
    if (!sourcing) throw new NotFoundError(`Loadsmart load ${loadId} not found`);
    return sourcing;
  }

  /** Who cancelled a cancelled load, when, from which stage and why. */
  private async cancellationOf(
    load: { id: string; tenantId: string; status: LoadStatus; cancelledAt: Date | null },
    milestones: LoadStageHistoryEntity[],
  ) {
    if (load.status !== 'cancelled') return null;
    const stage = [...milestones].reverse().find((row) => row.stage === 'cancelled');
    const row = await this.cancellations.findOne({
      where: { loadId: load.id, kind: 'load', status: 'approved' },
      order: { createdAt: 'DESC' },
    });
    const by = cancelledByOf(stage?.actorType ?? null);
    const person = row?.cancelledBy
      ? ((await this.consoleRepository.staffContacts([row.cancelledBy])).get(row.cancelledBy) ??
        null)
      : null;
    return {
      by,
      label: by === 'shipper' ? 'Cancelled by shipper' : 'Cancelled by Loadsmart',
      at: load.cancelledAt ?? stage?.enteredAt ?? null,
      fromStage: row?.fromStage ?? null,
      reasonCode: row?.reasonCode ?? null,
      note: row?.note ?? null,
      cancelledBy: person ? { id: person.id, name: person.name, phone: person.phone } : null,
    };
  }

  decideCancellation(
    actorId: string,
    cancellationId: string,
    input: { decision: 'approved' | 'rejected'; note?: string },
  ) {
    return this.loadCancel.decide(actorId, cancellationId, input);
  }

  // --- Analytics (S02) -----------------------------------------------------------------------

  async analytics(from: Date, to: Date) {
    const before = previousPeriod(from, to);
    const [current, previous, settings] = await Promise.all([
      this.consoleRepository.tiles(from, to),
      this.consoleRepository.tiles(before.from, before.to),
      this.settings.current(),
    ]);
    const tile = (now: number, then: number) => ({
      value: now,
      previous: then,
      changePercent: changePercent(now, then),
    });
    const margin = (tiles: typeof current) => marginPercent(tiles.shipperTrip, tiles.carrierTrip);
    const placedPct = (tiles: typeof current) =>
      tiles.posted ? Math.round((tiles.placed / tiles.posted) * 1000) / 10 : null;
    const onTimePct = (tiles: typeof current) =>
      tiles.deliveredWithPromise
        ? Math.round((tiles.deliveredOnTime / tiles.deliveredWithPromise) * 1000) / 10
        : null;

    const [perDay, funnel, steps, stages, lanes, money, shippers] = await Promise.all([
      this.consoleRepository.postedPerDay(from, to),
      this.consoleRepository.funnel(from, to),
      this.consoleRepository.stepMedians(from, to),
      this.consoleRepository.stageMedians(from, to),
      this.consoleRepository.marginByLane(from, to),
      this.consoleRepository.moneyPosition(from, to),
      this.consoleRepository.topShippers(from, to),
    ]);
    const today = istDateOf(this.now());
    const ageing = Object.fromEntries(AGEING_BUCKETS.map((bucket) => [bucket, 0])) as Record<
      AgeingBucket,
      number
    >;
    for (const invoice of money.open) {
      if (invoice.amount > 0) ageing[ageingBucket(invoice.dueDate, today)] += invoice.amount;
    }

    return {
      period: { from, to, previous: before },
      tiles: {
        posted: tile(current.posted, previous.posted),
        placed: { ...tile(current.placed, previous.placed), percentOfPosted: placedPct(current) },
        billed: {
          ...tile(current.billedCount, previous.billedCount),
          amount: round2(current.billedAmount),
        },
        grossMargin: {
          percent: margin(current),
          previous: margin(previous),
          target: settings.values.centralMarginPercent,
        },
        hoursToPlace: {
          value: current.medianHoursToPlace === null ? null : round2(current.medianHoursToPlace),
          previous:
            previous.medianHoursToPlace === null ? null : round2(previous.medianHoursToPlace),
        },
        onTime: { percent: onTimePct(current), previous: onTimePct(previous) },
      },
      postedPerDay: perDay,
      funnel,
      // Targets per step are not in settings yet.
      stepMedianHours: steps,
      stageMedianHours: stages,
      marginByLane: lanes.map((lane) => ({
        ...lane,
        marginPercent: marginPercent(lane.shipperTrip, lane.carrierTrip),
      })),
      moneyPosition: {
        receivablesByAge: Object.fromEntries(
          Object.entries(ageing).map(([bucket, amount]) => [bucket, round2(amount)]),
        ),
        medianDaysToCollect: money.medianDaysToCollect,
        paidToCarriers: money.paidToCarriers,
      },
      topShippers: shippers.map((row) => ({
        tenantId: row.tenantId,
        shipperName: row.shipperName,
        posted: row.posted,
        placementRate: row.posted ? Math.round((row.placed / row.posted) * 1000) / 10 : null,
        billed: round2(row.billed),
        marginPercent: marginPercent(row.shipperTrip, row.carrierTrip),
        medianDaysToPay:
          row.medianDaysToPay === null ? null : Math.round(Number(row.medianDaysToPay) * 10) / 10,
      })),
    };
  }

  // --- Live map (T07) ------------------------------------------------------------------------

  async liveMap(query: { q?: string; status?: LiveStatus[] }) {
    const rows = await this.consoleRepository.allLoads({ status: LIVE_STAGES, q: query.q }, 500);
    const live = rows.filter((row) => row.sourcingStatus === 'won');
    const now = this.now();
    const results: {
      loadId: string;
      code: string;
      tenantId: string;
      stage: LoadStatus;
      vehicleNumber: string | null;
      driver: { name: string | null; phone: string | null };
      position: { lat: number; lng: number; recordedAt: Date; placeName: string | null } | null;
      eta: { etaAt: Date; remainingKm: number; projectedDelayMin: number | null } | null;
      liveStatus: LiveStatus;
      needs: string[];
    }[] = [];
    for (let i = 0; i < live.length; i += TRACKING_CONCURRENCY) {
      const batch = live.slice(i, i + TRACKING_CONCURRENCY);
      const trips = await Promise.all(
        batch.map((row) =>
          this.trackingClient
            .getTrip(row.tenantId, row.loadId)
            .catch(() => ({ eta: null, position: null })),
        ),
      );
      for (const [index, row] of batch.entries()) {
        const trip = trips[index];
        const needs = await this.needsFromTracking(row);
        const status = liveStatus(
          {
            position: trip.position,
            pendingAction: needs.length > 0,
            runningLate: (trip.eta?.projectedDelayMin ?? 0) > 0 && !trip.eta?.stale,
          },
          now,
        );
        results.push({
          loadId: row.loadId,
          code: row.code,
          tenantId: row.tenantId,
          stage: row.status,
          vehicleNumber: row.vehicleNumber,
          driver: { name: row.driverName, phone: row.driverNumber },
          position: trip.position
            ? {
                lat: trip.position.lat,
                lng: trip.position.lng,
                recordedAt: trip.position.recordedAt,
                placeName: trip.position.placeName,
              }
            : null,
          eta: trip.eta
            ? {
                etaAt: trip.eta.etaAt,
                remainingKm: trip.eta.remainingKm,
                projectedDelayMin: trip.eta.projectedDelayMin,
              }
            : null,
          liveStatus: status,
          needs,
        });
      }
    }
    const filtered = query.status?.length
      ? results.filter((item) => query.status!.includes(item.liveStatus))
      : results;
    const counts: Partial<Record<LiveStatus, number>> = {};
    for (const item of results) counts[item.liveStatus] = (counts[item.liveStatus] ?? 0) + 1;
    return { counts, items: filtered };
  }

  /** What waits on Tracking for a live load. */
  private async needsFromTracking(row: AllLoadsRow): Promise<string[]> {
    const needs: string[] = [];
    if (row.status === 'reached_loading') needs.push('loading papers to review');
    if (row.status === 'reached_unloading') needs.push('POD to decide');
    if (row.status === 'in_transit_unloading' || row.status === 'loaded') {
      const load = await this.repository.findSourcingByLoad(row.loadId);
      if (load && !load.load.unloadingContactPhone && !load.load.unloadingAppointmentId) {
        needs.push('unloading details');
      }
    }
    return needs;
  }

  private teamOf(row: AllLoadsRow): ConsoleTeam {
    return teamHolding({
      sourcingStatus: row.sourcingStatus,
      loadStatus: row.status,
      loadRoute: row.route,
      claimOpen: row.claimStatus === 'open',
      invoiceStatus: row.invoiceStatus,
      carrierBalancePaid: row.balanceStatus === 'paid',
    });
  }

  private money(
    see: ReturnType<typeof moneyVisibility>,
    shipperTrip: number | string | null,
    carrierTrip: number | string | null,
  ) {
    const shipper = shipperTrip === null ? null : Number(shipperTrip);
    const carrier = carrierTrip === null ? null : Number(carrierTrip);
    return {
      ...(see.shipper ? { shipperFreight: shipper } : {}),
      ...(see.carrier ? { carrierFreight: carrier } : {}),
      ...(see.margin
        ? {
            margin: shipper !== null && carrier !== null ? round2(shipper - carrier) : null,
            marginPercent:
              shipper !== null && carrier !== null ? marginPercent(shipper, carrier) : null,
          }
        : {}),
    };
  }
}

/** The two approval badges with names (ls-charge-rules chargeApprovals). */
function approvalsView(charge: LoadChargeEntity, nameOf: (id: string | null) => string | null) {
  const approvals = chargeApprovals(charge);
  return {
    shipper: { ...approvals.shipper, by: nameOf(approvals.shipper.byId) },
    admin: { ...approvals.admin, by: nameOf(approvals.admin.byId) },
  };
}

/** What Tracking recorded paying the carrier for a charge paid now; null until then. */
function paymentView(charge: LoadChargeEntity, nameOf: (id: string | null) => string | null) {
  if (!charge.paidAt) return null;
  return {
    amount: charge.paidAmount,
    mode: charge.paymentMode,
    utrReference: charge.paymentUtr,
    proofFileKey: charge.paymentProofFileKey,
    paidBy: nameOf(charge.paidBy),
    paidAt: charge.paidAt,
  };
}
