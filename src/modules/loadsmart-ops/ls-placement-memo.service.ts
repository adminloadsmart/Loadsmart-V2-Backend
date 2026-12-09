import { DataSource, In, MoreThanOrEqual } from 'typeorm';
import { ConflictError, rethrow, ValidationError } from '../../shared/errors';
import { LS_PLACEMENT, LS_TRACKING } from '../../shared/constants/permissions';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadBidEntity } from '../loads/bids/load-bid.entity';
import { LoadMemoEntity } from '../loads/memo/load-memo.entity';
import { TRUCK_CANCELLABLE_STAGES } from '../loads/money/money-rules';
import type { TruckCancellationService } from '../loads/sourcing/truck-cancellation.service';
import type { LoadPartyNotice } from '../loads/utils/load-party-notifier.interface';
import { LOAD_STATUSES } from '../loads/utils/loads.types';
import { MessageLogEntity } from '../messaging/entities/message-log.entity';
import { SUPPRESSED_REASONS } from '../messaging/messaging.constants';
import type { MessageLogStatus } from '../messaging/messaging.types';
import type { LoadEvent } from '../notifications/notifications.interface';
import { NotificationEntity } from '../notifications/notifications.entity';
import { LsCallLogEntity } from './entities/ls-call-log.entity';
import { LsPartnerBidEntity } from './entities/ls-partner-bid.entity';
import { LsPartnerEntity } from './entities/ls-partner.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { LsServiceBase } from './ls-base';
import { LsSourcingService } from './ls-sourcing.service';
import type { LsStaffNotifier, StaffNotice } from './ls-staff-notifier';
import { LoadsmartRepository } from './loadsmart.repository';
import { PlacementStatus } from './placement-status';
import {
  CHANGE_TRUCK_REASONS,
  ChangeTruckReason,
  reasonLabel,
  TRUCK_CANCEL_REASONS,
  TruckCancelReason,
} from './placement-bidding';

/** "Driver details form (LS_N_0107): reminder 15 minutes after sending; console alert at 30." */
export const DRIVER_REMINDER_MS = 15 * 60 * 1000;
export const DRIVER_ALERT_MS = 30 * 60 * 1000;
/** "Memo read, accepted, rejected, 20 minutes left, expired" — the 20-minute alert. */
export const MEMO_LEFT_ALERT_MS = 20 * 60 * 1000;

/** Statuses after the shipper agreed a rate (accepted Loadsmart's bid, or a call rate). */
const RATE_AGREED: readonly PlacementStatus[] = [
  'truck_and_driver',
  'memo_sent',
  'memo_expired',
  'memo_accepted',
];

/** The messages "On acceptance" follows: LS_N_0110 (v1 / v2) to the broker, LS_N_0109 to the
 *  other brokers, LS_N_0128 to the driver. */
const AFTER_ACCEPTANCE_TEMPLATES = ['LS_N_0110', 'LS_N_0110_V2', 'LS_N_0109', 'LS_N_0128'] as const;
/** A message counts as sent once the provider took it. */
const DELIVERED: readonly MessageLogStatus[] = ['submitted', 'sent', 'delivered', 'read'];

export type ChecklistItem = 'rate_agreed' | 'truck_cleared' | 'dl_verified' | 'driver_entered';

/**
 * Placement console v2 — truck, driver and the load memo (spec step 8–9, ADM-PLC-013 / 014 / 016):
 * the "before the memo can go" checklist, Remind broker (LS_N_0107 again), the 15-minute reminder
 * and 30-minute alert on driver details, Placement's status and alerts as the memo is sent,
 * accepted, rejected or expires, and the 20-minutes-left alert.
 */
export class LsPlacementMemoService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly dataSource: DataSource,
    private readonly sourcingService: LsSourcingService,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  private staffNotifier?: Pick<LsStaffNotifier, 'notifyUsers' | 'notifyPermission'>;

  setStaffNotifier(notifier: Pick<LsStaffNotifier, 'notifyUsers' | 'notifyPermission'>): void {
    this.staffNotifier = notifier;
  }

  private truckCancellation?: Pick<TruckCancellationService, 'cancel'>;
  /** LS_N_0100 in app, via the notifications module. */
  private truckCancelledInApp?: (event: {
    tenantId: string;
    loadId: string;
    vehicleNumber: string | null;
    next: 'new_truck' | 'reopen';
  }) => Promise<void>;

  setTruckCancellation(service: Pick<TruckCancellationService, 'cancel'>): void {
    this.truckCancellation = service;
  }

  setTruckCancelledNotifier(
    notifier: (event: {
      tenantId: string;
      loadId: string;
      vehicleNumber: string | null;
      next: 'new_truck' | 'reopen';
    }) => Promise<void>,
  ): void {
    this.truckCancelledInApp = notifier;
  }

  // --- Truck cancelled (ADM-PLC-029) -------------------------------------------------------

  /** "After the memo is accepted and before the load is Loaded": a reason, and what happens next —
   *  the same broker sends another truck (new truck and driver go through Vahan and Sarathi, then
   *  a new memo version; Truck and driver), or back to Created (To send, collect bids again). The
   *  shipper gets LS_N_0100, Tracking is told and the trip stops, the driver gets LS_N_0133. */
  async truckCancelled(
    actorId: string,
    sourcingId: string,
    input: { reason: TruckCancelReason; note?: string; next: 'new_truck' | 'reopen' },
  ) {
    try {
      const label = reasonLabel(TRUCK_CANCEL_REASONS, input.reason);
      if (!label) throw new ValidationError('Pick a reason');
      if (input.reason === 'other' && !input.note?.trim()) {
        throw new ValidationError('Say why the truck was cancelled');
      }
      if (!this.truckCancellation) throw new ConflictError('Truck cancellation is not set up');
      const sourcing = await this.assertSourcing(sourcingId);
      const load = sourcing.load;
      if (sourcing.placementStatus !== 'memo_accepted') {
        throw new ConflictError('A truck is cancelled here only after the memo is accepted');
      }
      if (!(TRUCK_CANCELLABLE_STAGES as readonly string[]).includes(load.status)) {
        throw new ConflictError('The truck is already loaded — it can no longer be cancelled');
      }
      // Who was on the truck, before the cancellation clears them off the load.
      const truck = {
        vehicleNumber: load.vehicleNumber,
        driverId: load.driverId,
        driverName: load.driverName,
        driverPhone: load.driverNumber,
      };
      const updated = await this.truckCancellation.cancel(
        sourcing.tenantId,
        actorId,
        load.id,
        {
          reasonCode: input.reason,
          reasonLabel: label,
          ...(input.note?.trim() ? { note: input.note.trim() } : {}),
          next: input.next,
        },
        'ls_team',
      );
      if (input.next === 'reopen') {
        // Back to Created: the broker bids go back on the table and the load is To send again,
        // with the Recreated tag (the earlier broker and the reason).
        const partner = sourcing.partnerId
          ? await this.repository.partners.findOneBy({ id: sourcing.partnerId })
          : null;
        await this.repository.partnerBids.update(
          { sourcingId, status: In(['won', 'lost']) },
          { status: 'received' },
        );
        await this.repository.updateSourcing(sourcing.id, {
          status: 'posted',
          placementStatus: 'to_send',
          partnerId: null,
          partnerBidId: null,
          partnerRate: null,
          shipperPrice: null,
          callRate: null,
          callRateAt: null,
          callRateDisputedAt: null,
          recreatedAt: this.now(),
          recreatedReason: label,
          recreatedPartnerName: partner?.name ?? null,
        });
      } else {
        await this.repository.updateSourcing(sourcing.id, { placementStatus: 'truck_and_driver' });
      }
      await this.step(sourcing, actorId, 'truck.cancelled', 'LS_BID_WON', {
        reason: input.reason,
        reasonLabel: label,
        note: input.note?.trim() || null,
        next: input.next,
        vehicleNumber: truck.vehicleNumber,
        driverName: truck.driverName,
      });
      await this.notifyParties?.({
        kind: 'truck_cancelled',
        tenantId: sourcing.tenantId,
        loadId: load.id,
        ...truck,
      });
      await this.truckCancelledInApp?.({
        tenantId: sourcing.tenantId,
        loadId: load.id,
        vehicleNumber: truck.vehicleNumber,
        next: input.next,
      });
      // "Tracking is told and the trip stops."
      const notice = {
        type: 'tracking.truck_cancelled',
        title: `${load.code}: truck ${truck.vehicleNumber ?? ''} cancelled before loading`,
        body: `${label}. ${input.next === 'new_truck' ? 'The same broker is sending another truck.' : 'Placement is finding a truck again.'} The trip has stopped.`,
        loadId: load.id,
        metadata: { sourcingId: sourcing.id, next: input.next },
      };
      const told = await this.staffNotifier?.notifyUsers([sourcing.trackingOwnerId], notice);
      if (!told) await this.staffNotifier?.notifyPermission([LS_TRACKING], notice);
      return { load: updated, next: input.next };
    } catch (error) {
      rethrow(error, 'Failed to cancel the truck');
    }
  }

  // --- Send load memo, change truck (ADM-PLC-013 / 014) -----------------------------------------

  /** "Send load memo is enabled only when the rate is agreed, the truck is cleared, the DL is
   *  verified, and the driver name and mobile are in. Check all four on the server too." Also
   *  "Resend memo" after it expired: a new version with a fresh hour. */
  async sendMemo(actorId: string, sourcingId: string) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      if (!['truck_and_driver', 'memo_expired'].includes(sourcing.placementStatus)) {
        throw new ConflictError(
          sourcing.placementStatus === 'memo_sent'
            ? 'A load memo is already with the shipper'
            : 'The memo goes once the shipper has agreed the rate',
        );
      }
      const list = await this.checklist(sourcingId);
      if (!list.canSendMemo) {
        throw new ConflictError('Finish the checklist on Truck and driver first', {
          reason: 'checklist',
          items: list.items,
          blockers: list.blockers,
        });
      }
      const memo = await this.sourcingService.sendLoadsmartMemo(actorId, sourcing.loadId);
      await this.move(sourcing, 'memo_sent');
      await this.step(sourcing, actorId, 'memo.sent', 'LS_BID_WON', {
        reference: memo.reference,
        version: memo.version,
        resent: sourcing.placementStatus === 'memo_expired',
      });
      return memo;
    } catch (error) {
      rethrow(error, 'Failed to send the load memo');
    }
  }

  /** "Change truck": reason required, same broker and rate, Vahan re-runs, the same or a new
   *  driver. With a memo out, a new version goes with the same expiry — or the memo is withdrawn
   *  until the new driver (or a cleared truck) is in. */
  async changeTruck(
    actorId: string,
    sourcingId: string,
    input: {
      reason: ChangeTruckReason;
      note?: string;
      vehicleNumber: string;
      keepDriver: boolean;
    },
  ) {
    try {
      const label = reasonLabel(CHANGE_TRUCK_REASONS, input.reason);
      if (!label) throw new ValidationError('Pick a reason');
      if (input.reason === 'other' && !input.note?.trim()) {
        throw new ValidationError('Say why the truck is changing');
      }
      const sourcing = await this.assertSourcing(sourcingId);
      if (!['truck_and_driver', 'memo_sent', 'memo_expired'].includes(sourcing.placementStatus)) {
        throw new ConflictError(
          'The truck is changed here after the shipper accepts and before the memo is accepted',
        );
      }
      const from = sourcing.load.vehicleNumber;
      const result = await this.sourcingService.changeTruck(actorId, sourcing.loadId, {
        vehicleNumber: input.vehicleNumber,
        keepDriver: input.keepDriver,
      });
      if (!result.memo) await this.move(sourcing, 'truck_and_driver');
      await this.step(sourcing, actorId, 'truck.changed', 'LS_BID_WON', {
        from,
        to: input.vehicleNumber.replace(/\s+/g, '').toUpperCase(),
        reason: input.reason,
        reasonLabel: label,
        note: input.note?.trim() || null,
        keepDriver: input.keepDriver,
        vahan: result.checks.truck?.status ?? null,
        newMemoVersion: result.memo?.version ?? null,
      });
      return result;
    } catch (error) {
      rethrow(error, 'Failed to change the truck');
    }
  }

  // --- Checklist (ADM-PLC-013) -----------------------------------------------------------------

  /** "Before the memo can go: a checklist with a tick or cross for each: rate agreed, truck
   *  cleared on Vahan, DL verified on Sarathi, driver name and mobile entered. Send load memo is
   *  enabled only when all four are ticked." A check verified by hand counts as cleared. */
  async checklist(sourcingId: string) {
    const sourcing = await this.assertSourcing(sourcingId);
    const load = sourcing.load;
    const checks = await this.sourcingService.checksOf(load, sourcing.tenantId);
    const items: Record<ChecklistItem, boolean> = {
      rate_agreed: RATE_AGREED.includes(sourcing.placementStatus),
      truck_cleared: checks?.truck?.status === 'passed',
      dl_verified: checks?.driver?.status === 'passed',
      driver_entered: Boolean(load.driverName && load.driverNumber),
    };
    return {
      items,
      canSendMemo: Object.values(items).every(Boolean),
      // A genuine failure (expired paper, DL expired / suspended, wrong class) blocks the memo.
      blockers: checks?.blockers ?? [],
      truck: checks?.truck ?? null,
      driver: checks?.driver ?? null,
      truckManualAllowed: checks?.truckManualAllowed ?? false,
      driverManualAllowed: checks?.driverManualAllowed ?? false,
      // The rate agreed on a call was disputed: the memo can still go, but Placement should call.
      callRateDisputed: Boolean(sourcing.callRateDisputedAt),
    };
  }

  // --- On acceptance (Load memo tab) -----------------------------------------------------------

  /** "On acceptance" on the Load memo tab: what happens once the shipper accepts the memo, each
   *  line ticked only when it really happened — a WhatsApp message went out (or the driver got the
   *  trip on the driver app), the shipper's in-app card was created, the load moved on. A message
   *  that failed or wasn't sent stays waiting. A line shows only when it applies to this load. */
  async afterAcceptance(sourcingId: string) {
    const sourcing = await this.assertSourcing(sourcingId);
    const { load, loadId } = sourcing;
    const accepted = sourcing.placementStatus === 'memo_accepted';

    const [partners, bids, messages, shipperCards] = await Promise.all([
      sourcing.partnerId
        ? this.dataSource.getRepository(LsPartnerEntity).findBy({ id: sourcing.partnerId })
        : Promise.resolve([]),
      this.dataSource.getRepository(LsPartnerBidEntity).find({
        where: { sourcingId: sourcing.id },
        select: { id: true, partnerId: true },
      }),
      accepted
        ? this.dataSource.getRepository(MessageLogEntity).find({
            where: { loadId, templateKey: In([...AFTER_ACCEPTANCE_TEMPLATES]) },
            select: {
              id: true,
              templateKey: true,
              recipientRefId: true,
              status: true,
              suppressedReason: true,
            },
          })
        : Promise.resolve([]),
      accepted
        ? this.dataSource
            .getRepository(NotificationEntity)
            .createQueryBuilder('notification')
            .where('notification.type = :type', { type: 'load.truck_assigned' })
            .andWhere("notification.metadata->>'load_id' = :loadId", { loadId })
            .getCount()
        : Promise.resolve(0),
    ]);

    const reached = (keys: readonly string[], recipientId?: string) =>
      messages.some(
        (message) =>
          keys.includes(message.templateKey ?? '') &&
          (recipientId === undefined || message.recipientRefId === recipientId) &&
          (DELIVERED.includes(message.status) ||
            // The driver is on the driver app: the trip went there instead of WhatsApp.
            (message.status === 'suppressed' &&
              message.suppressedReason === SUPPRESSED_REASONS.driverUsesApp)),
      );

    const brokerName = partners[0]?.name ?? 'the broker';
    const otherBrokers = [
      ...new Set(
        bids
          .map((bid) => bid.partnerId)
          .filter((id): id is string => Boolean(id) && id !== sourcing.partnerId),
      ),
    ];
    const movedOn =
      LOAD_STATUSES.indexOf(load.status) >= LOAD_STATUSES.indexOf('truck_assigned') &&
      load.status !== 'cancelled';

    const items: { key: string; text: string; done: boolean }[] = [
      {
        key: 'broker_confirmed',
        text: `Confirmed, send the truck, to ${brokerName}`,
        done: sourcing.partnerId
          ? reached(['LS_N_0110', 'LS_N_0110_V2'], sourcing.partnerId)
          : false,
      },
      ...(otherBrokers.length > 0
        ? [
            {
              key: 'others_closed',
              text:
                otherBrokers.length === 1
                  ? 'Truck requirement closed, to the other broker who bid'
                  : `Truck requirement closed, to the ${otherBrokers.length} other brokers who bid`,
              done: otherBrokers.every((id) => reached(['LS_N_0109'], id)),
            },
          ]
        : []),
      {
        key: 'shipper_told',
        text: 'Truck assigned, to the shipper in the app',
        done: shipperCards > 0,
      },
      {
        key: 'driver_trip',
        text: load.driverName
          ? `New trip, to the driver ${load.driverName}`
          : 'New trip, to the driver',
        done: reached(['LS_N_0128']),
      },
      {
        key: 'load_moved',
        text: 'Load moves to Truck assigned and to Tracking',
        done: accepted && movedOn,
      },
      {
        key: 'bidding_closed',
        text: 'Bidding closes; Brokers and bids turns read only',
        done: accepted,
      },
    ];
    return { accepted, items };
  }

  // --- Remind broker ---------------------------------------------------------------------------

  /** "Remind broker resends the form reminder" (LS_N_0107 again). */
  async remindBroker(actorId: string, sourcingId: string) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      if (sourcing.placementStatus !== 'truck_and_driver') {
        throw new ConflictError('The broker is asked for the driver only while it is awaited');
      }
      if (sourcing.load.driverName && sourcing.load.driverNumber) {
        throw new ConflictError('The driver details are already in');
      }
      await this.notifyParties?.({
        kind: 'driver_details_reminder',
        tenantId: sourcing.tenantId,
        loadId: sourcing.loadId,
      });
      await this.step(sourcing, actorId, 'driver_details.reminded', 'LS_PARTNER_BID_RECORDED', {
        by: 'placement',
      });
      return { remindedAt: this.now() };
    } catch (error) {
      rethrow(error, 'Failed to remind the broker');
    }
  }

  // --- The memo's life, from the loads module ------------------------------------------------

  /** Load events (composition-root's onLoadEvent): the memo was sent, expired or accepted, or the
   *  broker said the truck isn't available — Placement's status follows, and the owner is told. */
  onLoadEvent = async (event: LoadEvent): Promise<void> => {
    if (
      event.kind !== 'memo_sent' &&
      event.kind !== 'memo_expired' &&
      event.kind !== 'memo_accepted' &&
      event.kind !== 'memo_truck_unavailable'
    ) {
      return;
    }
    try {
      const sourcing = await this.repository.findSourcingByLoad(event.loadId);
      if (!sourcing) return;
      const code = sourcing.load.code;
      switch (event.kind) {
        case 'memo_sent':
          await this.move(sourcing, 'memo_sent');
          return;
        case 'memo_expired':
          await this.move(sourcing, 'memo_expired');
          await this.alert(sourcing, {
            type: 'placement.memo_expired',
            title: `${code}: load memo expired`,
            body: 'The shipper was asked if he still wants the truck (LS_N_0070). Call him, resend the memo, or accept it for him after a call.',
            loadId: event.loadId,
            metadata: { sourcingId: sourcing.id, action: 'call_shipper', tab: 'load_memo' },
          });
          return;
        case 'memo_accepted':
          await this.move(sourcing, 'memo_accepted');
          await this.alert(sourcing, {
            type: 'placement.memo_accepted',
            title: `${code}: load memo accepted`,
            body: 'The broker got Vehicle confirmed (LS_N_0110) and the other brokers were told. The load is with Tracking.',
            loadId: event.loadId,
            metadata: { sourcingId: sourcing.id, tab: 'load_memo' },
          });
          return;
        case 'memo_truck_unavailable':
          await this.alert(sourcing, {
            type: 'placement.truck_unavailable',
            title: `${code}: broker says the truck is not available`,
            body: 'He answered Not available on MEMO-01. Pick another bid or ask him for another truck.',
            loadId: event.loadId,
            metadata: { sourcingId: sourcing.id, tab: 'truck_and_driver' },
          });
          return;
      }
    } catch (error) {
      console.error(`[placement] memo event ${event.kind} on ${event.loadId} failed`, error);
    }
  };

  /** WhatsApp notices the loads module sends (composition-root wraps the party notifier): a
   *  check failed, the shipper rejected the memo, or still wants the truck after it expired. */
  onPartyNotice = async (notice: LoadPartyNotice): Promise<void> => {
    if (
      notice.kind !== 'check_failed' &&
      notice.kind !== 'memo_rejected' &&
      notice.kind !== 'memo_resend_requested'
    ) {
      return;
    }
    try {
      const sourcing = await this.repository.findSourcingByLoad(notice.loadId);
      if (!sourcing) return;
      const code = sourcing.load.code;
      if (notice.kind === 'check_failed') {
        const issues = notice.failures.map((failure) => failure.issue).join('; ');
        await this.alert(sourcing, {
          type: 'placement.check_failed',
          title: `${code}: ${notice.failures.some((f) => f.kind === 'truck') ? 'truck' : 'driver'} check failed`,
          body: `${issues}. The broker was asked for another (LS_N_0108 / LS_N_0108B).`,
          loadId: notice.loadId,
          metadata: { sourcingId: sourcing.id, tab: 'truck_and_driver' },
        });
        return;
      }
      if (notice.kind === 'memo_rejected') {
        await this.alert(sourcing, {
          type: 'placement.memo_rejected',
          title: `${code}: shipper rejected the load memo`,
          body: 'The broker was told (MEMO-02). Pick the next bid.',
          loadId: notice.loadId,
          metadata: { sourcingId: sourcing.id, tab: 'brokers_and_bids' },
        });
        return;
      }
      await this.alert(sourcing, {
        type: 'placement.still_wants_truck',
        title: `${code}: shipper still wants the truck`,
        body: 'He tapped I still want the truck. The broker was asked if it is still free (MEMO-01).',
        loadId: notice.loadId,
        metadata: { sourcingId: sourcing.id, tab: 'load_memo' },
      });
    } catch (error) {
      console.error(`[placement] notice ${notice.kind} on ${notice.loadId} failed`, error);
    }
  };

  /** "Mark confirmed by shipper … needs a logged call with the shipper on this load first" — a
   *  shipper call logged since the memo went out. */
  async assertShipperCallSinceMemo(loadId: string): Promise<void> {
    const memo = await this.dataSource.getRepository(LoadMemoEntity).findOne({
      where: { loadId },
      order: { sentAt: 'DESC' },
    });
    if (!memo) throw new ConflictError('No load memo has been sent yet');
    const call = await this.dataSource.getRepository(LsCallLogEntity).findOne({
      where: { loadId, contact: 'shipper', calledAt: MoreThanOrEqual(memo.sentAt) },
    });
    if (!call) {
      throw new ConflictError('Log the call with the shipper first (Log shipper call)', {
        reason: 'shipper_call_required',
      });
    }
  }

  // --- Timers (the placement minute sweep) -----------------------------------------------------

  /** Driver details: LS_N_0107 again 15 minutes after the award, an alert at 30, while the driver
   *  is not in. The memo: an alert at 20 minutes left. Each once. */
  async sweep(now: Date = this.now()): Promise<void> {
    const sourcings = await this.repository.sourcings.find({
      where: { placementStatus: In(['truck_and_driver', 'memo_sent']) },
      relations: { load: true },
      take: 1000,
    });
    for (const sourcing of sourcings) {
      try {
        const fired =
          sourcing.placementStatus === 'truck_and_driver'
            ? await this.sweepDriver(sourcing, now)
            : await this.sweepMemo(sourcing, now);
        if (Object.keys(fired).length) {
          await this.repository.sourcings.update(
            { id: sourcing.id },
            { placementTimers: { ...sourcing.placementTimers, ...fired } },
          );
        }
      } catch (error) {
        console.error(`[placement] memo sweep failed for ${sourcing.id}`, error);
      }
    }
  }

  private async sweepDriver(sourcing: LsSourcingEntity, now: Date) {
    const fired: Record<string, string> = {};
    const load = sourcing.load;
    if ((load.driverName && load.driverNumber) || !load.awardedBidId) return fired;
    const award = await this.dataSource
      .getRepository(LoadBidEntity)
      .findOne({ where: { id: load.awardedBidId }, select: { id: true, decidedAt: true } });
    if (!award?.decidedAt) return fired;
    const waited = now.getTime() - award.decidedAt.getTime();
    const remindKey = `driver_remind:${award.id}`;
    if (waited >= DRIVER_REMINDER_MS && !sourcing.placementTimers[remindKey]) {
      await this.notifyParties?.({
        kind: 'driver_details_reminder',
        tenantId: sourcing.tenantId,
        loadId: sourcing.loadId,
      });
      await this.step(sourcing, null, 'driver_details.reminded', 'LS_PARTNER_BID_RECORDED', {
        by: 'auto',
      });
      fired[remindKey] = now.toISOString();
    }
    const alertKey = `driver_alert:${award.id}`;
    if (waited >= DRIVER_ALERT_MS && !sourcing.placementTimers[alertKey]) {
      await this.alert(sourcing, {
        type: 'placement.driver_details_late',
        title: `${load.code}: no driver details after 30 minutes`,
        body: 'The broker has not sent the driver. Call him, or enter the driver yourself.',
        loadId: sourcing.loadId,
        metadata: { sourcingId: sourcing.id, action: 'call_broker', tab: 'truck_and_driver' },
      });
      fired[alertKey] = now.toISOString();
    }
    return fired;
  }

  private async sweepMemo(sourcing: LsSourcingEntity, now: Date) {
    const fired: Record<string, string> = {};
    const memo = await this.dataSource.getRepository(LoadMemoEntity).findOne({
      where: { loadId: sourcing.loadId },
      order: { sentAt: 'DESC' },
    });
    if (!memo || memo.status !== 'sent') return fired;
    const left = memo.expiresAt.getTime() - now.getTime();
    // Once per memo version (a new version after a truck change keeps the original expiry).
    const key = `memo_left:${memo.id}`;
    if (left > 0 && left <= MEMO_LEFT_ALERT_MS && !sourcing.placementTimers[key]) {
      await this.alert(sourcing, {
        type: 'placement.memo_20_left',
        title: `${sourcing.load.code}: memo expires in 20 minutes`,
        body: 'The shipper was reminded (LS_N_0069). Call him if he has not answered.',
        loadId: sourcing.loadId,
        metadata: { sourcingId: sourcing.id, action: 'call_shipper', tab: 'load_memo' },
      });
      fired[key] = now.toISOString();
    }
    return fired;
  }

  // --- Helpers ---------------------------------------------------------------------------------

  /** Moves Placement's status as the memo moves, never out of a closed load. */
  private async move(sourcing: LsSourcingEntity, to: PlacementStatus): Promise<void> {
    if (sourcing.placementStatus === 'lost' || sourcing.placementStatus === 'cancelled') return;
    if (sourcing.placementStatus === to) return;
    await this.repository.updateSourcing(sourcing.id, { placementStatus: to });
  }

  /** Alerts go to the load's owner; an unclaimed load's to every Placement member. */
  private async alert(sourcing: LsSourcingEntity, notice: StaffNotice): Promise<void> {
    if (!this.staffNotifier) return;
    const sent = await this.staffNotifier.notifyUsers([sourcing.placementOwnerId], notice);
    if (!sent) await this.staffNotifier.notifyPermission([LS_PLACEMENT], notice);
  }
}
