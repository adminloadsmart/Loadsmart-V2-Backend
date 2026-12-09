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
/** Turns a stored file's key into a link MSG91 can fetch it from. Set by composition-root, which
 *  owns storage (this module is built before it). */
export interface EmailAttachmentLinks {
  link?: (fileKey: string) => Promise<string>;
}

/** A file attached to a notification's email, kept in the notification's `email_attachments`
 *  metadata. */
interface EmailAttachment {
  key: string;
  name: string;
}

export class EmailChannel implements NotificationChannel {
  constructor(
    private readonly msg91Client: Msg91Client,
    private readonly templateIds: TemplatesRepository,
    private readonly attachmentLinks: EmailAttachmentLinks = {},
  ) {}

  /** Fresh signed links for the files the notification carries; none when no linker is set. */
  private async attachmentsOf(
    notification: NotificationEntity,
  ): Promise<{ filePath: string; fileName: string }[]> {
    const link = this.attachmentLinks.link;
    const raw = notification.metadata?.email_attachments;
    if (!link || typeof raw !== 'string') return [];
    let files: unknown;
    try {
      files = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(files)) return [];
    const attachments: { filePath: string; fileName: string }[] = [];
    for (const file of files as EmailAttachment[]) {
      if (file?.key && file?.name) {
        attachments.push({ filePath: await link(file.key), fileName: file.name });
      }
    }
    return attachments;
  }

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
      await this.attachmentsOf(notification),
    );
  }
}
