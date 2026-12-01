import { Msg91Client } from '../../../adapters/msg91.client';
import { NotificationEntity } from '../notifications.entity';
import { NotificationChannel } from './notification-channel.interface';
import { TemplatesRepository } from '../templates/templates.repository';
import { getNotificationTemplates } from '../catalog/notification-catalog';

/**
 * Forwards structured variables straight through to an MSG91/WhatsApp-Business-approved template
 * — unlike EmailChannel/SmsChannel, it never composes the message text itself (WhatsApp Business
 * requires every template pre-approved by Meta, so the copy lives on the MSG91 dashboard, not
 * here). Producers put the template's variables on `notification.metadata` (see the notification
 * catalog's `buildContent`), in the exact order the approved template's {{1}}, {{2}}, {{3}}...
 * placeholders expect — WhatsApp templates are positional, not named, so whoever creates the
 * template in the MSG91 dashboard must match this producer's metadata key order.
 */
export class WhatsappChannel implements NotificationChannel {
  constructor(
    private readonly msg91Client: Msg91Client,
    private readonly templateIds: TemplatesRepository,
  ) {}

  async send(notification: NotificationEntity, destination: string): Promise<void> {
    const metadata = (notification.metadata ?? {}) as Record<string, string>;
    // A type with its own `templates.whatsapp` names its template and picks exactly which
    // metadata keys fill {{1}}, {{2}}... — so metadata can carry extra keys (e.g. a CTA) too.
    const template = getNotificationTemplates(notification.type)?.whatsapp;
    if (template) {
      const name = await this.templateIds.getTemplateId(template.templateKey);
      if (!name) {
        throw new Error(
          `No WhatsApp template configured for notification type "${notification.type}" — add ${template.templateKey} (key) to notifications.notification_templates`,
        );
      }
      await this.msg91Client.sendWhatsapp(
        destination,
        template.variables.map((key) => String(metadata[key] ?? '')),
        name,
      );
      return;
    }
    await this.msg91Client.sendWhatsapp(
      destination,
      Object.values(metadata),
      await this.templateIds.getTemplateId('MSG91_WHATSAPP_TEMPLATE_NAME'),
    );
  }
}
