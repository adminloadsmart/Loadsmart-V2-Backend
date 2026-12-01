import { Msg91Client } from '../../../adapters/msg91.client';
import { NotificationEntity } from '../notifications.entity';
import { NotificationChannel } from './notification-channel.interface';
import { TemplateIdsRepository } from '../templates/template-ids.repository';
import { getNotificationTemplates, mapTemplateVariables } from '../catalog/notification-catalog';

/** A type with its own `templates.sms` (see the notification catalog) sends through that DLT
 *  Flow template with variables mapped from metadata; any other type keeps the generic
 *  title/body template (MSG91_NOTIFICATION_TEMPLATE_ID). */
export class SmsChannel implements NotificationChannel {
  constructor(
    private readonly msg91Client: Msg91Client,
    private readonly templateIds: TemplateIdsRepository,
  ) {}

  async send(notification: NotificationEntity, destination: string): Promise<void> {
    const template = getNotificationTemplates(notification.type)?.sms;
    if (template) {
      const id = await this.templateIds.get(template.templateKey);
      if (!id) {
        throw new Error(
          `No SMS template configured for notification type "${notification.type}" — add ${template.templateKey} to notifications.template_ids`,
        );
      }
      await this.msg91Client.sendTransactional(
        destination,
        mapTemplateVariables(template.variables, notification.metadata),
        id,
      );
      return;
    }
    await this.msg91Client.sendTransactional(
      destination,
      { title: notification.title, body: notification.body },
      await this.templateIds.get('MSG91_NOTIFICATION_TEMPLATE_ID'),
    );
  }
}
