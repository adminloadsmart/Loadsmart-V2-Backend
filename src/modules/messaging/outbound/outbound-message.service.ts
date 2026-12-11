import type { TemplateHeaderImage } from '../providers/whatsapp-provider.interface';
import { toIndianMsisdn } from '../../../shared/utils/phone-number';
import { JobQueue } from '../../../jobs/queue-registry';
import { applyChannelPolicy } from '../channel-policy';
import { LoadChannelFacts } from '../load-channel-facts';
import { MessageLogEntity } from '../entities/message-log.entity';
import {
  ASKS_FOR_VARIABLE,
  CUSTOMER_SERVICE_WINDOW_MS,
  MESSAGING_ACTORS,
  OUTBOUND_JOB_NAME,
  OUTBOUND_JOB_RETRY,
  SUPPRESSED_REASONS,
} from '../messaging.constants';
import {
  MessageRecipientKind,
  OutboundMessageKind,
  ReplyValueKind,
  WhatsappProviderName,
} from '../messaging.types';
import { encodeOfferButtonId } from '../parsers/reply-value.parsers';
import {
  ButtonsMessage,
  ListMessage,
  FlowMessage,
  SendResult,
  WhatsappProvider,
} from '../providers/whatsapp-provider.interface';
import { MessageLogPatch } from '../repositories/message-log.repository';
import {
  TemplateKey,
  getTemplateDefinition,
  isTemplateKey,
  offerActionsOf,
  msg91ParameterNamesOf,
  orderTemplateVariables,
  renderTemplateBody,
  urlButtonsOf,
  flowButtonsOf,
} from '../templates/template-registry';

export interface OutboundRecipient {
  kind: MessageRecipientKind;
  /** The row a reply must update (load_recipients.id, partner id…); null for plain contacts. */
  refId: string | null;
  name: string | null;
  phone: string;
}

export interface OutboundLoadRef {
  tenantId: string | null;
  loadId: string | null;
  loadRef: string | null;
}

export type SessionContent =
  | { type: 'text'; text: string }
  | { type: 'buttons'; message: ButtonsMessage }
  | { type: 'list'; message: ListMessage }
  | { type: 'flow'; message: FlowMessage };

export type OutboundContent =
  | SessionContent
  | {
      type: 'template';
      templateName: string;
      languageCode: string;
      bodyVariables: string[];
      /** The approved template's placeholder names, one per body variable. */
      bodyParameterNames?: string[];
      quickReplyPayloads?: string[];
      headerDocument?: { link: string; filename: string };
      headerImage?: TemplateHeaderImage;
      urlButtons?: { position: number; value: string }[];
      /** WhatsApp Flow buttons, by 1-based place in the template; `flowToken` is set at queue
       *  time to the message's own id. */
      flowButtons?: {
        position: number;
        flowToken?: string;
        flowActionData?: Record<string, string>;
      }[];
    };

export interface TemplateSendRequest extends OutboundLoadRef {
  recipient: OutboundRecipient;
  templateKey: TemplateKey;
  variables: Record<string, string>;
  headerDocument?: { link: string; filename: string };
  headerImage?: TemplateHeaderImage;
  /** Values handed to the template's Flow form when it opens (`flow_action_data`), e.g. BID-T5's
   *  `max_allowed` for the reduce form (BID-T6). */
  flowData?: Record<string, string>;
  /** Drivers only: registered on the driver app (the channel rules then keep WhatsApp off). */
  driverHasApp?: boolean;
  replyToInboundId?: string | null;
  actor: string;
}

export interface SessionSendRequest extends OutboundLoadRef {
  recipient: OutboundRecipient;
  kind: OutboundMessageKind;
  content: SessionContent;
  /** Logged as the message's template key, so a form's submit routes by it. */
  formTemplateKey?: TemplateKey;
  /** Sent instead when the 24-h window has closed (finding G1); none = suppressed. */
  fallbackTemplate?: { templateKey: TemplateKey; variables: Record<string, string> };
  replyToInboundId?: string | null;
  actor: string;
  /** An info text that also asks for a value (kept in message_log.variables[ASKS_FOR_VARIABLE]). */
  asksFor?: ReplyValueKind | null;
}

export interface OutboundResult {
  messageLogId: string;
  status: 'queued' | 'suppressed';
  suppressedReason?: string;
}

export interface OutboundJobPayload {
  messageLogId: string;
  content: OutboundContent;
  toPhone: string;
  replyToProviderMessageId: string | null;
}

export interface OutboundMessageStore {
  createMessageLog(row: Partial<MessageLogEntity>): Promise<MessageLogEntity>;
  updateMessageLog(messageLogId: string, patch: MessageLogPatch): Promise<void>;
  latestInboundAt(phone: string): Promise<Date | null>;
  findInboundProviderMessageId(inboundId: string): Promise<string | null>;
  findMessageLog(messageLogId: string): Promise<MessageLogEntity | null>;
}

/** WhatsApp opt-in per contact (Meta requires it). Interim: allow all (contact-consent.ts). */
export interface ContactConsent {
  hasWhatsappOptIn(recipient: OutboundRecipient): Promise<boolean>;
}

export interface OutboundConfig {
  provider: WhatsappProvider | null;
  providerName: WhatsappProviderName;
  /** Approved load-flow template names by registry key (notifications.notification_templates), read per send. */
  templateNames: () => Promise<Record<string, string>>;
  templateLanguage: string;
  /** Load facts for the channel rules (no WhatsApp to a shipper before the load memo). */
  loadFacts?: LoadChannelFacts;
  now?: () => Date;
}

/** Thrown for retryable send failures (network, rate limit) so BullMQ tries again. */
export class RetryableSendError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = 'RetryableSendError';
  }
}

/** Every WhatsApp number in one form, 91XXXXXXXXXX: masters store 10 digits, MSG91 reports and
 *  inbound messages carry the country code. */
const whatsappNumberOf = (value: string): string => toIndianMsisdn(value);

/**
 * Outbound WhatsApp, provider-neutral. Every message is first written to message_log (so its
 * WAMID can route replies and statuses), then queued; the worker sends one recipient per call.
 * Session messages respect the 24-h window: inside → sent; outside → the fallback template, if any.
 */
export class OutboundMessageService {
  private readonly now: () => Date;

  constructor(
    private readonly store: OutboundMessageStore,
    private readonly queue: JobQueue,
    private readonly consent: ContactConsent,
    private readonly config: OutboundConfig,
  ) {
    this.now = config.now ?? (() => new Date());
  }

  async isWindowOpen(phone: string): Promise<boolean> {
    const lastInboundAt = await this.store.latestInboundAt(whatsappNumberOf(phone));
    return (
      lastInboundAt !== null &&
      this.now().getTime() - lastInboundAt.getTime() < CUSTOMER_SERVICE_WINDOW_MS
    );
  }

  /** The template a send goes out as: the asked one when MSG91 has its name, else its approved
   *  fallback when that one is configured (a v2 waiting on approval; spec C21). */
  private resolveTemplateKey(
    templateKey: TemplateKey,
    templateNames: Record<string, string>,
  ): TemplateKey {
    if (templateNames[templateKey]) return templateKey;
    const fallback = getTemplateDefinition(templateKey).fallbackTemplateKey;
    return fallback && isTemplateKey(fallback) && templateNames[fallback] ? fallback : templateKey;
  }

  /** The same message once more on its template's approved fallback, after MSG91 / Meta said the
   *  template isn't available (not approved yet, paused or disabled). Null when it has none. */
  async sendFallbackFor(messageLogId: string): Promise<OutboundResult | null> {
    const failed = await this.store.findMessageLog(messageLogId);
    if (!failed?.templateKey || !isTemplateKey(failed.templateKey)) return null;
    const fallback = getTemplateDefinition(failed.templateKey).fallbackTemplateKey;
    if (!fallback || !isTemplateKey(fallback)) return null;
    if (!(await this.config.templateNames())[fallback]) return null;
    return this.sendTemplate({
      tenantId: failed.tenantId,
      loadId: failed.loadId,
      loadRef: failed.loadRef,
      recipient: {
        kind: failed.recipientKind,
        refId: failed.recipientRefId,
        name: failed.recipientName,
        phone: failed.address,
      },
      templateKey: fallback,
      variables: (failed.variables ?? {}) as Record<string, string>,
      actor: failed.actor ?? MESSAGING_ACTORS.templateFallback,
    });
  }

  async sendTemplate(asked: TemplateSendRequest): Promise<OutboundResult> {
    const templateNames = await this.config.templateNames();
    const request = {
      ...asked,
      templateKey: this.resolveTemplateKey(asked.templateKey, templateNames),
    };
    const definition = getTemplateDefinition(request.templateKey);
    const templateName = templateNames[request.templateKey];
    const bodyVariables = orderTemplateVariables(request.templateKey, request.variables);
    const baseRow = this.baseRow(request, definition.kind, request.recipient, {
      templateKey: request.templateKey,
      variables: request.variables,
      renderedText: renderTemplateBody(request.templateKey, request.variables),
      intent: definition.intent,
    });
    if (!templateName) return this.suppress(baseRow, SUPPRESSED_REASONS.templateNotConfigured);

    const quickReplyPayloads =
      request.recipient.refId && request.loadRef
        ? offerActionsOf(request.templateKey).map((action) =>
            encodeOfferButtonId({
              action,
              loadRef: request.loadRef!,
              recipientRef: request.recipient.refId!,
            }),
          )
        : [];
    const urlButtons = urlButtonsOf(request.templateKey, request.variables);
    const flowButtons = flowButtonsOf(request.templateKey).map((button) => ({
      ...button,
      ...(request.flowData ? { flowActionData: request.flowData } : {}),
    }));
    return this.queueMessage(
      baseRow,
      request,
      {
        type: 'template',
        templateName,
        languageCode: this.config.templateLanguage,
        bodyVariables,
        bodyParameterNames: msg91ParameterNamesOf(request.templateKey),
        ...(quickReplyPayloads.length > 0 ? { quickReplyPayloads } : {}),
        ...(request.headerDocument ? { headerDocument: request.headerDocument } : {}),
        ...(request.headerImage ? { headerImage: request.headerImage } : {}),
        ...(urlButtons.length > 0 ? { urlButtons } : {}),
        ...(flowButtons.length > 0 ? { flowButtons } : {}),
      },
      request.driverHasApp,
    );
  }

  async sendSession(request: SessionSendRequest): Promise<OutboundResult> {
    if (await this.isWindowOpen(request.recipient.phone)) {
      const baseRow = this.baseRow(request, request.kind, request.recipient, {
        renderedText: renderSession(request.content),
        ...(request.formTemplateKey ? { templateKey: request.formTemplateKey } : {}),
        ...(request.asksFor ? { variables: { [ASKS_FOR_VARIABLE]: request.asksFor } } : {}),
      });
      return this.queueMessage(baseRow, request, request.content);
    }
    if (request.fallbackTemplate) {
      return this.sendTemplate({
        ...request,
        templateKey: request.fallbackTemplate.templateKey,
        variables: request.fallbackTemplate.variables,
      });
    }
    const baseRow = this.baseRow(request, request.kind, request.recipient, {
      renderedText: renderSession(request.content),
    });
    return this.suppress(baseRow, SUPPRESSED_REASONS.windowClosedNoTemplate);
  }

  /**
   * A load offer with Accept / Negotiate / Reject (or the template's own actions). Uses the approved
   * template; while it isn't configured yet and the window is open (testing), the same choices go as
   * session reply buttons with the same ids, so replies route identically.
   */
  async sendOffer(
    request: TemplateSendRequest & { sessionBodyText: string },
  ): Promise<OutboundResult> {
    const definition = getTemplateDefinition(request.templateKey);
    const templateNames = await this.config.templateNames();
    if (
      templateNames[this.resolveTemplateKey(request.templateKey, templateNames)] ||
      !request.recipient.refId ||
      !request.loadRef
    ) {
      return this.sendTemplate(request);
    }
    // Quick replies only (a URL button has no session equivalent); our own ids, so a tap routes
    // by its id even without the tapped message.
    const buttons = (definition.buttons ?? []).flatMap((button) =>
      button.action
        ? [
            {
              id: encodeOfferButtonId({
                action: button.action,
                loadRef: request.loadRef!,
                recipientRef: request.recipient.refId!,
              }),
              title: button.title,
            },
          ]
        : [],
    );
    return this.sendSession({
      ...request,
      kind: definition.kind,
      content: {
        type: 'buttons',
        message: { headerText: request.loadRef, bodyText: request.sessionBodyText, buttons },
      },
    });
  }

  /** Worker step: send one queued message and record the provider ids or the failure. */
  async deliver(payload: OutboundJobPayload, isFinalAttempt: boolean): Promise<void> {
    const provider = this.config.provider;
    if (!provider) {
      await this.store.updateMessageLog(payload.messageLogId, {
        status: 'suppressed',
        suppressedReason: SUPPRESSED_REASONS.providerNotConfigured,
      });
      return;
    }
    const result = await sendThroughProvider(provider, payload);
    if (result.ok) {
      await this.store.updateMessageLog(payload.messageLogId, {
        status: 'submitted',
        providerMessageId: result.providerMessageId,
        providerRequestId: result.providerRequestId,
      });
      return;
    }
    if (result.retryable && !isFinalAttempt)
      throw new RetryableSendError(`${result.errorCode}: ${result.detail}`);
    if (result.errorCode === 'token_invalid') {
      console.error(
        '[messaging] WhatsApp provider token is invalid or expired — every send will fail until it is replaced',
      );
    }
    await this.store.updateMessageLog(payload.messageLogId, {
      status: 'failed',
      failedAt: this.now(),
      error: { code: result.errorCode, detail: result.detail },
    });
    // A v2 template MSG91 doesn't have (approved) yet: send it as its approved v1 instead.
    if (result.errorCode === 'template_unavailable')
      await this.sendFallbackFor(payload.messageLogId);
  }

  private baseRow(
    loadRef: OutboundLoadRef & { actor: string; replyToInboundId?: string | null },
    kind: OutboundMessageKind,
    recipient: OutboundRecipient,
    extra: Partial<MessageLogEntity>,
  ): Partial<MessageLogEntity> {
    return {
      tenantId: loadRef.tenantId,
      loadId: loadRef.loadId,
      loadRef: loadRef.loadRef,
      recipientKind: recipient.kind,
      recipientRefId: recipient.refId,
      recipientName: recipient.name,
      address: whatsappNumberOf(recipient.phone),
      channel: 'whatsapp',
      provider: this.config.providerName,
      kind,
      replyToInboundId: loadRef.replyToInboundId ?? null,
      actor: loadRef.actor,
      ...extra,
    };
  }

  /** The channel rules (channel-policy.ts) for this one WhatsApp message: the reason it may not
   *  go, or null. */
  private async channelRuleBlocking(
    row: Partial<MessageLogEntity>,
    driverHasApp?: boolean,
  ): Promise<string | null> {
    // An info text answering the user's own message (the router's confirmations) is not a
    // proactive load message: it now carries the load so a swipe-reply routes, but the channel
    // rules (e.g. no shipper WhatsApp before the memo) never applied to it and still don't.
    if (row.kind === 'info' && row.replyToInboundId) return null;
    const needsLoad = row.recipientKind === 'shipper_user' && row.tenantId && row.loadId;
    const load =
      needsLoad && this.config.loadFacts
        ? await this.config.loadFacts.forLoad(row.tenantId!, row.loadId!)
        : null;
    const { suppressed } = applyChannelPolicy({
      recipientKind: row.recipientKind ?? 'contact',
      intent: row.intent ?? null,
      channels: ['whatsapp'],
      load,
      ...(driverHasApp !== undefined ? { driverHasApp } : {}),
      allowedBeforeMemo:
        isTemplateKey(row.templateKey) &&
        Boolean(getTemplateDefinition(row.templateKey).sendsBeforeMemo),
    });
    return suppressed[0]?.reason ?? null;
  }

  private async suppress(row: Partial<MessageLogEntity>, reason: string): Promise<OutboundResult> {
    const messageLog = await this.store.createMessageLog({
      ...row,
      status: 'suppressed',
      suppressedReason: reason,
    });
    return { messageLogId: messageLog.id, status: 'suppressed', suppressedReason: reason };
  }

  private async queueMessage(
    row: Partial<MessageLogEntity>,
    request: { recipient: OutboundRecipient; replyToInboundId?: string | null },
    content: OutboundContent,
    driverHasApp?: boolean,
  ): Promise<OutboundResult> {
    const blockedBy = await this.channelRuleBlocking(row, driverHasApp);
    if (blockedBy) return this.suppress(row, blockedBy);
    if (!(await this.consent.hasWhatsappOptIn(request.recipient)))
      return this.suppress(row, SUPPRESSED_REASONS.noOptIn);
    const messageLog = await this.store.createMessageLog({ ...row, status: 'queued' });
    const sentContent: OutboundContent =
      content.type === 'template' && content.flowButtons?.length
        ? {
            ...content,
            flowButtons: content.flowButtons.map((button) => ({
              ...button,
              flowToken: messageLog.id,
            })),
          }
        : content.type === 'flow'
          ? { ...content, message: { ...content.message, flowToken: messageLog.id } }
          : content;
    const replyToProviderMessageId = request.replyToInboundId
      ? await this.store.findInboundProviderMessageId(request.replyToInboundId)
      : null;
    const payload: OutboundJobPayload = {
      messageLogId: messageLog.id,
      content: sentContent,
      toPhone: whatsappNumberOf(request.recipient.phone),
      replyToProviderMessageId,
    };
    await this.queue.enqueue(OUTBOUND_JOB_NAME, payload, {
      jobId: messageLog.id,
      attempts: OUTBOUND_JOB_RETRY.attempts,
      backoff: { type: 'exponential', delay: OUTBOUND_JOB_RETRY.backoffMs },
    });
    return { messageLogId: messageLog.id, status: 'queued' };
  }
}

function renderSession(content: SessionContent): string {
  if (content.type === 'text') return content.text;
  if (content.type === 'buttons')
    return `${content.message.bodyText} [${content.message.buttons.map((button) => button.title).join(' | ')}]`;
  if (content.type === 'flow') return `${content.message.bodyText} [${content.message.buttonText}]`;
  return `${content.message.bodyText} [${content.message.rows.map((row) => row.title).join(' | ')}]`;
}

function sendThroughProvider(
  provider: WhatsappProvider,
  payload: OutboundJobPayload,
): Promise<SendResult> {
  const options = payload.replyToProviderMessageId
    ? { replyToProviderMessageId: payload.replyToProviderMessageId }
    : undefined;
  const { content, toPhone } = payload;
  switch (content.type) {
    case 'template':
      return provider.sendTemplate(toPhone, content, options);
    case 'text':
      return provider.sendText(toPhone, content.text, options);
    case 'buttons':
      return provider.sendButtons(toPhone, content.message, options);
    case 'list':
      return provider.sendList(toPhone, content.message, options);
    case 'flow':
      return provider
        .sendFlow(toPhone, content.message, options)
        .then((result) =>
          result.ok || result.retryable
            ? result
            : provider.sendText(toPhone, content.message.fallbackText, options),
        );
  }
}
