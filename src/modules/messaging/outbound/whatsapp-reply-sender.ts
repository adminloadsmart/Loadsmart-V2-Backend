import {
  BUTTON_ID_SEPARATOR,
  LOAD_PICKER_LABELS,
  PROMPT_FALLBACK_TEMPLATES,
  WHATSAPP_INTERACTIVE_LIMITS,
  MESSAGING_ACTORS,
  PRICE_FORM_FLOW,
} from '../messaging.constants';
import { ReplyPrompt } from '../messaging.types';
import {
  encodeBidRowId,
  encodeLoadRowId,
  encodeOfferButtonId,
} from '../parsers/reply-value.parsers';
import { REPLY_TEXTS } from '../router/reply-texts';
import {
  ComparableBid,
  InfoAbout,
  OpenRecipientLoad,
  RecipientLoadContext,
  ReplySender,
  SenderIdentity,
} from '../router/reply-router.ports';
import { TemplateKey } from '../templates/template-registry';
import { OutboundMessageService, SessionContent } from './outbound-message.service';

const truncate = (text: string, maxChars: number): string =>
  text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;

/** The router's ReplySender: every reply quotes the message it answers and is logged in message_log. */
export class WhatsappReplySender implements ReplySender {
  constructor(private readonly outbound: OutboundMessageService) {}

  /** With `about`, the text is logged on that load and recipient, so a swipe-reply to it
   *  ("LOAD-1008: Done. Send the truck number…") routes straight to the load. */
  async sendInfo(
    sender: SenderIdentity,
    text: string,
    replyToInboundId: string,
    about?: InfoAbout,
  ): Promise<void> {
    const context = about?.context;
    await this.outbound.sendSession({
      recipient: context
        ? {
            kind: context.recipientKind,
            refId: context.recipientRefId,
            name: null,
            phone: sender.phone,
          }
        : { kind: 'contact', refId: null, name: null, phone: sender.phone },
      tenantId: context?.tenantId ?? null,
      loadId: context?.loadId ?? null,
      loadRef: context?.loadRef ?? null,
      kind: 'info',
      content: { type: 'text', text },
      replyToInboundId,
      actor: MESSAGING_ACTORS.replyRouter,
      asksFor: about?.asksFor ?? null,
    });
  }

  async sendPrompt(
    context: RecipientLoadContext,
    sender: SenderIdentity,
    prompt: ReplyPrompt,
    replyToInboundId: string,
  ): Promise<void> {
    const fallbackTemplateKey = PROMPT_FALLBACK_TEMPLATES[prompt] as TemplateKey | null;
    const isPriceForm = prompt === 'price_form';
    await this.outbound.sendSession({
      ...(isPriceForm ? { formTemplateKey: 'TRANSPORTER_PRICE_FORM' as const } : {}),
      recipient: {
        kind: context.recipientKind,
        refId: context.recipientRefId,
        name: null,
        phone: sender.phone,
      },
      tenantId: context.tenantId,
      loadId: context.loadId,
      loadRef: context.loadRef,
      kind: isPriceForm ? 'rate_request' : prompt,
      content: this.promptContent(context, prompt),
      ...(fallbackTemplateKey
        ? {
            fallbackTemplate: {
              templateKey: fallbackTemplateKey,
              variables: { loadRef: context.loadRef },
            },
          }
        : {}),
      replyToInboundId,
      actor: MESSAGING_ACTORS.replyRouter,
    });
  }

  async sendLoadPicker(
    sender: SenderIdentity,
    candidates: OpenRecipientLoad[],
    promptText: string,
    replyToInboundId: string,
  ): Promise<string | null> {
    const rows = candidates.slice(0, WHATSAPP_INTERACTIVE_LIMITS.listRowsMax).map((load) => ({
      id: encodeLoadRowId(load.loadRef),
      title: truncate(load.loadRef, WHATSAPP_INTERACTIVE_LIMITS.listRowTitleMaxChars),
      description: truncate(load.laneLabel, WHATSAPP_INTERACTIVE_LIMITS.listRowDescriptionMaxChars),
    }));
    const result = await this.outbound.sendSession({
      recipient: { kind: 'contact', refId: null, name: null, phone: sender.phone },
      tenantId: null,
      loadId: null,
      loadRef: null,
      kind: 'picker',
      content: {
        type: 'list',
        message: {
          bodyText: truncate(promptText, WHATSAPP_INTERACTIVE_LIMITS.bodyMaxChars),
          buttonText: LOAD_PICKER_LABELS.buttonText,
          sectionTitle: LOAD_PICKER_LABELS.sectionTitle,
          rows,
        },
      },
      replyToInboundId,
      actor: MESSAGING_ACTORS.replyRouter,
    });
    return result.status === 'queued' ? result.messageLogId : null;
  }

  async sendBidList(
    context: RecipientLoadContext,
    sender: SenderIdentity,
    bids: ComparableBid[],
    replyToInboundId: string,
  ): Promise<void> {
    const rows = bids.slice(0, WHATSAPP_INTERACTIVE_LIMITS.listRowsMax).map((bid) => ({
      id: encodeBidRowId(bid.id),
      title: truncate(bid.title, WHATSAPP_INTERACTIVE_LIMITS.listRowTitleMaxChars),
      description: truncate(
        bid.description,
        WHATSAPP_INTERACTIVE_LIMITS.listRowDescriptionMaxChars,
      ),
    }));
    await this.outbound.sendSession({
      recipient: {
        kind: context.recipientKind,
        refId: context.recipientRefId,
        name: null,
        phone: sender.phone,
      },
      tenantId: context.tenantId,
      loadId: context.loadId,
      loadRef: context.loadRef,
      kind: 'picker',
      content: {
        type: 'list',
        message: {
          bodyText: truncate(
            REPLY_TEXTS.bidListPrompt(context.loadRef),
            WHATSAPP_INTERACTIVE_LIMITS.bodyMaxChars,
          ),
          buttonText: 'Bids',
          sectionTitle: 'Open bids',
          rows,
        },
      },
      replyToInboundId,
      actor: MESSAGING_ACTORS.replyRouter,
    });
  }

  async sendBidDetail(
    context: RecipientLoadContext,
    sender: SenderIdentity,
    bid: ComparableBid,
    replyToInboundId: string,
  ): Promise<void> {
    const button = (action: 'accept' | 'reject', title: string) => ({
      id: `${encodeOfferButtonId({ action, loadRef: context.loadRef, recipientRef: context.recipientRefId })}${BUTTON_ID_SEPARATOR}${bid.id}`,
      title,
    });
    await this.outbound.sendSession({
      recipient: {
        kind: context.recipientKind,
        refId: context.recipientRefId,
        name: null,
        phone: sender.phone,
      },
      tenantId: context.tenantId,
      loadId: context.loadId,
      loadRef: context.loadRef,
      kind: 'offer',
      content: {
        type: 'buttons',
        message: {
          headerText: context.loadRef,
          bodyText: `${bid.title}\n${bid.description}`,
          buttons: [button('accept', 'Accept'), button('reject', 'Reject')],
        },
      },
      replyToInboundId,
      actor: MESSAGING_ACTORS.replyRouter,
    });
  }

  /** The question as a text the user answers by swiping (quoting) it. */
  private promptContent(context: RecipientLoadContext, prompt: ReplyPrompt): SessionContent {
    if (prompt === 'price_form') {
      return {
        type: 'flow',
        message: {
          ...PRICE_FORM_FLOW,
          bodyText: REPLY_TEXTS.priceFormPrompt(context.loadRef),
          fallbackText: REPLY_TEXTS.rateRequest(context.loadRef),
        },
      };
    }
    const text =
      prompt === 'rate_request'
        ? REPLY_TEXTS.rateRequest(context.loadRef)
        : prompt === 'price_request'
          ? REPLY_TEXTS.priceRequest(context.loadRef)
          : prompt === 'dispatch_request'
            ? REPLY_TEXTS.dispatchRequest(context.loadRef)
            : REPLY_TEXTS.slipRequest(context.loadRef);
    return { type: 'text', text };
  }
}
