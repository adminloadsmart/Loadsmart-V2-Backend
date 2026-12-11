import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import { MessageLogEntity } from '../entities/message-log.entity';
import {
  InboundResolution,
  MessageRecipientKind,
  OfferAction,
  RateFormReply,
  LoadingPapersFormReply,
  PaymentFormReply,
  ReceiverFormReply,
  RecipientLoadStage,
  ReplyPrompt,
  ReplyValueKind,
} from '../messaging.types';
import { NormalizedMedia } from '../providers/whatsapp-provider.interface';
import { DispatchDetails } from '../parsers/reply-value.parsers';
import { InboundResolutionPatch } from '../repositories/whatsapp-inbound.repository';

/** One recipient on one load — what every routed reply resolves to. */
export interface RecipientLoadContext {
  tenantId: string | null;
  loadId: string | null;
  loadRef: string;
  recipientKind: MessageRecipientKind;
  recipientRefId: string;
  /** The message_log row the reply answered, when it came through context.id. */
  messageLogId: string | null;
}

export interface OpenRecipientLoad extends RecipientLoadContext {
  stage: RecipientLoadStage;
  /** Short lane text for the "Load chunein" list row (≤ 72 chars), never the shipper's name. */
  laneLabel: string;
}

export interface SenderIdentity {
  phone: string;
  userId: string | null;
}

/** One live bid of the load, as a row of the Compare bids list. */
export interface ComparableBid {
  id: string;
  /** "₹42,000" */
  title: string;
  /** "Truck MH12AB1234 · Loadsmart" (never the partner behind Loadsmart's bid). */
  description: string;
}

export interface ActionOutcome {
  resolution: InboundResolution;
  note?: string;
  /** Question to ask next (rate / truck+driver / loading slip). */
  nextPrompt?: ReplyPrompt;
  /** Short confirmation for the user, e.g. "₹45,000 LS-2004 ke liye record hua". */
  confirmationText?: string;
  /** Send no closing reply at all (not even the generic "Noted."). */
  silent?: boolean;
  /** The value the confirmation asks for next ("Done. Send the truck number" → truck), so a
   *  reply without a swipe can still find this load (LAST_ASK_WINDOW_MS). */
  asksFor?: ReplyValueKind;
}

/** The load an info text is about: logged on it so a swipe-reply to it routes to this load. */
export interface InfoAbout {
  context: RecipientLoadContext;
  asksFor?: ReplyValueKind | null;
}

/**
 * Business side (Part 5): reads stages and writes bids / acceptances / truck+driver / slips
 * through the existing load services. The router never touches load tables itself.
 */
export interface ReplyActions {
  /** Loads this sender (all of their partner / transporter records) can still answer. */
  findOpenLoadsForSender(sender: SenderIdentity): Promise<OpenRecipientLoad[]>;
  stageOf(context: RecipientLoadContext): Promise<RecipientLoadStage>;
  /** Why this load can't take a `kind` value from this recipient now, as the reply to send —
   *  e.g. "the truck and driver are already confirmed". null → the general wrongStage text. */
  whyNotAccepted?(context: RecipientLoadContext, kind: ReplyValueKind): Promise<string | null>;
  applyOfferAction(
    context: RecipientLoadContext,
    action: OfferAction,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome>;
  /** A rate, with the truck number when it came in the same message. */
  applyRate(
    context: RecipientLoadContext,
    rate: number,
    truckNumber: string | null,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome>;
  /** A submitted Give rate form on the LS_N_0105 rate request (WhatsApp Flow ls_rate_form).
   *  Only recipients that take a rate request implement it. */
  applyRateForm?(
    context: RecipientLoadContext,
    form: RateFormReply,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome>;
  /** BID-T6 Send new bid: the submitted rate reduces his own bid (BID-T5's Reduce bid form,
   *  WhatsApp Flow ls_price_form). Only transporters implement it. */
  applyReduceBidForm?(
    context: RecipientLoadContext,
    newRate: number | null,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome>;
  /** LS_N_0103 Compare bids: the load's live bids, lowest first (up to the list's row limit). */
  listBidsToCompare?(context: RecipientLoadContext): Promise<ComparableBid[]>;
  /** LS_N_0081 Add contact: the submitted receiver is saved on the load by the shipper user. */
  applyReceiverForm?(
    context: RecipientLoadContext,
    receiver: ReceiverFormReply,
  ): Promise<ActionOutcome>;
  /** LS_N_0091 Record payment: the submitted payment is recorded against Loadsmart's invoice. */
  applyPaymentForm?(
    context: RecipientLoadContext,
    form: PaymentFormReply,
    inbound: WhatsappInboundEntity,
    /** The template whose button opened the form: LS_N_0079 is an advance, else the invoice. */
    templateKey: string | null,
  ): Promise<ActionOutcome>;
  /** LS_N_0074 Upload papers: the submitted papers land on the load, pending Tracking's review. */
  applyPapersForm?(
    context: RecipientLoadContext,
    form: LoadingPapersFormReply,
    inbound: WhatsappInboundEntity,
    templateKey: string | null,
  ): Promise<ActionOutcome>;
  /** Accept on a set-price load request: the truck number is the bid at that price. */
  applySetPriceAccept?(
    context: RecipientLoadContext,
    truckNumber: string,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome>;
  /** LS_N_0108 Send new truck: the submitted truck number replaces the failed truck. */
  applyTruckReplacement?(
    context: RecipientLoadContext,
    truckNumber: string,
  ): Promise<ActionOutcome>;
  /** LS_N_0138 Still need it: the new reporting time from the form (shipper users only). */
  applyStillNeedIt?(
    context: RecipientLoadContext,
    reportingAt: Date | null,
  ): Promise<ActionOutcome>;
  /** MEMO-01 Yes, truck available / Not available, for the memo the message was sent for. */
  applyTruckAvailability?(
    context: RecipientLoadContext,
    available: boolean,
    memoId: string,
  ): Promise<ActionOutcome>;
  /** LS_N_0078 Raise query: the text typed after "Type your question" is put to the charge. */
  applyQuestion?(
    context: RecipientLoadContext,
    text: string,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome>;
  /** The truck number on its own, after Accept or a rate ("Send the truck number if you have it"). */
  applyTruck(
    context: RecipientLoadContext,
    truckNumber: string,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome>;
  applyDispatch(
    context: RecipientLoadContext,
    details: DispatchDetails,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome>;
  applySlip(
    context: RecipientLoadContext,
    media: NormalizedMedia,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome>;
}

/** Outbound side (Part 4): every send is logged in message_log so its replies route back. */
export interface ReplySender {
  /** A plain text; with `about`, logged on that load and recipient (see InfoAbout). */
  sendInfo(
    sender: SenderIdentity,
    text: string,
    replyToInboundId: string,
    about?: InfoAbout,
  ): Promise<void>;
  sendPrompt(
    context: RecipientLoadContext,
    sender: SenderIdentity,
    prompt: ReplyPrompt,
    replyToInboundId: string,
  ): Promise<void>;
  /** LS_N_0103 Compare bids: the list of bids, and the one picked with Accept / Reject. */
  sendBidList?(
    context: RecipientLoadContext,
    sender: SenderIdentity,
    bids: ComparableBid[],
    replyToInboundId: string,
  ): Promise<void>;
  sendBidDetail?(
    context: RecipientLoadContext,
    sender: SenderIdentity,
    bid: ComparableBid,
    replyToInboundId: string,
  ): Promise<void>;
  /** Sends a "Load chunein" list; returns the picker's message_log id (null if it could not be sent). */
  sendLoadPicker(
    sender: SenderIdentity,
    candidates: OpenRecipientLoad[],
    promptText: string,
    replyToInboundId: string,
  ): Promise<string | null>;
}

/** The router's reads/writes on the messaging tables. */
export interface RouterMessageStore {
  findMessageLogByProviderMessageId(providerMessageId: string): Promise<MessageLogEntity | null>;
  findMessageLogById(messageLogId: string): Promise<MessageLogEntity | null>;
  /** The inbound row waiting on this picker (resolution awaiting_load_pick). */
  findAwaitingPick(pickerMessageLogId: string): Promise<WhatsappInboundEntity | null>;
  /** This phone's newest value still waiting on a "Choose load" list, received since `since`. */
  findLatestAwaitingPickFrom(phone: string, since: Date): Promise<WhatsappInboundEntity | null>;
  /** Our load messages to this phone since `since` that reached it (not failed / suppressed),
   *  newest first — to find the load we last asked for a value. */
  findRecentLoadMessagesTo(phone: string, since: Date): Promise<MessageLogEntity[]>;
  /** The first decisive tap already recorded on this message (for changed-answer / repeat). */
  findFirstDecision(
    messageLogId: string,
    excludeInboundId: string,
  ): Promise<WhatsappInboundEntity | null>;
  recordResolution(inboundId: string, patch: InboundResolutionPatch): Promise<void>;
}
