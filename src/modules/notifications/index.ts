import { DataSource } from 'typeorm';
import { TemplatesRepository } from './templates/templates.repository';
import { Router } from 'express';
import { Worker } from 'bullmq';
import { createJobQueue, JobQueue } from '../../jobs/queue-registry';
import { Msg91Client } from '../../adapters/msg91.client';
import { NotificationRepository } from './notification.repository';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { createNotificationsRoutes } from './notifications.routes';
import { NotificationPreferencesRepository } from './notification-preferences.repository';
import { LoadAlertRepository } from './load-alert.repository';
import { ScheduledAlertRepository } from './scheduled-alert.repository';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationPreferencesController } from './notification-preferences.controller';
import { createNotificationPreferencesRoutes } from './notification-preferences.routes';
import { createNotificationDispatchWorker } from './workers/notification-dispatch.worker';
import { NotificationChannel } from './channels/notification-channel.interface';
import { EmailChannel, EmailAttachmentLinks } from './channels/email.channel';
import { SmsChannel } from './channels/sms.channel';
import { PushChannel } from './channels/push.channel';
import { WhatsappChannel } from './channels/whatsapp.channel';
import { NotificationChannelName } from './notifications.types';
import { createNotificationTriggers, NOTIFICATION_TRIGGERS_QUEUE } from './notification-triggers';
import { NotificationTriggers } from './notifications.interface';

export interface NotificationsModule {
  service: NotificationsService;
  router: Router;
  worker: Worker;
  // Exposed so composition-root can wire it into notify-by-type.ts's preferences gating —
  // notify-by-type.ts lives here too, but it's built in composition-root.ts alongside auth's
  // services, so this repository crosses the same boundary.
  notificationPreferencesRepository: NotificationPreferencesRepository;
  // Loads read side for the load-event notifications and the "cannot be dispatched" card —
  // handed to their resolvers/checks, which composition-root.ts wires up.
  loadAlertRepository: LoadAlertRepository;
  scheduledAlertRepository: ScheduledAlertRepository;
  // Queue-backed trigger entry point (see notification-triggers.ts) — only needs this module's
  // own queue, so trigger sites can take it without depending on notifyByType's build order.
  // Its worker is built in composition-root.ts (it runs notifyByType).
  triggers: NotificationTriggers;
  // The same queue `triggers` writes to — handed to the trigger worker (built in
  // composition-root.ts) so it can schedule reminders.
  triggersQueue: JobQueue;
  // Set `link` to let emails carry files (LS_N_0090): storage is built after this module.
  emailAttachmentLinks: EmailAttachmentLinks;
}

/** No cross-module deps — a "producer" module, same build-order bucket as tracking/payments in
 *  composition-root.ts. Starts its BullMQ Worker in-process here; server.ts closes it (via
 *  Container.backgroundWorkers) on graceful shutdown. */
export function createNotificationsModule(dataSource: DataSource): NotificationsModule {
  const repository = new NotificationRepository(dataSource);
  const jobQueue = createJobQueue('notifications');
  const service = new NotificationsService(repository, jobQueue);
  const controller = new NotificationsController(service);
  const notificationsRouter = createNotificationsRoutes(controller);

  const notificationPreferencesRepository = new NotificationPreferencesRepository(dataSource);
  const notificationPreferencesService = new NotificationPreferencesService(
    notificationPreferencesRepository,
  );
  const notificationPreferencesController = new NotificationPreferencesController(
    notificationPreferencesService,
  );
  const preferencesRouter = createNotificationPreferencesRoutes(notificationPreferencesController);

  // /preferences MUST be mounted before notificationsRouter: notificationsRouter's own
  // GET/:notificationId is a single-segment wildcard that would otherwise swallow a request to
  // /notifications/preferences (matching "preferences" as if it were a notificationId) before it
  // ever reached preferencesRouter — Express tries routes in registration order.
  const router = Router();
  router.use('/preferences', preferencesRouter);
  router.use(notificationsRouter);

  const templateIds = new TemplatesRepository(dataSource);
  const emailAttachmentLinks: EmailAttachmentLinks = {};
  const msg91Client = new Msg91Client(); // per-module adapter instance, same pattern
  // masters/index.ts uses for SarathiClient.
  const channels: Record<NotificationChannelName, NotificationChannel> = {
    email: new EmailChannel(msg91Client, templateIds, emailAttachmentLinks),
    sms: new SmsChannel(msg91Client, templateIds),
    push: new PushChannel(),
    whatsapp: new WhatsappChannel(msg91Client, templateIds),
  };
  const worker = createNotificationDispatchWorker(service, channels);

  const triggersQueue = createJobQueue(NOTIFICATION_TRIGGERS_QUEUE);
  const triggers = createNotificationTriggers(triggersQueue);

  const loadAlertRepository = new LoadAlertRepository(dataSource);
  const scheduledAlertRepository = new ScheduledAlertRepository(dataSource);

  return {
    service,
    router,
    worker,
    notificationPreferencesRepository,
    loadAlertRepository,
    scheduledAlertRepository,
    triggers,
    triggersQueue,
    emailAttachmentLinks,
  };
}
