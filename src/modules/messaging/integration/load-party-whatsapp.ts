import { ONE_DAY_MS } from '../../../shared/utils/date-filter';
import { startOfIstDate } from '../../../shared/utils/ist-time';
import { daysBetween, originalPodPenalty } from '../../loadsmart-ops/billing-rules';
import { env } from '../../../config/env';
import { LoadEntity } from '../../loads/entities/load.entity';
import type { LoadStageHook } from '../../loads/utils/load.interface';
import { isLoadsmartLoad } from '../../loads/utils/load-stages';
import { LoadStatus } from '../../loads/utils/loads.types';
import type { DeliveryPointDetails } from '../../loads/utils/new-trip.interface';
import {
  FailedCheck,
  CancelledTrip,
  EwayBillAtRiskNotice,
  ChargeToApproveNotice,
  LoadPartyNotice,
  LoadPartyNotifier,
} from '../../loads/utils/load-party-notifier.interface';
import { istDateOf } from '../../loads/verification/verification-rules';
import { LoadEvent, LoadEventNotifier } from '../../notifications/notifications.interface';
import { SettingsReader } from '../../settings/settings.types';
import {
  BID_ID_VARIABLE,
  BIDS_ROLLUP_INTERVAL_MS,
  LOADSMART_CUSTOMER_LABEL,
  TRANSPORTER_ID_VARIABLE,
  FAILED_ITEM_VARIABLE,
  MEMO_ID_VARIABLE,
  MEMO_REMINDER_BEFORE_EXPIRY_MS,
  TRUCK_CHECK_REMINDER_AFTER_MS,
  DETAILS_REMINDER_AFTER_MS,
  DETAILS_REMIND_MIN_GAP_MS,
  VEHICLE_TO_BE_ADDED,
  FOLLOW_UP_DEDUPE_WINDOW_MS,
  MESSAGING_ACTORS,
  ORIGINAL_POD_PENALTY_REPEAT_DAYS,
  ORIGINAL_POD_REMINDER_DAYS_BEFORE_DUE,
  PARTNER_PAYMENT_HEADS,
  DOCUMENT_ID_VARIABLE,
  DRIVER_DOCUMENT_NAMES,
  EWB_CHECK_VARIABLE,
  CANCELLATION_ID_VARIABLE,
  CHARGE_ID_VARIABLE,
  CHARGE_STEP_VARIABLE,
  ISSUE_TYPE_LABELS,
  ADD_RECEIVER_REMINDER_BEFORE_MS,
  LOAD_CANCELLED_NO_TRUCK,
  LOADING_SLIP_REMINDER_AFTER_MS,
  SEND_POD_REMINDER_AFTER_MS,
  PDF_FILE_PATTERN,
  TEMPLATE_VALUE_NOT_GIVEN,
  TRACKING_CODE_PENDING,
  WHATSAPP_ANSWERABLE_LOAD_STATUSES,
  BIDDING_STEP_VARIABLE,
  COUNTER_OFFER_REMINDER_AFTER_MS,
  DRIVER_FORM_REMINDER_AFTER_MS,
} from '../messaging.constants';
import { OutboundMessageService, OutboundRecipient } from '../outbound/outbound-message.service';
import { renderTemplateBody, TemplateKey } from '../templates/template-registry';
import type { LoadMemoEntity } from '../../loads/memo/load-memo.entity';
import type { DetailsReminderResult } from '../../loads/utils/load-memo.interface';
import {
  BidsRollupJob,
  MemoReminderJob,
  MemoReminderScheduler,
  FileLinker,
  LoadCancelledTarget,
  LoadNoticeReminderJob,
  LoadNoticeReminderScheduler,
  LoadNoticeStore,
  ReceiverReminderHook,
  TrackingCodeLookup,
  TripEtaLookup,
  NoticeContact,
  NoticeLoad,
  NoticeSendOptions,
  RollupScheduler,
  DetailsReminderJob,
  DetailsReminderScheduler,
} from './load-notices.interface';
import { LoadBidEntity } from '../../loads/bids/load-bid.entity';
import {
  BID_LOCKED_TEXT,
  DEFAULT_MIN_BID_STEP_RUPEES,
} from '../../loads/bids/reduction/bid-reduction.constants';
import {
  maxAllowedRate,
  ordinalOf,
  positionsOf,
  reductionsLeft,
} from '../../loads/bids/reduction/bid-reduction.rules';
import { formatDueDate, formatReportingTime, formatRupees } from './offer-formatting';

const valueOr = (value: string | null | undefined): string => value || TEMPLATE_VALUE_NOT_GIVEN;

/** The IST calendar day `days` after a YYYY-MM-DD date (its start), for formatting. */
function dateAfter(isoDate: string, days: number): Date {
  return new Date(startOfIstDate(isoDate).getTime() + days * ONE_DAY_MS);
}

function fileNameOf(fileKey: string, label: string): string {
  const extension = /\.[a-z0-9]+$/i.exec(fileKey)?.[0] ?? '';
  return `${label}${extension}`;
}

/**
 * The load-flow WhatsApp notices of the catalog (LS_N_0067, 0069, 0103, 0107, 0109, 0110, 0112,
 * 0114–0117, 0121–0124, 0126, 0130): bids and the load memo to the shipper, and confirmations,
 * "not chosen", papers, payments and the original POD to the Loadsmart partner, the shipper's own
 * transporter or the driver.
 *
 * Stage moves arrive as load events (the load-event notifier, beside the in-app notifications);
 * memo, payments and the original POD as party notices from the services that record them; the
 * original POD reminders from a daily job. Every send is a template through the outbound service
 * (logged in message_log first, channel rules applied). Nothing here throws: a WhatsApp problem
 * must not fail the load step.
 */
export class LoadPartyWhatsapp {
  constructor(
    private readonly store: LoadNoticeStore,
    private readonly outbound: Pick<OutboundMessageService, 'sendTemplate' | 'sendSession'>,
    private readonly settings: SettingsReader,
    private readonly linkFile: FileLinker,
    private readonly scheduleRollup: RollupScheduler,
    private readonly logger: Pick<Console, 'error' | 'warn'> = console,
    private readonly now: () => Date = () => new Date(),
    private readonly scheduleMemoReminder?: MemoReminderScheduler,
    /** MEMO-01 again after 30 minutes without an answer — same job shape as the memo reminder. */
    private readonly scheduleTruckCheckReminder?: MemoReminderScheduler,
    /** BID-T9 30 minutes after LS_N_0121. */
    private readonly scheduleDetailsReminder?: DetailsReminderScheduler,
    /** LS_N_0132 again 3 h after arrival; LS_N_0081 again 4 h before the ETA. */
    private readonly scheduleLoadNoticeReminder?: LoadNoticeReminderScheduler,
    /** Tracking's ETA at the drop (LS_N_0080's {{eta}}, LS_N_0081's reminder time). */
    private readonly tripEta?: TripEtaLookup,
    /** The public tracking link's token, for the Track truck buttons. */
    private readonly trackingCode?: TrackingCodeLookup,
  ) {}

  /** Track truck's {{1}}. Without a link the button still needs a value, so the placeholder goes
   *  (and is logged); the message itself is never held back for it. */
  private async trackingCodeOf(tenantId: string, loadId: string): Promise<string> {
    const code = await this.trackingCode?.(tenantId, loadId);
    if (code) return code;
    this.logger.warn(`[messaging] no tracking link for load ${loadId}`);
    return TRACKING_CODE_PENDING;
  }

  private receiverReminderHook?: ReceiverReminderHook;

  /** LS_N_0081 — the in-app reminder, raised with the WhatsApp one (notifications module). */
  setReceiverReminderHook(hook: ReceiverReminderHook): void {
    this.receiverReminderHook = hook;
  }

  /** The delayed LS_N_0132 / LS_N_0081 ask (whatsapp-schedules queue). Never throws. */
  async runLoadNoticeReminder(job: LoadNoticeReminderJob): Promise<void> {
    try {
      if (job.kind === 'send_pod') await this.sendPod(job.tenantId, job.loadId);
      else if (job.kind === 'counter_offer') await this.counterOfferReminder(job);
      else if (job.kind === 'driver_form') await this.driverFormReminder(job);
      else if (job.kind === 'send_loading_slip') {
        await this.sendLoadingSlip(job.tenantId, job.loadId);
      } else await this.addReceiver(job.tenantId, job.loadId, true);
    } catch (error) {
      this.logger.error(`[messaging] ${job.kind} reminder for load ${job.loadId} failed`, error);
    }
  }

  /** Load events (LoadStageService / LoadService / LoadBidService) → the notices they trigger. */
  readonly onLoadEvent: LoadEventNotifier = async (event: LoadEvent) => {
    try {
      await this.handleLoadEvent(event);
    } catch (error) {
      this.logger.error(`[messaging] load notice for ${event.kind} failed`, error);
    }
  };

  /** LS_N_0128 "New trip" — a stage hook (LoadStageService and own-fleet posting / planning call
   *  it as a load enters Truck assigned): memo accepted, or an own-fleet load posted with its
   *  driver. Never throws. */
  readonly onStageEntered: LoadStageHook = async (load: LoadEntity, to: LoadStatus) => {
    if (to !== 'truck_assigned') return;
    try {
      await this.newTrip(load.tenantId, load.id);
    } catch (error) {
      this.logger.error(`[messaging] LS_N_0128 for load ${load.id} failed`, error);
    }
  };

  /** Memo, payments and the original POD (LoadMemoService, payments, Loadsmart ops). */
  readonly notify: LoadPartyNotifier = async (notice: LoadPartyNotice) => {
    try {
      await this.handleNotice(notice);
    } catch (error) {
      this.logger.error(`[messaging] load notice for ${notice.kind} failed`, error);
    }
  };

  /**
   * The daily original POD follow-up on Loadsmart loads: LS_N_0115 again on the reminder days
   * unless the partner has replied, LS_N_0116 from the day after the due date and every 7 days
   * after, while the original is not sent. Returns how many went out.
   */
  async runOriginalPodFollowUps(): Promise<number> {
    const now = this.now();
    const today = istDateOf(now);
    const since = new Date(now.getTime() - FOLLOW_UP_DEDUPE_WINDOW_MS);
    let sent = 0;
    for (const pod of await this.store.listAwaitedOriginalPods()) {
      try {
        const notice = await this.store.findLoad(pod.tenantId, pod.loadId);
        if (!notice || !isLoadsmartLoad(notice.load)) continue;
        const partner = await this.store.findLoadPartner(pod.loadId);
        if (!partner) continue;
        const { values } = await this.settings.forLoad(notice.load);
        const dueDays = values.originalPodDueDays;
        const days = daysBetween(pod.deliveredOn, today);
        const recipient = this.partnerRecipient(partner.contact);

        const penaltyDay =
          days > dueDays && (days - dueDays - 1) % ORIGINAL_POD_PENALTY_REPEAT_DAYS === 0;
        if (penaltyDay) {
          if (await this.store.hasSent(pod.loadId, 'LS_N_0116', partner.contact.id, since))
            continue;
          const { penalty } = originalPodPenalty(
            pod.deliveredOn,
            today,
            dueDays,
            values.originalPodPenaltyPerDay,
          );
          await this.send(notice, 'LS_N_0116', recipient, {
            lr_no: valueOr(notice.load.elrNumber),
            from_area: notice.origin,
            to_area: notice.destination,
            vehicle_no: valueOr(notice.load.vehicleNumber),
            penalty_amount: formatRupees(String(penalty)),
          });
          sent += 1;
          continue;
        }

        const reminderDays = ORIGINAL_POD_REMINDER_DAYS_BEFORE_DUE.map(
          (daysBefore) => dueDays - daysBefore,
        ).filter((day) => day > 0);
        if (!reminderDays.includes(days)) continue;
        if (await this.store.hasSent(pod.loadId, 'LS_N_0115', partner.contact.id, since)) continue;
        const deliveredFrom = startOfIstDate(pod.deliveredOn);
        if (await this.store.partnerRepliedSince(pod.loadId, partner.contact.id, deliveredFrom)) {
          continue;
        }
        await this.send(notice, 'LS_N_0115', recipient, {
          lr_no: valueOr(notice.load.elrNumber),
          from_area: notice.origin,
          to_area: notice.destination,
          vehicle_no: valueOr(notice.load.vehicleNumber),
          pod_due_date: formatDueDate(dateAfter(pod.deliveredOn, dueDays)),
        });
        sent += 1;
      } catch (error) {
        this.logger.error(
          `[messaging] original POD follow-up for load ${pod.loadId} failed`,
          error,
        );
      }
    }
    return sent;
  }

  /** The delayed LS_N_0103 roll-up (whatsapp-schedules queue). Never throws, so a failed run
   *  doesn't keep the load's job id. */
  async runBidsRollup(job: BidsRollupJob): Promise<void> {
    try {
      await this.bidsReceived(job.tenantId, job.loadId);
    } catch (error) {
      this.logger.error(`[messaging] bids roll-up for load ${job.loadId} failed`, error);
    }
  }

  // ------------------------------------------------------------------ load events

  private async handleLoadEvent(event: LoadEvent): Promise<void> {
    switch (event.kind) {
      case 'stage_changed':
        if (event.to === 'truck_assigned') return this.memoAccepted(event.tenantId, event.loadId);
        if (event.to === 'bids_received') return this.indentAccepted(event.tenantId, event.loadId);
        if (event.to === 'reached_loading') {
          return this.reachedLoading(event.tenantId, event.loadId);
        }
        if (event.to === 'loaded') {
          return this.truckLoaded(event.tenantId, event.loadId);
        }
        if (event.to === 'cancelled') return this.loadCancelled(event.tenantId, event.loadId);
        if (event.to === 'delivered_ok') return this.issueSettled(event.tenantId, event.loadId);
        return;
      case 'truck_cancelled':
        return this.truckCancelled(event);
      case 'elr_issued':
        return this.elrReady(event);
      case 'indent_rejected':
        return this.indentRejected(event.tenantId, event.loadId, event.transporterId);
      case 'bid_rejected':
        return this.bidRejected(event.tenantId, event.loadId, event.bidId);
      case 'bid_countered':
        return this.counterOffer(event.tenantId, event.loadId, event.bidId);
      case 'counter_replied':
        return this.counterReplied(event.tenantId, event.loadId, event.bidId);
      case 'bidding_closing':
        return this.biddingClosing(event.tenantId, event.loadId, event.closesAt);
      case 'bidding_closed':
        return this.biddingClosed(event.tenantId, event.loadId, event.step, event.reportingAt);
      case 'assigned':
        return this.bidAccepted(event.tenantId, event.loadId);
      case 'in_transit':
        await this.goodsOnTheWay(event.tenantId, event.loadId);
        await this.truckOnTheWay(event.tenantId, event.loadId);
        return this.addReceiver(event.tenantId, event.loadId, false);
      case 'reached_delivery_point':
        return this.truckAtDrop(event.tenantId, event.loadId);
      case 'pod_uploaded':
        if (event.byDriver) return;
        return this.podUploaded(event.tenantId, event.loadId);
      case 'pod_reviewed':
        if (event.decision === 'accepted') return this.podApproved(event.tenantId, event.loadId);
        return;
      default:
        return;
    }
  }

  /** LS_N_0080: the load entered In-transit for unloading — every shipper user, once, with the
   *  live tracking link (a placeholder code until Tracking supplies it; user, 3 Dec). */
  private async goodsOnTheWay(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice) return;
    const { load } = notice;
    const etaAt = (await this.tripEta?.(tenantId, loadId)) ?? null;
    const trackingCode = await this.trackingCodeOf(tenantId, loadId);
    for (const user of await this.store.listAccountUsersWithPhone(tenantId)) {
      await this.send(
        notice,
        'LS_N_0080',
        this.shipperRecipient(user),
        {
          lr_no: valueOr(load.elrNumber),
          vehicle_no: valueOr(load.vehicleNumber),
          origin: notice.origin,
          eta: formatReportingTime(etaAt),
          tracking_code: trackingCode,
        },
        { once: true },
      );
    }
  }

  /** LS_N_0113: the load entered In-transit for unloading — the broker (Loadsmart load) or the
   *  transporter (own transporter, indent) with the truck gets the live link, once. */
  private async truckOnTheWay(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice || notice.load.postingType === 'own_fleet') return;
    const owner = await this.truckOwnerOf(notice);
    if (!owner) return;
    await this.send(
      notice,
      'LS_N_0113',
      owner.recipient,
      {
        lr_no: valueOr(notice.load.elrNumber),
        vehicle_no: valueOr(notice.load.vehicleNumber),
        to_area: notice.destination,
        tracking_code: await this.trackingCodeOf(tenantId, loadId),
      },
      { once: true },
    );
  }

  /** LS_N_0131: where the driver unloads (from loads/alerts/delivery-point.ts) — on entering
   *  In-transit for unloading and on every change, so not `once`. WhatsApp only when the driver
   *  isn't on the driver app (the app gets the push). */
  private async deliveryPoint(
    tenantId: string,
    loadId: string,
    details: DeliveryPointDetails,
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load?.driverNumber) return;
    await this.send(
      notice,
      'LS_N_0131',
      {
        kind: 'driver',
        refId: load.driverId ?? load.driverNumber,
        name: load.driverName,
        phone: load.driverNumber,
      },
      {
        lr_no: valueOr(load.elrNumber),
        vehicle_no: valueOr(load.vehicleNumber),
        unloading_point: valueOr(details.unloadingPoint ?? notice.destination),
        receiver_name: valueOr(details.receiverName),
        receiver_phone: valueOr(details.receiverPhone),
        slot: valueOr(details.slot),
        // With no drop point on file, the drop area keeps the button valid.
        directions_destination:
          details.directionsDestination ?? encodeURIComponent(notice.destination || load.code),
      },
      { driverHasApp: await this.store.driverHasApp(load.driverNumber) },
    );
  }

  /** LS_N_0081: In-transit for unloading with no unloading contact or appointment — every shipper
   *  user is asked for the receiver, once; then again 4 h before the ETA (else the deliver-by
   *  time) while still missing, with the in-app reminder (user, 3 Dec). */
  private async addReceiver(tenantId: string, loadId: string, reminder: boolean): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load || load.status !== 'in_transit_unloading') return;
    if (load.unloadingContactPhone || load.unloadingAppointmentId) return;
    // The reminder job is one per load (its job id), so only the first ask is `once`.
    for (const user of await this.store.listAccountUsersWithPhone(tenantId)) {
      await this.send(
        notice,
        'LS_N_0081',
        this.shipperRecipient(user),
        {
          lr_no: valueOr(load.elrNumber),
          vehicle_no: valueOr(load.vehicleNumber),
          destination: notice.destination,
        },
        { once: !reminder },
      );
    }
    if (reminder) {
      await this.receiverReminderHook?.(tenantId, loadId);
      return;
    }
    const dueAt = (await this.tripEta?.(tenantId, loadId)) ?? notice.deliverByAt;
    if (!dueAt || !this.scheduleLoadNoticeReminder) return;
    const delayMs = dueAt.getTime() - ADD_RECEIVER_REMINDER_BEFORE_MS - this.now().getTime();
    await this.scheduleLoadNoticeReminder(
      { tenantId, loadId, kind: 'add_receiver' },
      Math.max(delayMs, 0),
    );
  }

  /** LS_N_0132 on arrival at the unloading point, and its 3 h reminder. */
  private async truckAtDrop(tenantId: string, loadId: string): Promise<void> {
    await this.sendPod(tenantId, loadId);
    await this.scheduleLoadNoticeReminder?.(
      { tenantId, loadId, kind: 'send_pod' },
      SEND_POD_REMINDER_AFTER_MS,
    );
  }

  /** LS_N_0132: the driver is asked for the POD while the truck is at the unloading point with
   *  none in. WhatsApp only when the driver isn't on the driver app (the app gets the push). */
  private async sendPod(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load?.driverNumber) return;
    if (load.status !== 'reached_unloading' || load.podFileKey) return;
    await this.send(
      notice,
      'LS_N_0132',
      {
        kind: 'driver',
        refId: load.driverId ?? load.driverNumber,
        name: load.driverName,
        phone: load.driverNumber,
      },
      { lr_no: valueOr(load.elrNumber), vehicle_no: valueOr(load.vehicleNumber) },
      { driverHasApp: await this.store.driverHasApp(load.driverNumber) },
    );
  }

  /** LS_N_0107 (Loadsmart's bid, to the partner behind it) / LS_N_0121 (a transporter's bid). */
  private async bidAccepted(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load?.awardedBidId || load.postingType !== 'market_fleet') return;
    const bid = await this.store.findBid(tenantId, load.awardedBidId);
    if (!bid) return;
    if (bid.source === 'loadsmart') {
      const partner = await this.store.findLoadPartner(loadId);
      if (!partner) return;
      await this.send(
        notice,
        'LS_N_0107_V2',
        this.partnerRecipient(partner.contact),
        driverDetailsVariables(notice, load, partner.partnerRate, bid.vehicleNumber),
        { once: true },
      );
      // The form reminder, 15 minutes on, if the driver details are still not in.
      await this.scheduleLoadNoticeReminder?.(
        { tenantId, loadId, kind: 'driver_form' },
        DRIVER_FORM_REMINDER_AFTER_MS,
      );
      return;
    }
    await this.rateAcceptedToTransporter(notice, bid.rate);
  }

  /** LS_N_0107 again — Placement's Remind broker, or 15 minutes after the award with no driver yet
   *  (Placement console v2). */
  private async driverDetailsReminder(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load?.awardedBidId || load.driverName) return;
    const bid = await this.store.findBid(tenantId, load.awardedBidId);
    if (bid?.source !== 'loadsmart') return;
    const partner = await this.store.findLoadPartner(loadId);
    if (!partner) return;
    await this.send(
      notice,
      'LS_N_0107_V2',
      this.partnerRecipient(partner.contact),
      driverDetailsVariables(notice, load, partner.partnerRate, bid.vehicleNumber),
    );
  }

  /** LS_N_0121 on an indent: the contracted transporter accepted it (Bids received, indent). */
  private async indentAccepted(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice || notice.load.postingType !== 'indent') return;
    await this.rateAcceptedToTransporter(notice, notice.load.freightValue);
  }

  /** LS_N_0121: the transporter's rate is accepted (or the indent) — Send details opens the
   *  truck and driver form. Once; BID-T9 follows 30 minutes later if details are still missing. */
  private async rateAcceptedToTransporter(notice: NoticeLoad, rate: string | null): Promise<void> {
    const transporter = await this.transporterOf(notice);
    if (!transporter) return;
    const recipient = this.transporterRecipient(transporter);
    if (await this.store.hasSent(notice.load.id, 'LS_N_0121', transporter.id)) return;
    await this.send(notice, 'LS_N_0121', recipient, {
      shipper_name: await this.shipperNameOf(notice),
      origin: notice.origin,
      destination: notice.destination,
      vehicle_no: notice.load.vehicleNumber ?? VEHICLE_TO_BE_ADDED,
      rate: formatRupees(rate),
    });
    await this.scheduleDetailsReminder?.(
      { tenantId: notice.load.tenantId, loadId: notice.load.id },
      DETAILS_REMINDER_AFTER_MS,
    );
  }

  /** BID-T9's automatic reminder (whatsapp-schedules queue). Never throws. */
  async runDetailsReminder(job: DetailsReminderJob): Promise<void> {
    try {
      await this.remindDetails(job.tenantId, job.loadId);
    } catch (error) {
      this.logger.error(`[messaging] details reminder for load ${job.loadId} failed`, error);
    }
  }

  /**
   * BID-T9 to the transporter on an own-transporter or indent load whose truck / driver details
   * aren't all in: what is still needed, with the Send details form. At most every 10 minutes
   * (the shipper's Remind); nothing once everything is in or the load has moved on.
   */
  readonly remindDetails = async (
    tenantId: string,
    loadId: string,
  ): Promise<DetailsReminderResult> => {
    const notice = await this.store.findLoad(tenantId, loadId);
    const { load } = notice ?? {};
    if (!notice || !load || load.status !== 'bids_received' || load.memoAcceptedAt) {
      return 'closed';
    }
    if (isLoadsmartLoad(load) || load.postingType === 'own_fleet') return 'closed';
    const transporter = await this.transporterOf(notice);
    if (!transporter) return 'closed';
    const missing = await this.store.missingDispatchItems(tenantId, load);
    if (!missing.length) return 'complete';
    const last = await this.store.lastSentAt(loadId, 'BID_T9', transporter.id);
    if (last && this.now().getTime() - last.getTime() < DETAILS_REMIND_MIN_GAP_MS) {
      return 'too_soon';
    }
    await this.send(notice, 'BID_T9', this.transporterRecipient(transporter), {
      shipper_name: await this.shipperNameOf(notice),
      origin: notice.origin,
      destination: notice.destination,
      vehicle_no: load.vehicleNumber ?? VEHICLE_TO_BE_ADDED,
      missing_items: missing.join(', '),
    });
    return 'sent';
  };

  /** LS_N_0110 (partner, Loadsmart load) / LS_N_0123 (own transporter, indent): memo accepted. */
  private async memoAccepted(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice || notice.load.postingType === 'own_fleet') return;
    const { load } = notice;
    const reportingTime = formatReportingTime(notice.reportingAt);
    if (isLoadsmartLoad(load)) {
      const partner = await this.store.findLoadPartner(loadId);
      if (!partner) return;
      await this.send(
        notice,
        'LS_N_0110_V2',
        this.partnerRecipient(partner.contact),
        {
          from_area: notice.origin,
          to_area: notice.destination,
          vehicle_no: valueOr(load.vehicleNumber),
          // The agreed rate: the broker's written proof for his loading slip.
          rate: formatRupees(partner.partnerRate),
          reporting_time: reportingTime,
          driver_name: valueOr(load.driverName),
          tracking_code: await this.trackingCodeOf(tenantId, loadId),
        },
        { once: true },
      );
      // LS_N_0109 to every other broker who bid on the load.
      for (const bidder of await this.store.listPartnerRequirementRecipients(loadId)) {
        if (bidder.id === partner.contact.id) continue;
        await this.send(
          notice,
          'LS_N_0109',
          this.partnerRecipient(bidder),
          { from_area: notice.origin, to_area: notice.destination },
          { once: true },
        );
      }
      return;
    }
    const transporter = await this.transporterOf(notice);
    if (!transporter) return;
    await this.notChosenTransporters(notice, transporter.id);
    await this.send(
      notice,
      'LS_N_0123',
      this.transporterRecipient(transporter),
      {
        shipper_name: await this.shipperNameOf(notice),
        origin: notice.origin,
        destination: notice.destination,
        vehicle_no: valueOr(load.vehicleNumber),
        reporting_time: reportingTime,
        tracking_code: await this.trackingCodeOf(tenantId, loadId),
      },
      { once: true },
    );
    // Placement console spec: "Shipper accepts an own transporter's memo: the load closes for
    // Loadsmart; brokers get LS_N_0109" — every broker who bid to Loadsmart on it.
    for (const bidder of await this.store.listPartnerBidders(loadId)) {
      await this.send(
        notice,
        'LS_N_0109',
        this.partnerRecipient(bidder),
        { from_area: notice.origin, to_area: notice.destination },
        { once: true },
      );
    }
  }

  /** NEG-03: the shipper turned down a transporter's bid (or his price in a negotiation) — that
   *  own transporter is told, once per rejected bid. Loadsmart's own bid is not passed on: the
   *  partner's rate goes back to Placement, who may quote again. */
  private async bidRejected(tenantId: string, loadId: string, bidId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const bid = await this.store.findBid(tenantId, bidId);
    if (!notice || bid?.source !== 'transporter' || !bid.transporterId) return;
    const transporter = await this.store.findTransporter(tenantId, bid.transporterId);
    if (!transporter) return;
    const earlier = await this.store.sentVariables(loadId, 'NEG_03', transporter.id);
    if (earlier.some((sent) => sent[BID_ID_VARIABLE] === bid.id)) return;
    await this.send(notice, 'NEG_03', this.transporterRecipient(transporter), {
      origin: notice.origin,
      destination: notice.destination,
      bid: formatRupees(bid.rate),
      buyer_name: await this.shipperNameOf(notice),
      // Not in the template: which bid this was for (once per rejected bid).
      [BID_ID_VARIABLE]: bid.id,
    });
  }

  /** NEG-01: the shipper's counter offer to the transporter whose bid it is. Accept offer / Send
   *  my price on it act on his live bid; a reminder follows after 15 minutes if the counter is
   *  still waiting. */
  private async counterOffer(tenantId: string, loadId: string, bidId: string): Promise<void> {
    const sent = await this.sendCounterOffer(tenantId, loadId, bidId);
    if (!sent || !this.scheduleLoadNoticeReminder) return;
    await this.scheduleLoadNoticeReminder(
      { tenantId, loadId, kind: 'counter_offer', bidId, counteredAtMs: sent.getTime() },
      COUNTER_OFFER_REMINDER_AFTER_MS,
    );
  }

  /** The LS_N_0107 form reminder: the same message again, once, while the load still has no driver
   *  and the truck memo hasn't gone (Placement calls after 30 minutes — console side). */
  private async driverFormReminder(job: LoadNoticeReminderJob): Promise<void> {
    const notice = await this.store.findLoad(job.tenantId, job.loadId);
    const load = notice?.load;
    if (!notice || !load?.awardedBidId || load.driverName || load.memoAcceptedAt) return;
    const bid = await this.store.findBid(job.tenantId, load.awardedBidId);
    const partner = await this.store.findLoadPartner(job.loadId);
    if (!bid || bid.source !== 'loadsmart' || !partner) return;
    await this.send(notice, 'LS_N_0107', this.partnerRecipient(partner.contact), {
      from_area: notice.origin,
      to_area: notice.destination,
      vehicle_no: valueOr(bid.vehicleNumber),
      rate: formatRupees(partner.partnerRate),
    });
  }

  /** The NEG-01 reminder: the same offer again, only while that counter is still unanswered. */
  private async counterOfferReminder(job: LoadNoticeReminderJob): Promise<void> {
    if (!job.bidId) return;
    const bid = await this.store.findBid(job.tenantId, job.bidId);
    if (
      !bid ||
      bid.status !== 'received' ||
      bid.counterStatus !== 'pending' ||
      bid.counteredAt?.getTime() !== job.counteredAtMs
    ) {
      return;
    }
    await this.sendCounterOffer(job.tenantId, job.loadId, job.bidId);
  }

  /** NEG-01 to the bid's transporter; when the counter was made, or null when nothing went. */
  private async sendCounterOffer(
    tenantId: string,
    loadId: string,
    bidId: string,
  ): Promise<Date | null> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const bid = await this.store.findBid(tenantId, bidId);
    if (!notice || notice.load.awardedBidId || bid?.source !== 'transporter') return null;
    if (!bid.transporterId || bid.status !== 'received') return null;
    if (bid.counterStatus !== 'pending' || !bid.counterRate || !bid.counteredAt) return null;
    const transporter = await this.store.findTransporter(tenantId, bid.transporterId);
    if (!transporter) return null;
    await this.send(notice, 'NEG_01', this.transporterRecipient(transporter), {
      shipper_name: await this.shipperNameOf(notice),
      origin: notice.origin,
      destination: notice.destination,
      bid: formatRupees(bid.rate),
      counter: formatRupees(bid.counterRate),
      // Not in the template: the bid the buttons act on.
      [BID_ID_VARIABLE]: bid.id,
    });
    return bid.counteredAt;
  }

  /** NEG-02: the transporter's own price after the shipper's counter, to the shipper user who
   *  posted the load. Accept / Counter / Reject on it act on that bid. */
  private async counterReplied(tenantId: string, loadId: string, bidId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const bid = await this.store.findBid(tenantId, bidId);
    if (!notice || notice.load.awardedBidId || bid?.source !== 'transporter') return;
    if (!bid.transporterId || bid.status !== 'received') return;
    const user = await this.postedBy(notice);
    const transporter = await this.store.findTransporter(tenantId, bid.transporterId);
    if (!user || !transporter) return;
    // His reply cleared the counter on the bid; the offer it answers is in the rate history.
    const offer = [...(bid.rateHistory ?? [])].reverse().find((step) => step.kind === 'counter');
    if (!offer) return;
    await this.send(notice, 'NEG_02', this.shipperRecipient(user), {
      transporter_name: transporter.name ?? valueOr(null),
      origin: notice.origin,
      destination: notice.destination,
      counter: formatRupees(offer.rate),
      price: formatRupees(bid.rate),
      // Not in the template: the bid the buttons act on.
      [BID_ID_VARIABLE]: bid.id,
    });
  }

  /** BID-S1: bidding closes in 15 minutes with bids in and none accepted — the shipper user who
   *  posted the load, once per load. Compare bids opens the list of bids. */
  private async biddingClosing(tenantId: string, loadId: string, closesAt: Date): Promise<void> {
    const target = await this.biddingTarget(tenantId, loadId);
    if (!target) return;
    const { notice, user, summary } = target;
    await this.send(
      notice,
      'BID_S1',
      this.shipperRecipient(user),
      {
        origin: notice.origin,
        destination: notice.destination,
        bid_count: String(summary.count),
        best_rate: formatRupees(summary.bestRate),
        close_time: formatReportingTime(closesAt),
      },
      { once: true },
    );
  }

  /** BID-S2: bidding closed with no bid accepted, at close and once more 20 minutes later. Nothing
   *  goes when there were no bids; transporters are not messaged at close. */
  private async biddingClosed(
    tenantId: string,
    loadId: string,
    step: 'close' | 'reminder',
    reportingAt: Date,
  ): Promise<void> {
    const target = await this.biddingTarget(tenantId, loadId);
    if (!target) return;
    const { notice, user, summary } = target;
    const earlier = await this.store.sentVariables(loadId, 'BID_S2', user.id);
    if (earlier.some((sent) => sent[BIDDING_STEP_VARIABLE] === step)) return;
    await this.send(notice, 'BID_S2', this.shipperRecipient(user), {
      origin: notice.origin,
      destination: notice.destination,
      bid_count: String(summary.count),
      best_rate: formatRupees(summary.bestRate),
      reporting_time: formatReportingTime(reportingAt),
      // Not in the template: which of the two sends this was.
      [BIDDING_STEP_VARIABLE]: step,
    });
  }

  /** The load, its posting shipper user and live bids for BID-S1 / BID-S2; null when the load is
   *  no longer waiting for a pick (a bid is accepted, it left Bids received) or has no bids. */
  private async biddingTarget(tenantId: string, loadId: string) {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load || load.postingType !== 'market_fleet' || load.awardedBidId) return null;
    if (load.status !== 'bids_received') return null;
    const user = await this.postedBy(notice);
    if (!user) return null;
    const summary = await this.store.liveBidSummary(tenantId, loadId);
    if (summary.count === 0) return null;
    return { notice, user, summary };
  }

  /** The shipper (or Loadsmart's admin) cancelled or withdrew the load. LS_N_0118: only the
   *  broker / transporter with the assigned truck and those who bid are told (user, 3 Dec) — not
   *  everyone who was only offered the load; once per recipient, never on own fleet. The driver
   *  gets LS_N_0133 from the 'trip_cancelled' party notice instead (user, 3 Dec). */
  private async loadCancelled(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice || notice.load.postingType === 'own_fleet') return;
    await this.loadCancelledSupply(notice);
  }

  /** LS_N_0133: the load or its truck was cancelled — the driver who was on it, once. WhatsApp
   *  only when the driver isn't on the driver app (the app gets the push). The trip carries the
   *  driver and truck from before the cancel. */
  private async tripCancelled(
    tenantId: string,
    loadId: string,
    trip: CancelledTrip,
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice) return;
    await this.send(
      notice,
      'LS_N_0133',
      {
        kind: 'driver',
        refId: trip.driverId ?? trip.driverPhone,
        name: trip.driverName,
        phone: trip.driverPhone,
      },
      { vehicle_no: valueOr(trip.vehicleNumber), origin: notice.origin },
      { once: true, driverHasApp: await this.store.driverHasApp(trip.driverPhone) },
    );
  }

  /** LS_N_0084: the e-way bill ends before the truck reaches the destination — every shipper
   *  user, at each check (12 h and 4 h before expiry; the trigger's dedupe keeps each check once). */
  private async ewayBillAtRisk(alert: EwayBillAtRiskNotice): Promise<void> {
    const notice = await this.store.findLoad(alert.tenantId, alert.loadId);
    if (!notice) return;
    const { load } = notice;
    const check = `${alert.expiresAt}-${alert.step}`;
    for (const user of await this.store.listAccountUsersWithPhone(alert.tenantId)) {
      const earlier = await this.store.sentVariables(load.id, 'LS_N_0084', user.id);
      if (earlier.some((sent) => sent[EWB_CHECK_VARIABLE] === check)) continue;
      await this.send(notice, 'LS_N_0084', this.shipperRecipient(user), {
        lr_no: valueOr(load.elrNumber),
        vehicle_no: valueOr(load.vehicleNumber),
        ewb_expiry: formatReportingTime(new Date(alert.expiresAt)),
        destination: notice.destination,
        eta: formatReportingTime(alert.etaAt ? new Date(alert.etaAt) : null),
        // Not in the template: which check this is.
        [EWB_CHECK_VARIABLE]: check,
      });
    }
  }

  /** LS_N_0078: a charge waits for the shipper — every shipper user with a phone, once per send
   *  (at once, 6 hours, the next day). The tap's charge is the message's `charge_id`. */
  private async chargeToApprove(notice: ChargeToApproveNotice): Promise<void> {
    const loadNotice = await this.store.findLoad(notice.tenantId, notice.loadId);
    if (!loadNotice) return;
    const { load } = loadNotice;
    for (const user of await this.store.listAccountUsersWithPhone(notice.tenantId)) {
      const earlier = await this.store.sentVariables(load.id, 'LS_N_0078', user.id);
      const repeat = earlier.some(
        (sent) =>
          sent[CHARGE_ID_VARIABLE] === notice.chargeId &&
          sent[CHARGE_STEP_VARIABLE] === notice.step,
      );
      if (repeat) continue;
      await this.send(loadNotice, 'LS_N_0078', this.shipperRecipient(user), {
        load_ref: load.code,
        charge_head: notice.chargeHead,
        amount: formatRupees(notice.amount),
        remark: valueOr(notice.remark),
        // Not in the template: which charge and which send this is.
        [CHARGE_ID_VARIABLE]: notice.chargeId,
        [CHARGE_STEP_VARIABLE]: notice.step,
      });
    }
  }

  /** LS_N_0125: the shipper settled the delivery issue (own transporter, indent) — the load left
   *  Delivered with issues for Delivered OK with a settlement on record. Once. */
  private async issueSettled(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load?.deliveryIssueSettledAt) return;
    if (load.route !== 'own_transporter' && load.route !== 'indent') return;
    const transporter = await this.transporterOf(notice);
    if (!transporter) return;
    await this.send(
      notice,
      'LS_N_0125',
      this.transporterRecipient(transporter),
      {
        lr_no: valueOr(load.elrNumber),
        shipper_name: await this.shipperNameOf(notice),
        vehicle_no: valueOr(load.vehicleNumber),
        issue_type: ISSUE_TYPE_LABELS[load.shortageOrDamage ?? ''] ?? TEMPLATE_VALUE_NOT_GIVEN,
        // No deduction reads "₹0" (user, 3 Dec).
        deduction_amount: formatRupees(load.deliveryIssueDeductionAmount ?? '0'),
      },
      { once: true },
    );
  }

  /** LS_N_0118 to the truck owner and every bidder, with the truck each one knows. */
  private async loadCancelledSupply(notice: NoticeLoad): Promise<void> {
    const { tenantId, id: loadId } = notice.load;
    const targets = new Map<string, LoadCancelledTarget>();
    const add = (recipient: OutboundRecipient, vehicleNumber: string | null) => {
      const key = `${recipient.kind}:${recipient.refId}`;
      if (!recipient.refId || targets.has(key)) return;
      targets.set(key, { recipient, vehicleNo: vehicleNumber || LOAD_CANCELLED_NO_TRUCK });
    };
    const owner = await this.truckOwnerOf(notice);
    if (owner) add(owner.recipient, notice.load.vehicleNumber);
    // Both kinds of bidder whatever the route: brokers bid before the load is routed to
    // Loadsmart, so a cancel before the award must reach them too (stages 1–6).
    for (const bidder of await this.store.listPartnerBidders(loadId)) {
      add(this.partnerRecipient(bidder), bidder.vehicleNumber);
    }
    for (const bidder of await this.store.listTransporterBidders(tenantId, loadId)) {
      add(this.transporterRecipient(bidder), null);
    }
    for (const { recipient, vehicleNo } of targets.values()) {
      await this.send(
        notice,
        'LS_N_0118',
        recipient,
        { from_area: notice.origin, to_area: notice.destination, vehicle_no: vehicleNo },
        { once: true },
      );
    }
  }

  /** LS_N_0122 to every other transporter who got the requirement, including those who rejected
   *  or never replied. */
  private async notChosenTransporters(notice: NoticeLoad, chosenId: string): Promise<void> {
    const bidders = await this.store.listTransporterRequirementRecipients(
      notice.load.tenantId,
      notice.load.id,
    );
    const others = bidders.filter((bidder) => bidder.id !== chosenId);
    if (others.length === 0) return;
    const shipperName = await this.shipperNameOf(notice);
    for (const bidder of others) {
      await this.send(
        notice,
        'LS_N_0122',
        this.transporterRecipient(bidder),
        { shipper_name: shipperName, origin: notice.origin, destination: notice.destination },
        { once: true },
      );
    }
  }

  /** LS_N_0128: the load's driver is told where and by when to report, once. WhatsApp only when
   *  the driver isn't on the driver app (the channel rules hold it otherwise — the app gets the
   *  push); goes even without consent. */
  private async newTrip(tenantId: string, loadId: string): Promise<void> {
    const [trip, notice] = await Promise.all([
      this.store.findNewTrip(tenantId, loadId),
      this.store.findLoad(tenantId, loadId),
    ]);
    if (!trip?.driverPhone || !notice) return;
    const { load } = notice;
    const details = trip.trip;
    const reportingTime = details.reportingAt
      ? formatReportingTime(details.reportingAt)
      : details.reportingDate;
    await this.send(
      notice,
      'LS_N_0128',
      {
        kind: 'driver',
        refId: load.driverId ?? trip.driverPhone,
        name: trip.driverName,
        phone: trip.driverPhone,
      },
      {
        vehicle_no: valueOr(load.vehicleNumber),
        loading_point: valueOr(details.loadingPoint),
        reporting_time: valueOr(reportingTime),
        loading_contact: valueOr(details.loadingContact),
        // The Get directions link's {{1}}: with no loading point on file, the pickup area (else
        // the load code) keeps the button valid.
        directions_destination:
          details.directionsDestination ?? encodeURIComponent(notice.origin || load.code),
        driver_app_id: env.driverAppPackageId,
      },
      { once: true, driverHasApp: await this.store.driverHasApp(trip.driverPhone) },
    );
  }

  /** LS_N_0074: a Loadsmart load's truck reached the loading point — every shipper user is asked
   *  for the loading papers, once. Own routes get the in-app LS_N_0075 only. */
  private async reachedLoading(tenantId: string, loadId: string): Promise<void> {
    const [notice, trip] = await Promise.all([
      this.store.findLoad(tenantId, loadId),
      this.store.findNewTrip(tenantId, loadId),
    ]);
    if (!notice || !isLoadsmartLoad(notice.load)) return;
    for (const user of await this.store.listAccountUsersWithPhone(tenantId)) {
      await this.send(
        notice,
        'LS_N_0074',
        this.shipperRecipient(user),
        {
          vehicle_no: valueOr(notice.load.vehicleNumber),
          loading_point: valueOr(trip?.trip.loadingPoint ?? notice.origin),
        },
        { once: true },
      );
    }
  }

  /** LS_N_0076: Tracking issued the e-LR (or edited it) — every shipper user with a phone gets the
   *  PDF, once per revision (a user who already got one at or after the event time is skipped, so
   *  a re-run doesn't double-send; an edit is a later event and goes again). */
  private async elrReady(event: Extract<LoadEvent, { kind: 'elr_issued' }>): Promise<void> {
    const notice = await this.store.findLoad(event.tenantId, event.loadId);
    if (!notice || !isLoadsmartLoad(notice.load)) return;
    // The template's header is the PDF: without it MSG91 would refuse the send.
    const headerDocument = await this.proofDocument(event.fileKey, `e-LR ${event.elrNumber}`);
    if (!headerDocument) return;
    for (const user of await this.store.listAccountUsersWithPhone(event.tenantId)) {
      if (await this.store.hasSent(notice.load.id, 'LS_N_0076', user.id, event.at)) continue;
      await this.send(
        notice,
        'LS_N_0076',
        this.shipperRecipient(user),
        { lr_no: event.elrNumber, vehicle_no: valueOr(notice.load.vehicleNumber) },
        { headerDocument },
      );
    }
  }

  /** LS_N_0130: Tracking approved the loading papers on a Loadsmart load (party notice from
   *  loads' PapersApprovedNotifier) — the driver may go.
   *  WhatsApp only when the driver isn't on the driver app (the channel rules hold it otherwise). */
  private async papersApproved(
    tenantId: string,
    loadId: string,
    details: DeliveryPointDetails,
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load || !isLoadsmartLoad(load) || !load.driverNumber) return;
    await this.send(
      notice,
      'LS_N_0130',
      {
        kind: 'driver',
        refId: load.driverId ?? load.driverNumber,
        name: load.driverName,
        phone: load.driverNumber,
      },
      {
        vehicle_no: valueOr(load.vehicleNumber),
        destination: valueOr(details.unloadingPoint ?? notice.destination),
        // With no drop point on file, the drop area keeps the button valid.
        directions_destination:
          details.directionsDestination ?? encodeURIComponent(notice.destination || load.code),
      },
      { once: true, driverHasApp: await this.store.driverHasApp(load.driverNumber) },
    );
  }

  /** LS_N_0111 on a Loadsmart load reaching Loaded, and its 2 h reminder. */
  private async truckLoaded(tenantId: string, loadId: string): Promise<void> {
    await this.sendLoadingSlip(tenantId, loadId);
    await this.scheduleLoadNoticeReminder?.(
      { tenantId, loadId, kind: 'send_loading_slip' },
      LOADING_SLIP_REMINDER_AFTER_MS,
    );
  }

  /** LS_N_0111: the broker is asked for the loading slip while the Loadsmart load is Loaded with
   *  none on it. The photo reply lands in the load's chat thread; Tracking attaches it. */
  private async sendLoadingSlip(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load || !isLoadsmartLoad(load) || load.status !== 'loaded') return;
    if (await this.store.hasLoadingSlip(tenantId, loadId)) return;
    const partner = await this.store.findLoadPartner(loadId);
    if (!partner) return;
    await this.send(notice, 'LS_N_0111', this.partnerRecipient(partner.contact), {
      lr_no: valueOr(load.elrNumber),
      from_area: notice.origin,
      to_area: notice.destination,
      vehicle_no: valueOr(load.vehicleNumber),
    });
  }

  /** LS_N_0124: the shipper's side uploaded the POD (own transporter, indent). */
  private async podUploaded(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load || load.postingType === 'own_fleet' || isLoadsmartLoad(load)) return;
    const transporter = await this.transporterOf(notice);
    if (!transporter) return;
    await this.send(
      notice,
      'LS_N_0124',
      this.transporterRecipient(transporter),
      {
        lr_no: valueOr(load.elrNumber),
        shipper_name: await this.shipperNameOf(notice),
        vehicle_no: valueOr(load.vehicleNumber),
        origin: notice.origin,
        destination: notice.destination,
      },
      { once: true },
    );
  }

  /** Tracking approved the POD on a Loadsmart load: LS_N_0114 when an issue is noted (balance on
   *  hold), then LS_N_0115 (send the original POD by the due date). */
  private async podApproved(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load || !isLoadsmartLoad(load)) return;
    const partner = await this.store.findLoadPartner(loadId);
    if (!partner) return;
    const recipient = this.partnerRecipient(partner.contact);
    const issue = load.shortageOrDamage;
    if (issue && issue !== 'none') {
      await this.send(
        notice,
        'LS_N_0114',
        recipient,
        {
          lr_no: valueOr(load.elrNumber),
          from_area: notice.origin,
          to_area: notice.destination,
          vehicle_no: valueOr(load.vehicleNumber),
          issue_type: ISSUE_TYPE_LABELS[issue] ?? issue,
        },
        { once: true },
      );
    }
    const { values } = await this.settings.forLoad(load);
    const deliveredOn = istDateOf(load.deliveredAt ?? this.now());
    await this.send(
      notice,
      'LS_N_0115',
      recipient,
      {
        lr_no: valueOr(load.elrNumber),
        from_area: notice.origin,
        to_area: notice.destination,
        vehicle_no: valueOr(load.vehicleNumber),
        pod_due_date: formatDueDate(dateAfter(deliveredOn, values.originalPodDueDays)),
      },
      { once: true },
    );
  }

  // ------------------------------------------------------------------ party notices

  private async handleNotice(notice: LoadPartyNotice): Promise<void> {
    switch (notice.kind) {
      case 'memo_sent':
        return this.memoSent(notice.tenantId, notice.loadId, notice.memoId);
      case 'memo_rejected':
        return this.memoRejected(notice.tenantId, notice.loadId, notice.memoId);
      case 'memo_expired':
        return this.memoExpired(notice.tenantId, notice.loadId, notice.memoId);
      case 'memo_resend_requested':
        return this.truckCheck(notice.tenantId, notice.loadId, notice.memoId, true);
      case 'partner_paid':
        return this.partnerPaid(notice.tenantId, notice.loadId, notice.partnerPaymentId);
      case 'partner_charge_paid':
        return this.partnerChargePaid(notice);
      case 'transporter_payment_recorded':
        return this.transporterPaid(notice.tenantId, notice.loadId, notice.paymentId);
      case 'invoice_issued':
        return this.invoiceIssued(notice);
      case 'payment_reminder':
        return this.paymentReminder(notice);
      case 'advance_due':
        return this.advanceDue(notice);
      case 'papers_approved':
        return this.papersApproved(notice.tenantId, notice.loadId, notice.details);
      case 'delivery_point':
        return this.deliveryPoint(notice.tenantId, notice.loadId, notice.details);
      case 'eway_bill_at_risk':
        return this.ewayBillAtRisk(notice);
      case 'charge_to_approve':
        return this.chargeToApprove(notice);
      case 'trip_cancelled':
        return this.tripCancelled(notice.tenantId, notice.loadId, notice.trip);
      case 'document_rejected':
        return this.photoNotAccepted(
          notice.tenantId,
          notice.loadId,
          notice.documentId,
          notice.docType,
          notice.reason,
        );
      case 'original_pod_sent':
        return this.originalPodSent(notice);
      case 'original_pod_received':
        return this.originalPodReceived(notice.tenantId, notice.loadId);
      case 'bid_received':
        return this.bidsReceived(notice.tenantId, notice.loadId, notice.bidId);
      case 'bid_ranked':
        return this.bidRanked(notice.tenantId, notice.loadId, notice.bidId, notice.rateChanged);
      case 'loadsmart_bid_sent':
        return this.loadsmartBidSent(notice.tenantId, notice.loadId, notice.bidId);
      case 'no_truck_yet':
        return this.noTruckYet(notice.tenantId, notice.loadId, notice.reportingAt, notice.closesAt);
      case 'truck_cancelled':
        // The driver hears LS_N_0133 from the 'trip_cancelled' notice (TruckCancellationService).
        return;
      case 'driver_details_reminder':
        return this.driverDetailsReminder(notice.tenantId, notice.loadId);
      case 'call_rate_agreed':
        return this.callRateAgreed(
          notice.tenantId,
          notice.loadId,
          notice.price,
          notice.vehicleNumber,
        );
      case 'check_failed':
        return this.checkFailed(notice.tenantId, notice.loadId, notice.failures);
    }
  }

  /** LS_N_0090: Receivables issued the invoice and ticked WhatsApp — every shipper user gets the
   *  invoice and the POD as one PDF, once each. */
  private async invoiceIssued(
    notice: Extract<LoadPartyNotice, { kind: 'invoice_issued' }>,
  ): Promise<void> {
    const loadNotice = await this.store.findLoad(notice.tenantId, notice.loadId);
    if (!loadNotice) return;
    const headerDocument = {
      link: await this.linkFile(notice.mergedFileKey),
      filename: `Invoice ${notice.invoiceNumber}.pdf`,
    };
    for (const user of await this.store.listAccountUsersWithPhone(notice.tenantId)) {
      await this.send(
        loadNotice,
        'LS_N_0090',
        this.shipperRecipient(user),
        {
          lr_no: valueOr(loadNotice.load.elrNumber),
          invoice_no: notice.invoiceNumber,
          amount: formatRupees(notice.amount),
          due_date: notice.dueDate ? formatDueDate(new Date(notice.dueDate)) : '-',
        },
        { once: true, headerDocument },
      );
    }
  }

  /** LS_N_0091: Receivables tapped Remind shipper — every shipper user gets the invoice and the
   *  POD as one PDF with a Record payment button. Not once-only: each tap is a reminder. */
  /** LS_N_0092: Payables couriered the original POD to the shipper who needs the hard copy — to
   *  the account's users with a phone, once each per load. */
  private async originalPodSent(
    notice: Extract<LoadPartyNotice, { kind: 'original_pod_sent' }>,
  ): Promise<void> {
    const loadNotice = await this.store.findLoad(notice.tenantId, notice.loadId);
    if (!loadNotice) return;
    for (const user of await this.store.listAccountUsersWithPhone(notice.tenantId)) {
      await this.send(
        loadNotice,
        'LS_N_0092',
        this.shipperRecipient(user),
        {
          lr_no: valueOr(loadNotice.load.elrNumber),
          courier_name: valueOr(notice.courierName),
          docket_no: valueOr(notice.docketNumber),
        },
        { once: true },
      );
    }
  }

  private async paymentReminder(
    notice: Extract<LoadPartyNotice, { kind: 'payment_reminder' }>,
  ): Promise<void> {
    const loadNotice = await this.store.findLoad(notice.tenantId, notice.loadId);
    if (!loadNotice) return;
    const headerDocument = {
      link: await this.linkFile(notice.mergedFileKey),
      filename: `Invoice ${notice.invoiceNumber}.pdf`,
    };
    for (const user of await this.store.listAccountUsersWithPhone(notice.tenantId)) {
      await this.send(
        loadNotice,
        'LS_N_0091',
        this.shipperRecipient(user),
        {
          lr_no: valueOr(loadNotice.load.elrNumber),
          invoice_no: notice.invoiceNumber,
          amount: formatRupees(notice.amount),
          due_date: notice.dueDate ? formatDueDate(new Date(notice.dueDate)) : '-',
        },
        { headerDocument },
      );
    }
  }

  /** LS_N_0079: Loadsmart paid the broker's advance, so every shipper user is asked to pay theirs
   *  (template ls_n_0079_advance_due; Record payment opens ls_payment_form). Sent on creation and on
   *  each Remind shipper tap, never otherwise. */
  private async advanceDue(
    notice: Extract<LoadPartyNotice, { kind: 'advance_due' }>,
  ): Promise<void> {
    const loadNotice = await this.store.findLoad(notice.tenantId, notice.loadId);
    if (!loadNotice) return;
    for (const user of await this.store.listAccountUsersWithPhone(notice.tenantId)) {
      await this.send(loadNotice, 'LS_N_0079', this.shipperRecipient(user), {
        lr_no: valueOr(loadNotice.load.elrNumber),
        amount: formatRupees(notice.amount),
        due_date: formatDueDate(new Date(notice.dueDate)),
      });
    }
  }

  /** LS_N_0108: a truck or driver failed its check — to the broker on a Loadsmart load, else the
   *  load's transporter (own transporter, indent), asking for another. Once per failed check: the
   *  same item failing for the same reason again is not sent twice. */
  private async checkFailed(
    tenantId: string,
    loadId: string,
    failures: readonly FailedCheck[],
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice || notice.load.postingType === 'own_fleet') return;
    const recipient = (await this.truckOwnerOf(notice))?.recipient;
    if (!recipient?.refId) return;
    for (const failure of failures) {
      // LS_N_0108 for the truck, LS_N_0108B for the driver: the button (form) differs.
      const templateKey = failure.kind === 'truck' ? 'LS_N_0108' : 'LS_N_0108B';
      const variables: Record<string, string> = {
        from_area: notice.origin,
        to_area: notice.destination,
        vehicle_no: valueOr(failure.vehicleNumber),
        ...(failure.kind === 'driver' ? { driver_name: valueOr(failure.driverName) } : {}),
        check_issue: failure.issue,
        // Not in the template: what failed, for the once-per-failed-check rule.
        [FAILED_ITEM_VARIABLE]: failure.item,
      };
      const earlier = await this.store.sentVariables(loadId, templateKey, recipient.refId);
      const repeat = earlier.some(
        (sent) => sent[FAILED_ITEM_VARIABLE] === failure.item && sent.check_issue === failure.issue,
      );
      if (failure.requested || !repeat) await this.send(notice, templateKey, recipient, variables);
    }
  }

  /**
   * LS_N_0103 to the shipper user who posted the load, in real time (artifact, 8 Dec: no
   * batching). Every new bid goes out; a revised bid only when it becomes the new lowest. Stops
   * once the load is awarded or bidding closes. `bidId` is absent on an old queued roll-up job,
   * which is dropped.
   */
  private async bidsReceived(tenantId: string, loadId: string, bidId?: string): Promise<void> {
    if (!bidId) return;
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load || load.postingType !== 'market_fleet' || load.awardedBidId) return;
    if (!(WHATSAPP_ANSWERABLE_LOAD_STATUSES as readonly string[]).includes(load.status)) return;
    const user = await this.postedBy(notice);
    if (!user) return;
    const summary = await this.store.liveBidSummary(tenantId, loadId);
    if (summary.count === 0) return;
    const bid = await this.store.findBid(tenantId, bidId);
    const last = await this.store.lastSent(loadId, 'LS_N_0103', user.id);
    if (last && String(last.variables?.bid_count) === String(summary.count)) {
      // No new bid: a revision counts only when it is now the lowest.
      const previousBest = Number(last.variables?.best_rate_value);
      const becameLowest =
        bid && summary.bestRate !== null && Number(bid.rate) === Number(summary.bestRate);
      if (!becameLowest || !(Number(summary.bestRate) < previousBest)) return;
    }
    await this.send(notice, 'LS_N_0103', this.shipperRecipient(user), {
      origin: notice.origin,
      destination: notice.destination,
      bid_count: String(summary.count),
      best_rate: formatRupees(summary.bestRate),
      // Not in the template: the number the revised-bid rule compares against.
      best_rate_value: String(summary.bestRate ?? ''),
    });
  }

  /**
   * BID-T4 / BID-T5 after a bid or reduction is saved (own transporters; load-flow spec §13).
   * BID-T4 confirms the bid to its bidder, with no position: a session message when his window is
   * open, else the template. BID-T5 tells every other live transporter bidder who is not the
   * lowest his position (Loadsmart's quote counts in the ranking; ties: truck number first, then
   * the earlier bid), unless he tapped No, keep my bid, his bid is locked (first bid plus 3
   * reductions) or he could not reduce by the minimum step. Only when the rate changed.
   */
  private async bidRanked(
    tenantId: string,
    loadId: string,
    bidId: string,
    rateChanged: boolean,
  ): Promise<void> {
    if (!rateChanged) return;
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load || load.postingType !== 'market_fleet' || load.awardedBidId) return;
    if (!(WHATSAPP_ANSWERABLE_LOAD_STATUSES as readonly string[]).includes(load.status)) return;
    const bids = await this.store.listReceivedBids(tenantId, loadId);
    const savedBid = bids.find((bid) => bid.id === bidId);
    if (savedBid?.source === 'transporter' && savedBid.transporterId) {
      await this.bidReceived(notice, savedBid);
    }
    const byId = new Map(bids.map((bid) => [bid.id, bid]));
    const positions = positionsOf(bids, new Date());
    for (const { bidId: rankedBidId, transporterId, position } of positions.slice(1)) {
      const bid = byId.get(rankedBidId);
      if (!bid || !transporterId || bid.source !== 'transporter') continue;
      if (bid.reduceAlertsStopped || reductionsLeft(bid.rateHistory) === 0) continue;
      const maxAllowed = maxAllowedRate(bid.rate, DEFAULT_MIN_BID_STEP_RUPEES);
      if (maxAllowed <= 0) continue;
      const transporter = await this.store.findTransporter(tenantId, transporterId);
      if (!transporter) continue;
      await this.send(
        notice,
        'BID_T5',
        this.transporterRecipient(transporter),
        {
          origin: notice.origin,
          destination: notice.destination,
          bid: formatRupees(bid.rate),
          position: ordinalOf(position),
          min_step: formatRupees(String(DEFAULT_MIN_BID_STEP_RUPEES)),
        },
        { flowData: { max_allowed: String(maxAllowed) } },
      );
    }
  }

  /** BID-T4: the confirmation to a transporter whose bid or reduction was saved. */
  private async bidReceived(notice: NoticeLoad, bid: LoadBidEntity): Promise<void> {
    const transporter = await this.store.findTransporter(notice.load.tenantId, bid.transporterId!);
    if (!transporter) return;
    const left = reductionsLeft(bid.rateHistory);
    const variables = {
      origin: notice.origin,
      destination: notice.destination,
      bid: formatRupees(bid.rate),
      reductions_left: left === 0 ? `0. ${BID_LOCKED_TEXT}` : String(left),
    };
    await this.outbound.sendSession({
      tenantId: notice.load.tenantId,
      loadId: notice.load.id,
      loadRef: notice.load.code,
      recipient: this.transporterRecipient(transporter),
      kind: 'info',
      content: { type: 'text', text: renderTemplateBody('BID_T4', variables) },
      fallbackTemplate: { templateKey: 'BID_T4', variables },
      actor: MESSAGING_ACTORS.loadNotices,
    });
  }

  /** LS_N_0067: Loadsmart's bid (new or revised) to the shipper user who posted the load; Accept,
   *  Negotiate and Reject on it act on the bid as that user (ShipperReplyActions). Held until
   *  the broker's bid has a truck number VAHAN has not failed. */
  private async loadsmartBidSent(tenantId: string, loadId: string, bidId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const bid = await this.store.findBid(tenantId, bidId);
    if (!notice || !bid || bid.source !== 'loadsmart') return;
    if (!bid.vehicleNumber || bid.truckVerified === false) return;
    const user = await this.postedBy(notice);
    if (!user) return;
    // v2 (truck number, Negotiate); the approved v1 goes out until v2 has its MSG91 name.
    await this.send(notice, 'LS_N_0067_V2', this.shipperRecipient(user), {
      origin: notice.origin,
      destination: notice.destination,
      vehicle_no: valueOr(bid.vehicleNumber),
      truck_type: notice.truckLabel,
      reporting_time: formatReportingTime(notice.reportingAt),
      price: formatRupees(bid.rate),
      // Not in the template: which bid it was, so a tap after a revised bid is told so.
      [BID_ID_VARIABLE]: bidId,
    });
  }

  /** LS_N_0138: no truck confirmed yet — to the shipper user who posted the load; Placed elsewhere
   *  / Still need it answer it (ShipperReplyActions). */
  private async noTruckYet(
    tenantId: string,
    loadId: string,
    reportingAt: Date,
    closesAt: Date,
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice) return;
    const user = await this.postedBy(notice);
    if (!user) return;
    await this.send(notice, 'LS_N_0138', this.shipperRecipient(user), {
      origin: notice.origin,
      destination: notice.destination,
      reporting_time: formatReportingTime(reportingAt),
      close_time: formatReportingTime(closesAt),
    });
  }

  /** LS_N_0137: the rate Placement recorded after a call with the shipper, to the user who posted
   *  the load. Not confirmed by me disputes it (ShipperReplyActions). */
  private async callRateAgreed(
    tenantId: string,
    loadId: string,
    price: string,
    vehicleNumber: string | null,
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice) return;
    const user = await this.postedBy(notice);
    if (!user) return;
    await this.send(notice, 'LS_N_0137', this.shipperRecipient(user), {
      origin: notice.origin,
      destination: notice.destination,
      vehicle_no: valueOr(vehicleNumber),
      price: formatRupees(price),
    });
  }

  /** The shipper user who posted the load, in the load's own tenant. */
  private async postedBy(notice: NoticeLoad): Promise<NoticeContact | null> {
    if (!notice.load.createdBy) return null;
    const user = await this.store.findUser(notice.load.createdBy);
    if (!user?.phone || user.tenantId !== notice.load.tenantId) return null;
    return user;
  }

  /** LS_N_0069: the load memo to every user on the shipper account; Accept memo / Reject memo
   *  on it answers it as that user (ShipperReplyActions). A new version is a new message. The
   *  reminder is queued for 20 minutes before it expires. */
  private async memoSent(tenantId: string, loadId: string, memoId: string): Promise<void> {
    const sent = await this.sendMemo(tenantId, loadId, memoId);
    if (!sent || !this.scheduleMemoReminder) return;
    const delayMs =
      sent.expiresAt.getTime() - MEMO_REMINDER_BEFORE_EXPIRY_MS - this.now().getTime();
    // A memo that expires within 20 minutes of going out gets no reminder.
    if (delayMs > 0) await this.scheduleMemoReminder({ tenantId, loadId, memoId }, delayMs);
  }

  /** The delayed LS_N_0069 reminder (whatsapp-schedules queue): the same message again, only
   *  while this memo version is still open — not accepted, withdrawn, replaced by a newer
   *  version or expired. Never throws, so a failed run doesn't keep the memo's job id. */
  async runMemoReminder(job: MemoReminderJob): Promise<void> {
    try {
      const memo = await this.store.findMemo(job.tenantId, job.memoId);
      if (!memo || memo.status !== 'sent' || memo.expiresAt <= this.now()) return;
      await this.sendMemo(job.tenantId, job.loadId, job.memoId);
    } catch (error) {
      this.logger.error(`[messaging] memo reminder for load ${job.loadId} failed`, error);
    }
  }

  /** LS_N_0069 to every user on the shipper account with a phone (user, 30 Nov 2026), with the
   *  memo PDF as the document header; the memo it went for, or null. The first Accept / Reject on
   *  any of them wins (the memo's compare-and-set). Each message names its memo, so a tap on an
   *  older version is told a newer memo has been sent. */
  private async sendMemo(
    tenantId: string,
    loadId: string,
    memoId: string,
  ): Promise<LoadMemoEntity | null> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const memo = await this.store.findMemo(tenantId, memoId);
    if (!notice || !memo || notice.load.memoAcceptedAt) return null;
    // The template's header is the memo PDF: without it MSG91 would refuse the send.
    const headerDocument = await this.proofDocument(
      memo.pdfFileKey,
      `Load memo ${notice.load.code}`,
    );
    if (!headerDocument) {
      this.logger.error(
        `[messaging] memo ${memo.id} on load ${loadId} has no PDF — LS_N_0069 not sent`,
      );
      return null;
    }
    const users = await this.store.listAccountUsersWithPhone(tenantId);
    if (!users.length) return null;
    const variables = {
      origin: notice.origin,
      destination: notice.destination,
      vehicle_no: valueOr(memo.vehicleNumber),
      driver_name: valueOr(memo.driverName),
      driver_phone: valueOr(memo.driverMobile),
      dl_no: valueOr(memo.driverLicenceNumber),
      price: formatRupees(memo.freightValue),
      expiry_time: formatReportingTime(memo.expiresAt),
      // Not in the template: which memo version this message is for (stale-tap check).
      [MEMO_ID_VARIABLE]: memo.id,
    };
    for (const user of users) {
      await this.send(
        notice,
        'LS_N_0069_V2',
        { kind: 'shipper_user', refId: user.id, name: user.name, phone: user.phone },
        variables,
        { headerDocument },
      );
    }
    return memo;
  }

  /** MEMO-02: the shipper rejected the load memo — the broker (Loadsmart load) or transporter
   *  (own transporter, indent) whose truck was on it is told the load is no longer available.
   *  Sent before the award comes off, so the load still names them. Once per rejected memo. */
  private async memoRejected(tenantId: string, loadId: string, memoId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const memo = await this.store.findMemo(tenantId, memoId);
    if (!notice || !memo || notice.load.postingType === 'own_fleet') return;
    const recipient = (await this.truckOwnerOf(notice))?.recipient;
    if (!recipient?.refId) return;
    const earlier = await this.store.sentVariables(loadId, 'MEMO_02', recipient.refId);
    if (earlier.some((sent) => sent[MEMO_ID_VARIABLE] === memo.id)) return;
    await this.send(notice, 'MEMO_02', recipient, {
      origin: notice.origin,
      destination: notice.destination,
      vehicle_no: valueOr(memo.vehicleNumber),
      [MEMO_ID_VARIABLE]: memo.id,
    });
  }

  /** LS_N_0100: Placement cancelled the truck — every shipper user with a phone, once per
   *  cancellation. Loadsmart loads only (the event is raised for those). */
  private async truckCancelled(
    event: Extract<LoadEvent, { kind: 'truck_cancelled' }>,
  ): Promise<void> {
    const notice = await this.store.findLoad(event.tenantId, event.loadId);
    if (!notice || notice.load.route !== 'loadsmart') return;
    for (const user of await this.store.listAccountUsersWithPhone(event.tenantId)) {
      const earlier = await this.store.sentVariables(event.loadId, 'LS_N_0100', user.id);
      if (earlier.some((sent) => sent[CANCELLATION_ID_VARIABLE] === event.cancellationId)) continue;
      await this.send(notice, 'LS_N_0100', this.shipperRecipient(user), {
        load_ref: notice.load.code,
        vehicle_no: valueOr(event.vehicleNumber),
        // Not in the template: which cancellation this message is for.
        [CANCELLATION_ID_VARIABLE]: event.cancellationId,
      });
    }
  }

  /** LS_N_0104: the contracted transporter rejected the indent and the load opened to the market —
   *  every shipper user with a phone, once per rejection. */
  private async indentRejected(
    tenantId: string,
    loadId: string,
    transporterId: string,
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice) return;
    const transporter = await this.store.findTransporter(tenantId, transporterId);
    const users = await this.store.listAccountUsersWithPhone(tenantId);
    for (const user of users) {
      const earlier = await this.store.sentVariables(loadId, 'LS_N_0104', user.id);
      if (earlier.some((sent) => sent[TRANSPORTER_ID_VARIABLE] === transporterId)) continue;
      await this.send(notice, 'LS_N_0104', this.shipperRecipient(user), {
        origin: notice.origin,
        destination: notice.destination,
        transporter_name: valueOr(transporter?.name ?? null),
        // Not in the template: which rejection this message is for.
        [TRANSPORTER_ID_VARIABLE]: transporterId,
      });
    }
  }

  /** LS_N_0070: the memo expired unanswered — every shipper user with a phone is asked if they
   *  still want the truck. Once per memo version (the expiry job can run again). */
  private async memoExpired(tenantId: string, loadId: string, memoId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const memo = await this.store.findMemo(tenantId, memoId);
    if (!notice || !memo || notice.load.memoAcceptedAt) return;
    const users = await this.store.listAccountUsersWithPhone(tenantId);
    for (const user of users) {
      const earlier = await this.store.sentVariables(loadId, 'LS_N_0070', user.id);
      if (earlier.some((sent) => sent[MEMO_ID_VARIABLE] === memo.id)) continue;
      await this.send(notice, 'LS_N_0070', this.shipperRecipient(user), {
        origin: notice.origin,
        destination: notice.destination,
        vehicle_no: valueOr(memo.vehicleNumber),
        // Not in the template: the memo this message is for (I still want the truck).
        [MEMO_ID_VARIABLE]: memo.id,
      });
    }
  }

  /**
   * MEMO-01: the shipper still wants the truck on an expired memo — its broker (Loadsmart load,
   * shown "The customer" and the broker's own rate) or transporter (the rate the shipper
   * accepted) is asked if it is still free. Again after 30 minutes without an answer.
   */
  private async truckCheck(
    tenantId: string,
    loadId: string,
    memoId: string,
    first: boolean,
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const memo = await this.store.findMemo(tenantId, memoId);
    if (!notice || !memo || notice.load.memoAcceptedAt || !notice.load.vehicleNumber) return;
    if ((await this.store.latestMemoId(tenantId, loadId)) !== memo.id) return;
    const owner = await this.truckOwnerOf(notice);
    if (!owner?.recipient.refId) return;
    if (first) {
      const earlier = await this.store.sentVariables(loadId, 'MEMO_01', owner.recipient.refId);
      if (earlier.some((sent) => sent[MEMO_ID_VARIABLE] === memo.id)) return;
    }
    await this.send(notice, 'MEMO_01', owner.recipient, {
      shipper_name: owner.isPartner ? LOADSMART_CUSTOMER_LABEL : await this.shipperNameOf(notice),
      origin: notice.origin,
      destination: notice.destination,
      vehicle_no: valueOr(memo.vehicleNumber),
      rate: formatRupees(owner.isPartner ? owner.partnerRate : memo.freightValue),
      [MEMO_ID_VARIABLE]: memo.id,
    });
    if (first && this.scheduleTruckCheckReminder) {
      await this.scheduleTruckCheckReminder(
        { tenantId, loadId, memoId },
        TRUCK_CHECK_REMINDER_AFTER_MS,
      );
    }
  }

  /** The delayed MEMO-01 reminder (whatsapp-schedules queue): sent only while the request is
   *  still unanswered — no newer memo, the truck still on the load. Never throws. */
  async runTruckCheckReminder(job: MemoReminderJob): Promise<void> {
    try {
      const memo = await this.store.findMemo(job.tenantId, job.memoId);
      if (!memo || memo.status !== 'expired' || !memo.resendRequestedAt) return;
      await this.truckCheck(job.tenantId, job.loadId, job.memoId, false);
    } catch (error) {
      this.logger.error(`[messaging] truck check reminder for load ${job.loadId} failed`, error);
    }
  }

  /** The broker (Loadsmart load) or transporter (own transporter, indent) whose truck is on the
   *  load — who MEMO-01 and MEMO-02 go to. */
  private async truckOwnerOf(notice: NoticeLoad): Promise<{
    recipient: OutboundRecipient;
    isPartner: boolean;
    partnerRate: string | null;
  } | null> {
    if (isLoadsmartLoad(notice.load)) {
      const partner = await this.store.findLoadPartner(notice.load.id);
      return partner
        ? {
            recipient: this.partnerRecipient(partner.contact),
            isPartner: true,
            partnerRate: partner.partnerRate,
          }
        : null;
    }
    const transporter = await this.transporterOf(notice);
    return transporter
      ? { recipient: this.transporterRecipient(transporter), isPartner: false, partnerRate: null }
      : null;
  }

  /** LS_N_0112: Loadsmart paid its partner — the advance (once Tracking forwards it) or the balance
   *  (when Payables records it), with the payment advice. */
  private async partnerPaid(
    tenantId: string,
    loadId: string,
    partnerPaymentId: string,
  ): Promise<void> {
    const payment = await this.store.findPartnerPayment(partnerPaymentId);
    if (!payment) return;
    await this.sendPartnerPaymentAdvice(tenantId, loadId, {
      head: PARTNER_PAYMENT_HEADS[payment.paymentType],
      netAmount: payment.netAmount,
      tdsAmount: payment.tdsAmount,
      utr: payment.utrReference,
      proofFileKey: payment.proofFileKey,
    });
  }

  /** LS_N_0112 for a charge paid now (Tracking forwarded it): {{payment_head}} is the charge's
   *  name, with no TDS on it. */
  private async partnerChargePaid(
    notice: Extract<LoadPartyNotice, { kind: 'partner_charge_paid' }>,
  ): Promise<void> {
    const charge = await this.store.findLoadCharge(notice.tenantId, notice.chargeId);
    if (!charge?.paidAt) return;
    await this.sendPartnerPaymentAdvice(notice.tenantId, notice.loadId, {
      head: notice.head,
      netAmount: charge.paidAmount ?? charge.amount,
      tdsAmount: '0',
      utr: charge.paymentUtr,
      proofFileKey: charge.paymentProofFileKey,
    });
  }

  private async sendPartnerPaymentAdvice(
    tenantId: string,
    loadId: string,
    payment: {
      head: string;
      netAmount: string;
      tdsAmount: string;
      utr: string | null;
      proofFileKey: string | null;
    },
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const partner = await this.store.findLoadPartner(loadId);
    if (!notice || !partner) return;
    const headerDocument = await this.proofDocument(
      payment.proofFileKey,
      `Payment advice ${valueOr(notice.load.elrNumber)}`,
    );
    if (!headerDocument) {
      this.logger.warn(
        `[messaging] LS_N_0112 not sent for ${notice.load.code}: the payment has no advice to attach`,
      );
      return;
    }
    await this.send(
      notice,
      'LS_N_0112',
      this.partnerRecipient(partner.contact),
      {
        lr_no: valueOr(notice.load.elrNumber),
        from_area: notice.origin,
        to_area: notice.destination,
        vehicle_no: valueOr(notice.load.vehicleNumber),
        payment_head: payment.head,
        net_amount: formatRupees(payment.netAmount),
        tds_amount: formatRupees(payment.tdsAmount),
        utr: valueOr(payment.utr),
      },
      { headerDocument },
    );
  }

  /** LS_N_0126: the shipper recorded the advance or the final payment to its own transporter.
   *  One message per payment, in the version that fits the proof: a PDF goes as the document
   *  header (_pdf), a photo or screenshot as the image header (_img), none → UTR and payment
   *  details only. */
  private async transporterPaid(
    tenantId: string,
    loadId: string,
    paymentId: string,
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const payment = await this.store.findLoadPayment(tenantId, paymentId);
    if (!notice || !payment?.transporterId || isLoadsmartLoad(notice.load)) return;
    const transporter = await this.store.findTransporter(tenantId, payment.transporterId);
    if (!transporter) return;
    const variables = {
      lr_no: valueOr(notice.load.elrNumber),
      shipper_name: await this.shipperNameOf(notice),
      vehicle_no: valueOr(notice.load.vehicleNumber),
      amount: formatRupees(payment.amount),
      utr: valueOr(payment.utrReference),
    };
    const recipient = this.transporterRecipient(transporter);
    const proof = await this.proofDocument(
      payment.proofFileKey,
      `${notice.load.code} payment proof`,
    );
    if (!proof) {
      await this.send(notice, 'LS_N_0126', recipient, variables);
      return;
    }
    if (PDF_FILE_PATTERN.test(payment.proofFileKey ?? '')) {
      await this.send(notice, 'LS_N_0126_PDF', recipient, variables, { headerDocument: proof });
      return;
    }
    await this.send(notice, 'LS_N_0126_IMG', recipient, variables, {
      headerImage: { link: proof.link },
    });
  }

  /** LS_N_0129: a paper the driver sent, or the POD, was rejected — the driver is asked to send
   *  it again. WhatsApp only when the driver isn't on the driver app (the app gets the push). One
   *  per rejection; the message names the document, so a photo reply replaces that one. */
  private async photoNotAccepted(
    tenantId: string,
    loadId: string,
    documentId: string,
    docType: string,
    reason: string,
  ): Promise<void> {
    const [notice, trip] = await Promise.all([
      this.store.findLoad(tenantId, loadId),
      this.store.findNewTrip(tenantId, loadId),
    ]);
    if (!notice || !trip?.driverPhone) return;
    const { load } = notice;
    await this.send(
      notice,
      'LS_N_0129',
      {
        kind: 'driver',
        refId: load.driverId ?? trip.driverPhone,
        name: trip.driverName,
        phone: trip.driverPhone,
      },
      {
        vehicle_no: valueOr(load.vehicleNumber),
        doc_type: DRIVER_DOCUMENT_NAMES[docType] ?? docType,
        reject_reason: valueOr(reason),
        // Not in the template: the rejected document a reply to this message replaces.
        [DOCUMENT_ID_VARIABLE]: documentId,
      },
      { driverHasApp: await this.store.driverHasApp(trip.driverPhone) },
    );
  }

  /** LS_N_0117: Payables marked the original POD received. */
  private async originalPodReceived(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const partner = await this.store.findLoadPartner(loadId);
    if (!notice || !partner) return;
    await this.send(
      notice,
      'LS_N_0117',
      this.partnerRecipient(partner.contact),
      {
        lr_no: valueOr(notice.load.elrNumber),
        from_area: notice.origin,
        to_area: notice.destination,
        vehicle_no: valueOr(notice.load.vehicleNumber),
      },
      { once: true },
    );
  }

  // ------------------------------------------------------------------ helpers

  private async send(
    notice: NoticeLoad,
    templateKey: TemplateKey,
    recipient: OutboundRecipient,
    variables: Record<string, string>,
    options: NoticeSendOptions = {},
  ): Promise<void> {
    const { load } = notice;
    if (
      options.once &&
      recipient.refId &&
      (await this.store.hasSent(load.id, templateKey, recipient.refId))
    ) {
      return;
    }
    await this.outbound.sendTemplate({
      tenantId: load.tenantId,
      loadId: load.id,
      loadRef: load.code,
      recipient,
      templateKey,
      variables,
      actor: MESSAGING_ACTORS.loadNotices,
      ...(options.headerDocument ? { headerDocument: options.headerDocument } : {}),
      ...(options.headerImage ? { headerImage: options.headerImage } : {}),
      ...(options.driverHasApp !== undefined ? { driverHasApp: options.driverHasApp } : {}),
      ...(options.flowData ? { flowData: options.flowData } : {}),
    });
  }

  /** A free-text notice: sent inside the recipient's 24-h window, logged as suppressed outside. */
  private async sendText(
    notice: NoticeLoad,
    recipient: OutboundRecipient,
    text: string,
  ): Promise<void> {
    const { load } = notice;
    await this.outbound.sendSession({
      tenantId: load.tenantId,
      loadId: load.id,
      loadRef: load.code,
      recipient,
      kind: 'info',
      content: { type: 'text', text },
      actor: MESSAGING_ACTORS.loadNotices,
    });
  }

  private async proofDocument(
    fileKey: string | null,
    label: string,
  ): Promise<{ link: string; filename: string } | null> {
    if (!fileKey) return null;
    return { link: await this.linkFile(fileKey), filename: fileNameOf(fileKey, label) };
  }

  private async transporterOf(notice: NoticeLoad): Promise<NoticeContact | null> {
    const { load } = notice;
    return load.transporterId
      ? this.store.findTransporter(load.tenantId, load.transporterId)
      : null;
  }

  private async shipperNameOf(notice: NoticeLoad): Promise<string> {
    return valueOr(await this.store.shipperName(notice.load.tenantId));
  }

  private shipperRecipient(user: NoticeContact): OutboundRecipient {
    return { kind: 'shipper_user', refId: user.id, name: user.name, phone: user.phone };
  }

  private partnerRecipient(partner: NoticeContact): OutboundRecipient {
    return { kind: 'partner', refId: partner.id, name: partner.name, phone: partner.phone };
  }

  private transporterRecipient(transporter: NoticeContact): OutboundRecipient {
    return {
      kind: 'transporter',
      refId: transporter.id,
      name: transporter.name,
      phone: transporter.phone,
    };
  }
}

/** LS_N_0107 v2's variables, plus v1's (`rate`, `from_area`, `to_area` are shared). */
function driverDetailsVariables(
  notice: { origin: string; destination: string },
  load: { vehicleNumber: string | null },
  partnerRate: string | null,
  bidVehicleNumber: string | null,
): Record<string, string> {
  return {
    from_area: notice.origin,
    to_area: notice.destination,
    vehicle_no: valueOr(bidVehicleNumber ?? load.vehicleNumber),
    rate: formatRupees(partnerRate),
  };
}
