import { AppError } from '../../../shared/errors/AppError';
import { writeErrorNote } from './write-error-note';
import { isDriverInUse, nameDriverRefusalText } from './name-driver-refusal';
import { refusedEntryOf, RefusedEntryGateway } from './refused-entry-notice';
import { bidWindowClosesAt } from '../../loads/bids/bid-rules';
import { BidReductionResult } from '../../loads/bids/reduction/bid-reduction.interface';
import { formatRupees } from './offer-formatting';
import { WhatsappBidInput } from '../../loads/utils/load-bid.interface';
import { LoadPostingType, LoadStatus } from '../../loads/utils/loads.types';
import { PriceMode, RecipientReply } from '../../loads/load-posting/utils/load-posting.types';
import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import { INDENT_REJECTED_ON_WHATSAPP_REASON, BID_RETRY } from '../messaging.constants';
import {
  InboundResolution,
  OfferAction,
  RateFormReply,
  RecipientLoadStage,
} from '../messaging.types';
import { DispatchDetails } from '../parsers/reply-value.parsers';
import {
  ActionOutcome,
  OpenRecipientLoad,
  RecipientLoadContext,
  ReplyActions,
  SenderIdentity,
} from '../router/reply-router.ports';
import { REPLY_TEXTS } from '../router/reply-texts';

/** One posted load as one transporter received it (recipientId = load_recipients.id). */
export interface TransporterOffer {
  recipientId: string;
  tenantId: string;
  transporterId: string;
  loadId: string;
  loadCode: string;
  postingType: LoadPostingType;
  loadStatus: LoadStatus;
  /** The load's transporter: the indent's contracted one (null on market loads until assigned). */
  loadTransporterId: string | null;
  postedAt: Date;
  /** The truck's reporting time — bidding closes 1 hour before it. */
  reportingAt: Date;
  /** Minutes added to the bid window by Extend (Placement or the shipper). */
  bidWindowExtraMinutes: number;
  priceMode: PriceMode | null;
  /** Target rate (market, set_target) or contract rate (indent). */
  postedRate: string | null;
  laneLabel: string;
  /** A bid is accepted on the load (market) or the indent is accepted. */
  awarded: boolean;
  /** The shipper accepted the load memo — the truck and driver are final. */
  memoAccepted: boolean;
  /** Indent: the shipper recorded this transporter's acceptance (given by phone) on this load —
   *  the same as its own Accept here: WhatsApp waits for the truck number. */
  acceptedOnBehalf: boolean;
}

export interface TransporterOfferStore {
  findOpenOffersForPhone(senderPhone: string, now: Date): Promise<TransporterOffer[]>;
  findOffer(
    recipientId: string,
    loadId: string | null,
    loadRef: string,
  ): Promise<TransporterOffer | null>;
  latestOfferAnswer(loadId: string, recipientId: string): Promise<InboundResolution | null>;
  /** Keeps the transporter's Accept / Reject on its load_recipients row for the shipper's view. */
  recordReply(recipientId: string, reply: RecipientReply, at: Date): Promise<void>;
}

/** The bid writes a WhatsApp reply may make — LoadBidService satisfies this. */
export interface TransporterBidWriter {
  recordWhatsappBid(tenantId: string, loadId: string, input: WhatsappBidInput): Promise<unknown>;
  /** BID-T6: a reduction on his live bid (max_allowed and the 3-reduction limit are checked). */
  reduceWhatsappBid(
    tenantId: string,
    loadId: string,
    transporterId: string,
    newRate: number,
  ): Promise<BidReductionResult>;
  /** BID-T7: no more reduce alerts on this load; null when he has no live bid. */
  stopReduceAlerts(
    tenantId: string,
    loadId: string,
    transporterId: string,
  ): Promise<{ rate: string } | null>;
  recordIndentAcceptance(
    tenantId: string,
    actorId: null,
    loadId: string,
    transporterId: string,
    vehicleNumber: string,
    channel: 'whatsapp',
  ): Promise<unknown>;
  /** The indent transporter turned it down: it goes to the open market (once no other indent
   *  transporter can take it). */
  recordIndentRejection(
    tenantId: string,
    actorId: null,
    loadId: string,
    transporterId: string,
    reason: string,
  ): Promise<unknown>;
  findLiveTransporterBid(
    tenantId: string,
    loadId: string,
    transporterId: string,
  ): Promise<{ vehicleNumber: string | null } | null>;
  /** NEG-01 Accept offer: the counter on his live bid becomes its rate and the bid is accepted.
   *  Null when no counter is waiting. */
  acceptCounter(tenantId: string, loadId: string, transporterId: string): Promise<unknown>;
}

/** The truck and driver a transporter sends after LS_N_0121 — LoadMemoService.nameDriver, the
 *  same write as the shipper naming the driver in the app (VAHAN, Sarathi, then the memo). */
export interface TransporterDriverWriter {
  nameDriver(
    tenantId: string,
    actorId: null,
    loadId: string,
    input: {
      driverName: string;
      driverMobile: string;
      licenceNumber: string;
      dateOfBirth: string;
      vehicleNumber?: string;
    },
    asLoadsmart?: boolean,
    options?: { tellFailedChecks?: boolean },
  ): Promise<{
    memo: unknown;
    checks: {
      clear: boolean;
      blockers: string[];
      truck: { status: string } | null;
      driver: { status: string } | null;
    };
  }>;
}

/**
 * Which step a transporter is at on one load (load-flow CTA sheet, catalog LS_N_0119 / 0120).
 * Market: offered → (Negotiate / Give rate) awaiting_rate → (rate) a live bid → awaiting_truck
 * until its truck number is in, then offered (a new rate revises it). Closed after Reject, once
 * the load has a truck, or when the 4-h bid window ends.
 * Indent: offered → (Accept, or the shipper recording the acceptance given by phone)
 * awaiting_truck → the truck number records the acceptance.
 * Awarded to this transporter (bid or indent accepted, LS_N_0121): awaiting_dispatch — the driver
 * details — until the shipper accepts the memo, whatever the bid window says. Awarded to someone
 * else: closed.
 */
export function transporterStage(
  offer: TransporterOffer,
  liveBid: { vehicleNumber: string | null } | null,
  lastAnswer: InboundResolution | null,
  now: Date,
): RecipientLoadStage {
  if (offer.awarded) {
    return offer.loadStatus === 'bids_received' &&
      offer.loadTransporterId === offer.transporterId &&
      !offer.memoAccepted
      ? 'awaiting_dispatch'
      : 'closed';
  }
  if (offer.postingType === 'indent') {
    if (offer.loadStatus !== 'created' || offer.loadTransporterId !== offer.transporterId)
      return 'closed';
    if (lastAnswer === 'rejected') return 'closed';
    return lastAnswer === 'accepted' || offer.acceptedOnBehalf ? 'awaiting_truck' : 'offered';
  }
  if (offer.postingType !== 'market_fleet') return 'closed';
  if (offer.loadStatus !== 'created' && offer.loadStatus !== 'bids_received') return 'closed';
  if (
    now >=
    bidWindowClosesAt({
      sentAt: offer.postedAt,
      reportingAt: offer.reportingAt,
      extraMinutes: offer.bidWindowExtraMinutes,
    })
  )
    return 'closed';
  if (liveBid) return liveBid.vehicleNumber ? 'offered' : 'awaiting_truck';
  if (lastAnswer === 'rejected') return 'closed';
  return lastAnswer === 'negotiating' ? 'awaiting_rate' : 'offered';
}

/**
 * ReplyActions for the shipper's own transporters (own transporter market loads and indents):
 * Accept / Negotiate / Give rate / Reject, typed rates and truck numbers become WhatsApp-channel
 * bids and indent acceptances through LoadBidService; after the award, the driver details
 * (LS_N_0121) name the driver through LoadMemoService, which checks them and sends the memo.
 * Attachments are not taken on WhatsApp today — they go to review.
 */
export class TransporterReplyActions implements ReplyActions {
  constructor(
    private readonly offers: TransporterOfferStore,
    private readonly bids: TransporterBidWriter,
    private readonly drivers: TransporterDriverWriter,
    private readonly refusals: RefusedEntryGateway,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async findOpenLoadsForSender(sender: SenderIdentity): Promise<OpenRecipientLoad[]> {
    const now = this.now();
    const offers = await this.offers.findOpenOffersForPhone(sender.phone, now);
    const open: OpenRecipientLoad[] = [];
    for (const offer of offers) {
      const stage = await this.stageOfOffer(offer, now);
      if (stage === 'closed') continue;
      open.push({ ...contextOf(offer), stage, laneLabel: offer.laneLabel });
    }
    return open;
  }

  async stageOf(context: RecipientLoadContext): Promise<RecipientLoadStage> {
    const offer = await this.offerFor(context);
    return offer ? this.stageOfOffer(offer, this.now()) : 'closed';
  }

  async applyOfferAction(
    context: RecipientLoadContext,
    action: OfferAction,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const offer = await this.offerFor(context);
    if (!offer || (await this.stageOfOffer(offer, this.now())) === 'closed')
      return closedOutcome(context.loadRef);

    if (action === 'accept_offer') {
      // NEG-01 Accept offer: the shipper's counter becomes his rate and the bid is accepted.
      const live = await this.bids.findLiveTransporterBid(
        offer.tenantId,
        offer.loadId,
        offer.transporterId,
      );
      if (live && !live.vehicleNumber) {
        // A bid is accepted only with its truck: ask for the number first.
        return {
          resolution: 'needs_review',
          note: 'Accept offer on a bid with no truck number',
          confirmationText: REPLY_TEXTS.offerNeedsTruck(offer.loadCode),
          asksFor: 'truck',
        };
      }
      return this.write(offer, context, BID_RETRY.truck, async () => {
        const accepted = await this.bids.acceptCounter(
          offer.tenantId,
          offer.loadId,
          offer.transporterId,
        );
        if (!accepted) {
          return {
            resolution: 'late',
            note: 'Accept offer with no counter waiting on his bid',
            confirmationText: REPLY_TEXTS.noOfferWaiting(offer.loadCode),
          };
        }
        return {
          resolution: 'accepted',
          note: "shipper's counter accepted on WhatsApp",
          confirmationText: REPLY_TEXTS.counterAgreed,
        };
      });
    }

    if (action === 'keep_bid') {
      // BID-T7: no more reduce alerts on this load; the session reply says so.
      const kept = await this.bids.stopReduceAlerts(
        offer.tenantId,
        offer.loadId,
        offer.transporterId,
      );
      if (!kept) {
        return {
          resolution: 'late',
          note: 'keep my bid with no live bid',
          confirmationText: REPLY_TEXTS.reduceNoBid,
        };
      }
      return {
        resolution: 'rejected',
        note: 'kept his bid — reduce alerts stopped',
        confirmationText: REPLY_TEXTS.transporterBidKept(formatRupees(kept.rate)),
      };
    }

    if (action === 'reject') {
      if (offer.postingType === 'indent') {
        // Same write as the shipper recording the rejection: the load becomes a market load at
        // Created and the contract's penalty is kept. The reply is noted only once that holds.
        return this.write(offer, context, BID_RETRY.truck, async () => {
          await this.bids.recordIndentRejection(
            offer.tenantId,
            null,
            offer.loadId,
            offer.transporterId,
            INDENT_REJECTED_ON_WHATSAPP_REASON,
          );
          await this.offers.recordReply(offer.recipientId, 'rejected', this.now());
          return {
            resolution: 'rejected',
            confirmationText: REPLY_TEXTS.indentRejected,
          };
        });
      }
      await this.offers.recordReply(offer.recipientId, 'rejected', this.now());
      return {
        resolution: 'rejected',
        confirmationText: REPLY_TEXTS.transporterRejected(offer.loadCode),
      };
    }
    if (offer.postingType === 'indent') {
      if (action === 'accept') {
        // The acceptance is recorded with its truck number (recordIndentAcceptance needs one);
        // until then the recipient row carries it, so the shipper sees the transporter said yes.
        await this.offers.recordReply(offer.recipientId, 'accepted', this.now());
        return {
          resolution: 'accepted',
          note: 'indent accepted on WhatsApp — waiting for the truck number',
          confirmationText: REPLY_TEXTS.offerAccepted(offer.loadCode),
          asksFor: 'truck',
        };
      }
      return {
        resolution: 'needs_review',
        note: `"${action}" on an indent — it has a contract rate`,
        confirmationText: REPLY_TEXTS.indentFixedRate(offer.loadCode),
      };
    }
    if (action === 'negotiate' || action === 'give_rate') {
      // Kept on the recipient row so the shipper sees "Negotiating" before any rate is in.
      await this.offers.recordReply(offer.recipientId, 'negotiating', this.now());
      // Negotiate on a set price opens the price form.
      return {
        resolution: 'negotiating',
        nextPrompt: action === 'negotiate' && offer.postedRate ? 'price_form' : 'rate_request',
      };
    }

    // Accept on a market offer = a bid at the posted price; then "Send the truck number".
    const targetRate = Number(offer.postedRate);
    if (!offer.postedRate || !Number.isFinite(targetRate) || targetRate <= 0) {
      return {
        resolution: 'negotiating',
        note: 'accept on a load without a price — asked for a rate',
        nextPrompt: 'rate_request',
      };
    }
    return this.write(offer, context, String(targetRate), async () => {
      await this.bids.recordWhatsappBid(offer.tenantId, offer.loadId, {
        transporterId: offer.transporterId,
        rate: targetRate,
      });
      await this.offers.recordReply(offer.recipientId, 'accepted', this.now());
      return {
        resolution: 'accepted',
        note: `bid at the posted price ${targetRate}`,
        confirmationText: REPLY_TEXTS.offerAccepted(offer.loadCode),
        asksFor: 'truck',
      };
    });
  }

  async applyRate(
    context: RecipientLoadContext,
    rate: number,
    truckNumber: string | null,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const offer = await this.offerFor(context);
    if (!offer) return closedOutcome(context.loadRef);
    if (offer.postingType !== 'market_fleet') {
      return {
        resolution: 'needs_review',
        note: 'rate on an indent — it has a contract rate',
        confirmationText: REPLY_TEXTS.indentFixedRate(offer.loadCode),
      };
    }
    return this.write(offer, context, String(rate), async () => {
      await this.bids.recordWhatsappBid(offer.tenantId, offer.loadId, {
        transporterId: offer.transporterId,
        rate,
        ...(truckNumber ? { vehicleNumber: truckNumber } : {}),
      });
      // A revised rate on a bid that already has its truck needs nothing more.
      const needsTruck =
        !truckNumber &&
        !(await this.bids.findLiveTransporterBid(offer.tenantId, offer.loadId, offer.transporterId))
          ?.vehicleNumber;
      if (needsTruck) {
        return {
          resolution: 'bid_recorded',
          note: `rate ${rate}, truck to come`,
          confirmationText: REPLY_TEXTS.rateRecordedAskTruck(offer.loadCode, rate),
          asksFor: 'truck',
        };
      }
      return {
        resolution: 'bid_recorded',
        note: truckNumber ? `rate ${rate}, truck ${truckNumber}` : `rate ${rate}`,
        confirmationText: REPLY_TEXTS.rateRecorded(offer.loadCode, rate),
      };
    });
  }

  /** Accept on a set-price load request: the truck form's submit is a bid at the posted price. */
  async applySetPriceAccept(
    context: RecipientLoadContext,
    truckNumber: string,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const offer = await this.offerFor(context);
    if (!offer) return closedOutcome(context.loadRef);
    const rate = Number(offer.postedRate);
    if (offer.postingType !== 'market_fleet' || !Number.isFinite(rate) || rate <= 0) {
      return { resolution: 'needs_review', note: 'set-price accept on a load without a price' };
    }
    return this.write(offer, context, BID_RETRY.setPrice, async () => {
      await this.bids.recordWhatsappBid(offer.tenantId, offer.loadId, {
        transporterId: offer.transporterId,
        rate,
        vehicleNumber: truckNumber,
      });
      await this.offers.recordReply(offer.recipientId, 'accepted', this.now());
      return {
        resolution: 'bid_recorded',
        note: `accepted the posted price ${rate}, truck ${truckNumber}`,
        // BID-T4 (sent on the saved bid) is the confirmation.
        silent: true,
      };
    });
  }

  /** The Give rate form on BID-T1 / BID-T8 (BID-T3): rate required, truck number optional. Saved
   *  as the transporter's bid, a revision when it already has one; a bid with a truck number
   *  ranks above one at the same rate without. The driver details come only after the shipper
   *  accepts (LS_N_0121). Not taken once bidding has closed (1 h before reporting). */
  async applyRateForm(
    context: RecipientLoadContext,
    form: RateFormReply,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const offer = await this.offerFor(context);
    if (!offer) return closedOutcome(context.loadRef);
    if (offer.postingType !== 'market_fleet') {
      return {
        resolution: 'needs_review',
        note: 'rate form on an indent — it has a contract rate',
        confirmationText: REPLY_TEXTS.indentFixedRate(offer.loadCode),
      };
    }
    const closesAt = bidWindowClosesAt({
      sentAt: offer.postedAt,
      reportingAt: offer.reportingAt,
      extraMinutes: offer.bidWindowExtraMinutes,
    });
    if (this.now() >= closesAt) {
      return {
        resolution: 'late',
        note: `rate form after bidding closed at ${closesAt.toISOString()}`,
        confirmationText: REPLY_TEXTS.biddingClosed,
      };
    }
    if (form.rate === null) {
      return {
        resolution: 'validation_failed',
        note: 'rate form without a usable rate',
        confirmationText: REPLY_TEXTS.rateFormNotReadable,
      };
    }
    const rate = form.rate;
    return this.write(offer, context, String(rate), async () => {
      await this.bids.recordWhatsappBid(offer.tenantId, offer.loadId, {
        transporterId: offer.transporterId,
        rate,
        ...(form.truckNumber ? { vehicleNumber: form.truckNumber } : {}),
      });
      return {
        resolution: 'bid_recorded',
        note: form.truckNumber
          ? `rate form ${rate}, truck ${form.truckNumber}`
          : `rate form ${rate}`,
        // BID-T4 (sent on the saved bid) is the confirmation.
        silent: true,
      };
    });
  }

  /** BID-T6 Send new bid: a reduction on his live bid, at most `max_allowed` (his last bid less
   *  the minimum step) and not past the first bid plus 3 reductions. BID-T4 follows with the
   *  confirmation (and BID-T5 if he is still not the lowest), so the form has no reply of its own
   *  when it is saved. */
  async applyReduceBidForm(
    context: RecipientLoadContext,
    newRate: number | null,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const offer = await this.offerFor(context);
    if (!offer) return closedOutcome(context.loadRef);
    if (offer.postingType !== 'market_fleet') {
      return { resolution: 'needs_review', note: 'reduce form on an indent' };
    }
    const closesAt = bidWindowClosesAt({
      sentAt: offer.postedAt,
      reportingAt: offer.reportingAt,
      extraMinutes: offer.bidWindowExtraMinutes,
    });
    if (this.now() >= closesAt) {
      return {
        resolution: 'late',
        note: `reduce form after bidding closed at ${closesAt.toISOString()}`,
        confirmationText: REPLY_TEXTS.biddingClosed,
      };
    }
    if (newRate === null) {
      return {
        resolution: 'validation_failed',
        note: 'reduce form without a usable rate',
        confirmationText: REPLY_TEXTS.reduceNotReadable,
      };
    }
    const rate = newRate;
    return this.write(offer, context, String(rate), async () => {
      const result = await this.bids.reduceWhatsappBid(
        offer.tenantId,
        offer.loadId,
        offer.transporterId,
        rate,
      );
      switch (result.status) {
        case 'reduced':
          return {
            resolution: 'bid_recorded',
            note: `reduced to ${rate}, ${result.reductionsLeft} reductions left`,
          };
        case 'too_high':
          return {
            resolution: 'validation_failed',
            note: `reduce form ${rate} above max_allowed ${result.maxAllowed}`,
            confirmationText: REPLY_TEXTS.reduceTooHigh(formatRupees(String(result.maxAllowed))),
          };
        case 'locked':
          return {
            resolution: 'late',
            note: 'reduce form on a locked bid',
            confirmationText: REPLY_TEXTS.reduceLocked,
          };
        case 'no_bid':
          return {
            resolution: 'late',
            note: 'reduce form with no live bid',
            confirmationText: REPLY_TEXTS.reduceNoBid,
          };
      }
    });
  }

  async applyTruck(
    context: RecipientLoadContext,
    truckNumber: string,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const offer = await this.offerFor(context);
    if (!offer) return closedOutcome(context.loadRef);
    return this.write(offer, context, BID_RETRY.truck, async () => {
      if (offer.postingType === 'indent') {
        await this.bids.recordIndentAcceptance(
          offer.tenantId,
          null,
          offer.loadId,
          offer.transporterId,
          truckNumber,
          'whatsapp',
        );
        // A truck number straight away is an acceptance too, with or without Accept first.
        await this.offers.recordReply(offer.recipientId, 'accepted', this.now());
      } else {
        await this.bids.recordWhatsappBid(offer.tenantId, offer.loadId, {
          transporterId: offer.transporterId,
          vehicleNumber: truckNumber,
        });
      }
      return {
        resolution: 'details_received',
        note: `truck ${truckNumber}`,
        // No reply: the artifact has no text for a truck number received.
        silent: true,
      };
    });
  }

  /** The driver details after LS_N_0121: all of name, mobile, DL and date of birth, or we ask
   *  for what is missing. The truck is the bid's unless the transporter sends another. */
  async applyDispatch(
    context: RecipientLoadContext,
    details: DispatchDetails,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const offer = await this.offerFor(context);
    if (!offer) return closedOutcome(context.loadRef);
    const missing = [
      ...(details.licenceNumber ? [] : ['DL number']),
      ...(details.dateOfBirth ? [] : ["driver's date of birth (for example 12 May 1990)"]),
    ];
    if (missing.length > 0 || !details.driverMobile) {
      return {
        resolution: 'validation_failed',
        note: `driver details without ${missing.join(', ') || 'a mobile'}`,
        confirmationText: REPLY_TEXTS.dispatchMissing(offer.loadCode, missing),
        asksFor: 'dispatch',
      };
    }
    return this.write(offer, context, null, async () => {
      // A failed check is answered by LS_N_0108 / LS_N_0108B (tellFailedChecks), not by a reply.
      const { memo, checks } = await this.drivers.nameDriver(
        offer.tenantId,
        null,
        offer.loadId,
        {
          driverName: details.driverName,
          driverMobile: details.driverMobile!,
          licenceNumber: details.licenceNumber!,
          dateOfBirth: details.dateOfBirth!,
          ...(details.truckNumber ? { vehicleNumber: details.truckNumber } : {}),
        },
        false,
        { tellFailedChecks: true },
      );
      const failed =
        checks.truck?.status === 'failed' || checks.driver?.status === 'failed'
          ? (checks.blockers[0] ?? 'a check failed')
          : null;
      return {
        resolution: 'details_received',
        note: `driver ${details.driverName}, ${details.driverMobile}, DL ${details.licenceNumber}${
          memo ? ' — memo sent' : checks.clear ? '' : ` — ${checks.blockers.join('; ')}`
        }`,
        ...(memo
          ? { confirmationText: REPLY_TEXTS.dispatchMemoSent(offer.loadCode, details.driverName) }
          : failed
            ? { silent: true, asksFor: 'dispatch' as const }
            : {
                confirmationText: REPLY_TEXTS.dispatchRecorded(offer.loadCode, details.driverName),
              }),
      };
    });
  }

  async applySlip(): Promise<ActionOutcome> {
    return { resolution: 'needs_review', note: 'attachments are not taken on WhatsApp yet' };
  }

  private async offerFor(context: RecipientLoadContext): Promise<TransporterOffer | null> {
    if (context.recipientKind !== 'transporter') return null;
    return this.offers.findOffer(context.recipientRefId, context.loadId, context.loadRef);
  }

  private async stageOfOffer(offer: TransporterOffer, now: Date): Promise<RecipientLoadStage> {
    const [liveBid, lastAnswer] = await Promise.all([
      offer.postingType === 'market_fleet'
        ? this.bids.findLiveTransporterBid(offer.tenantId, offer.loadId, offer.transporterId)
        : null,
      this.offers.latestOfferAnswer(offer.loadId, offer.recipientId),
    ]);
    return transporterStage(offer, liveBid, lastAnswer, now);
  }

  /** Runs a business write; a rule it breaks (window closed, truck busy…) goes to review, not a retry. */
  private async write(
    offer: TransporterOffer,
    context: RecipientLoadContext,
    /** BID_RETRY_VARIABLE for a refused truck; null when the sender already holds the load. */
    bidRetry: string | null,
    apply: () => Promise<ActionOutcome>,
  ): Promise<ActionOutcome> {
    try {
      return await apply();
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      // A driver on another trip was told LS_N_0108B already: no reply of ours.
      if (isDriverInUse(error)) {
        return {
          resolution: 'validation_failed',
          note: writeErrorNote(error, offer.loadCode),
          silent: true,
          asksFor: 'dispatch',
        };
      }
      // A truck or driver that can't be used: LS_N_0108 / LS_N_0108B, no reply of ours.
      const refused = refusedEntryOf(error);
      if (
        refused &&
        (await this.refusals.send(
          { ...context, tenantId: offer.tenantId, loadId: offer.loadId },
          refused,
          bidRetry ?? undefined,
        ))
      ) {
        return {
          resolution: 'validation_failed',
          note: writeErrorNote(error, offer.loadCode),
          silent: true,
        };
      }
      const refusal = nameDriverRefusalText(error, offer.loadCode);
      if (refusal) {
        return {
          resolution: 'validation_failed',
          note: writeErrorNote(error, offer.loadCode),
          confirmationText: refusal,
          asksFor: 'dispatch',
        };
      }
      return {
        resolution: 'needs_review',
        note: writeErrorNote(error, offer.loadCode),
        confirmationText: REPLY_TEXTS.notRecorded(offer.loadCode),
      };
    }
  }
}

function contextOf(offer: TransporterOffer): RecipientLoadContext {
  return {
    tenantId: offer.tenantId,
    loadId: offer.loadId,
    loadRef: offer.loadCode,
    recipientKind: 'transporter',
    recipientRefId: offer.recipientId,
    messageLogId: null,
  };
}

function closedOutcome(loadRef: string): ActionOutcome {
  return {
    resolution: 'late',
    note: 'load no longer open for this transporter',
    confirmationText: REPLY_TEXTS.loadClosed(loadRef),
  };
}
