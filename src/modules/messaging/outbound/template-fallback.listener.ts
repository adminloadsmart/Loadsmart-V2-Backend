import { MessageLogEntity } from '../entities/message-log.entity';
import { DeliveryStatusListener } from '../inbound/inbound-pipeline.service';
import { MessageLogPatch } from '../repositories/message-log.repository';
import { TEMPLATE_UNAVAILABLE_ERROR_CODES } from '../messaging.constants';
import { OutboundMessageService } from './outbound-message.service';

/**
 * A template MSG91 took but WhatsApp then refused because the template can't be used (not
 * approved yet, paused or disabled — TEMPLATE_UNAVAILABLE_ERROR_CODES): the same message goes out
 * once more on the template's approved fallback, e.g. LS_N_0120 v2 → v1 (spec C21). A template
 * without a fallback is left as failed.
 */
export class TemplateFallbackListener implements DeliveryStatusListener {
  constructor(private readonly outbound: Pick<OutboundMessageService, 'sendFallbackFor'>) {}

  async onStatusApplied(messageLog: MessageLogEntity, patch: MessageLogPatch): Promise<void> {
    if (patch.status !== 'failed' || !messageLog.templateKey) return;
    const code = patch.error?.code;
    if (code === undefined || !TEMPLATE_UNAVAILABLE_ERROR_CODES.includes(String(code))) return;
    await this.outbound.sendFallbackFor(messageLog.id);
  }
}
