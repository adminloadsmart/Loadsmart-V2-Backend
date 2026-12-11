import { toIndianMsisdn } from '../../../shared/utils/phone-number';
import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import { MessageLogEntity } from '../entities/message-log.entity';
import {
  ASKS_FOR_VARIABLE,
  FLOW_FORM_TEMPLATE_KEYS,
  FLOW_TOKEN_FIELD,
  DISPATCH_FORM_TEMPLATE_KEYS,
  DRIVER_FORM_TEMPLATE_KEYS,
  PRICE_FORM_TEMPLATE_KEYS,
  REDUCE_BID_TEMPLATE_KEY,
  LAST_ASK_WINDOW_MS,
  MESSAGE_LOG_ID_PATTERN,
  LOAD_PICK_TTL_MS,
  MEMO_ID_VARIABLE,
  NO_TRUCK_TEMPLATE_KEY,
  RATE_FORM_TEMPLATE_KEYS,
  SET_PRICE_REQUEST_TEMPLATE_KEYS,
  TRUCK_CHECK_TEMPLATE_KEY,
  TRUCK_REPLACEMENT_TEMPLATE_KEY,
  BID_RETRY,
  BID_RETRY_VARIABLE,
  PAPERS_FORM_TEMPLATE_KEY,
  PAYMENT_FORM_TEMPLATE_KEYS,
  RECEIVER_FORM_TEMPLATE_KEY,
  TRUCK_FORM_TEMPLATE_KEYS,
  STAGES_ACCEPTING_VALUE,
  TAPPED_MESSAGE_WAIT,
  UNREADABLE_REPLIED_TYPES,
  VALUE_ASKED_BY_PROMPT,
  VALUE_ASKED_BY_TEMPLATE,
  WHATSAPP_INTERACTIVE_LIMITS,
} from '../messaging.constants';
import { OfferAction, RecipientLoadStage, ReplyValueKind, RoutingMethod } from '../messaging.types';
import { actionOfButtonTitle, isTemplateKey } from '../templates/template-registry';
import { NormalizedMedia } from '../providers/whatsapp-provider.interface';
import { InboundMessageHandler, InboundRetry } from '../inbound/inbound-pipeline.service';
import { InboundResolutionPatch } from '../repositories/whatsapp-inbound.repository';
import {
  DispatchDetails,
  bareLoadCodeOf,
  classifyTypedReply,
  decodeBidRowId,
  decodeLoadRowId,
  decodeOfferButtonId,
  loadCodesIn,
  parsePriceForm,
  parseRateForm,
  parseNewReportingForm,
  parseDispatchForm,
  parseTruckForm,
  parseLoadingPapersForm,
  parsePaymentForm,
  parseReceiverForm,
} from '../parsers/reply-value.parsers';
import { REPLY_TEXTS } from './reply-texts';
import {
  ActionOutcome,
  OpenRecipientLoad,
  RecipientLoadContext,
  ReplyActions,
  ReplySender,
  RouterMessageStore,
  SenderIdentity,
} from './reply-router.ports';

export type ReplyValue =
  | { kind: 'rate'; rate: number; truckNumber?: string | null }
  | { kind: 'truck'; truckNumber: string }
  | { kind: 'dispatch'; dispatch: DispatchDetails }
  | { kind: 'slip'; media: NormalizedMedia };

export interface ReplyRouterConfig {
  now?: () => Date;
}

/** The offer action of a tap: our own session-button id first, else the tapped template's button
 *  with that text (MSG91 returns a template quick reply as `{payload, text}`, not our id). */
function tapActionOf(
  tap: Pick<WhatsappInboundEntity, 'buttonId' | 'buttonText'>,
  decodedButtonId: ReturnType<typeof decodeOfferButtonId>,
  answeredMessage: MessageLogEntity | null,
): OfferAction | null {
  if (decodedButtonId) return decodedButtonId.action;
  const templateKey = answeredMessage?.templateKey;
  if (!isTemplateKey(templateKey)) return null;
  return (
    actionOfButtonTitle(templateKey, tap.buttonText) ??
    actionOfButtonTitle(templateKey, tap.buttonId)
  );
}

/** Fields stored on whatsapp_inbound as the evidence of which load / recipient a reply hit. */
function evidenceFor(
  context: RecipientLoadContext,
  routingMethod: RoutingMethod,
): InboundResolutionPatch {
  return {
    resolution: 'pending',
    routingMethod,
    matchedMessageLogId: context.messageLogId,
    loadId: context.loadId,
    loadRef: context.loadRef,
    recipientRefId: context.recipientRefId,
  };
}

function contextFromMessageLog(messageLog: MessageLogEntity): RecipientLoadContext | null {
  if (!messageLog.loadRef || !messageLog.recipientRefId) return null;
  return {
    tenantId: messageLog.tenantId,
    loadId: messageLog.loadId,
    loadRef: messageLog.loadRef,
    recipientKind: messageLog.recipientKind,
    recipientRefId: messageLog.recipientRefId,
    messageLogId: messageLog.id,
  };
}

/** Keep only the context fields (stored on the waiting inbound row for a load pick). */
function toContext(load: OpenRecipientLoad): RecipientLoadContext {
  const { tenantId, loadId, loadRef, recipientKind, recipientRefId, messageLogId } = load;
  return { tenantId, loadId, loadRef, recipientKind, recipientRefId, messageLogId };
}

const acceptsValue = (stage: RecipientLoadStage, kind: ReplyValueKind): boolean =>
  (STAGES_ACCEPTING_VALUE[kind] as readonly RecipientLoadStage[]).includes(stage);

/** The value a message of ours asked for: a question (rate / driver details / slip) or a
 *  confirmation marked with one ("Done. Send the truck number…"). Offers are not asks. */
function askedValueOf(messageLog: MessageLogEntity): ReplyValueKind | null {
  if (messageLog.templateKey && messageLog.templateKey in VALUE_ASKED_BY_TEMPLATE) {
    return VALUE_ASKED_BY_TEMPLATE[messageLog.templateKey as keyof typeof VALUE_ASKED_BY_TEMPLATE];
  }
  if (messageLog.kind === 'info') {
    const asked = messageLog.variables?.[ASKS_FOR_VARIABLE];
    return typeof asked === 'string' ? (asked as ReplyValueKind) : null;
  }
  return messageLog.kind && messageLog.kind in VALUE_ASKED_BY_PROMPT
    ? VALUE_ASKED_BY_PROMPT[messageLog.kind as keyof typeof VALUE_ASKED_BY_PROMPT]
    : null;
}

/** Whether this ask was about this candidate load. A template ask (LS_N_0121) names the
 *  transporter by its own id while the candidate carries its load_recipients id, so templates match
 *  on the load — the asks are already only those sent to this phone. */
function asksCandidate(ask: MessageLogEntity, candidate: OpenRecipientLoad): boolean {
  if (ask.templateKey && ask.templateKey in VALUE_ASKED_BY_TEMPLATE) {
    return ask.loadId !== null && ask.loadId === candidate.loadId;
  }
  return ask.loadRef === candidate.loadRef && ask.recipientRefId === candidate.recipientRefId;
}

/**
 * The reply router — the mapping logic proven live on 13 Nov (R1–R12, 0 values on the wrong user):
 * 1. context.id → the message_log row we sent → recipient + load (taps, list picks, swipes, attachments).
 *    Every reply we send about a load is logged on it, so a swipe on any of them names the load;
 * 2. our button / row id cross-checks step 1 (disagreement → needs_review);
 * 3. a load code typed in the text ("LOAD-0042 42000") → that open load of the sender;
 * 4. no context → the sender's only load waiting for this kind of value;
 * 5. several waiting → the one we asked for this value in the last LAST_ASK_WINDOW_MS (offers
 *    are not asks); never a guess between two asked loads;
 * 6. still several → a "Load chunein" list (only the asked loads, if any were asked); the value
 *    waits on the inbound row until the pick — a list row or the typed load code;
 * 7. a Flow reply, matched by the message it answers (context.id): the Give rate form on the
 *    LS_N_0105 rate request is the broker's bid; the truck form on LS_N_0120 (v1 / v2) is the
 *    indent's acceptance; any other Flow reply → needs_review;
 * 8. anything else → needs_review. Business writes go through ReplyActions, sends through ReplySender.
 */
export class WhatsappReplyRouter implements InboundMessageHandler {
  private readonly now: () => Date;

  constructor(
    private readonly store: RouterMessageStore,
    private readonly actions: ReplyActions,
    private readonly sender: ReplySender,
    private readonly config: ReplyRouterConfig,
  ) {
    this.now = config.now ?? (() => new Date());
  }

  async handle(inbound: WhatsappInboundEntity): Promise<InboundResolutionPatch | InboundRetry> {
    const senderIdentity: SenderIdentity = { phone: inbound.fromPhone, userId: inbound.fromUserId };
    switch (inbound.type) {
      case 'button':
        return this.routeOfferTap(inbound, senderIdentity);
      case 'list_pick':
        return this.routeLoadPick(inbound, senderIdentity);
      case 'flow_reply':
        return this.routeFlowReply(inbound, senderIdentity);
      case 'image':
      case 'document':
        return this.routeValue(
          inbound,
          senderIdentity,
          { kind: 'slip', media: inbound.media as unknown as NormalizedMedia },
          inbound.type,
        );
      case 'text':
        return this.routeText(inbound, senderIdentity);
      default:
        // A voice note, location… is answered; a reaction or a system event is not.
        if ((UNREADABLE_REPLIED_TYPES as readonly string[]).includes(inbound.providerType)) {
          await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.textAndPhotosOnly, inbound.id);
        }
        return {
          resolution: 'ignored',
          resolutionNote: `unsupported message type "${inbound.providerType}"`,
        };
    }
  }

  // ---------------------------------------------------------------- offer taps

  private async routeOfferTap(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
  ): Promise<InboundResolutionPatch | InboundRetry> {
    const buttonId = decodeOfferButtonId(inbound.buttonId);
    const answeredMessage = await this.findAnsweredMessage(inbound);
    // A template quick reply carries only its text: without the tapped message there is no load
    // and no action. Its WAMID may simply not be in yet — wait for it rather than drop the tap.
    const tappedMessageUnknown = !answeredMessage && !!inbound.contextMessageId && !buttonId;
    if (tappedMessageUnknown) {
      const retry = this.waitForTappedMessage(inbound);
      if (retry) return retry;
    }
    if (answeredMessage && !this.isSameSender(answeredMessage, senderIdentity)) {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.notYourLoadMessage, inbound.id);
      return this.needsReview("tap points at another user's message");
    }
    // Our session buttons carry `action:loadRef:recipientRef`; an MSG91 template quick reply
    // carries only its text, read against the tapped message's template.
    const action = tapActionOf(inbound, buttonId, answeredMessage);

    let context: RecipientLoadContext | null = null;
    let routingMethod: RoutingMethod = 'none';
    if (answeredMessage) {
      context = contextFromMessageLog(answeredMessage);
      routingMethod = 'context_id';
      if (
        context &&
        buttonId &&
        (buttonId.loadRef !== context.loadRef || buttonId.recipientRef !== context.recipientRefId)
      ) {
        await this.sender.sendInfo(
          senderIdentity,
          REPLY_TEXTS.teamWillCheck(context.loadRef),
          inbound.id,
          { context },
        );
        return {
          ...evidenceFor(context, routingMethod),
          resolution: 'needs_review',
          resolutionNote: `button id ${inbound.buttonId} disagrees with the message it answers`,
        };
      }
    } else if (buttonId) {
      const openLoads = await this.actions.findOpenLoadsForSender(senderIdentity);
      const matchedLoad = openLoads.find(
        (load) =>
          load.loadRef === buttonId.loadRef && load.recipientRefId === buttonId.recipientRef,
      );
      if (matchedLoad) {
        context = toContext(matchedLoad);
        routingMethod = 'button_id';
      }
    }
    if (!context) {
      if (!tappedMessageUnknown) {
        await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.notYourLoadMessage, inbound.id);
        return this.needsReview('tap could not be matched to one of our offers');
      }
      // Reached once: the row leaves 'pending' with this result, so no later run sends it again.
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.tapNotMatched, inbound.id);
      return this.needsReview(
        `tapped message ${inbound.contextMessageId} still unknown after ${TAPPED_MESSAGE_WAIT.windowMs / 60_000} min`,
      );
    }
    if (!action) {
      // e.g. "Sent by courier" / "Bringing it" (LS_N_0115 / 0116): the team follows it up.
      await this.sender.sendInfo(
        senderIdentity,
        REPLY_TEXTS.teamWillCheck(context.loadRef),
        inbound.id,
        { context },
      );
      return {
        ...evidenceFor(context, routingMethod),
        resolution: 'needs_review',
        resolutionNote: `button "${inbound.buttonText ?? inbound.buttonId}" is not handled on WhatsApp yet`,
      };
    }

    if (context.messageLogId) {
      const firstDecision = await this.store.findFirstDecision(context.messageLogId, inbound.id);
      const firstAction = firstDecision
        ? tapActionOf(firstDecision, decodeOfferButtonId(firstDecision.buttonId), answeredMessage)
        : null;
      if (firstAction === action) {
        await this.sender.sendInfo(
          senderIdentity,
          REPLY_TEXTS.alreadyNoted(context.loadRef, inbound.buttonText ?? action),
          inbound.id,
          { context },
        );
        return { ...evidenceFor(context, routingMethod), resolution: 'repeat_tap' };
      }
      if (firstAction) {
        await this.sender.sendInfo(
          senderIdentity,
          REPLY_TEXTS.firstAnswerKept(context.loadRef, firstAction),
          inbound.id,
          { context },
        );
        return {
          ...evidenceFor(context, routingMethod),
          resolution: 'changed_answer',
          resolutionNote: `first "${firstAction}", then "${action}"`,
        };
      }
    }

    // MEMO-01: Yes / Not available answer whether the truck is still free, not a bid.
    if (answeredMessage?.templateKey === TRUCK_CHECK_TEMPLATE_KEY) {
      const memoId = (answeredMessage.variables as Record<string, unknown> | null)?.[
        MEMO_ID_VARIABLE
      ];
      const outcome: ActionOutcome =
        typeof memoId === 'string' && this.actions.applyTruckAvailability
          ? await this.actions.applyTruckAvailability(context, action === 'accept', memoId)
          : { resolution: 'needs_review', note: 'MEMO-01 tap without its memo' };
      return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
    }

    if (action === 'compare_bids') {
      return this.showBids(context, senderIdentity, inbound.id, routingMethod);
    }
    const outcome = await this.actions.applyOfferAction(context, action, inbound);
    return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
  }

  /** LS_N_0103 Compare bids: the list of the load's live bids. */
  private async showBids(
    context: RecipientLoadContext,
    senderIdentity: SenderIdentity,
    inboundId: string,
    routingMethod: RoutingMethod,
  ): Promise<InboundResolutionPatch> {
    const bids = (await this.actions.listBidsToCompare?.(context)) ?? [];
    if (bids.length === 0 || !this.sender.sendBidList) {
      await this.sender.sendInfo(
        senderIdentity,
        REPLY_TEXTS.noBidsToCompare(context.loadRef),
        inboundId,
        { context },
      );
      return { ...evidenceFor(context, routingMethod), resolution: 'late' };
    }
    await this.sender.sendBidList(context, senderIdentity, bids, inboundId);
    return {
      ...evidenceFor(context, routingMethod),
      resolution: 'ignored',
      resolutionNote: 'sent the list of bids',
    };
  }

  /** A row picked on the Compare bids list: that bid, with Accept / Reject. */
  private async routeBidPick(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
    bidId: string,
  ): Promise<InboundResolutionPatch | InboundRetry> {
    const listMessage = await this.findAnsweredMessage(inbound);
    const context = listMessage ? contextFromMessageLog(listMessage) : null;
    if (!listMessage || !context || !this.isSameSender(listMessage, senderIdentity)) {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.pickerExpired, inbound.id);
      return this.needsReview('bid pick does not answer one of our bid lists');
    }
    const bid = ((await this.actions.listBidsToCompare?.(context)) ?? []).find(
      (candidate) => candidate.id === bidId,
    );
    if (!bid || !this.sender.sendBidDetail) {
      await this.sender.sendInfo(
        senderIdentity,
        REPLY_TEXTS.loadsmartBidUpdated(context.loadRef),
        inbound.id,
        { context },
      );
      return { ...evidenceFor(context, 'context_id'), resolution: 'late' };
    }
    await this.sender.sendBidDetail(context, senderIdentity, bid, inbound.id);
    return {
      ...evidenceFor(context, 'context_id'),
      resolution: 'ignored',
      resolutionNote: `sent bid ${bidId}`,
    };
  }

  // ---------------------------------------------------------------- WhatsApp Flow forms

  /** The Give rate form (ls_rate_form) opened from LS_N_0105: the submit answers that message,
   *  so its WAMID gives the load and the broker (no flow_token is sent). */
  private async routeFlowReply(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
  ): Promise<InboundResolutionPatch | InboundRetry> {
    const answeredByContext = await this.findAnsweredMessage(inbound);
    const answeredByToken = answeredByContext ? null : await this.findFormMessageByToken(inbound);
    const answeredMessage =
      answeredByContext ??
      answeredByToken ??
      (await this.findFormMessageAsked(inbound, senderIdentity));
    // How the form was matched: by the message it answers (replyMsgId or our flow_token), or
    // (neither) by the last ask.
    const routingMethod =
      answeredByContext || answeredByToken || inbound.contextMessageId ? 'context_id' : 'last_ask';
    if (!answeredMessage && inbound.contextMessageId) {
      // Its message's WAMID may not be in yet, as with a tap.
      const retry = this.waitForTappedMessage(inbound);
      if (retry) return retry;
    }
    const templateKey = answeredMessage?.templateKey ?? null;
    const isRateForm = templateKey !== null && RATE_FORM_TEMPLATE_KEYS.includes(templateKey);
    const isTruckForm = templateKey !== null && TRUCK_FORM_TEMPLATE_KEYS.includes(templateKey);
    const isReduceBidForm = templateKey === REDUCE_BID_TEMPLATE_KEY;
    const isPriceForm = templateKey !== null && PRICE_FORM_TEMPLATE_KEYS.includes(templateKey);
    const isNewTruckForm = templateKey === TRUCK_REPLACEMENT_TEMPLATE_KEY;
    const isSetPriceForm =
      templateKey !== null && SET_PRICE_REQUEST_TEMPLATE_KEYS.includes(templateKey);
    const isNewReportingForm = templateKey === NO_TRUCK_TEMPLATE_KEY;
    const isDriverForm = templateKey !== null && DRIVER_FORM_TEMPLATE_KEYS.includes(templateKey);
    const isDispatchForm =
      templateKey !== null && DISPATCH_FORM_TEMPLATE_KEYS.includes(templateKey);
    const isReceiverForm = templateKey === RECEIVER_FORM_TEMPLATE_KEY;
    const isPaymentForm = templateKey !== null && PAYMENT_FORM_TEMPLATE_KEYS.includes(templateKey);
    const isPapersForm = templateKey === PAPERS_FORM_TEMPLATE_KEY;
    if (
      !answeredMessage ||
      (!isRateForm &&
        !isPriceForm &&
        !isReduceBidForm &&
        !isTruckForm &&
        !isSetPriceForm &&
        !isNewTruckForm &&
        !isReceiverForm &&
        !isDriverForm &&
        !isDispatchForm &&
        !isPaymentForm &&
        !isNewReportingForm &&
        !isPapersForm)
    ) {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.teamWillCheck(null), inbound.id);
      return this.needsReview('this Flow reply is not handled on WhatsApp yet');
    }
    if (!this.isSameSender(answeredMessage, senderIdentity)) {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.notYourLoadMessage, inbound.id);
      return this.needsReview("form answers another user's message");
    }
    const context = contextFromMessageLog(answeredMessage);
    if (isReduceBidForm && context) {
      // BID-T6 Send new bid: the rate reduces his own bid (not the shipper's counter).
      const outcome: ActionOutcome = this.actions.applyReduceBidForm
        ? await this.actions.applyReduceBidForm(
            context,
            parsePriceForm(inbound.flowResponse),
            inbound,
          )
        : { resolution: 'needs_review', note: 'reduce-bid forms are not taken on WhatsApp' };
      return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
    }
    if (isNewReportingForm && context) {
      // LS_N_0138 Still need it: the new reporting time reopens bidding.
      const outcome: ActionOutcome = this.actions.applyStillNeedIt
        ? await this.actions.applyStillNeedIt(context, parseNewReportingForm(inbound.flowResponse))
        : { resolution: 'needs_review', note: 'Still need it is not taken on WhatsApp' };
      return this.finish(outcome, context, senderIdentity, inbound.id, 'context_id');
    }
    if (isPriceForm && context) {
      // LS_N_0067 Negotiate: the price in the form is the shipper's counter to Loadsmart's bid.
      const price = parsePriceForm(inbound.flowResponse);
      const outcome: ActionOutcome = price
        ? await this.actions.applyRate(context, price, null, inbound)
        : {
            resolution: 'validation_failed',
            note: 'price form without a price we can read',
            confirmationText: REPLY_TEXTS.priceFormNotReadable,
          };
      return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
    }
    if (isDriverForm && context) {
      // LS_N_0107 Send driver details: name, mobile and DL photos are kept with the reply for
      // Placement, who enters the DL number and date of birth (no DL OCR yet).
      return this.finish(
        {
          resolution: 'needs_review',
          note: 'driver form received — Placement enters the DL number and date of birth',
          confirmationText: REPLY_TEXTS.driverFormReceived,
        },
        context,
        senderIdentity,
        inbound.id,
        routingMethod,
      );
    }
    if (isDispatchForm && context) {
      // LS_N_0121 / BID-T9 Send details: the DL number and date of birth go to Sarathi at once,
      // the truck to VAHAN. The DL photos are kept on this reply (media ids) until they can be
      // downloaded for manual verification.
      const details = parseDispatchForm(inbound.flowResponse);
      const ready = Boolean(details.isComplete && details.licenceNumber && details.dateOfBirth);
      // "Thanks. We're checking the driver details." goes first: a failed check (LS_N_0108 /
      // LS_N_0108B) is sent while the details are applied, so it must not land before it.
      if (ready) {
        await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.driverFormReceived, inbound.id, {
          context,
          asksFor: null,
        });
      }
      const outcome = await this.actions.applyDispatch(context, details, inbound);
      if (ready && outcome.resolution === 'details_received') {
        // The verdict reaches him as the memo going out or LS_N_0108 / LS_N_0108B: no more replies.
        return {
          ...evidenceFor(context, routingMethod),
          resolution: outcome.resolution,
          resolutionNote: `${outcome.note ?? 'driver details'}${
            details.hasDlPhotos ? '; DL photos kept on the reply (not downloaded yet)' : ''
          }`,
        };
      }
      return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
    }
    if (isReceiverForm && context) {
      // LS_N_0081 Add contact: the receiver is saved on the load.
      const outcome: ActionOutcome = this.actions.applyReceiverForm
        ? await this.actions.applyReceiverForm(context, parseReceiverForm(inbound.flowResponse))
        : { resolution: 'needs_review', note: 'receiver forms are not taken on WhatsApp' };
      return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
    }
    if (isPaymentForm && context) {
      // LS_N_0091 / LS_N_0079 Record payment: reported on Loadsmart's invoice or advance.
      const outcome: ActionOutcome = this.actions.applyPaymentForm
        ? await this.actions.applyPaymentForm(
            context,
            parsePaymentForm(inbound.flowResponse),
            inbound,
            templateKey,
          )
        : { resolution: 'needs_review', note: 'payment forms are not taken on WhatsApp' };
      return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
    }
    if (isPapersForm && context) {
      // LS_N_0074 Upload papers: the papers go on the load for Tracking to review.
      const outcome: ActionOutcome = this.actions.applyPapersForm
        ? await this.actions.applyPapersForm(
            context,
            parseLoadingPapersForm(inbound.flowResponse),
            inbound,
            templateKey,
          )
        : { resolution: 'needs_review', note: 'papers forms are not taken on WhatsApp' };
      return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
    }
    if (isNewTruckForm && context) {
      // LS_N_0108 Send new truck: the truck on the load is replaced and VAHAN runs again.
      const truckNumber = parseTruckForm(inbound.flowResponse);
      const retry = answeredMessage?.variables?.[BID_RETRY_VARIABLE];
      if (truckNumber && retry) {
        // Refused before he held the load: the new truck repeats the bid / acceptance.
        const outcome =
          retry === BID_RETRY.setPrice && this.actions.applySetPriceAccept
            ? await this.actions.applySetPriceAccept(context, truckNumber, inbound)
            : retry === BID_RETRY.truck
              ? await this.actions.applyTruck(context, truckNumber, inbound)
              : await this.actions.applyRate(context, Number(retry), truckNumber, inbound);
        return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
      }
      if (truckNumber && this.actions.applyTruckReplacement) {
        // "Thanks. We're checking the new truck." goes first: VAHAN's verdict (LS_N_0108 again
        // on a fail) is sent while the replacement runs, so it must not land before this reply.
        await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.newTruckChecking, inbound.id, {
          context,
          asksFor: null,
        });
        const replaced = await this.actions.applyTruckReplacement(context, truckNumber);
        if (replaced.confirmationText === REPLY_TEXTS.newTruckChecking) {
          // Already sent above: only the resolution is recorded.
          return {
            ...evidenceFor(context, routingMethod),
            resolution: replaced.resolution,
            resolutionNote: replaced.note ?? null,
          };
        }
        return this.finish(replaced, context, senderIdentity, inbound.id, routingMethod);
      }
      const outcome: ActionOutcome = {
        resolution: 'validation_failed',
        note: 'new truck form without a truck number we can read',
        confirmationText: REPLY_TEXTS.truckFormNotReadable,
      };
      return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
    }
    if (isSetPriceForm && context) {
      const truckNumber = parseTruckForm(inbound.flowResponse);
      const outcome: ActionOutcome =
        truckNumber && this.actions.applySetPriceAccept
          ? await this.actions.applySetPriceAccept(context, truckNumber, inbound)
          : {
              resolution: 'validation_failed',
              note: 'set-price accept without a truck number we can read',
              confirmationText: REPLY_TEXTS.truckFormNotReadable,
            };
      return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
    }
    if (isTruckForm && context) {
      // LS_N_0120: submitting the truck number is the acceptance (VAHAN checks the truck).
      const truckNumber = parseTruckForm(inbound.flowResponse);
      if (!truckNumber) {
        return this.finish(
          {
            resolution: 'validation_failed',
            note: 'truck form without a truck number we can read',
            confirmationText: REPLY_TEXTS.truckFormNotReadable,
          },
          context,
          senderIdentity,
          inbound.id,
          routingMethod,
        );
      }
      const outcome = await this.actions.applyTruck(context, truckNumber, inbound);
      return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
    }
    if (!context || !this.actions.applyRateForm) {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.teamWillCheck(null), inbound.id);
      return this.needsReview('rate form could not be matched to a load');
    }
    const outcome = await this.actions.applyRateForm(
      context,
      parseRateForm(inbound.flowResponse),
      inbound,
    );
    return this.finish(outcome, context, senderIdentity, inbound.id, routingMethod);
  }

  // ---------------------------------------------------------------- typed values, attachments

  private async routeText(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
  ): Promise<InboundResolutionPatch> {
    const sourceText = inbound.body ?? '';
    // The text after "Type your question" (LS_N_0078 Raise query) is the question, whatever it says.
    const questionAsk = await this.findQuestionAsk(inbound, senderIdentity);
    if (questionAsk) return this.routeQuestion(inbound, senderIdentity, questionAsk, sourceText);
    const typedPick = bareLoadCodeOf(sourceText);
    if (typedPick) {
      const picked = await this.routeTypedPick(inbound, senderIdentity, typedPick);
      if (picked) return picked;
    }
    const classified = classifyTypedReply(sourceText);
    if (classified.kind === null) {
      return this.needsReview('text not understood');
    }
    const value: ReplyValue =
      classified.kind === 'rate'
        ? { kind: 'rate', rate: classified.rate, truckNumber: classified.truckNumber }
        : classified.kind === 'truck'
          ? { kind: 'truck', truckNumber: classified.truckNumber }
          : { kind: 'dispatch', dispatch: classified.dispatch };
    return this.routeValue(inbound, senderIdentity, value, sourceText, loadCodesIn(sourceText));
  }

  /** The load we just asked "Type your question" about, when this text answers that ask: a swipe on
   *  it, else the newest reply of ours to this phone (within LAST_ASK_WINDOW_MS) is that ask. Our
   *  closing reply ("Got it…") ends the wait. Null otherwise. */
  private async findQuestionAsk(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
  ): Promise<RecipientLoadContext | null> {
    if (!this.actions.applyQuestion) return null;
    let ask: MessageLogEntity | null | undefined = await this.findAnsweredMessage(inbound);
    if (!ask) {
      const since = new Date(this.now().getTime() - LAST_ASK_WINDOW_MS);
      const recent = await this.store.findRecentLoadMessagesTo(senderIdentity.phone, since);
      ask = recent.find((log) => log.kind === 'info' || askedValueOf(log) !== null);
    }
    if (!ask || askedValueOf(ask) !== 'question') return null;
    if (!this.isSameSender(ask, senderIdentity)) return null;
    return contextFromMessageLog(ask);
  }

  private async routeQuestion(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
    context: RecipientLoadContext,
    text: string,
  ): Promise<InboundResolutionPatch> {
    const outcome = await this.actions.applyQuestion!(context, text.trim(), inbound);
    return this.finish(outcome, context, senderIdentity, inbound.id, 'last_ask');
  }

  private async routeValue(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
    value: ReplyValue,
    sourceText: string,
    typedLoadCodes: string[] = [],
  ): Promise<InboundResolutionPatch> {
    const answeredMessage = await this.findAnsweredMessage(inbound);
    if (answeredMessage) {
      if (!this.isSameSender(answeredMessage, senderIdentity)) {
        await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.notYourLoadMessage, inbound.id);
        return this.needsReview("reply points at another user's message");
      }
      const context = contextFromMessageLog(answeredMessage);
      // A quoted message without a load (e.g. a plain info text) falls through to the pending loads.
      if (context)
        return this.applyValueToLoad(context, value, inbound, senderIdentity, 'context_id');
    }

    if (typedLoadCodes.length > 0) {
      const named = await this.routeByTypedLoadCode(
        inbound,
        senderIdentity,
        value,
        sourceText,
        typedLoadCodes,
      );
      if (named) return named;
    }

    const candidates = await this.waitingLoads(senderIdentity, value.kind);
    if (candidates.length === 0) {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.nothingWaiting, inbound.id);
      return this.needsReview(
        `${value.kind} received but no load of this sender is waiting for it`,
      );
    }
    if (candidates.length === 1) {
      return this.applyValueToLoad(
        toContext(candidates[0]),
        value,
        inbound,
        senderIdentity,
        'only_pending',
      );
    }

    // Several wait: the load(s) we asked for this value lately. One → it; several → list only those.
    const asked = await this.recentlyAskedLoads(senderIdentity, value.kind, candidates);
    if (asked.length === 1) {
      return this.applyValueToLoad(toContext(asked[0]), value, inbound, senderIdentity, 'last_ask');
    }
    return this.sendPicker(
      inbound,
      senderIdentity,
      value,
      sourceText,
      asked.length ? asked : candidates,
    );
  }

  /** "LOAD-0042 42000": the load the sender named. Null when the code names none of their open
   *  loads (the usual rules then decide — the text may carry an old code). */
  private async routeByTypedLoadCode(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
    value: ReplyValue,
    sourceText: string,
    typedLoadCodes: string[],
  ): Promise<InboundResolutionPatch | null> {
    const openLoads = await this.actions.findOpenLoadsForSender(senderIdentity);
    const named = openLoads.filter((load) => typedLoadCodes.includes(load.loadRef.toUpperCase()));
    if (named.length === 0) return null;
    if (named.length === 1) {
      return this.applyValueToLoad(
        toContext(named[0]),
        value,
        inbound,
        senderIdentity,
        'load_code',
      );
    }
    // Two codes in one message, or one load reached through two of the sender's records.
    return this.sendPicker(inbound, senderIdentity, value, sourceText, named);
  }

  /** The candidates we asked for this kind of value within LAST_ASK_WINDOW_MS. */
  private async recentlyAskedLoads(
    senderIdentity: SenderIdentity,
    kind: ReplyValueKind,
    candidates: OpenRecipientLoad[],
  ): Promise<OpenRecipientLoad[]> {
    const since = new Date(this.now().getTime() - LAST_ASK_WINDOW_MS);
    const asks = (await this.store.findRecentLoadMessagesTo(senderIdentity.phone, since)).filter(
      (log) => askedValueOf(log) === kind,
    );
    return candidates.filter((candidate) => asks.some((log) => asksCandidate(log, candidate)));
  }

  private async sendPicker(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
    value: ReplyValue,
    sourceText: string,
    candidates: OpenRecipientLoad[],
  ): Promise<InboundResolutionPatch> {
    const listedLoads = candidates.slice(0, WHATSAPP_INTERACTIVE_LIMITS.listRowsMax);
    const pickerMessageLogId = await this.sender.sendLoadPicker(
      senderIdentity,
      listedLoads,
      REPLY_TEXTS.pickerPrompt(value.kind, sourceText),
      inbound.id,
    );
    if (!pickerMessageLogId) {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.teamWillCheck(null), inbound.id);
      return this.needsReview('several loads fit but the "Load chunein" list could not be sent');
    }
    const overflowNote =
      candidates.length > listedLoads.length
        ? `${candidates.length} loads fit, list shows ${listedLoads.length}`
        : null;
    return {
      resolution: 'awaiting_load_pick',
      resolutionNote: overflowNote,
      routingMethod: 'none',
      pickerMessageLogId,
      parsedValues: { value, sourceText, candidates: listedLoads.map(toContext) },
    };
  }

  private async routeLoadPick(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
  ): Promise<InboundResolutionPatch | InboundRetry> {
    const pickedBidId = decodeBidRowId(inbound.listRowId);
    if (pickedBidId) return this.routeBidPick(inbound, senderIdentity, pickedBidId);
    const pickerMessage = await this.findAnsweredMessage(inbound);
    if (!pickerMessage && inbound.contextMessageId) {
      // Same race as a template tap: the list's WAMID may not be in yet.
      const retry = this.waitForTappedMessage(inbound);
      if (retry) return retry;
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.tapNotMatched, inbound.id);
      return this.needsReview(
        `picked list ${inbound.contextMessageId} still unknown after ${TAPPED_MESSAGE_WAIT.windowMs / 60_000} min`,
      );
    }
    if (!pickerMessage || pickerMessage.kind !== 'picker') {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.pickerExpired, inbound.id);
      return this.needsReview('list pick does not answer one of our "Load chunein" lists');
    }
    if (!this.isSameSender(pickerMessage, senderIdentity)) {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.notYourLoadMessage, inbound.id);
      return this.needsReview("list pick points at another user's list");
    }

    const waitingMessage = await this.store.findAwaitingPick(pickerMessage.id);
    if (!waitingMessage) {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.pickerAlreadyAnswered, inbound.id);
      return this.needsReview('nothing is waiting on this list (already picked or expired)');
    }
    return this.applyPick(
      inbound,
      senderIdentity,
      waitingMessage,
      pickerMessage.id,
      decodeLoadRowId(inbound.listRowId),
      inbound.listRowId,
    );
  }

  /** A load code typed instead of tapping the open "Which load?" list. Null when no list of this
   *  sender is open (the code is then read as part of a value). */
  private async routeTypedPick(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
    typedLoadRef: string,
  ): Promise<InboundResolutionPatch | null> {
    const since = new Date(this.now().getTime() - LOAD_PICK_TTL_MS);
    const waitingMessage = await this.store.findLatestAwaitingPickFrom(senderIdentity.phone, since);
    if (!waitingMessage?.pickerMessageLogId) return null;
    const offered = (waitingMessage.parsedValues?.candidates ?? []) as RecipientLoadContext[];
    const match = offered.find((candidate) => candidate.loadRef.toUpperCase() === typedLoadRef);
    return this.applyPick(
      inbound,
      senderIdentity,
      waitingMessage,
      waitingMessage.pickerMessageLogId,
      match?.loadRef ?? typedLoadRef,
      typedLoadRef,
    );
  }

  private async applyPick(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
    waitingMessage: WhatsappInboundEntity,
    pickerMessageLogId: string,
    pickedLoadRef: string | null,
    pickedLabel: string | null,
  ): Promise<InboundResolutionPatch> {
    const offeredCandidates = (waitingMessage.parsedValues?.candidates ??
      []) as RecipientLoadContext[];
    const chosenContext = offeredCandidates.find(
      (candidate) => candidate.loadRef === pickedLoadRef,
    );
    if (!chosenContext) {
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.pickerExpired, inbound.id);
      return this.needsReview(`picked ${pickedLabel} was not in the list`);
    }

    if (this.now().getTime() - waitingMessage.receivedAt.getTime() > LOAD_PICK_TTL_MS) {
      await this.store.recordResolution(waitingMessage.id, {
        resolution: 'needs_review',
        resolutionNote: 'load pick arrived after expiry',
      });
      await this.sender.sendInfo(senderIdentity, REPLY_TEXTS.pickerExpired, inbound.id);
      return this.needsReview('load pick after expiry');
    }

    const storedValue = waitingMessage.parsedValues?.value as ReplyValue;
    // The business write is evidenced by the message that carried the value, not the tap on the list.
    const result = await this.applyValueToLoad(
      chosenContext,
      storedValue,
      waitingMessage,
      senderIdentity,
      'load_picker',
    );
    await this.store.recordResolution(waitingMessage.id, {
      ...result,
      pickerMessageLogId,
    });
    return {
      ...result,
      matchedMessageLogId: pickerMessageLogId,
      resolutionNote: `load pick for inbound ${waitingMessage.id}`,
    };
  }

  // ---------------------------------------------------------------- shared steps

  private async applyValueToLoad(
    context: RecipientLoadContext,
    value: ReplyValue,
    valueMessage: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
    routingMethod: RoutingMethod,
  ): Promise<InboundResolutionPatch> {
    const evidence = { ...evidenceFor(context, routingMethod), parsedValues: { value } };
    const stage = await this.actions.stageOf(context);
    if (!acceptsValue(stage, value.kind)) {
      const reason = (await this.actions.whyNotAccepted?.(context, value.kind)) ?? null;
      await this.sender.sendInfo(
        senderIdentity,
        reason ?? REPLY_TEXTS.wrongStage(context.loadRef),
        valueMessage.id,
        { context },
      );
      return {
        ...evidence,
        resolution: 'needs_review',
        resolutionNote: `${value.kind} for ${context.loadRef} while it is "${stage}"`,
      };
    }
    if (value.kind === 'dispatch' && !value.dispatch.isComplete) {
      await this.sender.sendInfo(
        senderIdentity,
        REPLY_TEXTS.incompleteDispatch(context.loadRef),
        valueMessage.id,
        { context, asksFor: 'dispatch' },
      );
      return {
        ...evidence,
        resolution: 'validation_failed',
        resolutionNote: 'truck / driver details incomplete — asked again',
      };
    }

    let outcome: ActionOutcome;
    if (value.kind === 'rate')
      outcome = await this.actions.applyRate(
        context,
        value.rate,
        value.truckNumber ?? null,
        valueMessage,
      );
    else if (value.kind === 'truck')
      outcome = await this.actions.applyTruck(context, value.truckNumber, valueMessage);
    else if (value.kind === 'dispatch')
      outcome = await this.actions.applyDispatch(context, value.dispatch, valueMessage);
    else outcome = await this.actions.applySlip(context, value.media, valueMessage);
    return {
      ...(await this.finish(outcome, context, senderIdentity, valueMessage.id, routingMethod)),
      parsedValues: { value },
    };
  }

  private async finish(
    outcome: ActionOutcome,
    context: RecipientLoadContext,
    senderIdentity: SenderIdentity,
    replyToInboundId: string,
    routingMethod: RoutingMethod,
  ): Promise<InboundResolutionPatch> {
    // Logged on the load (with what it asks for next), so a swipe on it routes back here. An
    // outcome with neither a reply nor a next question still gets a closing reply.
    const closingText =
      outcome.confirmationText ??
      (outcome.nextPrompt || outcome.silent
        ? null
        : outcome.resolution === 'needs_review'
          ? REPLY_TEXTS.teamWillCheck(context.loadRef)
          : REPLY_TEXTS.noted(context.loadRef));
    if (closingText)
      await this.sender.sendInfo(senderIdentity, closingText, replyToInboundId, {
        context,
        asksFor: outcome.asksFor ?? null,
      });
    if (outcome.nextPrompt)
      await this.sender.sendPrompt(context, senderIdentity, outcome.nextPrompt, replyToInboundId);
    return {
      ...evidenceFor(context, routingMethod),
      resolution: outcome.resolution,
      resolutionNote: outcome.note ?? null,
    };
  }

  private async waitingLoads(
    senderIdentity: SenderIdentity,
    kind: ReplyValueKind,
  ): Promise<OpenRecipientLoad[]> {
    const openLoads = await this.actions.findOpenLoadsForSender(senderIdentity);
    const accepting = openLoads.filter((load) => acceptsValue(load.stage, kind));
    if (kind !== 'rate') return accepting;
    // A rate goes first to loads that asked for one (Negotiate tapped); only otherwise to fresh offers.
    const askedForRate = accepting.filter((load) => load.stage === 'awaiting_rate');
    return askedForRate.length > 0 ? askedForRate : accepting;
  }

  private async findAnsweredMessage(
    inbound: WhatsappInboundEntity,
  ): Promise<MessageLogEntity | null> {
    return inbound.contextMessageId
      ? this.store.findMessageLogByProviderMessageId(inbound.contextMessageId)
      : null;
  }

  /** The form message named by the `flow_token` we put in its button: our message_log id, which
   *  the form returns in its answer. Null when the token is Meta's default ("unused") or no id. */
  private async findFormMessageByToken(
    inbound: WhatsappInboundEntity,
  ): Promise<MessageLogEntity | null> {
    const token = inbound.flowResponse?.[FLOW_TOKEN_FIELD];
    if (typeof token !== 'string' || !MESSAGE_LOG_ID_PATTERN.test(token)) return null;
    return this.store.findMessageLogById(token);
  }

  /** MSG91 sends no `replyMsgId` on a Flow submission (seen live 4 Dec) and `flow_token` is
   *  "unused", so the form answers the newest form message we sent this sender within
   *  LAST_ASK_WINDOW_MS (C13: otherwise the last load messaged to that number). */
  private async findFormMessageAsked(
    inbound: WhatsappInboundEntity,
    senderIdentity: SenderIdentity,
  ): Promise<MessageLogEntity | null> {
    if (inbound.contextMessageId) return null;
    const since = new Date(this.now().getTime() - LAST_ASK_WINDOW_MS);
    const recent = await this.store.findRecentLoadMessagesTo(senderIdentity.phone, since);
    return (
      recent.find((log) => log.templateKey && FLOW_FORM_TEMPLATE_KEYS.includes(log.templateKey)) ??
      null
    );
  }

  /** Wait again while the tap is younger than TAPPED_MESSAGE_WAIT.windowMs (from when we stored
   *  it, not MSG91's time — MSG91 may hand us the tap late too); null once the wait is over. */
  private waitForTappedMessage(inbound: WhatsappInboundEntity): InboundRetry | null {
    const waitedMs = this.now().getTime() - new Date(inbound.createdAt).getTime();
    if (!(waitedMs < TAPPED_MESSAGE_WAIT.windowMs)) return null;
    return {
      retryAfterMs: TAPPED_MESSAGE_WAIT.retryMs,
      note: `waiting for message ${inbound.contextMessageId} to be known`,
    };
  }

  private isSameSender(messageLog: MessageLogEntity, senderIdentity: SenderIdentity): boolean {
    return toIndianMsisdn(messageLog.address) === toIndianMsisdn(senderIdentity.phone);
  }

  private needsReview(note: string): InboundResolutionPatch {
    return { resolution: 'needs_review', resolutionNote: note, routingMethod: 'none' };
  }
}
