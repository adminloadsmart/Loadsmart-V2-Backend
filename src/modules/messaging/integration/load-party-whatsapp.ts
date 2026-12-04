import { ONE_DAY_MS } from '../../../shared/utils/date-filter';
import { startOfIstDate } from '../../../shared/utils/ist-time';
import { daysBetween, originalPodPenalty } from '../../loadsmart-ops/billing-rules';
import { env } from '../../../config/env';
import { LoadEntity } from '../../loads/entities/load.entity';
import type { LoadStageHook } from '../../loads/utils/load.interface';
import { isLoadsmartLoad } from '../../loads/utils/load-stages';
import { LoadStatus } from '../../loads/utils/loads.types';
import {
  FailedCheck,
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
  POD_ISSUE_LABELS,
  DOCUMENT_ID_VARIABLE,
  DRIVER_DOCUMENT_NAMES,
  PDF_FILE_PATTERN,
  TEMPLATE_VALUE_NOT_GIVEN,
  TRACKING_CODE_PENDING,
  WHATSAPP_ANSWERABLE_LOAD_STATUSES,
} from '../messaging.constants';
import { OutboundMessageService, OutboundRecipient } from '../outbound/outbound-message.service';
import { NOTICE_TEXTS } from '../router/reply-texts';
import { TemplateKey } from '../templates/template-registry';
import type { LoadMemoEntity } from '../../loads/memo/load-memo.entity';
import type { DetailsReminderResult } from '../../loads/utils/load-memo.interface';
import {
  BidsRollupJob,
  MemoReminderJob,
  MemoReminderScheduler,
  FileLinker,
  LoadNoticeStore,
  NoticeContact,
  NoticeLoad,
  NoticeSendOptions,
  RollupScheduler,
  DetailsReminderJob,
  DetailsReminderScheduler,
} from './load-notices.interface';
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
  ) {}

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
            load_id: notice.load.code,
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
          load_id: notice.load.code,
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
        if (event.to === 'loaded') return this.papersApproved(event.tenantId, event.loadId);
        if (event.to === 'cancelled') return this.loadCancelled(event.tenantId, event.loadId);
        return;
      case 'indent_rejected':
        return this.indentRejected(event.tenantId, event.loadId, event.transporterId);
      case 'bid_rejected':
        return this.bidRejected(event.tenantId, event.loadId, event.bidId);
      case 'assigned':
        return this.bidAccepted(event.tenantId, event.loadId);
      case 'pod_uploaded':
        return this.podUploaded(event.tenantId, event.loadId);
      case 'pod_reviewed':
        if (event.decision === 'accepted') return this.podApproved(event.tenantId, event.loadId);
        return;
      default:
        return;
    }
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
          load_uuid: load.id,
          // v1's only (it is the fallback until v2 is approved).
          load_id: load.code,
        },
        { once: true },
      );
      // LS_N_0109 to every other broker who bid on the load.
      for (const bidder of await this.store.listPartnerBidders(loadId)) {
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
        tracking_code: TRACKING_CODE_PENDING,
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

  /** The shipper rejected a transporter's bid: that transporter is told (free text). Loadsmart's
   *  own bid is not passed on — the partner's rate goes back to Placement, who may quote again. */
  private async bidRejected(tenantId: string, loadId: string, bidId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const bid = await this.store.findBid(tenantId, bidId);
    if (!notice || bid?.source !== 'transporter' || !bid.transporterId) return;
    const transporter = await this.store.findTransporter(tenantId, bid.transporterId);
    if (!transporter) return;
    await this.sendText(
      notice,
      this.transporterRecipient(transporter),
      NOTICE_TEXTS.bidRejected(
        notice.load.code,
        formatRupees(bid.rate),
        notice.origin,
        notice.destination,
      ),
    );
  }

  /** The shipper (or Loadsmart's admin) cancelled or withdrew the load: every transporter and
   *  broker we messaged about it, and the driver on it, are told (free text). */
  private async loadCancelled(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    if (!notice) return;
    const text = NOTICE_TEXTS.loadCancelled(notice.load.code, notice.origin, notice.destination);
    const recipients = await this.store.listWhatsappRecipients(loadId, ['transporter']);
    for (const recipient of recipients) {
      await this.sendText(notice, this.transporterRecipient(recipient), text);
    }
    // LS_N_0118 "Load cancelled" (Placement console spec) — a template, so it reaches brokers
    // outside the 24-h window; only brokers with a bid or a truck on the load, and no load ID.
    for (const broker of await this.store.listPartnerBidders(loadId)) {
      await this.send(notice, 'LS_N_0118', this.partnerRecipient(broker), {
        origin: notice.origin,
        destination: notice.destination,
      });
    }
    // The driver on the load (a truck was already assigned) is told too.
    const { load } = notice;
    if (load.driverNumber) {
      await this.sendText(
        notice,
        {
          kind: 'driver',
          refId: load.driverId ?? load.driverNumber,
          name: load.driverName,
          phone: load.driverNumber,
        },
        text,
      );
    }
  }

  /** LS_N_0122 to the shipper's other transporters who bid (an indent has none). */
  private async notChosenTransporters(notice: NoticeLoad, chosenId: string): Promise<void> {
    const bidders = await this.store.listTransporterBidders(notice.load.tenantId, notice.load.id);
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

  /** LS_N_0130: Tracking approved the loading papers on a Loadsmart load — the driver may go.
   *  WhatsApp only when the driver isn't on the driver app (the channel rules hold it otherwise). */
  private async papersApproved(tenantId: string, loadId: string): Promise<void> {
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
        destination: notice.destination,
      },
      { once: true, driverHasApp: await this.store.driverHasApp(load.driverNumber) },
    );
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
        vehicle_no: valueOr(load.vehicleNumber),
        origin: notice.origin,
        destination: notice.destination,
        shipper_name: await this.shipperNameOf(notice),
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
        { load_id: load.code, issue_type: POD_ISSUE_LABELS[issue] ?? issue },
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
        load_id: load.code,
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
      case 'transporter_payment_recorded':
        return this.transporterPaid(notice.tenantId, notice.loadId, notice.paymentId);
      case 'document_rejected':
        return this.photoNotAccepted(
          notice.tenantId,
          notice.loadId,
          notice.documentId,
          notice.docType,
          notice.reason,
        );
      case 'original_pod_received':
        return this.originalPodReceived(notice.tenantId, notice.loadId);
      case 'bid_received':
        return this.bidsReceived(notice.tenantId, notice.loadId);
      case 'loadsmart_bid_sent':
        return this.loadsmartBidSent(notice.tenantId, notice.loadId, notice.bidId);
      case 'no_truck_yet':
        return this.noTruckYet(notice.tenantId, notice.loadId, notice.reportingAt, notice.closesAt);
      case 'truck_cancelled':
        return this.truckCancelledToDriver(notice);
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
      if (!repeat) await this.send(notice, templateKey, recipient, variables);
    }
  }

  /**
   * LS_N_0103 to the shipper user who posted the load: the first bid at once, then at most one
   * roll-up per 30 minutes — a bid inside the interval queues the roll-up for its end, and the
   * roll-up goes only if the count changed.
   */
  private async bidsReceived(tenantId: string, loadId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const load = notice?.load;
    if (!notice || !load || load.postingType !== 'market_fleet' || load.awardedBidId) return;
    if (!(WHATSAPP_ANSWERABLE_LOAD_STATUSES as readonly string[]).includes(load.status)) return;
    const user = await this.postedBy(notice);
    if (!user) return;
    const last = await this.store.lastSent(loadId, 'LS_N_0103', user.id);
    const elapsed = last ? this.now().getTime() - last.createdAt.getTime() : Infinity;
    if (elapsed < BIDS_ROLLUP_INTERVAL_MS) {
      await this.scheduleRollup({ tenantId, loadId }, BIDS_ROLLUP_INTERVAL_MS - elapsed);
      return;
    }
    const summary = await this.store.liveBidSummary(tenantId, loadId);
    if (summary.count === 0) return;
    if (last && String(last.variables?.bid_count) === String(summary.count)) return;
    await this.send(notice, 'LS_N_0103', this.shipperRecipient(user), {
      origin: notice.origin,
      destination: notice.destination,
      bid_count: String(summary.count),
      best_rate: formatRupees(summary.bestRate),
      load_uuid: load.id,
    });
  }

  /** LS_N_0067: Loadsmart's bid (new or revised) to the shipper user who posted the load; Accept,
   *  Counter and Reject on it act on the bid as that user (ShipperReplyActions). */
  private async loadsmartBidSent(tenantId: string, loadId: string, bidId: string): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const bid = await this.store.findBid(tenantId, bidId);
    if (!notice || !bid || bid.source !== 'loadsmart') return;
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

  /** LS_N_0133: the truck was cancelled after the memo — its driver is told the trip stops
   *  (WhatsApp when he isn't on the driver app). */
  private async truckCancelledToDriver(
    notice: Extract<LoadPartyNotice, { kind: 'truck_cancelled' }>,
  ): Promise<void> {
    if (!notice.driverPhone) return;
    const load = await this.store.findLoad(notice.tenantId, notice.loadId);
    if (!load) return;
    await this.send(
      load,
      'LS_N_0133',
      {
        kind: 'driver',
        refId: notice.driverId ?? notice.driverPhone,
        name: notice.driverName,
        phone: notice.driverPhone,
      },
      {
        origin: load.origin,
        destination: load.destination,
        vehicle_no: valueOr(notice.vehicleNumber),
      },
    );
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

  /** LS_N_0112: Loadsmart paid its partner — the advance or the balance, with the proof. */
  private async partnerPaid(
    tenantId: string,
    loadId: string,
    partnerPaymentId: string,
  ): Promise<void> {
    const notice = await this.store.findLoad(tenantId, loadId);
    const payment = await this.store.findPartnerPayment(partnerPaymentId);
    const partner = await this.store.findLoadPartner(loadId);
    if (!notice || !payment || !partner) return;
    const head = PARTNER_PAYMENT_HEADS[payment.paymentType];
    const headerDocument = await this.proofDocument(
      payment.proofFileKey,
      `${notice.load.code} ${head} payment proof`,
    );
    if (!headerDocument) {
      this.logger.warn(
        `[messaging] LS_N_0112 not sent for ${notice.load.code}: the payment has no proof to attach`,
      );
      return;
    }
    await this.send(
      notice,
      'LS_N_0112',
      this.partnerRecipient(partner.contact),
      {
        load_id: notice.load.code,
        vehicle_no: valueOr(notice.load.vehicleNumber),
        payment_head: head,
        net_amount: formatRupees(payment.netAmount),
        tds_amount: formatRupees(payment.tdsAmount),
        utr: valueOr(payment.utrReference),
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
      { load_id: notice.load.code },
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
