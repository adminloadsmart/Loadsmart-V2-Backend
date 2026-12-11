import type { LoadChange } from '../loads/load-posting/utils/load-changes';
import { Brackets, DataSource, In, IsNull, LessThanOrEqual } from 'typeorm';
import { ConflictError, NotFoundError, rethrow, ValidationError } from '../../shared/errors';
import { LS_PLACEMENT } from '../../shared/constants/permissions';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { BIDDING_CLOSED_MESSAGE, bidWindowClosesAt } from '../loads/bids/bid-rules';
import { LoadEntity } from '../loads/entities/load.entity';
import { LoadBidEntity } from '../loads/bids/load-bid.entity';
import { LoadVerificationEntity } from '../loads/verification/load-verification.entity';
import { SettingsReader } from '../settings/settings.types';
import { marginView } from './placement-pricing';
import type { LsPlacementService } from './ls-placement.service';
import { LoadPostingEntity } from '../loads/load-posting/entities/load-posting.entity';
import { LsCallLogEntity } from './entities/ls-call-log.entity';
import { LsPartnerBidEntity } from './entities/ls-partner-bid.entity';
import { LsRequirementRecipientEntity } from './entities/ls-requirement-recipient.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { LsServiceBase } from './ls-base';
import { LsSourcingService } from './ls-sourcing.service';
import type { LsStaffNotifier, StaffNotice } from './ls-staff-notifier';
import { LoadsmartRepository } from './loadsmart.repository';
import type {
  BoardPartner,
  PlacementBidHook,
  PlacementBrokerMessenger,
  PartnerBidChange,
} from './loadsmart.interface';
import {
  callNeedsRateAndTruck,
  CallParty,
  CLOSE_SOON_ALERT_MS,
  cutsLeft,
  ExtendReason,
  extendedClose,
  isNewLowest,
  minStep,
  NO_TRUCK_PROMPT_MS,
  outcomesFor,
  PlacementBidSource,
  PlacementCallOutcome,
  PositionedBid,
  positionRecipients,
  stillNeedItError,
  noTruckPromptOpen,
  timerKey,
  truckNudgeWaitMs,
  UNCLAIMED_ALERT_MS,
  UNREAD_ALERT_MS,
} from './placement-bidding';
import { positionInWords, ranksById } from './placement-ranking';
import { ACTIVE_PLACEMENT_STATUSES, PlacementStatus } from './placement-status';
import { WITHDRAWN_BID_NOTE } from './loadsmart.types';

const BID_CLOSE_BEFORE_REPORTING_MS = 60 * 60 * 1000;
/** Statuses where no Loadsmart bid is with the shipper — the close-soon alert's condition. */
const NO_BID_AT_SHIPPER: readonly PlacementStatus[] = [
  'to_send',
  'no_broker_matched',
  'collecting_bids',
  'floor_approval_pending',
];
/** Statuses that still take broker bids and calls about them. */
const SOURCING_STATUSES: readonly PlacementStatus[] = [
  'to_send',
  'no_broker_matched',
  'collecting_bids',
  'with_shipper',
  'shipper_negotiating',
  'floor_approval_pending',
];
const MEMO_STATUSES: readonly PlacementStatus[] = ['memo_sent', 'memo_expired', 'memo_accepted'];

export interface PlacementCallInput {
  party: CallParty;
  /** The broker on this load, for a broker call. */
  partnerId?: string;
  /** The person spoken to, for any other party. */
  contactName?: string;
  phone?: string;
  outcome: PlacementCallOutcome;
  /** Broker calls only: the rate agreed, a trip total. */
  rate?: number;
  truckNumber?: string;
  notes?: string;
  /** 15, 30 or 60 minutes; none for no reminder. */
  callBackMinutes?: number;
}

export interface ExtendBiddingInput {
  minutes: number;
  /** Only when the shipper agreed to a later truck on a call. */
  newReportingAt?: Date;
  reason: ExtendReason;
  note?: string;
}

/** LS_N_0139 — the shipper is told in app that Placement changed the reporting time. */
export type ReportingChangedNotifier = (event: {
  tenantId: string;
  loadId: string;
  reportingAt: Date;
  closesAt: Date;
}) => Promise<void>;

/**
 * Placement console v2 bidding (spec "The placement flow" steps 4–5, "Bidding rules", "Clocks and
 * timers"): ranks and position messages after every bid, Log a call (a call rate is the broker's
 * bid, never a cut), Ask for truck number, the minimum cut, Extend bidding, the shipper editing the
 * load, the broker search, and the timers (unclaimed, unread rate request, bidding closing, call
 * back), each fired once and only while its condition still holds.
 */
/** The first note on a bid truck verified by hand (kept with the check). */
const BID_TRUCK_BY_HAND_NOTE = 'Verified by hand: Vahan could not be reached when the bid came in';

export class LsPlacementBiddingService extends LsServiceBase implements PlacementBidHook {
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

  private messenger?: PlacementBrokerMessenger;
  private settings?: SettingsReader;

  /** The load's margin settings — the Brokers and bids table's margins. */
  setSettings(settings: SettingsReader): void {
    this.settings = settings;
  }
  private staffNotifier?: Pick<LsStaffNotifier, 'notifyUsers' | 'notifyPermission'>;
  private reportingChanged?: ReportingChangedNotifier;
  /** LS_N_0138 in app (the WhatsApp half goes through the party notifier). */
  private noTruckInApp?: (event: {
    tenantId: string;
    loadId: string;
    reportingAt: Date;
    closesAt: Date;
  }) => Promise<void>;

  setNoTruckNotifier(
    notifier: (event: {
      tenantId: string;
      loadId: string;
      reportingAt: Date;
      closesAt: Date;
    }) => Promise<void>,
  ): void {
    this.noTruckInApp = notifier;
  }

  setMessenger(messenger: PlacementBrokerMessenger): void {
    this.messenger = messenger;
  }

  setStaffNotifier(notifier: Pick<LsStaffNotifier, 'notifyUsers' | 'notifyPermission'>): void {
    this.staffNotifier = notifier;
  }

  setReportingChangedNotifier(notifier: ReportingChangedNotifier): void {
    this.reportingChanged = notifier;
  }

  // --- Ranking and position messages (PlacementBidHook) --------------------------------------

  async positions(sourcingId: string): Promise<PositionedBid[]> {
    const bids = await this.liveBids(sourcingId);
    const ranks = ranksById(
      bids.map((bid) => ({
        id: bid.partnerId,
        rate: Number(bid.rate),
        withTruck: Boolean(bid.vehicleNumber) && bid.truckVerified !== false,
      })),
    );
    return bids.map((bid) => ({
      partnerId: bid.partnerId,
      rank: ranks.get(bid.partnerId) ?? bids.length,
      locked: bid.locked,
      kept: bid.kept,
    }));
  }

  async afterBid(
    sourcingId: string,
    partnerId: string,
    source: PlacementBidSource,
    before: PositionedBid[],
    change: PartnerBidChange,
  ): Promise<void> {
    const sourcing = await this.assertSourcing(sourcingId);
    const [after, bids, offer] = await Promise.all([
      this.positions(sourcingId),
      this.liveBids(sourcingId, true),
      this.sourcingService.boardOfferFor(sourcingId),
    ]);
    const bidOf = (id: string) => bids.find((bid) => bid.partnerId === id);
    const tripOf = (bid: LsPartnerBidEntity) =>
      this.tripRateOf(bid.rate, sourcing.load) ?? Number(bid.rate);
    const loadMinCut = sourcing.minCutAmount === null ? null : Number(sourcing.minCutAmount);

    if (this.messenger) {
      for (const id of positionRecipients(before, after, change.rateChanged)) {
        const bid = bidOf(id);
        const position = after.find((row) => row.partnerId === id);
        if (!bid || !position) continue;
        await this.messenger.positionUpdate(offer, partnerOf(bid), {
          bid: tripOf(bid),
          position: positionInWords(position.rank),
          minStep: minStep(loadMinCut),
          cutsLeft: cutsLeft(bid.cutsUsed),
        });
      }
      const bidder = bidOf(partnerId);
      // BID-T4: his bid or cut from WhatsApp is saved — the one confirmation he gets.
      if (source === 'whatsapp' && change.rateChanged && bidder) {
        await this.messenger.bidReceived(offer, partnerOf(bidder), {
          bid: tripOf(bidder),
          cutsLeft: cutsLeft(bidder.cutsUsed),
        });
      }
      if (source === 'call' && bidder) {
        // BID-T8: the rate Placement logged after the call, so the broker holds the same number.
        await this.messenger.callRateLogged(offer, partnerOf(bidder), { rate: tripOf(bidder) });
      }
    }

    if (isNewLowest(before, after, partnerId)) {
      const bidder = bidOf(partnerId);
      await this.step(sourcing, null, 'rank.changed', 'LS_PARTNER_BID_RECORDED', {
        lowest: partnerId,
        rate: bidder ? tripOf(bidder) : null,
      });
      await this.alert(sourcing, {
        type: before.length ? 'placement.new_lowest_bid' : 'placement.first_bid',
        title: `${sourcing.load.code}: ${before.length ? 'new lowest bid' : 'first bid'}${
          bidder ? ` ₹${tripOf(bidder).toLocaleString('en-IN')}` : ''
        }`,
        body: `${bidder?.partner.name ?? 'A broker'} is now P1. Open the load to review the bids.`,
        loadId: sourcing.loadId,
        metadata: { sourcingId, partnerId, tab: 'brokers_and_bids' },
      });
    }
  }

  // --- Log a call (ADM-PLC-021 / 022) ------------------------------------------------------

  /** "One drawer for every call on the load, any party, so nothing is logged in two places." A
   *  broker rate is saved as his bid (source Call): it re-ranks, never counts as a cut, and sends
   *  him BID-T8. A call back sets a reminder for the member. */
  async logCall(actorId: string, sourcingId: string, input: PlacementCallInput) {
    try {
      if (!outcomesFor(input.party).includes(input.outcome)) {
        throw new ValidationError(`"${input.outcome}" is not an outcome of a ${input.party} call`);
      }
      const notes = input.notes?.trim() || null;
      if (input.party === 'broker' && callNeedsRateAndTruck(input.outcome)) {
        if (input.rate === undefined || input.rate <= 0) {
          throw new ValidationError('Enter the rate he gave');
        }
        if (!input.truckNumber?.trim()) throw new ValidationError('Enter the truck number');
      }
      if (input.party !== 'broker' && input.truckNumber) {
        throw new ValidationError('A truck number is only logged on a broker call');
      }
      // A rate on a shipper call is the revised rate he agreed (LsPlacementOfferService acts on it).
      if (
        input.rate !== undefined &&
        input.party !== 'broker' &&
        !(input.party === 'shipper' && input.outcome === 'revised_rate')
      ) {
        throw new ValidationError(
          'A rate is logged only on a broker call or a revised shipper rate',
        );
      }
      const sourcing = await this.assertSourcing(sourcingId);
      if (input.party === 'driver' && !MEMO_STATUSES.includes(sourcing.placementStatus)) {
        throw new ConflictError('A driver call is logged only after the memo is sent');
      }
      const partner =
        input.party === 'broker'
          ? await this.repository.partners.findOneBy({ id: input.partnerId ?? '' })
          : null;
      if (input.party === 'broker' && !partner) throw new NotFoundError('Broker not found');

      let bid: Awaited<ReturnType<LsSourcingService['recordCallRate']>> | null = null;
      if (partner && input.party === 'broker' && (input.rate !== undefined || input.truckNumber)) {
        if (!SOURCING_STATUSES.includes(sourcing.placementStatus)) {
          throw new ConflictError("This load isn't taking broker bids any more");
        }
        let rate = input.rate;
        if (rate === undefined) {
          // A truck number with no rate goes on his live bid at its rate.
          const live = await this.sourcingService.findLivePartnerBid(sourcingId, partner.id);
          if (!live) throw new ValidationError('Give the rate with the truck number');
          rate = this.tripRateOf(live.rate, sourcing.load) ?? Number(live.rate);
        }
        bid = await this.sourcingService.recordCallRate(actorId, sourcingId, {
          partnerId: partner.id,
          rate,
          ...(input.truckNumber ? { vehicleNumber: input.truckNumber } : {}),
          ...(notes ? { note: notes } : {}),
        });
      }

      const now = this.now();
      const repo = this.dataSource.getRepository(LsCallLogEntity);
      const saved = await repo.save(
        repo.create({
          tenantId: sourcing.tenantId,
          loadId: sourcing.loadId,
          sourcingId: sourcing.id,
          calledBy: actorId,
          calledAt: now,
          contact: input.party,
          phone: partner?.phone ?? input.phone ?? null,
          partnerId: partner?.id ?? null,
          contactName: partner ? null : (input.contactName?.trim() ?? null),
          quotedRate: input.rate === undefined ? null : String(input.rate),
          truckNo: input.truckNumber?.trim().toUpperCase() ?? null,
          outcome: input.outcome,
          note: notes,
          callBackAt: input.callBackMinutes
            ? new Date(now.getTime() + input.callBackMinutes * 60_000)
            : null,
        }),
      );
      await this.step(sourcing, actorId, 'call.logged', 'LS_BROKER_CALL_LOGGED', {
        callId: saved.id,
        party: input.party,
        partnerId: partner?.id ?? null,
        partnerName: partner?.name ?? null,
        contactName: saved.contactName,
        outcome: input.outcome,
        rate: input.rate ?? null,
        truckNumber: saved.truckNo,
        notes,
        callBackAt: saved.callBackAt?.toISOString() ?? null,
      });
      return { call: saved, bid };
    } catch (error) {
      rethrow(error, 'Failed to log the call');
    }
  }

  // --- Ask for truck number (PLC-01) -------------------------------------------------------

  /** "If it has none, Placement taps Ask for truck number" — at most once every 10 minutes per
   *  broker, only while bidding is open. */
  async askTruckNumber(actorId: string, sourcingId: string, partnerId: string) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      await this.assertBiddingOpen(sourcing);
      const bid = await this.repository.partnerBids.findOne({
        where: { sourcingId, partnerId, status: 'received' },
        relations: { partner: true },
      });
      if (!bid) throw new ConflictError('This broker has no bid on the load yet');
      if (bid.vehicleNumber && bid.truckVerified !== false) {
        throw new ConflictError('This bid already has a truck number');
      }
      const wait = truckNudgeWaitMs(bid.truckAskedAt, this.now());
      if (wait > 0) {
        throw new ConflictError(`Asked already — ask again in ${Math.ceil(wait / 60_000)} min`, {
          reason: 'truck_nudge_too_soon',
          retryInMs: wait,
        });
      }
      if (!this.messenger) throw new ConflictError('WhatsApp is not set up');
      const offer = await this.sourcingService.boardOfferFor(sourcingId);
      const sent = await this.messenger.askTruckNumber(offer, partnerOf(bid), {
        rate: this.tripRateOf(bid.rate, sourcing.load) ?? Number(bid.rate),
      });
      if (sent.status !== 'sent') {
        throw new ConflictError(`Not sent: ${sent.failReason ?? 'WhatsApp refused it'}`);
      }
      const askedAt = this.now();
      await this.repository.partnerBids.update({ id: bid.id }, { truckAskedAt: askedAt });
      await this.step(sourcing, actorId, 'truck_number.asked', 'LS_PARTNER_BID_RECORDED', {
        partnerId,
        partnerName: bid.partner.name,
      });
      return { askedAt, messageLogId: sent.messageLogId };
    } catch (error) {
      rethrow(error, 'Failed to ask for the truck number');
    }
  }

  // --- Ask the broker (PLC-05) ---------------------------------------------------------------

  /** Sends PLC-05 — Placement's lower rate — to the broker behind Loadsmart's bid. Never throws
   *  on a WhatsApp failure: the result says whether it went. */
  async sendBrokerCounter(
    sourcingId: string,
    bid: LsPartnerBidEntity,
    values: { rate: number; currentRate: number },
  ): Promise<{ status: 'sent' | 'failed'; failReason: string | null }> {
    if (!this.messenger) return { status: 'failed', failReason: 'WhatsApp is not set up' };
    const offer = await this.sourcingService.boardOfferFor(sourcingId);
    const sent = await this.messenger.counterToBroker(offer, partnerOf(bid), values);
    return { status: sent.status, failReason: sent.failReason };
  }

  // --- Verify a bid's truck by hand (doc: "When Vahan is down, Verified by hand") ------------

  /** "When Vahan or Sarathi is down or has no record, Placement can mark Verified by hand with a
   *  required note." Only for a bid whose truck check couldn't run (Vahan unreachable): a truck
   *  Vahan failed stays failed. The hand check is saved like any truck check (source manual), the
   *  bid's truck counts as cleared, and Select opens on it. */
  async verifyBidTruckByHand(actorId: string, sourcingId: string, partnerId: string, note: string) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      if (!SOURCING_STATUSES.includes(sourcing.placementStatus)) {
        throw new ConflictError("This load isn't taking broker bids any more");
      }
      const bid = await this.repository.partnerBids.findOne({
        where: { sourcingId, partnerId, status: 'received' },
        relations: { partner: true },
      });
      if (!bid) throw new ConflictError('This broker has no bid on the load yet');
      if (!bid.vehicleNumber) throw new ConflictError('This bid has no truck number yet');
      if (bid.truckVerified === true) throw new ConflictError('The truck is already cleared');
      if (bid.truckVerified === false) {
        throw new ConflictError('Vahan failed this truck — ask the broker for another truck');
      }
      const text = note.trim();
      if (!text) throw new ValidationError('Note what you checked');
      const now = this.now();
      await this.dataSource.getRepository(LoadVerificationEntity).save(
        this.dataSource.getRepository(LoadVerificationEntity).create({
          tenantId: sourcing.tenantId,
          loadId: sourcing.loadId,
          bidId: null,
          subject: 'truck',
          subjectRef: bid.vehicleNumber,
          status: 'passed',
          failures: [],
          notes: [BID_TRUCK_BY_HAND_NOTE, text],
          grossVehicleWeightKg: null,
          details: { rcChecked: true, partnerBidId: bid.id },
          source: 'manual',
          verifiedBy: actorId,
          checkedAt: now,
        }),
      );
      await this.repository.partnerBids.update({ id: bid.id }, { truckVerified: true });
      await this.step(sourcing, actorId, 'truck.verified_by_hand', 'LS_PARTNER_BID_RECORDED', {
        partnerId,
        partnerName: bid.partner.name,
        truckNumber: bid.vehicleNumber,
        note: text,
      });
      return { partnerId, vehicleNumber: bid.vehicleNumber, vahan: 'hand' as const, at: now };
    } catch (error) {
      rethrow(error, 'Failed to verify the truck by hand');
    }
  }

  // --- Minimum cut -------------------------------------------------------------------------

  /** "Minimum cut: set by Placement per load." Null puts the default back (₹500 or 2% of the
   *  broker's previous rate, whichever is lower). */
  async setMinCut(actorId: string, sourcingId: string, amount: number | null) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      await this.repository.updateSourcing(sourcing.id, {
        minCutAmount: amount === null ? null : String(amount),
      });
      await this.step(sourcing, actorId, 'min_cut.set', 'LS_BID_WINDOW_EXTENDED', {
        from: sourcing.minCutAmount === null ? null : Number(sourcing.minCutAmount),
        to: amount,
      });
      return { minCutAmount: amount, default: amount === null };
    } catch (error) {
      rethrow(error, 'Failed to set the minimum cut');
    }
  }

  // --- Extend bidding (ADM-PLC-024) --------------------------------------------------------

  /** "Placement can push the close time up to the reporting time, and can also change the
   *  reporting time when the shipper agreed to it on a call." Every broker who got the request
   *  gets PLC-03; a new reporting time also goes to the shipper in app (LS_N_0139). The timers
   *  re-arm on the new close. */
  async extendBidding(actorId: string, sourcingId: string, input: ExtendBiddingInput) {
    try {
      if (input.reason === 'other' && !input.note?.trim()) {
        throw new ValidationError('Say why bidding is extended');
      }
      const sourcing = await this.assertSourcing(sourcingId);
      if (!SOURCING_STATUSES.includes(sourcing.placementStatus)) {
        throw new ConflictError("This load isn't taking bids any more");
      }
      const posting = await this.postingOf(sourcing.load);
      const now = this.now();
      const window = {
        sentAt: posting.createdAt,
        reportingAt: posting.pickupAt,
        extraMinutes: posting.bidWindowExtraMinutes,
      };
      const currentClose = bidWindowClosesAt(window);
      const reportingAt = input.newReportingAt ?? posting.pickupAt;
      if (input.newReportingAt && input.newReportingAt <= posting.pickupAt) {
        throw new ValidationError('The new reporting time must be later than the current one');
      }
      if (reportingAt <= now) throw new ConflictError("The truck's reporting time has passed");
      const closesAt = extendedClose(
        currentClose > now ? currentClose : now,
        input.minutes,
        reportingAt,
      );
      if (closesAt <= currentClose && !input.newReportingAt) {
        throw new ConflictError(
          "Bidding already runs until the truck's reporting time — it can't go any later",
        );
      }
      // The window keeps its rule (1 h before reporting, after posting); the extra minutes are
      // whatever puts the close where Placement chose.
      const base = Math.max(
        reportingAt.getTime() - BID_CLOSE_BEFORE_REPORTING_MS,
        posting.createdAt.getTime(),
      );
      const extraMinutes = Math.round((closesAt.getTime() - base) / 60_000);
      await this.dataSource.getRepository(LoadPostingEntity).update(
        { id: posting.id },
        {
          bidWindowExtraMinutes: extraMinutes,
          ...(input.newReportingAt ? { pickupAt: input.newReportingAt } : {}),
        },
      );
      await this.step(sourcing, actorId, 'bidding.extended', 'LS_BID_WINDOW_EXTENDED', {
        from: currentClose.toISOString(),
        to: closesAt.toISOString(),
        minutes: input.minutes,
        reason: input.reason,
        note: input.note?.trim() || null,
      });
      if (input.newReportingAt) {
        await this.step(sourcing, actorId, 'reporting.changed', 'LS_BID_WINDOW_EXTENDED', {
          from: posting.pickupAt.toISOString(),
          to: input.newReportingAt.toISOString(),
          agreedOnCall: true,
        });
        await this.reportingChanged?.({
          tenantId: sourcing.tenantId,
          loadId: sourcing.loadId,
          reportingAt: input.newReportingAt,
          closesAt,
        });
      }
      const told = await this.tellRecipients(sourcing, (offer, partners) =>
        this.messenger!.biddingExtended(offer, partners, { previousCloseAt: currentClose }),
      );
      return { closesAt, reportingAt, brokersTold: told };
    } catch (error) {
      rethrow(error, 'Failed to extend bidding');
    }
  }

  // --- The shipper edited the load -----------------------------------------------------------

  /** Posting hook: "Reporting time, address or truck type changed while bidding is open: bids are
   *  not marked stale; every broker who got the request gets PLC-04." Placement is alerted. */
  onLoadsEdited = async (loads: LoadEntity[], changes: LoadChange[]): Promise<void> => {
    for (const load of loads) {
      try {
        const sourcing = await this.repository.sourcings.findOneBy({ loadId: load.id });
        if (!sourcing || !SOURCING_STATUSES.includes(sourcing.placementStatus)) continue;
        const closesAt = await this.sourcingService.biddingClosesAt({ ...sourcing, load });
        if (!closesAt || this.now() >= closesAt) continue;
        const full = await this.assertSourcing(sourcing.id);
        await this.tellRecipients(full, (offer, partners) =>
          this.messenger!.loadUpdated(offer, partners, changes),
        );
        await this.step(full, null, 'load.edited', 'LS_BID_WINDOW_EXTENDED', {
          closesAt: closesAt.toISOString(),
        });
        await this.alert(full, {
          type: 'placement.load_edited',
          title: `${load.code}: the shipper edited the load`,
          body: `Changed: ${changes.map((change) => change.field.replace('_', ' ')).join(', ')}. Brokers who got the rate request were sent the update (PLC-04).`,
          loadId: load.id,
          metadata: { sourcingId: sourcing.id, tab: 'timeline' },
        });
      } catch (error) {
        console.error(`[placement] could not tell brokers about edited load ${load.id}`, error);
      }
    }
  };

  // --- The Brokers and bids table (ADM-PLC-010 / 011) ---------------------------------------

  /**
   * "One table where all broker work happens: who got the request, who bid, how they rank, which
   * truck, what margin, and the last call." One row per broker — the matched ones (with why they
   * matched) and anyone who bid or got the request. Plus the shipper's own transporters' bids
   * (read only) and what the send bar needs. Money is in trip totals.
   */
  async brokersTable(sourcingId: string, matched: MatchedBrokersResult) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      const load = sourcing.load;
      const now = this.now();
      const [bids, calls, recipients, ownBids, closesAt, settings] = await Promise.all([
        this.repository.partnerBids.find({
          where: { sourcingId, status: In(['received', 'sent', 'won']) },
          relations: { partner: true },
        }),
        this.dataSource.getRepository(LsCallLogEntity).find({
          where: { sourcingId, contact: 'broker' },
          order: { calledAt: 'DESC' },
        }),
        this.dataSource.getRepository(LsRequirementRecipientEntity).findBy({ sourcingId }),
        this.dataSource.getRepository(LoadBidEntity).find({
          where: { loadId: load.id, source: 'transporter', status: 'received' },
          relations: { transporter: true },
          order: { createdAt: 'ASC' },
        }),
        this.sourcingService.biddingClosesAt(sourcing),
        this.settings?.forLoad(load),
      ]);
      // Bid trucks Placement verified by hand while Vahan was down ("Verified by hand").
      const byHand = new Set(
        (
          await this.dataSource.getRepository(LoadVerificationEntity).find({
            where: { loadId: load.id, subject: 'truck', source: 'manual', status: 'passed' },
            select: { subjectRef: true },
          })
        ).map((check) => check.subjectRef),
      );
      const margins = {
        centralMarginPercent: settings?.values.centralMarginPercent ?? 5,
        marginFloorPercent: settings?.values.marginFloorPercent ?? -5,
      };
      const trip = (rate: string) => this.tripRateOf(rate, load) ?? Number(rate);
      const expected = load.expectedRate ?? load.freightValue;
      const shipperPrice = expected ? this.tripRateOf(String(expected), load) : null;
      const ranks = ranksById(
        bids.map((bid) => ({
          id: bid.partnerId,
          rate: trip(bid.rate),
          withTruck: Boolean(bid.vehicleNumber) && bid.truckVerified !== false,
        })),
      );
      const callers = await this.repository.staffNames([
        ...new Set(calls.map((call) => call.calledBy)),
      ]);
      const masters = new Map(
        (matched.brokers.map((row) => row.brokerId).filter(Boolean).length
          ? await this.repository.brokerMaster.findBy({
              id: In(matched.brokers.map((row) => row.brokerId).filter(Boolean) as string[]),
            })
          : []
        ).map((master) => [master.id, master]),
      );
      const withdrawn = await this.repository.partnerBids.findBy({
        sourcingId,
        status: 'withdrawn',
      });
      // Everyone on the load: matched, added, bid, or sent the request.
      const extraIds = [
        ...new Set([
          ...bids.map((bid) => bid.partnerId),
          ...withdrawn.map((bid) => bid.partnerId),
          ...recipients.map((row) => row.partnerId),
        ]),
      ].filter((id) => !matched.brokers.some((row) => row.partnerId === id));
      const extraPartners = extraIds.length
        ? await this.repository.partners.findBy({ id: In(extraIds) })
        : [];
      const people = [
        ...matched.brokers.map((row) => ({
          partnerId: row.partnerId,
          name: row.name,
          phone: row.phone,
          contactName: row.contactName,
          reasons: row.reasons,
          laneMatch: row.laneMatch ?? null,
          loadsOnLane: row.loadsOnLane,
          rating: row.rating,
          added: row.added,
          optedIn: row.brokerId ? (masters.get(row.brokerId)?.isOnWhatsapp ?? true) : true,
          whatsapp: row.whatsapp,
        })),
        ...extraPartners.map((partner) => ({
          partnerId: partner.id,
          name: partner.name,
          phone: partner.phone,
          contactName: null,
          reasons: [] as string[],
          laneMatch: null,
          loadsOnLane: 0,
          rating: null,
          added: false,
          optedIn: true,
          whatsapp: null,
        })),
      ];
      // The broker detail drawer (ADM-PLC-026): the master's own facts; "—" where none is kept.
      const partnerFacts = new Map(
        (people.length
          ? await this.repository.partners.find({
              where: { id: In(people.map((person) => person.partnerId)) },
              relations: { lanes: true, truckTypes: true },
            })
          : []
        ).map((partner) => [partner.id, partner]),
      );
      const rows = people.map((person) => {
        const bid = bids.find((row) => row.partnerId === person.partnerId) ?? null;
        const partner = partnerFacts.get(person.partnerId) ?? null;
        const send = recipients.find((row) => row.partnerId === person.partnerId) ?? null;
        const lastCall = calls.find((call) => call.partnerId === person.partnerId) ?? null;
        const rate = bid ? trip(bid.rate) : null;
        const margin =
          rate !== null && shipperPrice !== null ? marginView(shipperPrice, rate, margins) : null;
        const declined = person.whatsapp?.lastReply?.response === 'declined';
        // "WhatsApp status: Not sent, Delivered, Read 09:24, Unread 5 h · call, Not opted in ·
        // call only, Rejected."
        const whatsappStatus =
          !person.optedIn || send?.status === 'not_on_whatsapp'
            ? 'not_opted_in'
            : declined
              ? 'rejected'
              : !send
                ? 'not_sent'
                : send.status === 'failed'
                  ? 'failed'
                  : send.readAt
                    ? 'read'
                    : now.getTime() - send.createdAt.getTime() >= UNREAD_ALERT_MS
                      ? 'unread_call'
                      : send.deliveredAt
                        ? 'delivered'
                        : 'sent';
        return {
          partnerId: person.partnerId,
          name: person.name,
          phone: person.phone,
          contactName: person.contactName,
          fit: person.reasons,
          laneMatch: person.laneMatch,
          loadsOnLane: person.loadsOnLane,
          rating: person.rating,
          added: person.added,
          optedIn: person.optedIn,
          detail: partner
            ? {
                lanes: (partner.lanes ?? []).map((lane) => `${lane.fromCity} to ${lane.toCity}`),
                truckTypes: (partner.truckTypes ?? []).map((type) =>
                  [
                    type.bodyType.replace(/_/g, ' '),
                    type.capacityTons ? `${Number(type.capacityTons)} MT` : null,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                ),
                advancePercent:
                  partner.advancePercent === null ? null : Number(partner.advancePercent),
                truckerSales: partner.truckerSalesName
                  ? { name: partner.truckerSalesName, phone: partner.truckerSalesPhone }
                  : null,
                noteFromApproval: partner.noteForPlacement,
                onboardedAt: partner.createdAt,
                // Not kept yet — the drawer shows "—" (decision 13).
                memoRejections90: null,
                averageDelay: null,
              }
            : null,
          whatsapp: {
            status: whatsappStatus,
            sentAt: send?.createdAt ?? null,
            deliveredAt: send?.deliveredAt ?? null,
            readAt: send?.readAt ?? null,
            failure: person.whatsapp?.failure ?? null,
          },
          bid: bid
            ? {
                id: bid.id,
                rate,
                source: bid.source,
                at: bid.updatedAt,
                cutsUsed: bid.cutsUsed,
                cutsLeft: cutsLeft(bid.cutsUsed),
                locked: bid.locked,
                kept: bid.kept,
                status: bid.status,
                rank: ranks.get(bid.partnerId) ?? null,
                vehicleNumber: bid.vehicleNumber,
                truckVerified: bid.truckVerified,
                // "Vahan cleared", "Verified by hand", "Vahan check failed" (LS_N_0108 went to
                // him), or pending (Vahan couldn't be reached: verify by hand).
                vahan: !bid.vehicleNumber
                  ? null
                  : bid.truckVerified === true
                    ? byHand.has(bid.vehicleNumber)
                      ? 'hand'
                      : 'cleared'
                    : bid.truckVerified === false
                      ? 'failed'
                      : 'pending',
                truckAskedAt: bid.truckAskedAt,
                margin: margin ? { marginPercent: margin.percent, tone: margin.tone } : null,
              }
            : null,
          withdrawnNote: withdrawn.some((row) => row.partnerId === person.partnerId)
            ? WITHDRAWN_BID_NOTE
            : null,
          lastCall: lastCall
            ? {
                at: lastCall.calledAt,
                outcome: lastCall.outcome,
                note: lastCall.note,
                by: callers.get(lastCall.calledBy) ?? null,
              }
            : null,
        };
      });
      rows.sort(
        (a, b) =>
          (a.bid?.rank ?? Number.POSITIVE_INFINITY) - (b.bid?.rank ?? Number.POSITIVE_INFINITY) ||
          a.name.localeCompare(b.name),
      );
      const ownRates = ownBids.map((bid) => trip(bid.rate)).sort((a, b) => a - b);
      return {
        rows,
        counts: {
          sent: recipients.filter((row) => row.status === 'sent').length,
          read: recipients.filter((row) => row.readAt).length,
          bids: bids.length,
        },
        biddingOpen: closesAt ? now < closesAt : true,
        biddingClosesAt: closesAt,
        shipperPrice,
        settings: margins,
        minCut: {
          amount: sourcing.minCutAmount === null ? null : Number(sourcing.minCutAmount),
        },
        // "Shipper's own transporters on this load … Read only." Ranked lowest first, so the
        // send bar can say where Loadsmart's price would sit.
        ownTransporterBids: ownBids.map((bid) => ({
          id: bid.id,
          transporter: bid.transporter?.name ?? null,
          rate: trip(bid.rate),
          vehicleNumber: bid.vehicleNumber,
          at: bid.createdAt,
          rank: ownRates.indexOf(trip(bid.rate)) + 1,
        })),
      };
    } catch (error) {
      rethrow(error, 'Failed to read the brokers and bids');
    }
  }

  // --- No truck yet: the shipper's answers (LS_N_0138, WhatsApp or app) ----------------------

  /** What the shipper's load page asks him about (Placement console v2, shipper app): the rate
   *  agreed on a call (LS_N_0137 — Not confirmed by me until the memo is accepted) and whether
   *  the No truck yet prompt (LS_N_0138) is waiting for his answer. Trip totals. */
  async shipperPrompts(tenantId: string, loadId: string) {
    const sourcing = await this.repository.findSourcingByLoad(loadId);
    if (!sourcing || sourcing.tenantId !== tenantId) return { callRate: null, noTruck: null };
    const load = sourcing.load;
    const memoAccepted = Boolean(load.memoAcceptedAt);
    const callRate = sourcing.callRateAt
      ? {
          price:
            sourcing.callRate === null
              ? null
              : (this.tripRateOf(sourcing.callRate, load) ?? Number(sourcing.callRate)),
          at: sourcing.callRateAt,
          disputedAt: sourcing.callRateDisputedAt,
          memoAccepted,
          canDispute: !memoAccepted && !sourcing.callRateDisputedAt,
        }
      : null;
    const posting =
      load.postingType === 'market_fleet' && load.postingId
        ? await this.dataSource.getRepository(LoadPostingEntity).findOneBy({ id: load.postingId })
        : null;
    const closesAt = posting
      ? bidWindowClosesAt({
          sentAt: posting.createdAt,
          reportingAt: posting.pickupAt,
          extraMinutes: posting.bidWindowExtraMinutes,
        })
      : null;
    const open = noTruckPromptOpen({
      timers: sourcing.placementTimers ?? {},
      closesAt,
      memoAccepted,
      active: (ACTIVE_PLACEMENT_STATUSES as readonly string[]).includes(sourcing.placementStatus),
    });
    return {
      callRate,
      noTruck: open && posting ? { reportingAt: posting.pickupAt, closesAt } : null,
    };
  }

  /** "Placed elsewhere: Loadsmart stops working the load; the console shows Lost (Placed
   *  elsewhere)." No message to anyone. */
  async placedElsewhere(
    tenantId: string,
    loadId: string,
    userId: string,
  ): Promise<'stopped' | 'already_closed'> {
    const sourcing = await this.repository.findSourcingByLoad(loadId);
    if (!sourcing || sourcing.tenantId !== tenantId) return 'already_closed';
    if (
      !(ACTIVE_PLACEMENT_STATUSES as readonly string[]).includes(sourcing.placementStatus) ||
      sourcing.load.memoAcceptedAt
    ) {
      return 'already_closed';
    }
    const now = this.now();
    await this.repository.updateSourcing(sourcing.id, {
      status: 'lost',
      placementStatus: 'lost',
      lostReasonCode: 'placed_elsewhere',
      lostNote: 'The shipper answered Placed elsewhere on No truck yet',
      lostAt: now,
      lostBy: null,
    });
    await this.step(sourcing, userId, 'no_truck.answered', 'LS_SOURCING_LOST', {
      answer: 'placed_elsewhere',
    });
    await this.step(sourcing, userId, 'load.lost', 'LS_SOURCING_LOST', {
      reasonCode: 'placed_elsewhere',
      by: 'shipper',
    });
    await this.alert(sourcing, {
      type: 'placement.no_truck_answered',
      title: `${sourcing.load.code}: shipper placed it elsewhere`,
      body: 'He answered Placed elsewhere on No truck yet. The load is Lost.',
      loadId,
      metadata: { sourcingId: sourcing.id, answer: 'placed_elsewhere' },
    });
    return 'stopped';
  }

  /** "Still need it: … a new reporting time. Saving reopens bidding (close = new reporting time
   *  minus 1 hour) and brokers get PLC-04." The status goes back to Collecting bids. */
  async stillNeedIt(
    tenantId: string,
    loadId: string,
    userId: string,
    reportingAt: Date,
  ): Promise<{ outcome: 'reopened'; reportingAt: Date } | { outcome: 'already_closed' }> {
    const sourcing = await this.repository.findSourcingByLoad(loadId);
    if (!sourcing || sourcing.tenantId !== tenantId) return { outcome: 'already_closed' };
    if (!SOURCING_STATUSES.includes(sourcing.placementStatus) || sourcing.load.memoAcceptedAt) {
      return { outcome: 'already_closed' };
    }
    const error = stillNeedItError(reportingAt, this.now());
    if (error) throw new ValidationError(error);
    const posting = await this.postingOf(sourcing.load);
    await this.dataSource
      .getRepository(LoadPostingEntity)
      .update({ id: posting.id }, { pickupAt: reportingAt, bidWindowExtraMinutes: 0 });
    const closesAt = bidWindowClosesAt({
      sentAt: posting.createdAt,
      reportingAt,
      extraMinutes: 0,
    });
    if (!['to_send', 'no_broker_matched'].includes(sourcing.placementStatus)) {
      await this.repository.updateSourcing(sourcing.id, { placementStatus: 'collecting_bids' });
    }
    await this.step(sourcing, userId, 'no_truck.answered', 'LS_BID_WINDOW_EXTENDED', {
      answer: 'still_need_it',
      reportingAt: reportingAt.toISOString(),
    });
    await this.step(sourcing, userId, 'bidding.reopened', 'LS_BID_WINDOW_EXTENDED', {
      from: posting.pickupAt.toISOString(),
      reportingAt: reportingAt.toISOString(),
      closesAt: closesAt.toISOString(),
    });
    const told = await this.tellRecipients(sourcing, (offer, partners) =>
      this.messenger!.loadUpdated(offer, partners, [
        { field: 'reporting_time', previous: posting.pickupAt },
      ]),
    );
    await this.alert(sourcing, {
      type: 'placement.no_truck_answered',
      title: `${sourcing.load.code}: shipper still needs the truck`,
      body: `New reporting time; bidding is open again. ${told} broker${told === 1 ? '' : 's'} told (PLC-04).`,
      loadId,
      metadata: { sourcingId: sourcing.id, answer: 'still_need_it', tab: 'brokers_and_bids' },
    });
    return { outcome: 'reopened', reportingAt };
  }

  // --- Add broker search (ADM-PLC-025) -------------------------------------------------------

  /** "Search onboarded brokers by name, person, city, lane or phone. Only onboarded brokers;
   *  nobody can be created here." Each result shows its fit, WhatsApp opt-in, loads placed and
   *  rating; brokers already on the load are shown but can't be ticked. */
  async searchBrokers(sourcingId: string, q: string) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      const term = `%${q.trim().toLowerCase()}%`;
      const brokers = await this.repository.brokerMaster
        .createQueryBuilder('b')
        .where("b.status = 'approved'")
        .andWhere(
          new Brackets((where) =>
            where
              .where('lower(b.truckerCompany) LIKE :term', { term })
              .orWhere('lower(b.truckerName) LIKE :term', { term })
              .orWhere('b.phone LIKE :term', { term })
              .orWhere('lower(b.base) LIKE :term', { term })
              .orWhere('lower(b.laneOrigin) LIKE :term', { term })
              .orWhere("lower(array_to_string(b.laneDestinations, ',')) LIKE :term", { term }),
          ),
        )
        .orderBy('b.truckerCompany', 'ASC')
        .limit(25)
        .getMany();
      const [matched, partners, recipients, ratings] = await Promise.all([
        this.placementMatches(sourcingId),
        brokers.length
          ? this.repository.partners.findBy({ brokerId: In(brokers.map((broker) => broker.id)) })
          : Promise.resolve([]),
        this.dataSource.getRepository(LsRequirementRecipientEntity).findBy({ sourcingId }),
        this.repository.partnerRatings(),
      ]);
      const onLoad = new Set([
        ...recipients.map((recipient) => recipient.partnerId),
        ...(await this.repository.sourcingBrokers.findBy({ sourcingId })).map(
          (row) => row.partnerId,
        ),
      ]);
      return {
        biddingOpen: await this.isBiddingOpen(sourcing),
        results: brokers.map((broker) => {
          const partner = partners.find((row) => row.brokerId === broker.id) ?? null;
          const match = partner ? matched.get(partner.id) : undefined;
          return {
            brokerId: broker.id,
            partnerId: partner?.id ?? null,
            name: broker.truckerCompany,
            contactName: broker.truckerName,
            phone: broker.phone,
            base: broker.base,
            lanes: [broker.laneOrigin, ...broker.laneDestinations].filter(Boolean),
            fit: match === 'lane' ? 'lane_claimed' : match === 'en_route' ? 'state_lane' : 'other',
            whatsappOptIn: broker.isOnWhatsapp,
            loadsPlaced: broker.loadsLast30Days,
            rating:
              (partner && ratings.get(partner.id)) ??
              (broker.rating ? Number(broker.rating) : null),
            onLoad: partner ? onLoad.has(partner.id) : false,
          };
        }),
      };
    } catch (error) {
      rethrow(error, 'Failed to search brokers');
    }
  }

  // --- Timers ----------------------------------------------------------------------------------

  /**
   * The minute sweep (placement-timers queue). Each timer re-checks its condition and fires once:
   *  - unclaimed 10 minutes after posting → every Placement member;
   *  - a rate request unread 30 minutes after it went → the owner (the broker is on the call list);
   *  - bidding closes in 15 minutes with no Loadsmart bid at the shipper → the owner;
   *  - bidding closed → the event on the timeline;
   *  - a call-back reminder is due → the member who logged the call.
   */
  async sweep(): Promise<void> {
    const now = this.now();
    const sourcings = await this.repository.sourcings.find({
      where: { placementStatus: In([...ACTIVE_PLACEMENT_STATUSES]) },
      relations: { load: { posting: true } },
      take: 2000,
    });
    for (const sourcing of sourcings) {
      try {
        await this.sweepLoad(sourcing, now);
      } catch (error) {
        console.error(`[placement] timer sweep failed for ${sourcing.id}`, error);
      }
    }
    await this.sweepUnread(now);
    await this.sweepCallBacks(now);
  }

  private async sweepLoad(sourcing: LsSourcingEntity, now: Date): Promise<void> {
    const fired: Record<string, string> = {};
    const posting = sourcing.load.posting;
    const postedAt = sourcing.postedAt ?? posting?.createdAt ?? null;
    if (
      !sourcing.placementOwnerId &&
      postedAt &&
      now.getTime() - postedAt.getTime() >= UNCLAIMED_ALERT_MS &&
      !sourcing.placementTimers[timerKey('unclaimed')]
    ) {
      await this.staffNotifier?.notifyPermission([LS_PLACEMENT], {
        type: 'placement.unclaimed',
        title: `${sourcing.load.code}: unclaimed for 10 minutes`,
        body: 'Nobody has claimed this load yet. Claim it to start working it.',
        loadId: sourcing.loadId,
        metadata: { sourcingId: sourcing.id, action: 'claim' },
      });
      await this.step(sourcing, null, 'load.unclaimed_alert', 'LS_PLACEMENT_ASSIGNED', {});
      fired[timerKey('unclaimed')] = now.toISOString();
    }
    const closesAt = posting
      ? bidWindowClosesAt({
          sentAt: posting.createdAt,
          reportingAt: posting.pickupAt,
          extraMinutes: posting.bidWindowExtraMinutes,
        })
      : null;
    if (closesAt) {
      const left = closesAt.getTime() - now.getTime();
      const soonKey = timerKey('close_soon', closesAt);
      if (
        left > 0 &&
        left <= CLOSE_SOON_ALERT_MS &&
        NO_BID_AT_SHIPPER.includes(sourcing.placementStatus) &&
        !sourcing.placementTimers[soonKey]
      ) {
        await this.alert(sourcing, {
          type: 'placement.closing_no_bid',
          title: `${sourcing.load.code}: bidding closes in 15 minutes`,
          body: 'No Loadsmart bid is with the shipper yet. Send one, or extend bidding.',
          loadId: sourcing.loadId,
          metadata: { sourcingId: sourcing.id, tab: 'brokers_and_bids' },
        });
        fired[soonKey] = now.toISOString();
      }
      // LS_N_0138: "15 minutes before bidding closes, if no memo is accepted, the shipper gets No
      // truck yet" — on WhatsApp and in app. Once per close time (a reopen re-arms it).
      const noTruckKey = timerKey('no_truck', closesAt);
      if (
        left > 0 &&
        left <= NO_TRUCK_PROMPT_MS &&
        !sourcing.load.memoAcceptedAt &&
        !sourcing.placementTimers[noTruckKey]
      ) {
        const reportingAt = posting!.pickupAt;
        await this.notifyParties?.({
          kind: 'no_truck_yet',
          tenantId: sourcing.tenantId,
          loadId: sourcing.loadId,
          reportingAt,
          closesAt,
        });
        await this.noTruckInApp?.({
          tenantId: sourcing.tenantId,
          loadId: sourcing.loadId,
          reportingAt,
          closesAt,
        });
        await this.step(sourcing, null, 'no_truck.prompted', 'LS_BID_WINDOW_EXTENDED', {
          closesAt: closesAt.toISOString(),
        });
        fired[noTruckKey] = now.toISOString();
      }
      const closedKey = timerKey('closed', closesAt);
      if (left <= 0 && !sourcing.placementTimers[closedKey]) {
        await this.step(sourcing, null, 'bidding.closed', 'LS_BID_WINDOW_EXTENDED', {
          closedAt: closesAt.toISOString(),
        });
        fired[closedKey] = now.toISOString();
      }
    }
    if (Object.keys(fired).length) {
      await this.repository.sourcings.update(
        { id: sourcing.id },
        { placementTimers: { ...sourcing.placementTimers, ...fired } },
      );
    }
  }

  /** "A broker who has not read the request after 30 minutes moves to the call list; console
   *  alert." One alert per load, naming how many to call. */
  private async sweepUnread(now: Date): Promise<void> {
    const recipients = this.dataSource.getRepository(LsRequirementRecipientEntity);
    const due = await recipients.find({
      where: {
        status: 'sent',
        readAt: IsNull(),
        unreadAlertedAt: IsNull(),
        createdAt: LessThanOrEqual(new Date(now.getTime() - UNREAD_ALERT_MS)),
      },
      take: 1000,
    });
    const bySourcing = new Map<string, LsRequirementRecipientEntity[]>();
    for (const row of due)
      bySourcing.set(row.sourcingId, [...(bySourcing.get(row.sourcingId) ?? []), row]);
    for (const [sourcingId, rows] of bySourcing) {
      await recipients.update({ id: In(rows.map((row) => row.id)) }, { unreadAlertedAt: now });
      const sourcing = await this.repository.findSourcing(sourcingId);
      if (!sourcing || !SOURCING_STATUSES.includes(sourcing.placementStatus)) continue;
      await this.step(sourcing, null, 'rate_request.unread_30', 'LS_REQUIREMENT_SENT', {
        partnerIds: rows.map((row) => row.partnerId),
      });
      await this.alert(sourcing, {
        type: 'placement.rate_request_unread',
        title: `${sourcing.load.code}: ${rows.length} broker${rows.length === 1 ? '' : 's'} unread 30 min`,
        body: 'They have not read the rate request. They are on the call list.',
        loadId: sourcing.loadId,
        metadata: { sourcingId, filter: 'call_list', partnerIds: rows.map((row) => row.partnerId) },
      });
    }
  }

  private async sweepCallBacks(now: Date): Promise<void> {
    const calls = this.dataSource.getRepository(LsCallLogEntity);
    const due = await calls.find({
      where: { callBackAt: LessThanOrEqual(now), callBackAlertedAt: IsNull() },
      take: 500,
    });
    for (const call of due) {
      await calls.update({ id: call.id }, { callBackAlertedAt: now });
      const sourcing = await this.repository.findSourcing(call.sourcingId);
      if (!sourcing) continue;
      const partner = call.partnerId
        ? await this.repository.partners.findOneBy({ id: call.partnerId })
        : null;
      await this.staffNotifier?.notifyUsers([call.calledBy], {
        type: 'placement.call_back',
        title: `${sourcing.load.code}: call back ${partner?.name ?? call.contactName ?? call.contact}`,
        body: call.phone ? `Call ${call.phone} as planned.` : 'Call back as planned.',
        loadId: sourcing.loadId,
        metadata: { sourcingId: sourcing.id, callId: call.id },
      });
    }
  }

  // --- Helpers ---------------------------------------------------------------------------------

  /** Live broker bids on the load: received, or the one with the shipper. */
  private liveBids(sourcingId: string, withPartner = false): Promise<LsPartnerBidEntity[]> {
    return this.repository.partnerBids.find({
      where: { sourcingId, status: In(['received', 'sent']) },
      ...(withPartner ? { relations: { partner: true } } : {}),
    });
  }

  /** Alerts go to the load's owner; an unclaimed load's to every Placement member. */
  private async alert(sourcing: LsSourcingEntity, notice: StaffNotice): Promise<void> {
    if (!this.staffNotifier) return;
    const sent = await this.staffNotifier.notifyUsers([sourcing.placementOwnerId], notice);
    if (!sent) await this.staffNotifier.notifyPermission([LS_PLACEMENT], notice);
  }

  /** Sends a broker message to everyone who got the rate request; how many it went to. */
  private async tellRecipients(
    sourcing: LsSourcingEntity,
    send: (
      offer: Awaited<ReturnType<LsSourcingService['boardOfferFor']>>,
      partners: BoardPartner[],
    ) => Promise<{ status: string }[]>,
  ): Promise<number> {
    if (!this.messenger) return 0;
    const recipients = await this.dataSource
      .getRepository(LsRequirementRecipientEntity)
      .findBy({ sourcingId: sourcing.id, status: 'sent' });
    if (!recipients.length) return 0;
    const partners = await this.repository.partners.findBy({
      id: In(recipients.map((row) => row.partnerId)),
      status: 'active',
    });
    const offer = await this.sourcingService.boardOfferFor(sourcing.id);
    const results = await send(
      offer,
      partners.map((partner) => ({ id: partner.id, name: partner.name, phone: partner.phone })),
    );
    return results.filter((result) => result.status === 'sent').length;
  }

  private async postingOf(load: LoadEntity): Promise<LoadPostingEntity> {
    if (load.postingType !== 'market_fleet' || !load.postingId) {
      throw new ConflictError('Only a market load has bidding');
    }
    const posting = await this.dataSource
      .getRepository(LoadPostingEntity)
      .findOneBy({ id: load.postingId });
    if (!posting) throw new NotFoundError('Posting not found');
    return posting;
  }

  private async isBiddingOpen(sourcing: LsSourcingEntity): Promise<boolean> {
    if (!SOURCING_STATUSES.includes(sourcing.placementStatus)) return false;
    const closesAt = await this.sourcingService.biddingClosesAt(sourcing);
    return !closesAt || this.now() < closesAt;
  }

  private async assertBiddingOpen(sourcing: LsSourcingEntity): Promise<void> {
    if (!(await this.isBiddingOpen(sourcing))) {
      throw new ConflictError(BIDDING_CLOSED_MESSAGE, { reason: 'bidding_closed' });
    }
  }

  /** How each matched broker fits this load's lane (lane-matching), by partner. */
  private async placementMatches(sourcingId: string): Promise<Map<string, 'lane' | 'en_route'>> {
    const lane = await this.sourcingService.laneMatchesFor(sourcingId);
    return new Map(lane.map((match) => [match.partnerId, match.match.kind]));
  }
}

function partnerOf(bid: LsPartnerBidEntity): BoardPartner {
  return { id: bid.partner.id, name: bid.partner.name, phone: bid.partner.phone };
}

/** What LsPlacementService.matchBrokers returns — the matched list the table starts from. */
type MatchedBrokersResult = Awaited<ReturnType<LsPlacementService['matchBrokers']>>;
