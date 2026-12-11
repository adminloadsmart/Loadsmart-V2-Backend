import { ConflictError, NotFoundError, rethrow, ValidationError } from '../../../shared/errors';
import { LoadPostingHooks } from '../load-posting/utils/load-posting.interface';
import { AuditService } from '../../audit/audit.service';
import { TransporterService } from '../../masters/transporter/transporter.service';
import { LoadActivityService } from '../activity/load-activity.service';
import { LoadRepository } from '../core/load.repository';
import { LoadStageService } from '../core/load-stage.service';
import { LoadEntity } from '../entities/load.entity';
import { LoadBidEntity } from './load-bid.entity';
import { LoadBidRepository } from './load-bid.repository';
import type { LoadRecipientEntity } from '../load-posting/entities/load-recipient.entity';
import {
  acceptBlocker,
  BIDDING_CLOSED_MESSAGE,
  BidWindow,
  bidWindowClosesAt,
  effectiveBidStatus,
  extendBlocker,
  extraMinutesToReporting,
  manualRateError,
  rankBids,
  reportingAtOfPickupDate,
} from './bid-rules';
import {
  LoadVerificationService,
  truckVerifiedOf,
  vahanFailedError,
} from '../verification/load-verification.service';
import {
  BidView,
  CounterAnswerInput,
  CounterBidInput,
  IndentAcceptanceInput,
  IndentAcceptanceResult,
  LoadBidsView,
  LoadsmartAwardReleasedHook,
  LoadsmartBidAcceptedHook,
  LoadsmartBidEventHook,
  LoadsmartBidInput,
  RecordBidInput,
  WhatsappBidInput,
} from '../utils/load-bid.interface';
import type { MemoReleaseCause } from '../utils/load-memo.interface';
import { BidChannel } from '../utils/loads.types';
import { LoadEventNotifier } from '../../notifications/notifications.interface';
import {
  AWARD_REJECTION_MATCH_WINDOW_MS,
  MEMO_REJECTED_ROUTE_CHANGE_REASON,
  TRUCK_UNAVAILABLE_ROUTE_CHANGE_REASON,
  TRUCK_CLEARED,
  NAME_DRIVER_REFUSALS,
} from '../memo/load-memo.constants';
import { BidReductionResult } from './reduction/bid-reduction.interface';
import { DEFAULT_MIN_BID_STEP_RUPEES } from './reduction/bid-reduction.constants';
import { maxAllowedRate, reductionsLeft } from './reduction/bid-reduction.rules';
import { LoadPartyNotifier } from '../utils/load-party-notifier.interface';
import { LoadVerificationEntity } from '../verification/load-verification.entity';
import type { BlacklistChecks } from '../../blacklist/blacklist.types';

const normalizePlate = (value: string) => value.replace(/\s+/g, '').toUpperCase();

/**
 * Bids on market loads (the shipper's own transporters and Loadsmart) and the contracted
 * transporter's acceptance of an indent. A bid answers one load — one truck. The first bid moves
 * the load to Bids received; accepting one keeps it there with the award on it (route
 * own_transporter, or a Loadsmart award) and rejects the other bids; the accepted load memo moves
 * it to Truck assigned (load-memo.service.ts). Expiry is applied whenever bids are read or accepted, so no scheduled
 * job is needed for it. Every stage move goes through LoadStageService as a trigger.
 *
 * Bids reach this service through the shipper's web entry and, since the WhatsApp integration,
 * from the transporter's own replies (recordWhatsappBid, channel `whatsapp`).
 */
/** rejectionReason on a Loadsmart bid a newer one replaced (the shipper's card shows Replaced). */
export const REPLACED_BID_REASON = 'replaced';

export class LoadBidService {
  constructor(
    private readonly bidRepository: LoadBidRepository,
    private readonly loadRepository: LoadRepository,
    private readonly transporterService: TransporterService,
    private readonly stageService: LoadStageService,
    private readonly loadActivityService: LoadActivityService,
    private readonly auditService: AuditService,
    private readonly verification: LoadVerificationService,
    /** Filled in by the Loadsmart ops module: a rejected indent opens Loadsmart's sourcing. */
    private readonly postingHooks: LoadPostingHooks,
    // LS_N_0016 — optional; only queues a notification and never throws (see
    // notifications/load-alerts.ts).
    private readonly onLoadEvent?: LoadEventNotifier,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Set by the Loadsmart ops module (it is built after this service and itself posts bids
   *  through it) — marks the sourcing won and the partner on the truck. */
  private onLoadsmartBidAccepted?: LoadsmartBidAcceptedHook;

  setLoadsmartBidAcceptedHook(hook: LoadsmartBidAcceptedHook): void {
    this.onLoadsmartBidAccepted = hook;
  }

  private onLoadsmartAwardReleased?: LoadsmartAwardReleasedHook;

  /** Set by the Loadsmart ops module: the memo on Loadsmart's accepted bid was rejected. */
  setLoadsmartAwardReleasedHook(hook: LoadsmartAwardReleasedHook): void {
    this.onLoadsmartAwardReleased = hook;
  }

  /**
   * After the shipper rejected the load memo (LS_N_0069; user, 30 Nov 2026) — the truck and driver
   * are released:
   *  - a market load stays in Bids received with no award: the accepted bid and the bids the award
   *    rejected are live again, so the shipper (or Placement, for Loadsmart's bid) picks again;
   *  - an indent opens to the market at Created, Loadsmart included, as when the transporter
   *    rejects it — but with no penalty, since the shipper chose.
   */
  async releaseAwardAfterMemoRejected(
    tenantId: string,
    actorId: string | null,
    loadId: string,
    actorType: 'shipper' | 'ls_team',
    cause: MemoReleaseCause = 'memo_rejected',
  ): Promise<void> {
    const load = await this.assertLoad(tenantId, loadId);
    if (load.status !== 'bids_received') return;
    const reason =
      cause === 'truck_unavailable'
        ? TRUCK_UNAVAILABLE_ROUTE_CHANGE_REASON
        : MEMO_REJECTED_ROUTE_CHANGE_REASON;
    const auditAction =
      cause === 'truck_unavailable' ? 'LOAD_MEMO_TRUCK_UNAVAILABLE' : 'LOAD_MEMO_REJECTED';
    const bid = load.awardedBidId
      ? await this.bidRepository.findById(tenantId, loadId, load.awardedBidId)
      : null;
    const released = {
      ...TRUCK_CLEARED,
      awardedBidId: null,
      transporterId: null,
      freightValue: null,
    };
    if (load.postingType === 'indent') {
      const transporterId = load.transporterId;
      const updated = await this.stageService.transition({
        tenantId,
        loadId,
        trigger: 'memo_rejected_indent',
        actorType,
        actorId,
        load,
        auditAction,
        fields: { ...released, expectedRate: load.expectedRate ?? load.freightValue },
        metadata: { bidId: bid?.id ?? null, transporterId },
      });
      await this.bidRepository.recordRouteChange({
        tenantId,
        loadId,
        fromPostingType: 'indent',
        toPostingType: 'market_fleet',
        reason,
        contractId: null,
        transporterId,
        penaltyAmount: null,
        changedBy: actorId,
      });
      const recipients = load.postingId
        ? await this.bidRepository.addTransporterRecipients(tenantId, load.postingId)
        : 0;
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'INDENT_REJECTED',
        'indent',
        'market_fleet',
        { reason, transporterId, recipientsAdded: recipients },
      );
      // "Loadsmart included" — Loadsmart opens its sourcing as for any market post.
      await this.postingHooks.onMarketLoadsPosted?.([updated], actorId ?? load.createdBy);
      return;
    }
    const updated = await this.stageService.transition({
      tenantId,
      loadId,
      trigger: 'memo_rejected',
      actorType,
      actorId,
      load,
      auditAction,
      fields: released,
      metadata: { bidId: bid?.id ?? null, transporterId: load.transporterId },
    });
    if (!bid) return;
    await this.bidRepository.reopenAccepted(bid);
    if (bid.decidedAt) {
      await this.bidRepository.reopenRejectedByAward(
        tenantId,
        loadId,
        bid.decidedBy,
        new Date(bid.decidedAt.getTime() - AWARD_REJECTION_MATCH_WINDOW_MS),
        new Date(bid.decidedAt.getTime() + AWARD_REJECTION_MATCH_WINDOW_MS),
      );
    }
    if (bid.source === 'loadsmart')
      await this.onLoadsmartAwardReleased?.(bid, updated, actorId, cause);
  }

  /** Set by the Loadsmart ops module: the shipper countered or rejected Loadsmart's bid. */
  /** Tells the shipper on WhatsApp about bids (modules/messaging). */
  private notifyParties?: LoadPartyNotifier;

  setPartyNotifier(notifier: LoadPartyNotifier): void {
    this.notifyParties = notifier;
  }

  private onLoadsmartBidCountered?: LoadsmartBidEventHook;
  private onLoadsmartBidRejected?: LoadsmartBidEventHook;

  setLoadsmartBidEventHooks(hooks: {
    countered: LoadsmartBidEventHook;
    rejected: LoadsmartBidEventHook;
  }): void {
    this.onLoadsmartBidCountered = hooks.countered;
    this.onLoadsmartBidRejected = hooks.rejected;
  }

  /** Loadsmart's placement team sends a bid: a partner's truck at Loadsmart's price, shown to the
   *  shipper as Loadsmart's. Several can be with the shipper at once (one per partner bid);
   *  sending the same partner bid again replaces its earlier one. Market loads only, inside the
   *  same bid window (closes 1 hour before reporting). */
  async recordLoadsmartBid(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: LoadsmartBidInput,
  ): Promise<LoadBidEntity> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      if (load.postingType !== 'market_fleet')
        throw new ConflictError('Only market fleet loads take Loadsmart bids');
      if (load.status !== 'created' && load.status !== 'bids_received') {
        throw new ConflictError('This load already has a truck — it no longer takes bids');
      }
      const now = this.now();
      const window = await this.windowOf(load);
      const closesAt = bidWindowClosesAt(window);
      if (now >= closesAt) throw new ConflictError(BIDDING_CLOSED_MESSAGE);
      if (input.vehicleNumber) await this.assertTruckFree(load, input.vehicleNumber);

      // Only this partner bid's earlier price is replaced — Loadsmart's other bids stay live.
      const previous = await this.bidRepository.findLiveLoadsmartFor(
        tenantId,
        loadId,
        input.lsPartnerBidId,
      );
      // Placement console v2: "A revised bid replaces the old one" — the shipper's card shows it
      // Replaced, and a tap on the old message gets "This bid has been updated".
      if (previous) {
        await this.bidRepository.update(previous, {
          status: 'rejected',
          decidedAt: now,
          decidedBy: actorId,
          rejectionReason: REPLACED_BID_REASON,
        });
      }
      const created = await this.bidRepository.create({
        tenantId,
        loadId,
        recipientId: null,
        source: 'loadsmart',
        lsPartnerBidId: input.lsPartnerBidId,
        transporterId: null,
        rate: input.rate,
        vehicleNumber: input.vehicleNumber,
        channel: 'web',
        expiresAt: closesAt,
        enteredBy: actorId,
        entryReason: "Loadsmart's bid",
        rateHistory: [{ at: now.toISOString(), by: actorId, kind: 'bid', rate: input.rate }],
      });
      const bid =
        input.truckVerified === null
          ? created
          : await this.bidRepository.update(created, { truckVerified: input.truckVerified });
      await this.recordBidActivity(load, actorId, bid, { loadsmart: true, rateChanged: true });
      return bid;
    } catch (error) {
      rethrow(error, "Failed to record Loadsmart's bid");
    }
  }

  /** Checks the bid's truck on VAHAN when it has a number not checked yet, and records the
   *  verdict on the bid — a failed truck keeps Accept off. `check` is the check just run (null
   *  when the truck was already checked or the bid has none). */
  private async checkBidTruck(
    bid: LoadBidEntity,
  ): Promise<{ bid: LoadBidEntity; check: LoadVerificationEntity | null }> {
    if (!bid.vehicleNumber || bid.truckVerified !== null) return { bid, check: null };
    const check = await this.verification.verifyTruck(
      bid.tenantId,
      bid.loadId,
      bid.vehicleNumber,
      bid.id,
    );
    const truckVerified = truckVerifiedOf(check);
    return {
      bid: truckVerified === null ? bid : await this.bidRepository.update(bid, { truckVerified }),
      check,
    };
  }

  /**
   * The truck a bid will carry, checked on VAHAN before the bid is saved — so a bid is never saved
   * with a truck VAHAN fails (409, with the reasons). VAHAN unreachable gives null: the bid is
   * saved and Accept stays off until the truck is checked again. A check of the same truck in the
   * last 24 h is reused, so a repeat is fast.
   */
  private async truckVerdictBeforeSave(
    load: LoadEntity,
    vehicleNumber: string,
    bidId: string | null,
  ): Promise<boolean | null> {
    const check = await this.verification.verifyTruck(load.tenantId, load.id, vehicleNumber, bidId);
    if (check.status === 'failed') throw vahanFailedError(vehicleNumber, check, 'transporter');
    return truckVerifiedOf(check);
  }

  /** The verdict a bid saved with `vehicleNumber` (new, or kept from `live`) will carry: checked
   *  now unless it is the live bid's own truck, already passed. */
  private async bidTruckVerdict(
    load: LoadEntity,
    vehicleNumber: string | null,
    live: LoadBidEntity | null,
  ): Promise<boolean | null> {
    const truck = vehicleNumber ?? live?.vehicleNumber ?? null;
    if (!truck) return null;
    if (live && truck === live.vehicleNumber && live.truckVerified === true) return true;
    return this.truckVerdictBeforeSave(load, truck, live?.id ?? null);
  }

  private async assertLoad(tenantId: string, loadId: string): Promise<LoadEntity> {
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (!load) throw new NotFoundError(`Load ${loadId} not found`);
    return load;
  }

  /** The load's bid window: when it went out (the posting, or the load's own creation for a load
   *  planned from a requisition), the truck's reporting time (the posting's, or midnight IST of
   *  the requisition's pickup date) and any minutes added by Extend. */
  private async windowOf(load: LoadEntity): Promise<Required<BidWindow>> {
    const posting = load.postingId
      ? await this.bidRepository.findPosting(load.tenantId, load.postingId)
      : null;
    if (posting) {
      return {
        sentAt: posting.createdAt,
        reportingAt: posting.pickupAt,
        extraMinutes: posting.bidWindowExtraMinutes ?? 0,
      };
    }
    const pickupDate = load.requisitionId
      ? await this.bidRepository.findRequisitionPickupDate(load.tenantId, load.requisitionId)
      : null;
    return {
      sentAt: load.createdAt,
      // Neither a posting nor a requisition: nothing to bid against — the window is closed.
      reportingAt: pickupDate ? reportingAtOfPickupDate(pickupDate) : load.createdAt,
      extraMinutes: 0,
    };
  }

  /** Super Admin → Blacklist: a matching truck is refused, whoever offers it. */
  private blacklist?: BlacklistChecks;

  setBlacklist(blacklist: BlacklistChecks): void {
    this.blacklist = blacklist;
  }

  private async assertTruckFree(load: LoadEntity, vehicleNumber: string): Promise<void> {
    await this.blacklist?.assertClear(
      'truck',
      { vehicles: [vehicleNumber] },
      { step: 'truck', note: `Offered for load ${load.code}`, loadId: load.id },
    );
    const clash = await this.loadRepository.findActiveByVehicleNumber(
      load.tenantId,
      vehicleNumber,
      load.id,
    );
    if (clash) {
      throw new ConflictError(
        `Vehicle ${vehicleNumber} is already on an active load elsewhere (load ${clash.code})`,
        { reason: NAME_DRIVER_REFUSALS.vehicleInUse, vehicleNumber },
      );
    }
  }

  /** "Extend" (the shipper's or Placement's) moves the window's end, not the bids'. Bids already
   *  in follow the window: a live one gets the new end, and each bidder's latest bid that lapsed
   *  with the old window is live again — so a bidder never has two live bids. */
  private async carryBidsToWindow(
    tenantId: string,
    bids: LoadBidEntity[],
    closesAt: Date,
    now: Date,
  ) {
    if (closesAt <= now) return;
    const bidderOf = (bid: LoadBidEntity) =>
      bid.source === 'loadsmart' ? 'loadsmart' : (bid.transporterId ?? bid.id);
    const latest = new Map<string, LoadBidEntity>();
    for (const bid of bids) {
      const seen = latest.get(bidderOf(bid));
      if (!seen || bid.createdAt >= seen.createdAt) latest.set(bidderOf(bid), bid);
    }
    const carried = bids.filter(
      (bid) =>
        bid.expiresAt !== null &&
        bid.expiresAt < closesAt &&
        (bid.status === 'received' ||
          (bid.status === 'expired' && latest.get(bidderOf(bid)) === bid)),
    );
    await this.bidRepository.reopen(
      tenantId,
      carried.map((bid) => bid.id),
      closesAt,
    );
    for (const bid of carried) {
      bid.status = 'received';
      bid.expiresAt = closesAt;
    }
  }

  private async expireStale(tenantId: string, bids: LoadBidEntity[], now: Date) {
    const stale = bids.filter(
      (bid) => bid.status === 'received' && effectiveBidStatus(bid, now) === 'expired',
    );
    await this.bidRepository.markExpired(
      tenantId,
      stale.map((bid) => bid.id),
    );
  }

  private toView(
    bid: LoadBidEntity,
    now: Date,
    rank: number | null,
    names: ReadonlyMap<string, string> = new Map(),
  ): BidView {
    const blocker = acceptBlocker(bid, now);
    return {
      id: bid.id,
      source: bid.source,
      highlighted: bid.source === 'loadsmart',
      transporter:
        bid.source === 'loadsmart'
          ? { id: null, name: 'Loadsmart' }
          : { id: bid.transporterId, name: bid.transporter?.name ?? '' },
      rate: bid.rate,
      vehicleNumber: bid.vehicleNumber,
      truckVerified: bid.truckVerified,
      channel: bid.channel,
      status: effectiveBidStatus(bid, now),
      rank,
      canAccept: blocker === null,
      acceptBlocker: blocker,
      enteredBy: bid.enteredBy,
      enteredByName: (bid.enteredBy && names.get(bid.enteredBy)) ?? null,
      entryReason: bid.entryReason,
      expiresAt: bid.expiresAt?.toISOString() ?? null,
      createdAt: bid.createdAt.toISOString(),
      counter:
        bid.counterStatus && bid.counterRate && bid.counteredAt
          ? {
              rate: bid.counterRate,
              note: bid.counterNote,
              status: bid.counterStatus,
              at: bid.counteredAt.toISOString(),
              answeredAt: bid.counterAnsweredAt?.toISOString() ?? null,
            }
          : null,
      rejectionReason: bid.rejectionReason,
      history: bid.rateHistory ?? [],
    };
  }

  // --- Counter and reject -----------------------------------------------------------------

  /** The shipper counters a live bid with a rate of their own. It waits for the bidder's answer
   *  (Accept stays off meanwhile); a new counter replaces one still waiting. */
  async counterBid(
    tenantId: string,
    actorId: string,
    loadId: string,
    bidId: string,
    input: CounterBidInput,
  ): Promise<BidView> {
    try {
      const { load, bid, now } = await this.assertLiveBid(tenantId, loadId, bidId);
      const rate = String(input.rate);
      if (Number(rate) === Number(bid.rate)) {
        throw new ValidationError('The counter is the same as the bid — accept the bid instead');
      }
      const updated = await this.bidRepository.update(bid, {
        counterRate: rate,
        counterNote: input.note?.trim() || null,
        counterStatus: 'pending',
        counteredAt: now,
        counteredBy: actorId,
        counterAnsweredAt: null,
        counterAnsweredBy: null,
        rateHistory: [
          ...(bid.rateHistory ?? []),
          { at: now.toISOString(), by: actorId, kind: 'counter', rate },
        ] as never,
      });
      await this.bidStep(load, actorId, 'BID_COUNTERED', bid, { counterRate: rate });
      if (bid.source === 'loadsmart') await this.onLoadsmartBidCountered?.(updated, load);
      // NEG-01: a transporter's bid, countered — he gets the offer on WhatsApp.
      else
        await this.onLoadEvent?.({
          kind: 'bid_countered',
          tenantId,
          loadId,
          bidId: bid.id,
          at: now,
        });
      return this.toView(updated, now, null);
    } catch (error) {
      rethrow(error, 'Failed to counter the bid');
    }
  }

  /** The bidder's answer to the counter. A transporter answers by phone and the shipper records
   *  it; Loadsmart's own bid is answered by Placement on the console (`asLoadsmart`). Accepted:
   *  the counter becomes the bid's rate. */
  async answerCounter(
    tenantId: string,
    actorId: string,
    loadId: string,
    bidId: string,
    input: CounterAnswerInput,
    asLoadsmart = false,
  ): Promise<BidView> {
    try {
      const { load, bid, now } = await this.assertLiveBid(tenantId, loadId, bidId);
      if (bid.counterStatus !== 'pending' || !bid.counterRate) {
        throw new ConflictError('There is no counter waiting for an answer on this bid');
      }
      if ((bid.source === 'loadsmart') !== asLoadsmart) {
        throw new ConflictError(
          bid.source === 'loadsmart'
            ? 'Loadsmart answers a counter on its own bid from the console'
            : "Only the shipper records a transporter's answer",
        );
      }
      const rate = bid.counterRate;
      const updated = await this.bidRepository.update(bid, {
        counterStatus: input.accepted ? 'accepted' : 'declined',
        counterAnsweredAt: now,
        counterAnsweredBy: actorId,
        ...(input.accepted ? { rate } : {}),
        rateHistory: [
          ...(bid.rateHistory ?? []),
          {
            at: now.toISOString(),
            by: actorId,
            kind: input.accepted ? 'counter_accepted' : 'counter_declined',
            rate: input.accepted ? rate : bid.rate,
          },
        ] as never,
      });
      await this.bidStep(load, actorId, 'BID_COUNTER_ANSWERED', bid, {
        accepted: input.accepted,
        rate: updated.rate,
      });
      return this.toView(updated, now, null);
    } catch (error) {
      rethrow(error, 'Failed to record the answer to the counter');
    }
  }

  /** The shipper rejects a live bid. Rejecting Loadsmart's bid lets Placement send another. */
  async rejectBid(
    tenantId: string,
    actorId: string,
    loadId: string,
    bidId: string,
    reason?: string,
  ): Promise<BidView> {
    try {
      const { load, bid, now } = await this.assertLiveBid(tenantId, loadId, bidId);
      await this.bidRepository.markRejected(bid, actorId);
      const updated = await this.bidRepository.update(bid, {
        rejectionReason: reason?.trim() || null,
      });
      await this.bidStep(load, actorId, 'BID_REJECTED', bid, { reason: reason ?? null });
      if (bid.source === 'loadsmart') await this.onLoadsmartBidRejected?.(updated, load);
      await this.onLoadEvent?.({
        kind: 'bid_rejected',
        tenantId,
        loadId,
        bidId: bid.id,
        at: now,
      });
      return this.toView(updated, now, null);
    } catch (error) {
      rethrow(error, 'Failed to reject the bid');
    }
  }

  /** Loadsmart's live bids on a load, newest first — Placement reads the shipper's counters on
   *  them. */
  /** Placement console v2: one Loadsmart bid with the shipper at a time. Marks every live
   *  Loadsmart bid on the load Replaced except the one on `keepPartnerBidId` (recordLoadsmartBid
   *  replaces that one itself); returns the ones replaced. No shipper notice — the new bid's
   *  LS_N_0067 is the message. */
  async replaceLiveLoadsmartBids(
    tenantId: string,
    loadId: string,
    actorId: string,
    keepPartnerBidId: string,
  ): Promise<LoadBidEntity[]> {
    const live = await this.bidRepository.listLiveLoadsmart(tenantId, loadId);
    const replaced = live.filter((bid) => bid.lsPartnerBidId !== keepPartnerBidId);
    const now = this.now();
    for (const bid of replaced) {
      await this.bidRepository.update(bid, {
        status: 'rejected',
        decidedAt: now,
        decidedBy: actorId,
        rejectionReason: REPLACED_BID_REASON,
      });
    }
    return replaced;
  }

  /** Placement console v2: the rate agreed with the shipper on a call (LS_N_0137) becomes
   *  Loadsmart's bid's rate, and any Negotiate price waiting on it is answered by it — so the bid
   *  can then be accepted on the shipper's behalf. */
  async setLoadsmartBidRateFromCall(
    tenantId: string,
    actorId: string,
    loadId: string,
    bidId: string,
    rate: string,
  ): Promise<LoadBidEntity> {
    const { bid, now } = await this.assertLiveBid(tenantId, loadId, bidId);
    if (bid.source !== 'loadsmart') throw new ConflictError("This is not Loadsmart's bid");
    return this.bidRepository.update(bid, {
      rate,
      ...(bid.counterStatus === 'pending'
        ? { counterStatus: 'accepted', counterAnsweredAt: now, counterAnsweredBy: actorId }
        : {}),
      rateHistory: [
        ...(bid.rateHistory ?? []),
        { at: now.toISOString(), by: actorId, kind: 'call_agreed', rate },
      ] as never,
    });
  }

  /** A new rate agreed on a call after Loadsmart's bid was accepted, before the memo is: the
   *  awarded bid and the load's freight both move to it. */
  async setAwardedRateFromCall(
    tenantId: string,
    actorId: string,
    loadId: string,
    rate: string,
  ): Promise<void> {
    const load = await this.assertLoad(tenantId, loadId);
    const bid = load.awardedBidId
      ? await this.bidRepository.findById(tenantId, loadId, load.awardedBidId)
      : null;
    if (load.status !== 'bids_received' || bid?.source !== 'loadsmart') {
      throw new ConflictError("The rate can't change on this load any more");
    }
    await this.bidRepository.update(bid, {
      rate,
      rateHistory: [
        ...(bid.rateHistory ?? []),
        { at: this.now().toISOString(), by: actorId, kind: 'call_agreed', rate },
      ] as never,
    });
    await this.loadRepository.update(tenantId, loadId, { freightValue: rate });
  }

  listLiveLoadsmartBids(tenantId: string, loadId: string): Promise<LoadBidEntity[]> {
    return this.bidRepository.listLiveLoadsmart(tenantId, loadId);
  }

  /** One bid as stored — the Loadsmart ops module reads its partner bid from it. */
  findBid(tenantId: string, loadId: string, bidId: string): Promise<LoadBidEntity | null> {
    return this.bidRepository.findById(tenantId, loadId, bidId);
  }

  private async assertLiveBid(tenantId: string, loadId: string, bidId: string) {
    const load = await this.assertLoad(tenantId, loadId);
    if (load.status !== 'bids_received' || load.awardedBidId) {
      throw new ConflictError('Bids are countered or rejected only before one is accepted');
    }
    const bid = await this.bidRepository.findById(tenantId, loadId, bidId);
    if (!bid) throw new NotFoundError(`Bid ${bidId} not found on load ${loadId}`);
    const now = this.now();
    const status = effectiveBidStatus(bid, now);
    if (status !== 'received') throw new ConflictError(`This bid is ${status}`);
    return { load, bid, now };
  }

  private async bidStep(
    load: LoadEntity,
    actorId: string,
    action: 'BID_COUNTERED' | 'BID_COUNTER_ANSWERED' | 'BID_REJECTED',
    bid: LoadBidEntity,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.loadActivityService.record(load.tenantId, load.id, actorId, action, null, bid.id, {
      bidId: bid.id,
      source: bid.source,
      transporterId: bid.transporterId,
      bidRate: bid.rate,
      ...metadata,
    });
    await this.auditService.log({
      tenantId: load.tenantId,
      userId: actorId,
      action:
        action === 'BID_COUNTERED'
          ? 'LOAD_BID_COUNTERED'
          : action === 'BID_REJECTED'
            ? 'LOAD_BID_REJECTED'
            : 'LOAD_BID_COUNTER_ANSWERED',
      resourceType: 'load_bid',
      newData: { id: bid.id, loadId: load.id, ...metadata },
    });
  }

  /** The shipper's bid list — live bids ranked best first, then the decided/expired ones. */
  async listForLoad(tenantId: string, loadId: string): Promise<LoadBidsView> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      const now = this.now();
      const bids = await this.bidRepository.listByLoad(tenantId, loadId);
      const closesAt =
        load.postingType === 'market_fleet'
          ? await this.windowOf(load).then((window) => bidWindowClosesAt(window))
          : null;
      if (closesAt) await this.carryBidsToWindow(tenantId, bids, closesAt, now);
      await this.expireStale(tenantId, bids, now);

      const ranked = rankBids(bids, now);
      const rest = bids.filter((bid) => !ranked.includes(bid));
      const names = await this.bidRepository.userNames(bids.map((bid) => bid.enteredBy));
      return {
        loadId,
        loadStatus: load.status,
        biddingClosesAt: closesAt?.toISOString() ?? null,
        bids: [
          ...ranked.map((bid, index) => this.toView(bid, now, index + 1, names)),
          ...rest.map((bid) => this.toView(bid, now, null, names)),
        ],
      };
    } catch (error) {
      rethrow(error, 'Failed to list bids');
    }
  }

  /** The shipper's "Extend" on a market load still taking bids: bidding then runs until the
   *  truck's reporting time (the latest it can ever go) — a window that closed 1 hour before
   *  reporting reopens until then. Refused once it already runs to reporting, or reporting has
   *  passed. Phone and WhatsApp rates follow the new end. */
  async extendBidWindow(tenantId: string, actorId: string, loadId: string): Promise<LoadBidsView> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      if (load.postingType !== 'market_fleet') {
        throw new ConflictError('Only a market load has a bid window');
      }
      if ((load.status !== 'created' && load.status !== 'bids_received') || load.awardedBidId) {
        throw new ConflictError('A bid is already accepted on this load — bidding is over');
      }
      if (!load.postingId) throw new ConflictError('This load has no posting');
      const posting = await this.bidRepository.findPosting(tenantId, load.postingId);
      if (!posting) throw new NotFoundError('Posting not found');

      const now = this.now();
      const window: Required<BidWindow> = {
        sentAt: posting.createdAt,
        reportingAt: posting.pickupAt,
        extraMinutes: posting.bidWindowExtraMinutes,
      };
      const blocker = extendBlocker(window, now);
      if (blocker) throw new ConflictError(blocker);
      const before = bidWindowClosesAt(window);
      const extraMinutes = extraMinutesToReporting(window);
      await this.bidRepository.setBidWindowExtraMinutes(tenantId, posting.id, extraMinutes);
      const closesAt = bidWindowClosesAt({ ...window, extraMinutes });

      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_BID_WINDOW_EXTENDED',
        resourceType: 'load',
        newData: {
          id: load.id,
          postingId: posting.id,
          closedAt: before.toISOString(),
          closesAt: closesAt.toISOString(),
        },
      });
      return await this.listForLoad(tenantId, loadId);
    } catch (error) {
      rethrow(error, 'Failed to extend the bid window');
    }
  }

  /** The shipper types in a rate one of their transporters gave by phone — allowed until bidding
   *  closes (1 hour before reporting), with a reason. A transporter quoting again revises its live bid. */
  async recordBid(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: RecordBidInput,
  ): Promise<BidView> {
    try {
      // A bid typed in on the web names its truck (checked on VAHAN before it is saved). On
      // WhatsApp the rate comes first and the transporter is asked for the truck next.
      if (!input.vehicleNumber?.trim()) {
        throw new ValidationError('Truck number is mandatory to log a bid', {
          reason: 'vehicle_missing',
          field: 'vehicleNumber',
        });
      }
      const load = await this.assertLoad(tenantId, loadId);
      if (load.postingType === 'indent') {
        throw new ConflictError(
          "An indent has no bidding — record the contracted transporter's acceptance instead",
        );
      }
      if (load.postingType !== 'market_fleet') {
        throw new ConflictError('Only market fleet loads take bids');
      }
      if (load.status !== 'created' && load.status !== 'bids_received') {
        throw new ConflictError('This load already has a truck — it no longer takes bids');
      }

      const now = this.now();
      const window = await this.windowOf(load);
      const timingError = manualRateError(window, now);
      if (timingError) throw new ConflictError(timingError);

      await this.transporterService.getTransporter(tenantId, input.transporterId);
      let recipientId: string | null = null;
      if (load.postingId) {
        const recipient = await this.bidRepository.findTransporterRecipient(
          tenantId,
          load.postingId,
          input.transporterId,
        );
        if (!recipient) throw new ConflictError("This load wasn't sent to that transporter");
        recipientId = recipient.id;
      }

      const vehicleNumber = normalizePlate(input.vehicleNumber);
      await this.assertTruckFree(load, vehicleNumber);

      const rate = String(input.rate);
      const live = await this.bidRepository.findLive(tenantId, loadId, input.transporterId);
      // VAHAN before anything is saved: a truck it fails refuses the bid.
      const truckVerified = await this.bidTruckVerdict(load, vehicleNumber, live);
      const step = {
        at: now.toISOString(),
        by: actorId,
        kind: live ? ('revised' as const) : ('bid' as const),
        rate,
      };
      const bid = live
        ? await this.bidRepository.update(live, {
            rate,
            rateHistory: [...(live.rateHistory ?? []), step] as never,
            // A new rate from the transporter replaces any counter still waiting.
            ...(live.counterStatus === 'pending' ? { counterStatus: null, counterRate: null } : {}),
            vehicleNumber: vehicleNumber ?? live.vehicleNumber,
            truckVerified,
            enteredBy: actorId,
            entryReason: input.reason ?? null,
          })
        : await this.bidRepository.create({
            tenantId,
            loadId,
            recipientId,
            source: 'transporter',
            lsPartnerBidId: null,
            transporterId: input.transporterId,
            rate,
            vehicleNumber,
            truckVerified,
            channel: 'web',
            expiresAt: bidWindowClosesAt(window),
            enteredBy: actorId,
            entryReason: input.reason ?? null,
            rateHistory: [step],
          });
      await this.recordBidActivity(load, actorId, bid, {
        revised: Boolean(live),
        rateChanged: !live || live.rate !== bid.rate,
      });
      return this.toView(bid, now, null);
    } catch (error) {
      rethrow(error, 'Failed to record bid');
    }
  }

  /** The transporter's own WhatsApp reply (Accept at the target rate, or a typed rate). Same bid
   *  as a web quote, with channel `whatsapp` and no entering user. Unlike a phone rate the shipper
   *  types in there is no 30-minute wait — the transporter is quoting directly — but the bid
   *  window (closes 1 hour before reporting) still applies. A transporter quoting again revises its live bid; the truck number is
   *  still asked for and entered as today (setBidTruck). */
  async recordWhatsappBid(
    tenantId: string,
    loadId: string,
    input: WhatsappBidInput,
  ): Promise<BidView> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      if (load.postingType !== 'market_fleet')
        throw new ConflictError('Only market fleet loads take bids');
      if (load.status !== 'created' && load.status !== 'bids_received') {
        throw new ConflictError('This load already has a truck — it no longer takes bids');
      }
      const now = this.now();
      const window = await this.windowOf(load);
      const closesAt = bidWindowClosesAt(window);
      if (now >= closesAt) throw new ConflictError(BIDDING_CLOSED_MESSAGE);

      let recipientId: string | null = null;
      if (load.postingId) {
        const recipient = await this.bidRepository.findTransporterRecipient(
          tenantId,
          load.postingId,
          input.transporterId,
        );
        if (!recipient) throw new ConflictError("This load wasn't sent to that transporter");
        recipientId = recipient.id;
      }
      const vehicleNumber = input.vehicleNumber ? normalizePlate(input.vehicleNumber) : null;
      if (vehicleNumber) await this.assertTruckFree(load, vehicleNumber);
      const live = await this.bidRepository.findLive(tenantId, loadId, input.transporterId);
      if (!live && input.rate === undefined) {
        throw new ConflictError('The truck number came before any rate for this load');
      }
      const rate = input.rate === undefined ? live!.rate : String(input.rate);
      const rateChanged = !live || rate !== live.rate;
      // VAHAN before anything is saved, as for a web bid: a truck it fails refuses the bid.
      const truckVerified = await this.bidTruckVerdict(load, vehicleNumber, live);
      // No entering user: the transporter quoted on WhatsApp (channel `whatsapp`).
      const step = {
        at: now.toISOString(),
        by: null,
        kind: live ? ('revised' as const) : ('bid' as const),
        rate,
      };
      const bid = live
        ? await this.bidRepository.update(live, {
            rate,
            ...(rateChanged
              ? {
                  rateHistory: [...(live.rateHistory ?? []), step] as never,
                  // A new rate from the transporter replaces any counter still waiting.
                  ...(live.counterStatus === 'pending'
                    ? { counterStatus: null, counterRate: null }
                    : {}),
                }
              : {}),
            vehicleNumber: vehicleNumber ?? live.vehicleNumber,
            truckVerified,
          })
        : await this.bidRepository.create({
            tenantId,
            loadId,
            recipientId,
            source: 'transporter',
            lsPartnerBidId: null,
            transporterId: input.transporterId,
            rate,
            vehicleNumber,
            truckVerified,
            channel: 'whatsapp',
            expiresAt: closesAt,
            enteredBy: null,
            entryReason: 'Quoted by the transporter on WhatsApp',
            rateHistory: [step],
          });
      await this.recordBidActivity(load, null, bid, {
        revised: Boolean(live),
        channel: 'whatsapp',
        rateChanged,
      });
      // NEG-02: his new price answers the shipper's counter — the shipper hears it.
      if (live?.counterStatus === 'pending' && rateChanged) {
        await this.onLoadEvent?.({
          kind: 'counter_replied',
          tenantId,
          loadId,
          bidId: bid.id,
          at: now,
        });
      }
      return this.toView(bid, now, null);
    } catch (error) {
      rethrow(error, 'Failed to record the WhatsApp bid');
    }
  }

  /** NEG-01 Accept offer: the transporter accepts the shipper's counter on his own bid. The
   *  counter becomes the bid's rate and the bid is accepted, as the shipper who countered (the
   *  answer is recorded for them, as when they note a phone answer). Null when he has no live bid
   *  with a counter waiting. */
  async acceptCounter(
    tenantId: string,
    loadId: string,
    transporterId: string,
  ): Promise<LoadEntity | null> {
    const live = await this.findLiveTransporterBid(tenantId, loadId, transporterId);
    if (!live || live.counterStatus !== 'pending' || !live.counteredBy) return null;
    await this.answerCounter(tenantId, live.counteredBy, loadId, live.id, { accepted: true });
    return this.acceptBid(tenantId, live.counteredBy, loadId, live.id);
  }

  /** The transporter's live bid on a load, if any (expired ones excluded). */
  /** BID-T6 Send new bid: a reduction on the transporter's live bid. Refused when the first bid
   *  plus 3 reductions are used, or when the rate is above his last bid less the minimum step
   *  (`max_allowed`). Saved like any WhatsApp bid, so BID-T4 and BID-T5 follow. */
  async reduceWhatsappBid(
    tenantId: string,
    loadId: string,
    transporterId: string,
    newRate: number,
  ): Promise<BidReductionResult> {
    const live = await this.findLiveTransporterBid(tenantId, loadId, transporterId);
    if (!live) return { status: 'no_bid' };
    if (reductionsLeft(live.rateHistory) === 0) return { status: 'locked' };
    const maxAllowed = maxAllowedRate(live.rate, DEFAULT_MIN_BID_STEP_RUPEES);
    if (newRate > maxAllowed) return { status: 'too_high', maxAllowed };
    await this.recordWhatsappBid(tenantId, loadId, { transporterId, rate: newRate });
    const saved = await this.findLiveTransporterBid(tenantId, loadId, transporterId);
    return {
      status: 'reduced',
      rate: newRate,
      reductionsLeft: reductionsLeft(saved?.rateHistory),
    };
  }

  /** BID-T7 No, keep my bid: no more reduce alerts on this load. Null when he has no live bid. */
  async stopReduceAlerts(
    tenantId: string,
    loadId: string,
    transporterId: string,
  ): Promise<LoadBidEntity | null> {
    const live = await this.findLiveTransporterBid(tenantId, loadId, transporterId);
    if (!live) return null;
    return this.bidRepository.update(live, { reduceAlertsStopped: true });
  }

  /** The load's live bids, for BID-T5's positions (Loadsmart's included). */
  async listLiveBids(tenantId: string, loadId: string): Promise<LoadBidEntity[]> {
    const now = this.now();
    return (await this.bidRepository.listByLoad(tenantId, loadId)).filter(
      (bid) => effectiveBidStatus(bid, now) === 'received',
    );
  }

  async findLiveTransporterBid(
    tenantId: string,
    loadId: string,
    transporterId: string,
  ): Promise<LoadBidEntity | null> {
    const live = await this.bidRepository.findLive(tenantId, loadId, transporterId);
    return live && effectiveBidStatus(live, this.now()) === 'received' ? live : null;
  }

  /** "Ask for the number" — the transporter's truck number arrives after its rate. */
  async setBidTruck(
    tenantId: string,
    actorId: string,
    loadId: string,
    bidId: string,
    vehicleNumberInput: string,
  ): Promise<BidView> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      const bid = await this.bidRepository.findById(tenantId, loadId, bidId);
      if (!bid) throw new NotFoundError(`Bid ${bidId} not found on load ${loadId}`);
      const now = this.now();
      if (effectiveBidStatus(bid, now) !== 'received') {
        throw new ConflictError(`This bid is ${effectiveBidStatus(bid, now)}`);
      }
      const vehicleNumber = normalizePlate(vehicleNumberInput);
      await this.assertTruckFree(load, vehicleNumber);
      // VAHAN before the bid takes the truck: a truck it fails leaves the bid as it was.
      const truckVerified = await this.truckVerdictBeforeSave(load, vehicleNumber, bid.id);
      const updated = await this.bidRepository.update(bid, { vehicleNumber, truckVerified });
      await this.loadActivityService.record(tenantId, loadId, actorId, 'BID_RECORDED', null, null, {
        bidId,
        transporterId: bid.transporterId,
        vehicleNumber,
        truckAdded: true,
      });
      return this.toView(updated, now, null);
    } catch (error) {
      rethrow(error, 'Failed to set the bid truck');
    }
  }

  /** The transporters an indent load is offered to — only these may accept or reject it. Today
   *  an indent goes to its one contracted transporter (`load.transporterId`); when posting sends
   *  an indent to several, only this changes. The posting's recipient rows can't be used: after
   *  one truck of a multi-truck indent is rejected, every transporter of the shipper is added to
   *  the posting while its other trucks are still indents. */
  private indentTransporterIds(load: LoadEntity): string[] {
    return load.transporterId ? [load.transporterId] : [];
  }

  /** The indent load at Created, offered to `transporterId`, with its recipient row (null for a
   *  load planned without a posting). */
  private async assertOpenIndentFor(
    tenantId: string,
    loadId: string,
    transporterId: string,
  ): Promise<{ load: LoadEntity; recipient: LoadRecipientEntity | null }> {
    const load = await this.assertLoad(tenantId, loadId);
    if (load.postingType !== 'indent') throw new ConflictError('This load is not an indent');
    if (load.status !== 'created') {
      throw new ConflictError('The indent has already been accepted');
    }
    if (!this.indentTransporterIds(load).includes(transporterId)) {
      throw new ConflictError("This indent wasn't sent to that transporter");
    }
    const recipient = load.postingId
      ? await this.bidRepository.findTransporterRecipient(tenantId, load.postingId, transporterId)
      : null;
    return { load, recipient };
  }

  /** An indent transporter accepts and sends the truck number, at the contract rate — on
   *  WhatsApp, or the shipper enters an acceptance given by phone. That is the award to that
   *  transporter: the load moves to Bids received on the indent route (`indent_accepted`), and
   *  the memo follows. */
  async recordIndentAcceptance(
    tenantId: string,
    actorId: string | null,
    loadId: string,
    transporterId: string,
    vehicleNumberInput: string,
    /** `whatsapp` when the transporter accepted on WhatsApp (no entering user). */
    channel: BidChannel = 'web',
    /** Why the shipper entered it on the transporter's behalf — kept on the bid. */
    reason?: string,
  ): Promise<BidView> {
    try {
      const { load, recipient } = await this.assertOpenIndentFor(tenantId, loadId, transporterId);
      if (!load.freightValue) throw new ConflictError('This indent has no contract rate');

      const vehicleNumber = normalizePlate(vehicleNumberInput);
      await this.assertTruckFree(load, vehicleNumber);

      // An indent still at Created takes no bids, so a live bid of this transporter here is one a
      // failed acceptance left behind. Close it, or the one-live-bid-per-transporter index
      // rejects this acceptance (seen live 19 Nov on LOAD-1010).
      const leftover = await this.bidRepository.findLive(tenantId, loadId, transporterId);
      if (leftover) await this.bidRepository.markRejected(leftover, actorId);

      const created = await this.bidRepository.create({
        tenantId,
        loadId,
        recipientId: recipient?.id ?? null,
        source: 'transporter',
        lsPartnerBidId: null,
        transporterId,
        rate: load.freightValue,
        vehicleNumber,
        channel,
        expiresAt: null,
        enteredBy: actorId,
        entryReason:
          reason ??
          (channel === 'whatsapp'
            ? 'Indent accepted by the transporter on WhatsApp'
            : 'Indent accepted by the transporter'),
      });
      let bid: LoadBidEntity;
      let truckCheck: LoadVerificationEntity | null;
      try {
        ({ bid, check: truckCheck } = await this.checkBidTruck(created));
        await this.stageService.transition({
          tenantId,
          loadId,
          trigger: 'indent_accepted',
          // On WhatsApp the contracted transporter accepts it themselves — no user is signed in,
          // and `system` (the default without an actorId) may not take an indent.
          ...(channel === 'whatsapp'
            ? { actorType: 'transporter' as const, channel: 'whatsapp' as const }
            : {}),
          actorId,
          load,
          auditAction: 'LOAD_BID_ACCEPTED',
          fields: {
            transporterId,
            vehicleNumber,
            freightType: load.freightType ?? 'flat',
            awardedBidId: bid.id,
          },
          metadata: { bidId: bid.id, transporterId: bid.transporterId, rate: bid.rate },
        });
      } catch (error) {
        // The truck check is a VAHAN call, so this can't be one DB transaction: undo the bid
        // instead, so a failed acceptance leaves nothing live behind.
        await this.bidRepository.markRejected(created, actorId);
        throw error;
      }
      await this.bidRepository.accept(bid, actorId);
      if (recipient && recipient.replyStatus !== 'accepted') {
        await this.bidRepository.recordRecipientReply(recipient.id, 'accepted', this.now());
      }
      await this.recordBidActivity(load, actorId, bid, { indent: true });
      await this.onLoadEvent?.({
        kind: 'indent_accepted',
        tenantId,
        loadId,
        transporterId: bid.transporterId,
        at: this.now(),
      });
      // LS_N_0108: a truck VAHAN failed is told to the transporter now, not only on the memo path
      // (the acceptance still goes through; the memo waits for a truck that passes).
      if (truckCheck?.status === 'failed') {
        await this.notifyParties?.({
          kind: 'check_failed',
          tenantId,
          loadId,
          failures: [
            {
              kind: 'truck',
              item: `truck ${vehicleNumber}`,
              issue: truckCheck.failures.join('; ') || 'the truck failed its check',
              vehicleNumber,
              driverName: null,
            },
          ],
        });
      }
      return this.toView({ ...bid, status: 'accepted' }, this.now(), 1);
    } catch (error) {
      rethrow(error, 'Failed to record indent acceptance');
    }
  }

  /** "Transporter accepted" — the shipper enters an indent transporter's acceptance given by
   *  phone (reason optional; their name is kept).
   *   - without a truck number: noted on the transporter's recipient row and as an
   *     INDENT_ACCEPTED activity (WhatsApp then asks that transporter for the truck); the load
   *     stays at Created;
   *   - with one: the award to that transporter (recordIndentAcceptance). */
  async acceptIndentOnBehalf(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: IndentAcceptanceInput,
  ): Promise<IndentAcceptanceResult> {
    try {
      const { transporterId } = input;
      const { load, recipient } = await this.assertOpenIndentFor(tenantId, loadId, transporterId);
      if (!load.freightValue) throw new ConflictError('This indent has no contract rate');
      const alreadyAccepted = recipient?.replyStatus === 'accepted';
      const now = this.now();

      if (input.vehicleNumber) {
        const bid = await this.recordIndentAcceptance(
          tenantId,
          actorId,
          loadId,
          transporterId,
          input.vehicleNumber,
          'web',
          input.reason,
        );
        return { loadId, transporterId, loadStatus: 'bids_received', waitingFor: null, bid };
      }

      if (alreadyAccepted) {
        throw new ConflictError(
          'This transporter has already accepted — add the truck number to award the indent',
        );
      }
      if (recipient) await this.bidRepository.recordRecipientReply(recipient.id, 'accepted', now);
      const metadata = {
        transporterId,
        rate: load.freightValue,
        reason: input.reason ?? null,
        onBehalf: true,
        waitingFor: 'truck',
      };
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'INDENT_ACCEPTED',
        null,
        null,
        metadata,
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_INDENT_ACCEPTED',
        resourceType: 'load',
        newData: { id: loadId, ...metadata },
      });
      return { loadId, transporterId, loadStatus: load.status, waitingFor: 'truck', bid: null };
    } catch (error) {
      rethrow(error, 'Failed to record the indent acceptance');
    }
  }

  /** Truck and driver entered together on an indent not awarded yet (still at Created): the
   *  truck awards it to the indent's transporter first, so the driver can be named in the same
   *  call. With several indent transporters the shipper says who took it on /indent/accept
   *  first. A no-op on any other load. */
  async awardWaitingIndent(
    tenantId: string,
    actorId: string,
    loadId: string,
    vehicleNumber: string | undefined,
    reason: string | undefined,
  ): Promise<void> {
    const load = await this.assertLoad(tenantId, loadId);
    if (load.postingType !== 'indent' || load.status !== 'created') return;
    if (!vehicleNumber) {
      throw new ValidationError('Add the truck number — this indent has no truck yet');
    }
    const [transporterId, ...others] = this.indentTransporterIds(load);
    if (!transporterId) {
      throw new ConflictError('This indent has no contracted transporter');
    }
    if (others.length > 0) {
      throw new ConflictError(
        'This indent went to several transporters — record who accepted it on /indent/accept with the truck number',
      );
    }
    await this.acceptIndentOnBehalf(tenantId, actorId, loadId, {
      transporterId,
      vehicleNumber,
      ...(reason ? { reason } : {}),
    });
  }

  /** The contracted transporter rejected the indent — recorded by the shipper, or by the
   *  transporter's own Reject on WhatsApp (actorId null). "The load goes to
   *  the open market (Loadsmart included) and the contract's non-placement penalty applies, if
   *  any": the load becomes a market load at Created (`indent_rejected`), the contract rate is
   *  kept as the expected price, the shipper's active transporters become recipients and Loadsmart
   *  opens its sourcing. The change and the penalty are kept in load_route_changes. */
  async recordIndentRejection(
    tenantId: string,
    actorId: string | null,
    loadId: string,
    transporterId: string,
    reason: string,
  ): Promise<LoadEntity> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      if (load.postingType !== 'indent') throw new ConflictError('This load is not an indent');
      if (load.status !== 'created') {
        throw new ConflictError('The indent was already accepted');
      }
      if (!this.indentTransporterIds(load).includes(transporterId)) {
        throw new ConflictError("This indent wasn't sent to that transporter");
      }
      const recipient = load.postingId
        ? await this.bidRepository.findTransporterRecipient(tenantId, load.postingId, transporterId)
        : null;
      if (recipient) {
        await this.bidRepository.recordRecipientReply(recipient.id, 'rejected', this.now());
      }
      // Another indent transporter can still take it: only this one's "no" is kept.
      if (this.indentTransporterIds(load).some((id) => id !== transporterId)) {
        await this.loadActivityService.record(
          tenantId,
          loadId,
          actorId,
          'INDENT_REJECTED',
          null,
          null,
          { reason, transporterId, convertedToMarket: false },
        );
        await this.auditService.log({
          tenantId,
          userId: actorId,
          action: 'LOAD_INDENT_REJECTED',
          resourceType: 'load',
          newData: { id: loadId, transporterId, reason, convertedToMarket: false },
        });
        return load;
      }
      const posting = load.postingId
        ? await this.bidRepository.findPosting(tenantId, load.postingId)
        : null;
      const contractId = posting?.contractId ?? null;
      const penalty = contractId
        ? await this.bidRepository.findContractPenalty(tenantId, contractId)
        : null;

      const updated = await this.stageService.transition({
        tenantId,
        loadId,
        trigger: 'indent_rejected',
        // No actorId = the transporter's own Reject on WhatsApp (no user signed in); `system`
        // (the default without an actorId) may not reject an indent — same as indent_accepted.
        ...(actorId === null
          ? { actorType: 'transporter' as const, channel: 'whatsapp' as const }
          : {}),
        actorId,
        load,
        auditAction: 'LOAD_INDENT_REJECTED',
        fields: {
          transporterId: null,
          freightValue: null,
          expectedRate: load.expectedRate ?? load.freightValue,
        },
        metadata: { reason, contractId, penalty, transporterId },
      });
      await this.bidRepository.recordRouteChange({
        tenantId,
        loadId,
        fromPostingType: 'indent',
        toPostingType: 'market_fleet',
        reason,
        contractId,
        transporterId,
        penaltyAmount: penalty,
        changedBy: actorId,
      });
      const recipients = load.postingId
        ? await this.bidRepository.addTransporterRecipients(tenantId, load.postingId)
        : 0;
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'INDENT_REJECTED',
        'indent',
        'market_fleet',
        { reason, transporterId, penalty, recipientsAdded: recipients },
      );
      // "Loadsmart included" — Loadsmart opens its sourcing as for any market post.
      await this.postingHooks.onMarketLoadsPosted?.([updated], actorId);
      await this.onLoadEvent?.({
        kind: 'indent_rejected',
        tenantId,
        loadId,
        transporterId,
        at: this.now(),
      });
      return updated;
    } catch (error) {
      rethrow(error, 'Failed to record the indent rejection');
    }
  }

  private async recordBidActivity(
    load: LoadEntity,
    actorId: string | null,
    bid: LoadBidEntity,
    extra: Record<string, unknown>,
  ): Promise<void> {
    const metadata = {
      bidId: bid.id,
      transporterId: bid.transporterId,
      rate: bid.rate,
      vehicleNumber: bid.vehicleNumber,
      reason: bid.entryReason,
      ...extra,
    };
    // The first bid on a market load moves it to Bids received. An indent's acceptance already
    // moved it (indent_accepted).
    if (load.status === 'created' && load.postingType === 'market_fleet') {
      await this.stageService.transition({
        tenantId: load.tenantId,
        loadId: load.id,
        trigger: 'first_bid',
        actorType: bid.source === 'loadsmart' ? 'ls_team' : 'shipper',
        actorId,
        load,
        metadata,
      });
    }
    await this.loadActivityService.record(
      load.tenantId,
      load.id,
      actorId,
      'BID_RECORDED',
      null,
      null,
      metadata,
    );
    await this.auditService.log({
      tenantId: load.tenantId,
      userId: actorId,
      action: 'LOAD_BID_RECORDED',
      resourceType: 'load_bid',
      newData: { id: bid.id, loadId: load.id, ...metadata },
    });
    // A market load's bids reach the shipper on WhatsApp too (an indent's acceptance doesn't).
    if (load.postingType === 'market_fleet') {
      await this.notifyParties?.({
        kind: bid.source === 'loadsmart' ? 'loadsmart_bid_sent' : 'bid_received',
        tenantId: load.tenantId,
        loadId: load.id,
        bidId: bid.id,
      });
      // BID-T4 / BID-T5: the bidder's confirmation, and everyone not lowest gets their position.
      await this.notifyParties?.({
        kind: 'bid_ranked',
        tenantId: load.tenantId,
        loadId: load.id,
        bidId: bid.id,
        rateChanged: extra.rateChanged !== false,
      });
      await this.onLoadEvent?.({
        kind: bid.source === 'loadsmart' ? 'loadsmart_bid_sent' : 'bids_received',
        tenantId: load.tenantId,
        loadId: load.id,
        bidId: bid.id,
        at: this.now(),
      });
    }
  }

  /** The shipper accepts a bid — only a live bid with a truck that hasn't failed its check, and
   *  only once per load. The load stays at Bids received with the award on it
   *  (`transporter_awarded`, or `loadsmart_awarded` for Loadsmart's bid) and the load's other live
   *  bids are rejected; the accepted load memo moves it to Truck assigned. */
  async acceptBid(
    tenantId: string,
    actorId: string,
    loadId: string,
    bidId: string,
  ): Promise<LoadEntity> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      if (load.status !== 'bids_received') {
        throw new ConflictError('Only a load with bids received can have a bid accepted');
      }
      if (load.awardedBidId) throw new ConflictError('A bid is already accepted on this load');
      const bid = await this.bidRepository.findById(tenantId, loadId, bidId);
      if (!bid) throw new NotFoundError(`Bid ${bidId} not found on load ${loadId}`);

      const now = this.now();
      const blocker = acceptBlocker(bid, now);
      if (blocker) {
        await this.expireStale(tenantId, [bid], now);
        throw new ConflictError(blocker);
      }
      if (bid.vehicleNumber) await this.assertTruckFree(load, bid.vehicleNumber);

      const toLoadsmart = bid.source === 'loadsmart';
      const awarded = await this.stageService.transition({
        tenantId,
        loadId,
        trigger: toLoadsmart ? 'loadsmart_awarded' : 'transporter_awarded',
        actorId,
        load,
        auditAction: 'LOAD_BID_ACCEPTED',
        fields: {
          transporterId: bid.transporterId,
          vehicleNumber: bid.vehicleNumber,
          freightValue: bid.rate,
          freightType: load.freightType ?? 'flat',
          driverName: null,
          driverNumber: null,
          awardedBidId: bid.id,
        },
        metadata: { bidId, transporterId: bid.transporterId, rate: bid.rate },
      });
      await this.bidRepository.accept(bid, actorId);
      await this.bidRepository.rejectOthers(tenantId, loadId, bid.id, actorId);
      if (toLoadsmart) await this.onLoadsmartBidAccepted?.(bid, awarded, actorId);
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'BID_ACCEPTED',
        null,
        bid.id,
        { transporterId: bid.transporterId, rate: bid.rate, vehicleNumber: bid.vehicleNumber },
      );
      // LS_N_0016 — truck assigned through the accepted bid. The bid's truck is typed in by the
      // transporter and its driver is named later (load memo), so neither is in the masters —
      // but the truck passed VAHAN (the bid card's "Verified"), and the message says so.
      await this.onLoadEvent?.({
        kind: 'assigned',
        tenantId,
        loadId,
        at: now,
        vehicleChecked: false,
        driverChecked: false,
        vehicleVerifiedOnVahan: bid.truckVerified === true,
      });
      // LS_N_0068 — accepting Loadsmart's bid is not the confirmation: the shipper is told the
      // truck and driver details come next, then the load memo.
      if (toLoadsmart) {
        await this.onLoadEvent?.({
          kind: 'loadsmart_bid_accepted',
          tenantId,
          loadId,
          bidId: bid.id,
          at: now,
        });
      }
      return awarded;
    } catch (error) {
      rethrow(error, 'Failed to accept bid');
    }
  }
}
