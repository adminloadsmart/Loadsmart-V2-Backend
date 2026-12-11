import type { PartnerReductionLimit } from '../../loadsmart-ops/loadsmart.interface';
import { formatRupees } from './offer-formatting';
import { AppError } from '../../../shared/errors/AppError';
import { writeErrorNote } from './write-error-note';
import { isDriverInUse, nameDriverRefusalText } from './name-driver-refusal';
import { refusedEntryOf, RefusedEntryGateway } from './refused-entry-notice';
import { LoadBoardOffer } from '../../loadsmart-ops/loadsmart.interface';
import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import {
  InboundResolution,
  OfferAction,
  PartnerDriverChecks,
  RateFormReply,
  RecipientLoadStage,
  ReplyValueKind,
} from '../messaging.types';
import type { PartnerLoadStatus } from '../../loadsmart-ops/loadsmart.types';
import { DispatchDetails } from '../parsers/reply-value.parsers';
import {
  ActionOutcome,
  OpenRecipientLoad,
  RecipientLoadContext,
  ReplyActions,
  SenderIdentity,
} from '../router/reply-router.ports';
import { REPLY_TEXTS } from '../router/reply-texts';
import { LANE_LABEL_MAX_LENGTH, BID_RETRY } from '../messaging.constants';
import { phoneVariantsOf } from './transporter-load-store';

/** Loadsmart's board as WhatsApp replies need it — LsSourcingService satisfies this. */
export interface PartnerBoardGateway {
  findActivePartnersByPhones(phones: string[]): Promise<{ id: string }[]>;
  openBoardLoads(): Promise<LoadBoardOffer[]>;
  findLivePartnerBid(
    sourcingId: string,
    partnerId: string,
  ): Promise<{ vehicleNumber: string | null; brokerCounterRate?: string | null } | null>;
  recordPartnerBidFromWhatsapp(
    sourcingId: string,
    input: { partnerId: string; rate?: number; vehicleNumber?: string },
  ): Promise<{ cutsLeft?: number } | unknown>;
  /** PLC-05's Accept / Decline (Ask the broker): null when no offer of Placement's waits on him. */
  answerBrokerCounterFromWhatsapp(
    loadId: string,
    partnerId: string,
    agreed: boolean,
  ): Promise<{ rate: number; agreed: boolean; loadCode: string } | null>;
  /** "No, keep my bid" on BID-T5: no more position messages to him on this load. */
  keepPartnerBid(sourcingId: string, partnerId: string): Promise<boolean>;
  /** BID-T6: how far his live bid can be reduced; null when he has none. */
  reductionLimitFor(sourcingId: string, partnerId: string): Promise<PartnerReductionLimit | null>;
  /** Where the load stands for this partner — the reply to a message it can't take. */
  partnerLoadStatus(loadId: string, partnerId: string): Promise<PartnerLoadStatus | null>;
  /** Loads these partners won that still wait for the truck and driver (LS_N_0107 asked). */
  wonLoadsAwaitingDriver(partnerIds: string[]): Promise<LoadBoardOffer[]>;
  /** Loads these partners won that are Loaded with no loading slip (LS_N_0111 asked). */
  wonLoadsAwaitingSlip(partnerIds: string[]): Promise<LoadBoardOffer[]>;
  /** The winning partner's truck and driver from WhatsApp — saved and checked, memo held. */
  nameDriverFromWhatsapp(
    loadId: string,
    partnerId: string,
    driver: {
      driverName: string;
      driverMobile: string;
      licenceNumber: string;
      dateOfBirth: string;
      vehicleNumber?: string;
    },
  ): Promise<{ checks: PartnerDriverChecks }>;
  /** A tap that isn't a rate (Reject / Negotiate / Give rate), for the broker's history. */
  recordPartnerReplyFromWhatsapp(
    sourcingId: string,
    input: { partnerId: string; response: 'declined' | 'negotiating' },
  ): Promise<unknown>;
}

export interface OfferAnswerStore {
  latestOfferAnswer(loadId: string, recipientRefId: string): Promise<InboundResolution | null>;
}

/** A broker on a board load (LS_N_0105 rate request / LS_N_0105_RATE_OFFER): offered → (Negotiate)
 *  awaiting_rate → (rate) a live bid → awaiting_truck until its truck number is in, then offered
 *  (a new rate revises the bid). Closed after Reject. */
export function partnerStage(
  liveBid: { vehicleNumber: string | null } | null,
  lastAnswer: InboundResolution | null,
): RecipientLoadStage {
  if (liveBid) return liveBid.vehicleNumber ? 'offered' : 'awaiting_truck';
  if (lastAnswer === 'rejected') return 'closed';
  return lastAnswer === 'negotiating' ? 'awaiting_rate' : 'offered';
}

/**
 * ReplyActions for Loadsmart partners on the load board: Accept (at the board rate) and typed
 * rates become partner bids through LsSourcingService (no entering user). Truck / driver details
 * and attachments are not taken on WhatsApp today — they go to review for Placement.
 */
export class PartnerReplyActions implements ReplyActions {
  constructor(
    private readonly board: PartnerBoardGateway,
    private readonly answers: OfferAnswerStore,
    private readonly refusals: RefusedEntryGateway,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async findOpenLoadsForSender(sender: SenderIdentity): Promise<OpenRecipientLoad[]> {
    const partners = await this.board.findActivePartnersByPhones(phoneVariantsOf(sender.phone));
    if (partners.length === 0) return [];
    const boardLoads = await this.board.openBoardLoads();
    const open: OpenRecipientLoad[] = [];
    for (const partner of partners) {
      for (const boardLoad of boardLoads) {
        const stage = await this.stageFor(boardLoad, partner.id);
        if (stage === 'closed') continue;
        open.push({
          ...contextOf(boardLoad, partner.id),
          stage,
          laneLabel: laneLabelOf(boardLoad),
        });
      }
      // Loads this partner won: LS_N_0107 asked for the truck and driver.
      for (const wonLoad of await this.board.wonLoadsAwaitingDriver([partner.id])) {
        open.push({
          ...contextOf(wonLoad, partner.id),
          stage: 'awaiting_dispatch',
          laneLabel: laneLabelOf(wonLoad),
        });
      }
      // Loads this partner won that are Loaded: LS_N_0111 asked for the loading slip.
      for (const slipLoad of await this.board.wonLoadsAwaitingSlip([partner.id])) {
        open.push({
          ...contextOf(slipLoad, partner.id),
          stage: 'awaiting_slip',
          laneLabel: laneLabelOf(slipLoad),
        });
      }
    }
    return open;
  }

  async stageOf(context: RecipientLoadContext): Promise<RecipientLoadStage> {
    const boardLoad = await this.boardLoadFor(context);
    if (boardLoad) return this.stageFor(boardLoad, context.recipientRefId);
    if (await this.wonLoadFor(context)) return 'awaiting_dispatch';
    return (await this.slipLoadFor(context)) ? 'awaiting_slip' : 'closed';
  }

  /** What to tell the broker when the load can't take this value now. */
  async whyNotAccepted(
    context: RecipientLoadContext,
    kind: ReplyValueKind,
  ): Promise<string | null> {
    if (context.recipientKind !== 'partner' || !context.loadId) return null;
    const status = await this.board.partnerLoadStatus(context.loadId, context.recipientRefId);
    switch (status) {
      case 'cancelled':
        return REPLY_TEXTS.loadCancelled(context.loadRef);
      case 'given_to_other':
        return REPLY_TEXTS.loadGivenToOther(context.loadRef);
      case 'driver_confirmed':
        return REPLY_TEXTS.driverAlreadyConfirmed(context.loadRef);
      case 'bidding':
        return kind === 'dispatch' ? REPLY_TEXTS.driverBeforeAward(context.loadRef) : null;
      case 'awaiting_driver':
        // Won: only the full truck + driver message is taken now.
        return kind === 'dispatch' ? null : REPLY_TEXTS.driverDetailsNeeded(context.loadRef);
      default:
        return null;
    }
  }

  async applyOfferAction(
    context: RecipientLoadContext,
    action: OfferAction,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    // PLC-05 (Ask the broker): the load is with the shipper, so it is off the board — an offer of
    // Placement's waiting on this broker takes his Accept / Decline first.
    if ((action === 'accept' || action === 'reject') && context.loadId) {
      const answered = await this.board.answerBrokerCounterFromWhatsapp(
        context.loadId,
        context.recipientRefId,
        action === 'accept',
      );
      if (answered) {
        return answered.agreed
          ? {
              resolution: 'accepted',
              note: `agreed to Placement's rate ${answered.rate}`,
              confirmationText: REPLY_TEXTS.brokerCounterAgreed(answered.rate),
            }
          : {
              resolution: 'rejected',
              note: `declined Placement's rate ${answered.rate}`,
              confirmationText: REPLY_TEXTS.brokerCounterDeclined,
            };
      }
    }
    const boardLoad = await this.boardLoadFor(context);
    if (!boardLoad || (await this.stageFor(boardLoad, context.recipientRefId)) === 'closed')
      return this.closedOutcomeFor(context);
    if (action === 'accept_offer' || action === 'reject_offer') {
      // PLC-02: Loadsmart's rate offer on his bid. Accept moves his bid to the offer (a trip
      // total, like every broker rate); Reject leaves his earlier rate as it was.
      const live = await this.board.findLivePartnerBid(
        boardLoad.sourcingId,
        context.recipientRefId,
      );
      const offered = Number(live?.brokerCounterRate);
      if (!live?.brokerCounterRate || !Number.isFinite(offered) || offered <= 0) {
        return {
          resolution: 'late',
          note: `${action} with no offer waiting on his bid`,
          confirmationText: REPLY_TEXTS.noRateOfferWaiting(boardLoad.loadCode),
        };
      }
      if (action === 'reject_offer') {
        return {
          resolution: 'rejected',
          note: "Loadsmart's rate offer declined; his earlier rate stays",
          confirmationText: REPLY_TEXTS.offerDeclinedKept,
        };
      }
      return this.write(boardLoad, context, String(offered), async () => {
        await this.board.recordPartnerBidFromWhatsapp(boardLoad.sourcingId, {
          partnerId: context.recipientRefId,
          rate: offered,
        });
        return {
          resolution: 'accepted',
          note: `bid moved to Loadsmart's offer ${offered}`,
          confirmationText: REPLY_TEXTS.offerAcceptedRate(boardLoad.loadCode, offered),
        };
      });
    }
    if (action === 'reject') {
      await this.recordTap(boardLoad, context, 'declined');
      return {
        resolution: 'rejected',
        // No partner rate: the LS_N_0105 rate request (load-flow spec wording); a rate offer
        // keeps the CTA sheet's.
        confirmationText: boardLoad.partnerRate
          ? REPLY_TEXTS.brokerRejected(boardLoad.loadCode)
          : REPLY_TEXTS.rateRequestRejected,
      };
    }
    if (action === 'keep_bid') {
      // BID-T7: his bid stays as it is and position messages stop.
      const kept = await this.board.keepPartnerBid(boardLoad.sourcingId, context.recipientRefId);
      return kept
        ? {
            resolution: 'accepted',
            note: 'kept his bid — no more position messages',
            confirmationText: REPLY_TEXTS.bidKept,
          }
        : { resolution: 'needs_review', note: 'keep my bid without a live bid' };
    }
    if (action === 'negotiate' && boardLoad.partnerRate) {
      // BROKER_LOAD_REQUEST: negotiated on a call, so nothing is asked on WhatsApp.
      await this.recordTap(boardLoad, context, 'negotiating');
      return {
        resolution: 'negotiating',
        note: 'wants to negotiate — call the broker',
        confirmationText: REPLY_TEXTS.brokerWillBeCalled,
      };
    }
    if (action === 'negotiate' || action === 'give_rate') {
      await this.recordTap(boardLoad, context, 'negotiating');
      return { resolution: 'negotiating', nextPrompt: 'rate_request' };
    }

    const partnerRate = Number(boardLoad.partnerRate);
    if (!boardLoad.partnerRate || !Number.isFinite(partnerRate) || partnerRate <= 0) {
      await this.recordTap(boardLoad, context, 'negotiating');
      return {
        resolution: 'negotiating',
        note: 'accept on a board load without a partner rate — asked for a rate',
        nextPrompt: 'rate_request',
      };
    }
    return this.write(boardLoad, context, String(partnerRate), async () => {
      await this.board.recordPartnerBidFromWhatsapp(boardLoad.sourcingId, {
        partnerId: context.recipientRefId,
        rate: partnerRate,
      });
      return {
        resolution: 'accepted',
        note: `partner bid at the board rate ${partnerRate}`,
        confirmationText: REPLY_TEXTS.offerAccepted(boardLoad.loadCode),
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
    const boardLoad = await this.boardLoadFor(context);
    if (!boardLoad) return this.closedOutcomeFor(context);
    return this.write(boardLoad, context, String(rate), async () => {
      await this.board.recordPartnerBidFromWhatsapp(boardLoad.sourcingId, {
        partnerId: context.recipientRefId,
        rate,
        ...(truckNumber ? { vehicleNumber: truckNumber } : {}),
      });
      return {
        resolution: 'bid_recorded',
        note: truckNumber ? `rate ${rate}, truck ${truckNumber}` : `rate ${rate}, truck to come`,
        // BID-T4 confirms the saved bid.
        silent: true,
      };
    });
  }

  /** The Give rate form on LS_N_0105: rate required, truck number optional. Saved as the broker's
   *  bid (VAHAN runs on a truck number when the bid is saved); a bid with a truck number ranks
   *  above one at the same rate without (Placement's table). Not taken once bidding has closed
   *  (1 h before reporting) or after the broker rejected the load. */
  async applyRateForm(
    context: RecipientLoadContext,
    form: RateFormReply,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const boardLoad = await this.boardLoadFor(context);
    if (!boardLoad || (await this.stageFor(boardLoad, context.recipientRefId)) === 'closed')
      return this.closedOutcomeFor(context);
    if (boardLoad.biddingClosesAt && this.now() >= boardLoad.biddingClosesAt) {
      return {
        resolution: 'late',
        note: `rate form after bidding closed at ${boardLoad.biddingClosesAt.toISOString()}`,
        confirmationText: REPLY_TEXTS.biddingClosed,
      };
    }
    const rate = form.rate;
    if (rate === null) {
      return {
        resolution: 'validation_failed',
        note: 'rate form without a usable rate',
        confirmationText: REPLY_TEXTS.rateFormNotReadable,
      };
    }
    return this.write(boardLoad, context, String(rate), async () => {
      await this.board.recordPartnerBidFromWhatsapp(boardLoad.sourcingId, {
        partnerId: context.recipientRefId,
        rate,
        ...(form.truckNumber ? { vehicleNumber: form.truckNumber } : {}),
      });
      return {
        resolution: 'bid_recorded',
        note: form.truckNumber
          ? `rate form ${rate}, truck ${form.truckNumber}`
          : `rate form ${rate}, no truck`,
        // BID-T4 confirms the saved bid.
        silent: true,
      };
    });
  }

  /** BID-T6 Send new bid: a reduction on his live bid, at most his last rate less the minimum
   *  step and not past 3 reductions. BID-T4 confirms it (and BID-T5 follows if he is still not
   *  the lowest), so a saved reduction has no reply of its own. */
  async applyReduceBidForm(
    context: RecipientLoadContext,
    newRate: number | null,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const boardLoad = await this.boardLoadFor(context);
    if (!boardLoad) return this.closedOutcomeFor(context);
    if (boardLoad.biddingClosesAt && this.now() >= boardLoad.biddingClosesAt) {
      return {
        resolution: 'late',
        note: 'reduce form after bidding closed',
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
    const limit = await this.board.reductionLimitFor(boardLoad.sourcingId, context.recipientRefId);
    if (!limit) {
      return {
        resolution: 'late',
        note: 'reduce form with no live bid',
        confirmationText: REPLY_TEXTS.reduceNoBid,
      };
    }
    if (limit.locked) {
      return {
        resolution: 'validation_failed',
        note: 'reduce form on a locked bid',
        confirmationText: REPLY_TEXTS.reduceLocked,
      };
    }
    if (newRate > limit.maxAllowed) {
      return {
        resolution: 'validation_failed',
        note: `reduce form ${newRate} above max_allowed ${limit.maxAllowed}`,
        confirmationText: REPLY_TEXTS.reduceTooHigh(formatRupees(String(limit.maxAllowed))),
      };
    }
    // No truck on a reduction, so there is nothing to retry: he already holds the load.
    return this.write(boardLoad, context, null, async () => {
      await this.board.recordPartnerBidFromWhatsapp(boardLoad.sourcingId, {
        partnerId: context.recipientRefId,
        rate: newRate,
      });
      return { resolution: 'bid_recorded', note: `reduced to ${newRate}`, silent: true };
    });
  }

  async applyTruck(
    context: RecipientLoadContext,
    truckNumber: string,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const boardLoad = await this.boardLoadFor(context);
    if (!boardLoad) return this.closedOutcomeFor(context);
    return this.write(boardLoad, context, BID_RETRY.truck, async () => {
      await this.board.recordPartnerBidFromWhatsapp(boardLoad.sourcingId, {
        partnerId: context.recipientRefId,
        vehicleNumber: truckNumber,
      });
      return {
        resolution: 'details_received',
        note: `truck ${truckNumber}`,
        confirmationText: REPLY_TEXTS.partnerTruckChecking,
      };
    });
  }

  /** Accept on BROKER_LOAD_REQUEST: the truck form's submit is a bid at the partner rate. */
  async applySetPriceAccept(
    context: RecipientLoadContext,
    truckNumber: string,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const boardLoad = await this.boardLoadFor(context);
    if (!boardLoad) return this.closedOutcomeFor(context);
    const rate = Number(boardLoad.partnerRate);
    if (!Number.isFinite(rate) || rate <= 0) {
      return { resolution: 'needs_review', note: 'set-price accept on a load without a rate' };
    }
    return this.write(boardLoad, context, BID_RETRY.setPrice, async () => {
      await this.board.recordPartnerBidFromWhatsapp(boardLoad.sourcingId, {
        partnerId: context.recipientRefId,
        rate,
        vehicleNumber: truckNumber,
      });
      return {
        resolution: 'bid_recorded',
        note: `accepted the partner rate ${rate}, truck ${truckNumber}`,
        // BID-T4 confirms the saved bid.
        silent: true,
      };
    });
  }

  /** The truck and driver for a load this partner won (answer to LS_N_0107). Sarathi needs the
   *  DL number and the date of birth, so both are asked for when missing. The details are saved
   *  and checked; the memo waits for Placement's review. */
  async applyDispatch(
    context: RecipientLoadContext,
    details: DispatchDetails,
    _inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const wonLoad = await this.wonLoadFor(context);
    if (!wonLoad) return this.closedOutcomeFor(context);
    const missing = [
      ...(details.licenceNumber ? [] : ['DL number']),
      ...(details.dateOfBirth ? [] : ["driver's date of birth (for example 12 May 1990)"]),
    ];
    if (missing.length > 0 || !details.driverMobile) {
      return {
        resolution: 'validation_failed',
        note: `driver details without ${missing.join(', ') || 'a mobile'}`,
        confirmationText: REPLY_TEXTS.dispatchMissing(wonLoad.loadCode, missing),
        asksFor: 'dispatch',
      };
    }
    return this.write(wonLoad, context, null, async () => {
      const { checks } = await this.board.nameDriverFromWhatsapp(
        wonLoad.loadId,
        context.recipientRefId,
        {
          driverName: details.driverName,
          driverMobile: details.driverMobile!,
          licenceNumber: details.licenceNumber!,
          dateOfBirth: details.dateOfBirth!,
          ...(details.truckNumber ? { vehicleNumber: details.truckNumber } : {}),
        },
      );
      // A failed check is answered by LS_N_0108 / LS_N_0108B, not by a reply.
      const failed = checks.truck?.status === 'failed' || checks.driver?.status === 'failed';
      return {
        resolution: 'details_received',
        note: `driver ${details.driverName}, DL ${details.licenceNumber}${
          checks.clear
            ? ' — checks clear, memo held for Placement'
            : ` — ${checks.blockers.join('; ')}`
        }`,
        ...(failed
          ? { silent: true, asksFor: 'dispatch' as const }
          : {
              confirmationText: REPLY_TEXTS.dispatchWithPlacement(
                wonLoad.loadCode,
                details.driverName,
              ),
            }),
      };
    });
  }

  /** The broker's photo of the loading slip (answer to LS_N_0111). The photo stays in the load's
   *  chat thread (the inbound message); Tracking attaches it as the loading slip there. */
  async applySlip(context: RecipientLoadContext): Promise<ActionOutcome> {
    if (!(await this.slipLoadFor(context))) {
      return { resolution: 'needs_review', note: 'a photo for a load that needs no loading slip' };
    }
    return {
      resolution: 'slip_received',
      note: "loading slip photo is in the load's chat thread — Tracking attaches it",
      confirmationText: REPLY_TEXTS.slipReceived(context.loadRef),
    };
  }

  /** The load this partner won that is Loaded and still waits for its loading slip, if the context is one. */
  private async slipLoadFor(context: RecipientLoadContext): Promise<LoadBoardOffer | null> {
    if (context.recipientKind !== 'partner') return null;
    const loads = await this.board.wonLoadsAwaitingSlip([context.recipientRefId]);
    if (context.loadId) return loads.find((load) => load.loadId === context.loadId) ?? null;
    const byCode = loads.filter((load) => load.loadCode === context.loadRef);
    return byCode.length === 1 ? byCode[0] : null;
  }

  private async boardLoadFor(context: RecipientLoadContext): Promise<LoadBoardOffer | null> {
    if (context.recipientKind !== 'partner') return null;
    const boardLoads = await this.board.openBoardLoads();
    if (context.loadId)
      return boardLoads.find((boardLoad) => boardLoad.loadId === context.loadId) ?? null;
    // Load codes are per shipper: by code only when exactly one board load has it.
    const byCode = boardLoads.filter((boardLoad) => boardLoad.loadCode === context.loadRef);
    return byCode.length === 1 ? byCode[0] : null;
  }

  /** The load is off the board for this partner: say why when we know (given to another truck,
   *  cancelled, driver already confirmed), else the general "no longer open". */
  private async closedOutcomeFor(context: RecipientLoadContext): Promise<ActionOutcome> {
    const outcome = closedOutcome(context.loadRef);
    const reason = await this.whyNotAccepted(context, 'rate');
    return reason ? { ...outcome, confirmationText: reason } : outcome;
  }

  /** The load this partner won that still waits for the driver, if the context is one. */
  private async wonLoadFor(context: RecipientLoadContext): Promise<LoadBoardOffer | null> {
    if (context.recipientKind !== 'partner') return null;
    const wonLoads = await this.board.wonLoadsAwaitingDriver([context.recipientRefId]);
    if (context.loadId) return wonLoads.find((load) => load.loadId === context.loadId) ?? null;
    const byCode = wonLoads.filter((load) => load.loadCode === context.loadRef);
    return byCode.length === 1 ? byCode[0] : null;
  }

  private async stageFor(
    boardLoad: LoadBoardOffer,
    partnerId: string,
  ): Promise<RecipientLoadStage> {
    const [liveBid, lastAnswer] = await Promise.all([
      this.board.findLivePartnerBid(boardLoad.sourcingId, partnerId),
      this.answers.latestOfferAnswer(boardLoad.loadId, partnerId),
    ]);
    return partnerStage(liveBid, lastAnswer);
  }

  /** The tap goes in the broker's history for Placement. Best effort: the broker's answer is
   *  already decided, so a history write that fails (e.g. the load just left the board) must not
   *  turn it into needs_review. */
  private async recordTap(
    boardLoad: LoadBoardOffer,
    context: RecipientLoadContext,
    response: 'declined' | 'negotiating',
  ): Promise<void> {
    try {
      await this.board.recordPartnerReplyFromWhatsapp(boardLoad.sourcingId, {
        partnerId: context.recipientRefId,
        response,
      });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
    }
  }

  private async write(
    boardLoad: LoadBoardOffer,
    context: RecipientLoadContext,
    /** BID_RETRY_VARIABLE for a refused truck; null when the sender already holds the load. */
    bidRetry: string | null,
    apply: () => Promise<ActionOutcome>,
  ): Promise<ActionOutcome> {
    try {
      return await apply();
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      // Placement console v2 bidding rules: the 4th change is refused, and nothing is taken
      // once bidding has closed.
      const reason = (error.details as { reason?: string } | undefined)?.reason;
      if (reason === 'bid_locked') {
        return {
          resolution: 'validation_failed',
          note: 'a 4th change to a locked bid',
          confirmationText: REPLY_TEXTS.bidLocked,
        };
      }
      if (reason === 'bidding_closed') {
        return {
          resolution: 'late',
          note: 'rate after bidding closed',
          confirmationText: REPLY_TEXTS.biddingClosed,
        };
      }
      // A driver on another trip was told LS_N_0108B already: no reply of ours.
      if (isDriverInUse(error)) {
        return {
          resolution: 'validation_failed',
          note: writeErrorNote(error, boardLoad.loadCode),
          silent: true,
          asksFor: 'dispatch',
        };
      }
      // A truck or driver that can't be used: LS_N_0108 / LS_N_0108B, no reply of ours.
      const refused = refusedEntryOf(error);
      if (
        refused &&
        (await this.refusals.send(
          { ...context, tenantId: boardLoad.tenantId, loadId: boardLoad.loadId },
          refused,
          bidRetry ?? undefined,
        ))
      ) {
        return {
          resolution: 'validation_failed',
          note: writeErrorNote(error, boardLoad.loadCode),
          silent: true,
        };
      }
      const refusal = nameDriverRefusalText(error, boardLoad.loadCode);
      if (refusal) {
        return {
          resolution: 'validation_failed',
          note: writeErrorNote(error, boardLoad.loadCode),
          confirmationText: refusal,
          asksFor: 'dispatch',
        };
      }
      return {
        resolution: 'needs_review',
        note: writeErrorNote(error, boardLoad.loadCode),
        confirmationText: REPLY_TEXTS.notRecorded(boardLoad.loadCode),
      };
    }
  }
}

function contextOf(boardLoad: LoadBoardOffer, partnerId: string): RecipientLoadContext {
  return {
    tenantId: boardLoad.tenantId,
    loadId: boardLoad.loadId,
    loadRef: boardLoad.loadCode,
    recipientKind: 'partner',
    recipientRefId: partnerId,
    messageLogId: null,
  };
}

function laneLabelOf(boardLoad: LoadBoardOffer): string {
  return `${boardLoad.pickupLabel} → ${boardLoad.dropLabel} · ${boardLoad.truckLabel}`.slice(
    0,
    LANE_LABEL_MAX_LENGTH,
  );
}

function closedOutcome(loadRef: string): ActionOutcome {
  return {
    resolution: 'late',
    note: 'load no longer on the board for this partner',
    confirmationText: REPLY_TEXTS.loadClosed(loadRef),
  };
}
