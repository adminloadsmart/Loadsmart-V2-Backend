import { DataSource, In, IsNull, Not } from 'typeorm';
import { AppError } from '../../../shared/errors';
import { UserEntity } from '../../auth/entities/user.entity';
import { LoadBidEntity } from '../../loads/bids/load-bid.entity';
import { LoadEntity } from '../../loads/entities/load.entity';
import { sortByLoadCode } from '../../loads/utils/code.util';
import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import { MessageLogEntity } from '../entities/message-log.entity';
import {
  BID_ID_VARIABLE,
  CHARGE_ID_VARIABLE,
  CHARGE_APPROVAL_TEMPLATE_KEY,
  CHARGE_QUERY_MAX_LENGTH,
  LANE_LABEL_MAX_LENGTH,
  LIVE_BID_STATUS,
  MEMO_ID_VARIABLE,
  MEMO_TIMED_OUT_TEMPLATE_KEY,
  MEMO_WAITING_LOAD_STATUS,
  OFFER_ANSWER_RESOLUTIONS,
  WHATSAPP_ANSWERABLE_LOAD_STATUSES,
} from '../messaging.constants';
import { InboundResolution, OfferAction, RecipientLoadStage } from '../messaging.types';
import {
  ActionOutcome,
  ComparableBid,
  OpenRecipientLoad,
  RecipientLoadContext,
  ReplyActions,
  SenderIdentity,
} from '../router/reply-router.ports';
import { bidIdOfButton } from '../parsers/reply-value.parsers';
import { REPLY_TEXTS } from '../router/reply-texts';
import { storedPhoneVariantsOf } from './phone-variants';
import { formatReportingTime } from './offer-formatting';
import { LoadingPapersFormActions } from './loading-papers-form-actions';
import {
  CallRateGateway,
  LiveBidSummaryRow,
  NoTruckGateway,
  LiveLoadsmartBid,
  MemoGateway,
  ShipperBidGateway,
  ShipperChargeGateway,
  ShipperLoad,
  ShipperLoadStore,
  ShipperUser,
  TappedBid,
} from './load-notices.interface';

/**
 * ReplyActions for shipper users, as the user who posted the load (same rules as the app):
 * - Loadsmart's bid (LS_N_0067): Accept accepts it, Counter asks "Type your price in ₹" and the
 *   typed price counters it (Placement answers), Reject rejects it.
 * - The load memo (LS_N_0069): Accept memo accepts it (LoadMemoService.accept).
 * Which one a reply answers follows the load: a live Loadsmart bid before the award, the memo
 * after it. Trucks, details and attachments from a shipper go to review.
 */
export class ShipperReplyActions implements ReplyActions {
  constructor(
    private readonly store: ShipperLoadStore,
    private readonly memos: MemoGateway,
    private readonly bids: ShipperBidGateway,
    /** Placement console v2: Not confirmed by me on LS_N_0137 (LsPlacementOfferService). */
    private readonly callRates?: CallRateGateway,
    /** Placement console v2: Placed elsewhere / Still need it on LS_N_0138. */
    private readonly noTruck?: NoTruckGateway,
    private readonly charges?: ShipperChargeGateway,
    /** LS_N_0074 Not reached. */
    private readonly arrivals?: LoadingPapersFormActions,
  ) {}

  async findOpenLoadsForSender(sender: SenderIdentity): Promise<OpenRecipientLoad[]> {
    const users = await this.store.findUsersByPhone(storedPhoneVariantsOf(sender.phone));
    const open: OpenRecipientLoad[] = [];
    for (const user of users) {
      for (const load of await this.store.findLoadsWithLoadsmartBid(user)) {
        open.push({
          ...contextOf(load, user.id),
          stage: await this.bidStage(load, user.id),
          laneLabel: `Loadsmart's bid · ${load.loadCode}`.slice(0, LANE_LABEL_MAX_LENGTH),
        });
      }
      for (const load of await this.store.findLoadsAwaitingMemo(user)) {
        if ((await this.memoStatus(load)) !== 'sent') continue;
        open.push({ ...contextOf(load, user.id), stage: 'offered', laneLabel: memoLabelOf(load) });
      }
    }
    return open;
  }

  async stageOf(context: RecipientLoadContext): Promise<RecipientLoadStage> {
    const load = await this.loadFor(context);
    if (!load) return 'closed';
    if (await this.store.findLiveLoadsmartBid(load.tenantId, load.loadId)) {
      return this.bidStage(load, context.recipientRefId);
    }
    return (await this.memoStatus(load)) === 'sent' ? 'offered' : 'closed';
  }

  /** LS_N_0103 Compare bids: the live bids, lowest first. The transporter's name is the bidder
   *  on its own bid; Loadsmart's bid never names the partner behind it. */
  async listBidsToCompare(context: RecipientLoadContext): Promise<ComparableBid[]> {
    const load = await this.loadFor(context);
    if (!load) return [];
    const bids = await this.store.listLiveBids(load.tenantId, load.loadId);
    return bids.map((bid) => ({
      id: bid.id,
      title: `₹${Number(bid.rate).toLocaleString('en-IN')}`,
      description: [
        bid.source === 'loadsmart' ? 'Loadsmart' : (bid.bidderName ?? 'Transporter'),
        bid.vehicleNumber ? `Truck ${bid.vehicleNumber}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
    }));
  }

  async applyOfferAction(
    context: RecipientLoadContext,
    action: OfferAction,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const load = await this.loadFor(context);
    if (!load) return closed(context.loadRef);
    if (action === 'not_confirmed') return this.disputeCallRate(load, context.recipientRefId);
    if (action === 'placed_elsewhere') return this.placedElsewhere(load, context.recipientRefId);
    // Approve charge on LS_N_0078 (the charge is the message's `charge_id`).
    if (
      context.messageLogId &&
      (await this.store.templateKeyOfMessage(context.messageLogId)) === CHARGE_APPROVAL_TEMPLATE_KEY
    ) {
      return this.answerCharge(load, context.recipientRefId, action, context.messageLogId);
    }
    // Not reached on LS_N_0074: the arrival is flagged and Tracking calls.
    if (action === 'not_reached') {
      return this.arrivals
        ? this.arrivals.disputeArrival(context)
        : { resolution: 'needs_review', note: 'Not reached is not taken on WhatsApp' };
    }
    // Accept / Reject on a bid picked from the Compare bids list (LS_N_0103).
    const pickedBidId = bidIdOfButton(inbound.buttonId);
    if (pickedBidId) return this.answerPickedBid(load, pickedBidId, context.recipientRefId, action);
    // Accept / Reject on NEG-02: the transporter's price on the bid that message names.
    const negotiatedBidId = await this.negotiatedBidOf(context.messageLogId);
    if (negotiatedBidId) {
      return this.answerPickedBid(load, negotiatedBidId, context.recipientRefId, action);
    }
    // A tap on an older LS_N_0067 after a revised bid went out: "This bid has been updated."
    const tappedBid =
      context.messageLogId &&
      LOADSMART_BID_TEMPLATE_KEYS.includes(
        (await this.store.templateKeyOfMessage(context.messageLogId)) ?? '',
      )
        ? await this.store.bidOfMessage(context.messageLogId)
        : null;
    if (tappedBid) {
      const live = await this.store.findLiveLoadsmartBid(load.tenantId, load.loadId);
      if (live?.id !== tappedBid.bidId) return lateBidTap(tappedBid);
    }
    // A tap on an LS_N_0069 message is about the memo, even if Loadsmart's bid is live again
    // (a rejected memo puts it back).
    const tappedMemo = context.messageLogId
      ? await this.store.memoOfMessage(context.messageLogId)
      : null;
    const bid = tappedMemo
      ? null
      : await this.store.findLiveLoadsmartBid(load.tenantId, load.loadId);
    const tappedBidCard =
      !bid &&
      !tappedMemo &&
      context.messageLogId &&
      LOADSMART_BID_TEMPLATE_KEYS.includes(
        (await this.store.templateKeyOfMessage(context.messageLogId)) ?? '',
      );
    if (tappedBidCard && (await this.currentMemo(load))) {
      // A tap on an old bid card once the bid was accepted (a memo exists).
      return {
        resolution: 'late',
        note: "tap on Loadsmart's bid after it was accepted",
        confirmationText: REPLY_TEXTS.loadsmartBidAlreadyAccepted(load.loadCode),
      };
    }
    if (tappedBidCard && !bid) {
      return {
        resolution: 'late',
        note: 'tap on a Loadsmart bid that is no longer live',
        confirmationText: REPLY_TEXTS.loadsmartBidUpdated(load.loadCode),
      };
    }
    return bid
      ? this.answerBid(load, bid, context.recipientRefId, action)
      : this.answerMemo(load, context.recipientRefId, action, context.messageLogId);
  }

  /** A typed price: the shipper's counter to Loadsmart's live bid. */
  async applyRate(
    context: RecipientLoadContext,
    rate: number,
    _truckNumber: string | null,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const load = await this.loadFor(context);
    // Counter on NEG-02: the next offer to that transporter (NEG-01 goes out again).
    const negotiatedBidId = await this.negotiatedBidOf(context.messageLogId);
    if (load && negotiatedBidId) {
      return this.attempt(load, async () => {
        await this.bids.counterBid(
          load.tenantId,
          context.recipientRefId,
          load.loadId,
          negotiatedBidId,
          {
            rate,
          },
        );
        return {
          resolution: 'bid_recorded',
          note: "shipper's counter to a transporter's price",
          confirmationText: REPLY_TEXTS.offerSent(load.loadCode),
        };
      });
    }
    const bid = load ? await this.store.findLiveLoadsmartBid(load.tenantId, load.loadId) : null;
    if (!load || !bid) return { resolution: 'needs_review', note: 'price from a shipper user' };
    return this.attempt(load, async () => {
      await this.bids.counterBid(load.tenantId, context.recipientRefId, load.loadId, bid.id, {
        rate,
      });
      return {
        resolution: 'bid_recorded',
        note: "shipper's counter to Loadsmart's bid",
        confirmationText: REPLY_TEXTS.counterRecorded(load.loadCode, rate),
      };
    });
  }

  /** The bid a tapped NEG-02 message is about, or null for any other message. */
  private async negotiatedBidOf(messageLogId: string | null): Promise<string | null> {
    if (!messageLogId) return null;
    if ((await this.store.templateKeyOfMessage(messageLogId)) !== 'NEG_02') return null;
    return (await this.store.bidOfMessage(messageLogId))?.bidId ?? null;
  }

  /** The text typed after Raise query on LS_N_0078: the shipper's question on the charge, which
   *  Tracking then answers (the charge shows Query raised). */
  async applyQuestion(
    context: RecipientLoadContext,
    text: string,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const load = await this.loadFor(context);
    const chargeId = load
      ? await this.store.chargeBeingQueried(load.loadId, context.recipientRefId)
      : null;
    if (!load || !chargeId || !this.charges) {
      return { resolution: 'needs_review', note: 'question without a charge to put it on' };
    }
    if (text.length > CHARGE_QUERY_MAX_LENGTH) {
      return {
        resolution: 'validation_failed',
        note: 'question over the length limit — asked again',
        confirmationText: REPLY_TEXTS.chargeQueryTooLong,
        asksFor: 'question',
      };
    }
    const charges = this.charges;
    return this.attempt(load, async () => {
      await charges.decideCharge(load.tenantId, context.recipientRefId, load.loadId, chargeId, {
        decision: 'queried',
        reason: text,
      });
      return {
        resolution: 'accepted',
        note: 'charge query raised on WhatsApp',
        confirmationText: REPLY_TEXTS.chargeQueryRecorded,
      };
    });
  }

  async applyTruck(): Promise<ActionOutcome> {
    return { resolution: 'needs_review', note: 'truck number from a shipper user' };
  }

  async applyDispatch(): Promise<ActionOutcome> {
    return { resolution: 'needs_review', note: 'truck details from a shipper user' };
  }

  async applySlip(): Promise<ActionOutcome> {
    return { resolution: 'needs_review', note: 'attachment from a shipper user' };
  }

  // ------------------------------------------------------------------ Loadsmart's bid

  private async answerBid(
    load: ShipperLoad,
    bid: LiveLoadsmartBid,
    userId: string,
    action: OfferAction,
  ): Promise<ActionOutcome> {
    switch (action) {
      case 'accept':
        return this.attempt(load, async () => {
          await this.bids.acceptBid(load.tenantId, userId, load.loadId, bid.id);
          return {
            resolution: 'accepted',
            note: "Loadsmart's bid accepted on WhatsApp",
            confirmationText: REPLY_TEXTS.loadsmartBidAccepted(load.loadCode),
          };
        });
      case 'negotiate':
        // Counter: the typed price comes next (applyRate).
        return { resolution: 'negotiating', nextPrompt: 'price_request' };
      case 'reject':
        return this.attempt(load, async () => {
          await this.bids.rejectBid(load.tenantId, userId, load.loadId, bid.id);
          // No reply to the shipper on a reject (LS_N_0067 artifact); Placement is alerted.
          return { resolution: 'rejected', note: "Loadsmart's bid rejected on WhatsApp" };
        });
      default:
        return { resolution: 'needs_review', note: `"${action}" on Loadsmart's bid` };
    }
  }

  /** LS_N_0138 Still need it: the new reporting time from the form reopens bidding. */
  async applyStillNeedIt(
    context: RecipientLoadContext,
    reportingAt: Date | null,
  ): Promise<ActionOutcome> {
    const load = await this.loadFor(context);
    if (!load) return closed(context.loadRef);
    if (!this.noTruck) return { resolution: 'needs_review', note: 'Still need it' };
    if (!reportingAt) {
      return {
        resolution: 'validation_failed',
        note: 'new reporting time not readable',
        confirmationText: REPLY_TEXTS.stillNeedItNotReadable,
      };
    }
    return this.attempt(load, async () => {
      const answer = await this.noTruck!.stillNeedIt(
        load.tenantId,
        load.loadId,
        context.recipientRefId,
        reportingAt,
      );
      return answer.outcome === 'reopened'
        ? {
            resolution: 'accepted',
            note: `still needs the truck, reporting ${answer.reportingAt.toISOString()}`,
            confirmationText: REPLY_TEXTS.stillNeedIt(formatReportingTime(answer.reportingAt)),
          }
        : {
            resolution: 'late',
            note: 'no truck prompt on a closed load',
            confirmationText: REPLY_TEXTS.noTruckClosed,
          };
    });
  }

  /** LS_N_0138 Placed elsewhere: Loadsmart stops working the load (Lost, placed elsewhere). */
  private async placedElsewhere(load: ShipperLoad, userId: string): Promise<ActionOutcome> {
    if (!this.noTruck) return { resolution: 'needs_review', note: 'Placed elsewhere' };
    return this.attempt(load, async () => {
      const outcome = await this.noTruck!.placedElsewhere(load.tenantId, load.loadId, userId);
      return outcome === 'stopped'
        ? {
            resolution: 'rejected',
            note: 'placed elsewhere',
            confirmationText: REPLY_TEXTS.placedElsewhere,
          }
        : {
            resolution: 'late',
            note: 'placed elsewhere on a closed load',
            confirmationText: REPLY_TEXTS.noTruckClosed,
          };
    });
  }

  /** LS_N_0137 Not confirmed by me: the rate is marked Disputed and Placement is alerted —
   *  until he accepts the memo, after which the tap changes nothing. */
  private async disputeCallRate(load: ShipperLoad, userId: string): Promise<ActionOutcome> {
    if (!this.callRates) return { resolution: 'needs_review', note: 'call-rate dispute' };
    const outcome = await this.callRates.disputeCallRate(load.tenantId, load.loadId, userId);
    switch (outcome) {
      case 'disputed':
      case 'already_disputed':
        return {
          resolution: 'rejected',
          note: `call rate ${outcome === 'disputed' ? 'disputed' : 'already disputed'}`,
          confirmationText: REPLY_TEXTS.callRateDisputed,
        };
      case 'confirmed_by_memo':
        return {
          resolution: 'late',
          note: 'dispute after the memo was accepted',
          confirmationText: REPLY_TEXTS.callRateConfirmedByMemo,
        };
      default:
        return { resolution: 'needs_review', note: 'dispute with no call rate on the load' };
    }
  }

  private async answerPickedBid(
    load: ShipperLoad,
    bidId: string,
    userId: string,
    action: OfferAction,
  ): Promise<ActionOutcome> {
    const live = await this.store.listLiveBids(load.tenantId, load.loadId);
    if (!live.some((bid) => bid.id === bidId)) {
      return {
        resolution: 'late',
        note: `bid ${bidId} is no longer live`,
        confirmationText: REPLY_TEXTS.loadsmartBidUpdated(load.loadCode),
      };
    }
    return this.answerBid(load, { id: bidId, rate: '' }, userId, action);
  }

  private async bidStage(load: ShipperLoad, userId: string): Promise<RecipientLoadStage> {
    return (await this.store.latestAnswer(load.loadId, userId)) === 'negotiating'
      ? 'awaiting_rate'
      : 'offered';
  }

  // ------------------------------------------------------------------ a charge to approve

  /** Approve charge / Raise query on LS_N_0078. Approve sends the charge to Super Admin's check
   *  (the same rules as the app; a charge already decided, queried or gone comes back as late).
   *  Raise query asks for the question, which applyQuestion then puts on the charge. */
  private async answerCharge(
    load: ShipperLoad,
    userId: string,
    action: OfferAction,
    messageLogId: string,
  ): Promise<ActionOutcome> {
    if (action === 'raise_query') {
      // The typed question comes next (applyQuestion).
      return {
        resolution: 'ignored',
        note: 'asked for the question on a charge',
        confirmationText: REPLY_TEXTS.chargeQueryPrompt,
        asksFor: 'question',
      };
    }
    const chargeId = await this.store.chargeOfMessage(messageLogId);
    if (action !== 'accept' || !chargeId || !this.charges) {
      return { resolution: 'needs_review', note: `"${action}" on a charge to approve` };
    }
    const charges = this.charges;
    return this.attempt(load, async () => {
      await charges.decideCharge(load.tenantId, userId, load.loadId, chargeId, {
        decision: 'approved',
      });
      return {
        resolution: 'accepted',
        note: 'charge approved on WhatsApp',
        confirmationText: REPLY_TEXTS.chargeApproved,
      };
    });
  }

  // ------------------------------------------------------------------ the load memo

  /** Accept memo / Reject memo on LS_N_0069. A tap on an older version is answered "A newer memo
   *  has been sent"; one on a memo already answered says so. First answer wins (the memo
   *  service's compare-and-set), across WhatsApp and the app. */
  private async answerMemo(
    load: ShipperLoad,
    userId: string,
    action: OfferAction,
    messageLogId: string | null,
  ): Promise<ActionOutcome> {
    if (action !== 'accept' && action !== 'reject') {
      return { resolution: 'needs_review', note: `"${action}" on a load memo` };
    }
    const tapped = messageLogId ? await this.store.memoOfMessage(messageLogId) : null;
    if (tapped?.templateKey === MEMO_TIMED_OUT_TEMPLATE_KEY && action === 'accept') {
      return this.askForNewMemo(load, userId, tapped.memoId);
    }
    const memo = await this.currentMemo(load);
    if (!memo) return closed(load.loadCode);
    const tappedMemoId = tapped?.memoId ?? null;
    if (tappedMemoId && tappedMemoId !== memo.id) {
      return {
        resolution: 'late',
        note: `tap on memo ${tappedMemoId}; the current one is ${memo.id}`,
        confirmationText: REPLY_TEXTS.memoSuperseded(load.loadCode),
      };
    }
    if (memo.status === 'expired') {
      return {
        resolution: 'late',
        note: 'load memo expired',
        confirmationText: REPLY_TEXTS.memoExpired(load.loadCode),
      };
    }
    if (memo.status === 'accepted' || memo.status === 'rejected') {
      return {
        resolution: 'late',
        note: `load memo already ${memo.status}`,
        confirmationText: REPLY_TEXTS.memoAlreadyAnswered(load.loadCode, memo.status),
      };
    }
    if (memo.status !== 'sent') return closed(load.loadCode);
    if (action === 'reject') {
      return this.attempt(load, async () => {
        await this.memos.reject(load.tenantId, userId, load.loadId);
        return {
          resolution: 'rejected',
          note: 'load memo rejected on WhatsApp',
          confirmationText: REPLY_TEXTS.memoRejected(load.loadCode),
        };
      });
    }
    return this.attempt(load, async () => {
      await this.memos.accept(load.tenantId, userId, load.loadId, {});
      const accepted = await this.memos.getCurrent(load.tenantId, load.loadId);
      return {
        resolution: 'accepted',
        note: 'load memo accepted on WhatsApp',
        confirmationText: REPLY_TEXTS.memoAccepted(load.loadCode, accepted.vehicleNumber),
      };
    });
  }

  /** LS_N_0070 I still want the truck: once per expired memo; the truck's broker / transporter
   *  is asked if it is still free (MEMO-01). */
  private async askForNewMemo(
    load: ShipperLoad,
    userId: string,
    memoId: string,
  ): Promise<ActionOutcome> {
    return this.attempt(load, async () => {
      const result = await this.memos.requestNewMemo(load.tenantId, userId, load.loadId, memoId);
      switch (result) {
        case 'requested':
          return {
            resolution: 'accepted',
            note: 'new load memo requested on WhatsApp',
            confirmationText: REPLY_TEXTS.memoResendRequested(load.loadCode),
          };
        case 'already_requested':
          return {
            resolution: 'late',
            note: 'new load memo already requested',
            confirmationText: REPLY_TEXTS.memoResendAlreadyRequested(load.loadCode),
          };
        case 'superseded':
          return {
            resolution: 'late',
            note: `request on memo ${memoId}; a newer one was sent`,
            confirmationText: REPLY_TEXTS.memoSuperseded(load.loadCode),
          };
        case 'not_expired':
          return {
            resolution: 'late',
            note: 'load memo not expired yet',
            confirmationText: REPLY_TEXTS.memoStillOpen(load.loadCode),
          };
        default:
          return closed(load.loadCode);
      }
    });
  }

  /** The latest memo, or null when there is none. */
  private async currentMemo(
    load: ShipperLoad,
  ): Promise<{ id: string; status: string; vehicleNumber: string } | null> {
    try {
      return await this.memos.getCurrent(load.tenantId, load.loadId);
    } catch (error) {
      if (error instanceof AppError) return null;
      throw error;
    }
  }

  /** The latest memo's status ('sent', 'expired', 'accepted'…), or null when there is none. */
  private async memoStatus(load: ShipperLoad): Promise<string | null> {
    try {
      return (await this.memos.getCurrent(load.tenantId, load.loadId)).status;
    } catch (error) {
      if (error instanceof AppError) return null;
      throw error;
    }
  }

  // ------------------------------------------------------------------ helpers

  private async loadFor(context: RecipientLoadContext): Promise<ShipperLoad | null> {
    if (context.recipientKind !== 'shipper_user') return null;
    const user = await this.store.findUser(context.recipientRefId);
    if (!user) return null;
    return this.store.findLoad(user, context.loadId, context.loadRef);
  }

  /** Runs a load service action; its refusal (closed, expired, changed…) comes back as late with
   *  the same reason the app shows, not as an error. */
  private async attempt(
    load: ShipperLoad,
    action: () => Promise<ActionOutcome>,
  ): Promise<ActionOutcome> {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return {
        resolution: 'late',
        note: error.message,
        confirmationText: REPLY_TEXTS.notRecorded(load.loadCode),
      };
    }
  }
}

function closed(loadRef: string): ActionOutcome {
  return {
    resolution: 'late',
    note: 'no longer open',
    confirmationText: REPLY_TEXTS.loadClosed(loadRef),
  };
}

function contextOf(load: ShipperLoad, userId: string): RecipientLoadContext {
  return {
    tenantId: load.tenantId,
    loadId: load.loadId,
    loadRef: load.loadCode,
    recipientKind: 'shipper_user',
    recipientRefId: userId,
    messageLogId: null,
  };
}

function memoLabelOf(load: ShipperLoad): string {
  return `Memo · ${load.vehicleNumber ?? 'truck'} · ${load.driverName ?? 'driver'}`.slice(
    0,
    LANE_LABEL_MAX_LENGTH,
  );
}

function toShipperLoad(load: LoadEntity): ShipperLoad {
  return {
    tenantId: load.tenantId,
    loadId: load.id,
    loadCode: load.code,
    vehicleNumber: load.vehicleNumber,
    driverName: load.driverName,
  };
}

/** Users, their loads and Loadsmart's live bids, through TypeORM. */
export class TypeormShipperLoadStore implements ShipperLoadStore {
  constructor(private readonly dataSource: DataSource) {}

  async findUser(userId: string): Promise<ShipperUser | null> {
    const user = await this.dataSource
      .getRepository(UserEntity)
      .findOneBy({ id: userId, deletedAt: IsNull() });
    return user ? { id: user.id, tenantId: user.tenantId } : null;
  }

  async findUsersByPhone(phones: string[]): Promise<ShipperUser[]> {
    const users = await this.dataSource
      .getRepository(UserEntity)
      .find({ where: { phoneNumber: In(phones), deletedAt: IsNull() } });
    return users
      .filter((user) => user.tenantId)
      .map((user) => ({ id: user.id, tenantId: user.tenantId }));
  }

  async findLoadsAwaitingMemo(user: ShipperUser): Promise<ShipperLoad[]> {
    if (!user.tenantId) return [];
    const loads = sortByLoadCode(
      await this.dataSource.getRepository(LoadEntity).find({
        where: {
          tenantId: user.tenantId,
          status: MEMO_WAITING_LOAD_STATUS,
          memoAcceptedAt: IsNull(),
        },
      }),
    );
    return loads.filter((load) => load.awardedBidId).map(toShipperLoad);
  }

  async findLoadsWithLoadsmartBid(user: ShipperUser): Promise<ShipperLoad[]> {
    if (!user.tenantId) return [];
    const loads = sortByLoadCode(
      await this.dataSource.getRepository(LoadEntity).find({
        where: {
          tenantId: user.tenantId,
          createdBy: user.id,
          postingType: 'market_fleet',
          status: In([...WHATSAPP_ANSWERABLE_LOAD_STATUSES]),
          awardedBidId: IsNull(),
        },
      }),
    );
    if (loads.length === 0) return [];
    const bids = await this.dataSource.getRepository(LoadBidEntity).find({
      where: {
        tenantId: user.tenantId,
        loadId: In(loads.map((load) => load.id)),
        source: 'loadsmart',
        status: LIVE_BID_STATUS,
      },
      select: { id: true, loadId: true },
    });
    const withBid = new Set(bids.map((bid) => bid.loadId));
    return loads.filter((load) => withBid.has(load.id)).map(toShipperLoad);
  }

  async findLoad(
    user: ShipperUser,
    loadId: string | null,
    loadRef: string,
  ): Promise<ShipperLoad | null> {
    if (!user.tenantId) return null;
    // Any load on the user's shipper account: the memo goes to every user on it.
    const load = await this.dataSource.getRepository(LoadEntity).findOneBy({
      tenantId: user.tenantId,
      ...(loadId ? { id: loadId } : { code: loadRef }),
    });
    return load ? toShipperLoad(load) : null;
  }

  async templateKeyOfMessage(messageLogId: string): Promise<string | null> {
    const log = await this.dataSource.getRepository(MessageLogEntity).findOne({
      where: { id: messageLogId },
      select: { id: true, templateKey: true },
    });
    return log?.templateKey ?? null;
  }

  async listLiveBids(tenantId: string, loadId: string): Promise<LiveBidSummaryRow[]> {
    const bids = await this.dataSource.getRepository(LoadBidEntity).find({
      where: { tenantId, loadId, status: LIVE_BID_STATUS },
      relations: { transporter: true },
    });
    return bids
      .sort((a, b) => Number(a.rate) - Number(b.rate))
      .map((bid) => ({
        id: bid.id,
        rate: bid.rate,
        vehicleNumber: bid.vehicleNumber,
        source: bid.source,
        bidderName: bid.transporter?.name ?? null,
      }));
  }

  async findLiveLoadsmartBid(tenantId: string, loadId: string): Promise<LiveLoadsmartBid | null> {
    // Loadsmart can have several bids with the shipper; a WhatsApp answer is about the newest.
    const bid = await this.dataSource.getRepository(LoadBidEntity).findOne({
      where: { tenantId, loadId, source: 'loadsmart', status: LIVE_BID_STATUS },
      select: { id: true, rate: true },
      order: { createdAt: 'DESC' },
    });
    return bid ? { id: bid.id, rate: bid.rate } : null;
  }

  async bidOfMessage(messageLogId: string): Promise<TappedBid | null> {
    const log = await this.dataSource.getRepository(MessageLogEntity).findOne({
      where: { id: messageLogId },
      select: { id: true, variables: true },
    });
    const bidId = (log?.variables as Record<string, unknown> | null)?.[BID_ID_VARIABLE];
    if (typeof bidId !== 'string') return null;
    const bid = await this.dataSource.getRepository(LoadBidEntity).findOne({
      where: { id: bidId },
      select: { id: true, status: true, rejectionReason: true },
    });
    return bid ? { bidId: bid.id, status: bid.status, rejectionReason: bid.rejectionReason } : null;
  }

  async memoOfMessage(
    messageLogId: string,
  ): Promise<{ memoId: string; templateKey: string | null } | null> {
    const log = await this.dataSource.getRepository(MessageLogEntity).findOne({
      where: { id: messageLogId },
      select: { id: true, variables: true, templateKey: true },
    });
    const memoId = (log?.variables as Record<string, unknown> | null)?.[MEMO_ID_VARIABLE];
    return typeof memoId === 'string' ? { memoId, templateKey: log?.templateKey ?? null } : null;
  }

  async chargeOfMessage(messageLogId: string): Promise<string | null> {
    const log = await this.dataSource.getRepository(MessageLogEntity).findOne({
      where: { id: messageLogId },
      select: { id: true, variables: true },
    });
    const chargeId = (log?.variables as Record<string, unknown> | null)?.[CHARGE_ID_VARIABLE];
    return typeof chargeId === 'string' ? chargeId : null;
  }

  async chargeBeingQueried(loadId: string, userId: string): Promise<string | null> {
    // The charge on the LS_N_0078 message this user last tapped Raise query on.
    const tap = await this.dataSource.getRepository(WhatsappInboundEntity).findOne({
      where: {
        loadId,
        recipientRefId: userId,
        buttonText: 'Raise query',
        matchedMessageLogId: Not(IsNull()),
      },
      order: { receivedAt: 'DESC' },
      select: { id: true, matchedMessageLogId: true },
    });
    return tap?.matchedMessageLogId ? this.chargeOfMessage(tap.matchedMessageLogId) : null;
  }

  async latestAnswer(loadId: string, userId: string): Promise<InboundResolution | null> {
    const latest = await this.dataSource.getRepository(WhatsappInboundEntity).findOne({
      where: { loadId, recipientRefId: userId, resolution: In([...OFFER_ANSWER_RESOLUTIONS]) },
      order: { receivedAt: 'DESC' },
      select: { id: true, resolution: true },
    });
    return latest?.resolution ?? null;
  }
}

/** The messages carrying Loadsmart's bid to the shipper (v1 and the Placement console v2). */
const LOADSMART_BID_TEMPLATE_KEYS: readonly string[] = ['LS_N_0067', 'LS_N_0067_V2'];

/** The answer to a tap on an LS_N_0067 that is no longer the live bid. */
function lateBidTap(tapped: TappedBid): ActionOutcome {
  const text =
    tapped.status === 'rejected' && tapped.rejectionReason === 'replaced'
      ? REPLY_TEXTS.bidUpdated
      : tapped.status === 'received'
        ? REPLY_TEXTS.bidUpdated
        : REPLY_TEXTS.bidAlready(tapped.status as 'accepted' | 'rejected' | 'expired');
  return {
    resolution: 'late',
    note: `tap on bid ${tapped.bidId} (${tapped.status})`,
    confirmationText: text,
  };
}
