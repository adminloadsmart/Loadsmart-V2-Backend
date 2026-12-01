import { Msg91Client } from '../../../adapters/msg91.client';
import { NotificationEntity } from '../notifications.entity';
import { NotificationChannel } from './notification-channel.interface';
import { TemplatesRepository } from '../templates/templates.repository';
import { getNotificationTemplates, mapTemplateVariables } from '../catalog/notification-catalog';
import { EMAIL_CTA_URL_KEY } from '../notifications.constants';

/**
 * MSG91 Email API — the subject/body live in an MSG91 dashboard template, so only types with a
 * `templates.email` entry in the notification catalog are actually emailed. Any other type keeps
 * channel skips them until they get a template of their own.
 */
export class EmailChannel implements NotificationChannel {
  constructor(
    private readonly msg91Client: Msg91Client,
    private readonly templateIds: TemplatesRepository,
  ) {}

  async send(notification: NotificationEntity, destination: string): Promise<void> {
    const template = getNotificationTemplates(notification.type)?.email;
    if (!template) return;
    const id = await this.templateIds.getTemplateId(template.templateKey);
    if (!id) {
      throw new Error(
        `No email template configured for notification type "${notification.type}" — add ${template.templateKey} (key) to notifications.notification_templates`,
      );
    }
    await this.msg91Client.sendEmail(
      { email: destination },
      {
        ...mapTemplateVariables(template.variables, notification.metadata),
        // Every email gets its button link; '' for a type with no link (see emailCtaPath).
        [EMAIL_CTA_URL_KEY]: String(notification.metadata?.[EMAIL_CTA_URL_KEY] ?? ''),
      },
      id,
    );
  }
}
