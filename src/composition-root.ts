import { ORG_ADMIN_ROLE } from './shared/constants/roles';
import { trackingTokenOf } from './modules/messaging/integration/offer-formatting';
import { istDateOf } from './modules/loads/verification/verification-rules';
import {
  EMAIL_ATTACHMENT_LINK_EXPIRY_SECONDS,
  WHATSAPP_DOCUMENT_LINK_EXPIRY_SECONDS,
} from './modules/storage/storage.constants';
import { TemplatesRepository } from './modules/notifications/templates/templates.repository';
import { Router, RequestHandler } from 'express';
import { DataSource } from 'typeorm';
import { TenancyGateway } from './shared/tenancy/tenancy.gateway';
import { createAuth } from './shared/middleware/auth.middleware';
import { createAudit } from './shared/middleware/audit.middleware';
import { Msg91Client } from './adapters/msg91.client';
import { OtpService } from './shared/services/otp.service';

import { createAuthModule } from './modules/auth';
import { StaffInviteSender } from './modules/auth/staff-invite.sender';
import { AuthRepository } from './modules/auth/auth.repository';
import {
  createOrganizationModule,
  createOrganizationOnboardingRoutes,
} from './modules/organization';
import { createRolesModule } from './modules/roles';
import {
  createDriverModule,
  createDriverAuthModule,
  createDriverIdentityModule,
  createDriverPortalModule,
} from './modules/driver';
import {
  DRIVER_AVAILABILITY_RETURN_CRON,
  DRIVER_AVAILABILITY_RETURN_JOB,
  DRIVER_AVAILABILITY_RETURN_TIME_ZONE,
} from './modules/driver/driver.constants';
import { createMastersModule } from './modules/masters';
import { createTrackingModule } from './modules/tracking';
import { createGeofencesModule } from './modules/geofences';
import { GeofenceRepository } from './modules/geofences/geofence.repository';
import { createHaltGeofences } from './modules/notifications/halt-exclusions';
import { createLocationDescriber } from './modules/notifications/utils/location';
import { redisManager } from './db/redis';
import { createMessagingModule } from './modules/messaging';
import type { CallReminderContext } from './modules/notifications/catalog/notification-catalog';
import { TypeormLoadChannelFacts } from './modules/messaging/load-channel-facts';
import { createNotificationsModule } from './modules/notifications';
import { createNotificationsTestRoutes } from './modules/notifications/test-trigger';
import { env } from './config/env';
import { createNotifyByType } from './modules/notifications/notify-by-type';
import { createNotificationTriggerWorker } from './modules/notifications/workers/notification-trigger.worker';
import {
  createAccessChangeRecorder,
  createAccessChangeResolver,
} from './modules/notifications/access-change';
import {
  createNotificationScheduleWorker,
  createVehicleDocumentAlerts,
  NOTIFICATION_SCHEDULES_QUEUE,
  scheduleVehicleDocumentChecks,
} from './modules/notifications/vehicle-document-alerts';
import { EWAY_BILL_ALERT_STEPS } from './modules/notifications/notifications.constants';
import {
  createBreakdownResolver,
  createDriverProblemResolver,
  createIssueReportedNotifier,
} from './modules/notifications/breakdown-alerts';
import { createBackInServiceResolver } from './modules/notifications/back-in-service';
import {
  createLoadAlertResolvers,
  createLoadEventNotifier,
} from './modules/notifications/load-alerts';
import { createServiceAlerts } from './modules/notifications/service-alerts';
import { createTyreAlerts } from './modules/notifications/tyre-alerts';
import { createDigests, digestJobs, scheduleDigests } from './modules/notifications/digests';
import { createJobQueue } from './jobs/queue-registry';
import { createGstVerificationWorker } from './modules/masters/gst/workers/gst-verification.worker';
import { createVehicleVahanVerificationWorker } from './modules/masters/vehicle/workers/vehicle-vahan-verification.worker';
import {
  SARATHI_SLOT_KEY_PREFIX,
  VahanIpRateGate,
} from './modules/masters/vehicle/vahan-ip-rate-gate';
import { createDriverSarathiVerificationWorker } from './modules/driver/workers/driver-sarathi-verification.worker';
import {
  GstBackgroundVerification,
  GstTargetRecord,
} from './modules/masters/gst/gst-background-verification';
import {
  createMasterApprovalNotifier,
  createMasterApprovalResolvers,
  createVahanStillUnverifiedCheck,
} from './modules/notifications/master-approvals';
import { organizationDisplayName } from './modules/organization/organization.constants';
import { createPaymentsModule } from './modules/payments';
import { createMaintenanceModule } from './modules/maintenance';
import { createAuditModule } from './modules/audit';
import { createAdminModule } from './modules/admin';
import { createDashboardsModule } from './modules/dashboards';
import { createCustomersModule } from './modules/customers';
import { createStorageModule } from './modules/storage';
import { createPlacesModule } from './modules/places';
import { createDemoRequestsModule } from './modules/demo-requests';
import { createLoadsModule } from './modules/loads';
import { AssignmentComplianceService } from './modules/loads/compliance/assignment-compliance.service';
import { HttpTrackingClient } from './adapters/tracking.client';
import {
  createTrackingEventHandlers,
  startTrackingEventsConsumer,
} from './modules/notifications/tracking-events.consumer';
import {
  createTripTimingChecks,
  scheduleTripTimingChecks,
  TRIP_TIMING_JOB,
} from './modules/notifications/trip-timing';
import {
  BIDDING_CHECK_JOB,
  createBiddingChecks,
  scheduleBiddingChecks,
} from './modules/notifications/bidding/bidding-checks';
import {
  createLateDeliveryCheck,
  LATE_DELIVERY_JOB,
  scheduleLateDeliveryChecks,
} from './modules/notifications/late-delivery/late-delivery-check';
import { createLoadsmartOpsModule } from './modules/loadsmart-ops';
import { createLaneMatchingModule } from './modules/lane-matching';
import { createSettingsModule } from './modules/settings';
import { UlipClient } from './adapters/ulip.client';
import { createAnalyticsModule } from './modules/analytics';
import { createFleetAnalyticsModule } from './modules/analytics/fleet-analytics';
import { createDriverAnalyticsModule } from './modules/analytics/driver-analytics';

import { NotificationsGatewayLocal as MaintenanceNotificationsGatewayLocal } from './modules/maintenance/gateways/notifications.gateway.local';
import { FleetGatewayLocal as MaintenanceFleetGatewayLocal } from './modules/maintenance/gateways/fleet.gateway.local';
import { TyreSetupGatewayLocal } from './modules/maintenance/gateways/tyre-setup.gateway.local';
import { StorageGatewayLocal as MaintenanceStorageGatewayLocal } from './modules/maintenance/gateways/storage.gateway.local';
import { createBlacklistModule } from './modules/blacklist';

export type MountedRouter =
  | { path: string; router: Router; scope: 'tenant' }
  | { path: string; router: Router; scope: 'crossTenant'; reason: string };

export interface Container {
  tenancyGateway: TenancyGateway;
  authMiddleware: RequestHandler;
  auditMiddleware: RequestHandler;
  publicRouters: { path: string; router: Router }[];
  // Authenticated but not yet tenant-scoped — routes that manage tenant existence itself
  // (or never needed a tenant at all) can't sit behind createTenantScope. See app.ts.
  authenticatedRouters: { path: string; router: Router }[];
  // Everything behind createTenantScope, in mount order. Every entry must say whether it serves
  // one tenant's data or is genuinely cross-tenant:
  //  - 'tenant' — app.ts mounts it behind requireTenant, so a platform-scope caller (tenantId null)
  //    gets a clean 403 instead of reaching tenant queries with a null tenant. The default for
  //    anything new.
  //  - 'crossTenant' — platform staff legitimately use it; it must enforce its own scope (permission
  //    gates and/or service-level tenant checks), and `reason` says how.
  routers: MountedRouter[];
  // Driver-app routers — mounted in app.ts AHEAD of the staff authMiddleware entirely, not in
  // authenticatedRouters/routers above. A driver's bearer token has purpose 'driver-access',
  // which the staff authMiddleware (createAuth) hard-rejects — each router here applies its own
  // auth (createDriverAuth) where it needs one instead. The OTP handshake and /refresh stay
  // fully public. See docs/driver-auth.md.
  driverRouters: { path: string; router: Router }[];
  // In-process background workers (currently just notifications' BullMQ dispatch worker) —
  // server.ts closes each of these on SIGTERM/SIGINT before the HTTP server, so an in-flight job
  // finishes instead of being killed mid-dispatch on a pm2 restart.
  /** Closed on graceful shutdown (server.ts) — BullMQ workers and the tracking.events listener. */
  backgroundWorkers: { close(): Promise<void> }[];
}

export function buildContainer(dataSource: DataSource): Container {
  // Standalone — no cross-module deps. Built before roles: role.service.ts needs auditService
  // injected to log role/permission changes with real old/new data.
  const audit = createAuditModule(dataSource);
  const auditMiddleware = createAudit(audit.service);

  // Producer — no cross-module deps of its own beyond dataSource, so it can be built first: roles
  // (LS_N_0006), auth (LS_N_0002/0005) and admin (LS_N_0001/0003/0004) enqueue notifications
  // through its `triggers`; notifyByType below needs its service.
  const notifications = createNotificationsModule(dataSource);
  // WhatsApp about loads to brokers, transporters and shippers, through MSG91 (modules/messaging).
  const messaging = createMessagingModule(dataSource);
  // LS_N_0009/0010 — handed to the masters, driver and customers modules (see
  // modules/notifications/master-approvals.ts).
  const masterApprovalNotifier = createMasterApprovalNotifier(notifications.triggers);

  // Built before auth: auth.service.ts needs roles's roleService injected directly to build the
  // JWT's `permissions` claim (see modules/auth/index.ts and modules/roles/index.ts). That same
  // build order means roles can't take a typed dependency on auth's AuthService/AuthRepository
  // (it doesn't exist yet). AuthRepository's constructor only needs `dataSource` though (no
  // other module's service), so it's safe to construct one standalone instance here purely to
  // hand role.service.ts a way to revoke a target user's refresh tokens when their role/
  // permissions change — createAuthModule below still builds and uses its own separate
  // AuthRepository instance as it always has.
  const earlyAuthRepository = new AuthRepository(dataSource);
  const roles = createRolesModule(dataSource, {
    auditService: audit.service,
    revokeRefreshTokensForUser: (userId) =>
      earlyAuthRepository.revokeAllRefreshTokensForUser(userId),
    // LS_N_0006 "your access changed" — see modules/notifications/access-change.ts.
    onCapabilitiesChanged: createAccessChangeRecorder(notifications.triggers),
  });

  // Standalone — built before auth because the post-submission organization photo endpoint
  // validates an already-confirmed tenant-owned upload through storage.service.
  const storage = createStorageModule(dataSource);
  // LS_N_0090 — emails carry files (the invoice and POD PDFs) as signed links MSG91 fetches.
  notifications.emailAttachmentLinks.link = (fileKey) =>
    storage.service.getPresignedDownloadUrlForKey(fileKey, EMAIL_ATTACHMENT_LINK_EXPIRY_SECONDS);

  // No cross-module deps of its own — owns the organization/organization-document/referral-code
  // schema. Built before auth: auth.service.ts orchestrates org onboarding on top of these
  // services directly (see modules/auth/index.ts), the same "read another module's service
  // directly, no gateway" pattern modules/admin/ already used for these when they lived in auth.
  const organization = createOrganizationModule(dataSource, { auditService: audit.service });

  // One Msg91Client/OtpService instance for the whole app — every OTP-based login flow (staff
  // signup/login here, driver login below) shares the same Redis-backed cooldown/attempt
  // tracking and MSG91 wrapper rather than each module standing up its own. See
  // shared/services/otp.service.ts.
  const msg91Client = new Msg91Client();
  const templateIds = new TemplatesRepository(dataSource);
  const otpService = new OtpService(msg91Client, templateIds);

  const auth = createAuthModule(dataSource, {
    auditService: audit.service,
    roleService: roles.service,
    organizationService: organization.organizationService,
    organizationDocumentService: organization.organizationDocumentService,
    documentVerificationService: organization.documentVerificationService,
    organizationOnboardingService: organization.organizationOnboardingService,
    organizationJourneyStageService: organization.organizationJourneyStageService,
    referralCodeService: organization.referralCodeService,
    storageService: storage.service,
    otpService,
    notificationTriggers: notifications.triggers,
    staffInviteSender: new StaffInviteSender(msg91Client, templateIds),
  });
  const authMiddleware = createAuth(auth.authRepository);

  // The org onboarding router (GET/POST /auth/organization*) — built here, not alongside
  // `organization` above, since it needs auth.service (createOrganization etc. also mutate the
  // caller's own session on first-time org creation). Mounted at '/auth' below, same URLs as
  // before this was its own router — see modules/organization/organization.routes.ts.
  const organizationOnboarding = createOrganizationOnboardingRoutes(auth.service, {
    organizationService: organization.organizationService,
    auditService: audit.service,
  });

  // The one dispatcher every notification trigger site below calls against a domain catalog (see
  // modules/notifications/catalog/*) — currently just vehicle compliance (WhatsApp/push); the
  // masters "approval requested" catalog entry is on hold until an email provider exists. Built
  // once here so masters can take it as a plain constructor dependency, no gateway needed (same
  // "consumer takes producer service directly" pattern used throughout this file).
  const notifyByType = createNotifyByType({
    notificationsService: notifications.service,
    authRepository: auth.authRepository,
    authService: auth.service,
    notificationPreferencesRepository: notifications.notificationPreferencesRepository,
    notificationTriggers: notifications.triggers,
    // Load channel rules: no WhatsApp to the shipper before the load memo (messaging/channel-policy.ts).
    loadChannelFacts: new TypeormLoadChannelFacts(dataSource),
    // Load notifications to shipper users also go into the load's message log (task 3).
    sentLog: messaging.notificationSentLog,
  });

  // Built before masters: driver is its own top-level module now (promoted out of masters/ — see
  // docs/driver-auth.md), and fleetDriverLinkService (inside masters) needs driverRepository to
  // validate a link's driverId. masters.routes.ts still composes driver's staff router into the
  // same /v1/masters/drivers/... URLs as before, via deps.driverController below.
  const driver = createDriverModule(dataSource, {
    auditService: audit.service,
    storageService: storage.service,
    organizationService: organization.organizationService,
    masterApprovalNotifier,
    notificationsService: notifications.service,
  });
  // The driver invite's WhatsApp delivery reports come on the same MSG91 webhook as load replies.
  messaging.addWebhookBodyListener(async (body) => {
    await driver.driverService.recordWhatsAppReports(body);
  });

  // The driver-app auth/session layer — a separate identity domain from auth.users/roles (see
  // docs/driver-auth.md), sharing driver's own driverRepository, organization's
  // organizationService (org-active login check, same as auth.service.ts's), and the same
  // otpService staff signup/login already uses. Only the service is built here — the
  // controller/routers (which also serve self-registration) are built below by
  // createDriverIdentityModule, once DriverIdentityService exists too.
  const driverAuth = createDriverAuthModule(dataSource, {
    driverRepository: driver.driverRepository,
    driverTenantRelationRepository: driver.driverTenantRelationRepository,
    organizationService: organization.organizationService,
    otpService,
  });

  // Reference data other modules read from.
  const masters = createMastersModule(dataSource, {
    auditService: audit.service,
    storageService: storage.service,
    driverTenantRelationRepository: driver.driverTenantRelationRepository,
    driverController: driver.driverController,
    driverImportController: driver.driverImportController,
    masterApprovalNotifier,
  });

  // Producers with no cross-module deps of their own.
  // The live ETA and position from the loadsmart-tracking service (LS_N_0025/0026/0027/0060),
  // and the trips Tracking's bulk upload creates there.
  const trackingClient = new HttpTrackingClient();
  const tracking = createTrackingModule(dataSource, {
    auditService: audit.service,
    vahan: masters.vehicleService,
    licences: driver.driverService,
    trips: trackingClient,
  });
  const payments = createPaymentsModule(dataSource);
  // Stateless Google Places proxy — no DB, no cross-module deps. Mounted in authenticatedRouters
  // below (no tenant required).
  const places = createPlacesModule();
  const demoRequests = createDemoRequestsModule(dataSource);

  // Consumers — each wired to a local gateway wrapping the producer(s) it needs. Maintenance
  // writes to vehicles through masters' vehicleService (the breakdown ⇄ dispatch hold) and reads
  // VehicleEntity/LoadEntity directly, same as dashboards.
  const maintenance = createMaintenanceModule(dataSource, {
    notificationsGateway: new MaintenanceNotificationsGatewayLocal(
      notifications.service,
      notifications.triggers,
    ),
    fleetGateway: new MaintenanceFleetGatewayLocal(masters.vehicleService),
    storageGateway: new MaintenanceStorageGatewayLocal(storage.service),
    auditService: audit.service,
  });
  // The Add Truck drawer's "Tyre life" block fits tyres at onboarding — masters can't depend on
  // maintenance, so maintenance's tyre service is handed back to it here.
  masters.vehicleService.setTyreSetupGateway(new TyreSetupGatewayLocal(maintenance.tyreService));

  // Reads organization's organizationService/organizationDocumentService/referralCodeService and
  // auth's authService directly — cross-tenant ops, not a producer/consumer integration, so no
  // gateway wrapper (see admin/index.ts).
  const admin = createAdminModule({
    organizationService: organization.organizationService,
    organizationDocumentService: organization.organizationDocumentService,
    documentVerificationService: organization.documentVerificationService,
    organizationJourneyStageService: organization.organizationJourneyStageService,
    authService: auth.service,
    referralCodeService: organization.referralCodeService,
    auditService: audit.service,
    storageService: storage.service,
    dataSource,
    notificationTriggers: notifications.triggers,
  });

  // Runs notifyByType for jobs queued via notifications.triggers (LS_N_0001–0006 and future
  // event-driven notifications), scheduling one-shot reminders and batching debounced bursts —
  // built here, after admin, since notifyByType needs auth and the relevance checks / context
  // resolvers read other modules' state. See modules/notifications/notification-triggers.ts.
  const masterApprovalResolvers = createMasterApprovalResolvers({
    scheduledAlertRepository: notifications.scheduledAlertRepository,
    getUserFullName: async (userId) =>
      (await auth.authRepository.findUserById(userId))?.fullName ?? null,
    getEffectivePermissions: (userId) => roles.service.getEffectivePermissions(userId),
  });
  // LS_N_0047/0048 — the daily 9:00 IST vehicle-document check and the Monday roll-up (see
  // modules/notifications/vehicle-document-alerts.ts). Registering the schedules is idempotent;
  // a failure here is logged, never fatal to boot.
  const listUsersWithPermission = (tenantId: string, permission: string) =>
    auth.authRepository.listUsersWithPermission(tenantId, permission);
  const vehicleDocumentAlerts = createVehicleDocumentAlerts({
    scheduledAlertRepository: notifications.scheduledAlertRepository,
    triggers: notifications.triggers,
    loadAlertRepository: notifications.loadAlertRepository,
    listUsersWithPermission,
  });
  // LS_N_0056/0057 — service due soon / overdue, swept in the same daily 9:00 IST job.
  const serviceAlerts = createServiceAlerts({
    scheduledAlertRepository: notifications.scheduledAlertRepository,
    triggers: notifications.triggers,
    listUsersWithPermission,
  });
  // LS_N_0058 — tyres in the maintenance tyres queue, rolled up per vehicle, same daily tick.
  const tyreAlerts = createTyreAlerts({
    scheduledAlertRepository: notifications.scheduledAlertRepository,
    triggers: notifications.triggers,
    listTyreQueue: (tenantId) => maintenance.tyreService.listQueue(tenantId),
  });
  // LS_N_0059/0060 — weekly idle-vehicle roll-up and the daily morning brief (digests.ts).
  const digests = createDigests({
    scheduledAlertRepository: notifications.scheduledAlertRepository,
    triggers: notifications.triggers,
    tracking: trackingClient,
  });
  // LS_N_0021/0023 — the 5-minute trip-timing sweep (trip-timing.ts).
  const tripTimingChecks = createTripTimingChecks(
    notifications.loadAlertRepository,
    notifications.triggers,
  );
  // LS_N_0082 — the 15-minute late-delivery check (tracking's ETA against the promised time).
  const lateDeliveryCheck = createLateDeliveryCheck({
    loadAlertRepository: notifications.loadAlertRepository,
    tracking: trackingClient,
    triggers: notifications.triggers,
  });
  // BID-S1 / BID-S2 — the 1-minute bidding-window sweep. Its events reach the in-app cards and
  // the WhatsApp notices through the same fan-out as every other load event (loadEventFanOut).
  const biddingChecks = createBiddingChecks(notifications.loadAlertRepository, (event) =>
    loadEventFanOut(event),
  );
  const notificationScheduleWorker = createNotificationScheduleWorker(
    vehicleDocumentAlerts,
    {
      runDaily: async (today) => ({
        ...(await serviceAlerts.runDaily(today)),
        ...(await tyreAlerts.runDaily(today)),
      }),
    },
    {
      ...digestJobs(digests),
      // LS_N_0021 not reported / LS_N_0023 detention at loading — every 5 minutes.
      [TRIP_TIMING_JOB]: () => tripTimingChecks.run(),
      [LATE_DELIVERY_JOB]: () => lateDeliveryCheck.run(),
      [BIDDING_CHECK_JOB]: () => biddingChecks.run(),
      // Drivers whose "fit to drive again from" date has come go back to Available (00:05 IST).
      [DRIVER_AVAILABILITY_RETURN_JOB]: (today) =>
        driver.driverService.returnFitDriversToAvailable(today),
    },
  );
  scheduleVehicleDocumentChecks(createJobQueue(NOTIFICATION_SCHEDULES_QUEUE)).catch((error) =>
    console.error('Failed to register vehicle document check schedules', error),
  );
  scheduleDigests(createJobQueue(NOTIFICATION_SCHEDULES_QUEUE)).catch((error) =>
    console.error('Failed to register digest schedules', error),
  );
  scheduleTripTimingChecks(createJobQueue(NOTIFICATION_SCHEDULES_QUEUE)).catch((error) =>
    console.error('Failed to register trip-timing schedule', error),
  );
  scheduleBiddingChecks(createJobQueue(NOTIFICATION_SCHEDULES_QUEUE)).catch((error) =>
    console.error('Failed to register bidding-window schedule', error),
  );
  scheduleLateDeliveryChecks(createJobQueue(NOTIFICATION_SCHEDULES_QUEUE)).catch((error) =>
    console.error('Failed to register late-delivery schedule', error),
  );
  createJobQueue(NOTIFICATION_SCHEDULES_QUEUE)
    .upsertSchedule(
      DRIVER_AVAILABILITY_RETURN_JOB,
      DRIVER_AVAILABILITY_RETURN_CRON,
      DRIVER_AVAILABILITY_RETURN_TIME_ZONE,
      DRIVER_AVAILABILITY_RETURN_JOB,
    )
    .catch((error) =>
      console.error('Failed to register driver availability return schedule', error),
    );

  // LS_N_0017 — the assignment-time compliance check. Shared by the loads module (which blocks on
  // it) and the load-alert resolvers (which re-run it to see if the document was renewed).
  const assignmentComplianceService = new AssignmentComplianceService(dataSource);
  // Filled in once the Loadsmart ops module exists (it is built after these resolvers).
  const ewayBillRiskHook: {
    notify?: Parameters<typeof createLoadAlertResolvers>[5];
  } = {};
  const loadAlertResolvers = createLoadAlertResolvers(
    notifications.loadAlertRepository,
    (tenantId, target) => assignmentComplianceService.check(tenantId, target, false),
    trackingClient,
    // LS_N_0027 — the origin / destination / rest stop / toll plaza geofences a halt is expected in.
    createHaltGeofences(new GeofenceRepository(dataSource)),
    // LS_N_0021/0027/0028/0029 — a vehicle's position in words: tracking's address, else our own
    // Google lookup (cached in Redis), else a map link.
    createLocationDescriber({
      addressAt: (point) => places.service.addressAt(point),
      cache: redisManager,
    }),
    // LS_N_0084 — Tracking's console alert, and the shipper users' WhatsApp (ls_n_0084).
    async (tenantId, context) => {
      await ewayBillRiskHook.notify?.(tenantId, context);
      await loadNotices.notify({
        kind: 'eway_bill_at_risk',
        tenantId,
        loadId: context.loadId,
        expiresAt: context.expiresAt,
        etaAt: context.etaAt ?? null,
        step: context.step ?? EWAY_BILL_ALERT_STEPS[0].step,
      });
    },
    // LS_N_0078 — the shipper users' WhatsApp (ls_n_0078_charge_to_approve).
    async (tenantId, context) => {
      await loadNotices.notify({
        kind: 'charge_to_approve',
        tenantId,
        loadId: context.loadId,
        chargeId: context.chargeId,
        step: context.step,
        chargeHead: context.chargeHead ?? 'Charge',
        amount: context.amount ?? '0',
        remark: context.remark ?? null,
      });
    },
  );
  const notificationTriggerWorker = createNotificationTriggerWorker(
    notifyByType,
    notifications.triggersQueue,
    {
      'organization.document_more_info_needed': (tenantId, context) =>
        admin.service.isDocumentReuploadPending(tenantId, context.documentId),
      // LS_N_0049 — one expiring alert per driver per day; expired ladder steps once each, and
      // only while the licence is still expired.
      'driver.licence_expiry': vehicleDocumentAlerts.driverExpiringNotSentToday,
      'driver.licence_expired': vehicleDocumentAlerts.driverExpiredStillRelevant,
      // LS_N_0047/0048 — at most one per vehicle per day, even if a check is re-run.
      'vehicle.document_expiry':
        vehicleDocumentAlerts.notAlreadySentToday('vehicle.document_expiry'),
      'vehicle.compliance_expired': vehicleDocumentAlerts.notAlreadySentToday(
        'vehicle.compliance_expired',
      ),
      // LS_N_0012 only if the vehicle is still unverified when the 24h retry window ends.
      'vehicle.vahan_unverified': createVahanStillUnverifiedCheck(
        notifications.scheduledAlertRepository,
      ),
      // LS_N_0056/0057 — each due-soon stage once per service cycle; overdue once per run day.
      'vehicle.service_due_soon': serviceAlerts.dueSoonNotAlreadySent,
      'vehicle.service_overdue': serviceAlerts.overdueNotAlreadySentToday,
      // LS_N_0059/0060 — a digest is never sent twice for the same run day.
      'vehicle.idle_weekly': digests.idleWeeklyNotSent,
      // LS_N_0058 — at most one tyre roll-up per vehicle per day.
      'vehicle.tyre_attention': tyreAlerts.notAlreadySentToday,
      'digest.daily_brief': digests.dailyBriefNotSent,
      // LS_N_0005's 24h reminder only while the invitee still hasn't signed in.
      'organization.team_member_invited': async (_tenantId, context) =>
        !(await auth.authRepository.hasEverSignedIn(context.userId)),
    },
    {
      'organization.master_approval_requested': masterApprovalResolvers.requested,
      'organization.master_approvals_waiting': masterApprovalResolvers.waiting,
      'organization.master_approved': masterApprovalResolvers.approved,
      'organization.master_rejected': masterApprovalResolvers.rejected,
      'user.access_changed': createAccessChangeResolver({
        getEffectivePermissions: (userId) => roles.service.getEffectivePermissions(userId),
        describePermissions: (keys) => roles.service.describePermissions(keys),
        getUserFullName: async (userId) =>
          (await auth.authRepository.findUserById(userId))?.fullName ?? null,
        getOrganizationName: async (tenantId) =>
          organizationDisplayName(
            await organization.organizationService.getOrganizationStatus(tenantId),
          ),
      }),
      // LS_N_0054 — reads the breakdown report and its trip at send time.
      'load.breakdown_reported': createBreakdownResolver(notifications.loadAlertRepository),
      // LS_N_0037 — accident, road block, police check, strike, weather or other from the driver.
      'load.driver_problem_reported': createDriverProblemResolver(
        notifications.loadAlertRepository,
      ),
      // Load events (load-alerts.ts) — read the load at send time; null once no longer relevant.
      'load.eway_bill_expiry': loadAlertResolvers.ewayBillExpiry,
      // LS_N_0078 — a charge waits for the shipper (at once, 6 hours, the next day).
      'load.charge_to_approve': loadAlertResolvers.chargeToApprove,
      'load.pod_uploaded': loadAlertResolvers.podUploaded,
      // LS_N_0039 POD still pending (trip-timing sweep) / LS_N_0040 rejected / LS_N_0041 verified.
      'load.pod_pending': loadAlertResolvers.podPending,
      'load.pod_rejected': loadAlertResolvers.podRejected,
      'load.pod_verified': loadAlertResolvers.podVerified,
      // LS_N_0034 shortage or damage recorded (on the E-POD; reminder from the trip-timing sweep).
      'load.shortage_recorded': loadAlertResolvers.shortageRecorded,
      'load.advance_due': loadAlertResolvers.advanceDue,
      // LS_N_0016 truck assigned / LS_N_0017 assignment blocked on an expired document.
      'load.vehicle_assigned': loadAlertResolvers.vehicleAssigned,
      // LS_N_0050 — the assigned driver's licence doesn't cover the vehicle or cargo.
      'load.licence_mismatch': loadAlertResolvers.licenceMismatch,
      'load.assignment_compliance_failed': loadAlertResolvers.assignmentComplianceFailed,
      // LS_N_0024 vehicle loaded / LS_N_0026 vehicle in transit (from tracking's geofence exit).
      // Generic in-app card for stage moves without a type of their own (spec p.30).
      'load.stage_changed': loadAlertResolvers.stageChanged,
      'load.closed': loadAlertResolvers.loadClosed,
      // LS_N_0090 — Receivables issued the invoice on a Loadsmart load.
      'load.invoice_ready': loadAlertResolvers.invoiceReady,
      // LS_N_0089 — CS marked the claim resolved: the shipper accepts (and 24 h / 72 h reminders).
      'load.accept_resolution': loadAlertResolvers.acceptResolution,
      'load.accept_resolution_reminder': loadAlertResolvers.acceptResolution,
      // LS_N_0088 — Tracking approved the POD with an issue noted (Loadsmart loads).
      'load.delivered': loadAlertResolvers.delivered,
      'load.waiting_original_pod': loadAlertResolvers.waitingOriginalPod,
      'load.original_pod_sent': loadAlertResolvers.originalPodSent,
      'load.original_pod_sent_reminder': loadAlertResolvers.originalPodSent,
      'load.delivery_issue': loadAlertResolvers.deliveryIssue,
      // LS_N_0091 — Receivables tapped Remind shipper on a due or overdue invoice.
      'load.payment_reminder': loadAlertResolvers.paymentReminder,
      'load.payment_overdue_reminder': loadAlertResolvers.paymentReminder,
      // LS_N_0079 — the carrier advance is paid; the shipper owes its advance.
      'load.ls_advance_due': loadAlertResolvers.loadsmartAdvanceDue,
      'load.ls_advance_overdue': loadAlertResolvers.loadsmartAdvanceDue,
      // LS_N_0093 — Receivables matched a payment (advance or invoice) on a Loadsmart load.
      'load.payment_matched': loadAlertResolvers.paymentMatched,
      'load.upload_pod': loadAlertResolvers.uploadPod,
      'load.upload_pod_reminder': loadAlertResolvers.uploadPod,
      'load.upload_transporter_invoice': loadAlertResolvers.uploadTransporterInvoice,
      'load.upload_transporter_invoice_reminder': loadAlertResolvers.uploadTransporterInvoice,
      'load.record_payment': loadAlertResolvers.recordPayment,
      'load.record_payment_reminder': loadAlertResolvers.recordPayment,
      // LS_N_0068 — the shipper accepted Loadsmart's bid; truck, driver and memo follow.
      'load.loadsmart_bid_accepted': loadAlertResolvers.loadsmartBidAccepted,
      // LS_N_0067 / LS_N_0103 (in app) — Loadsmart's bid, and bids received.
      'load.loadsmart_bid': loadAlertResolvers.loadsmartBid,
      'load.bids_received': loadAlertResolvers.bidsReceived,
      'load.bidding_closing': loadAlertResolvers.biddingWindow,
      'load.bidding_closed': loadAlertResolvers.biddingWindow,
      'load.transporter_replied': loadAlertResolvers.transporterReplied,
      // LS_N_0066 — a market-fleet or indent load was posted.
      'load.load_posted': loadAlertResolvers.loadPosted,
      // LS_N_0138 / LS_N_0100 (in app) — no truck yet; truck cancelled after the memo.
      'load.no_truck_yet': loadAlertResolvers.noTruckYet,
      'load.truck_cancelled': loadAlertResolvers.truckCancelled,
      // LS_N_0137 (in app) — the rate agreed with the shipper on a call.
      'load.call_rate_agreed': loadAlertResolvers.callRateAgreed,
      // LS_N_0139 — Placement changed the reporting time (Extend bidding).
      'load.reporting_changed': loadAlertResolvers.reportingChanged,
      // LS_N_0101 — the load was cancelled (by the shipper, or by Loadsmart's admin).
      'load.load_cancelled': loadAlertResolvers.loadCancelled,
      // LS_N_0069 (in app) — the memo to accept, and its 20-minute P1 reminder.
      'load.memo_to_accept': loadAlertResolvers.memoToAccept,
      'load.memo_expiring': loadAlertResolvers.memoToAccept,
      'load.memo_timed_out': loadAlertResolvers.memoTimedOut,
      'load.indent_rejected': loadAlertResolvers.indentRejected,
      'load.driver_changed': loadAlertResolvers.driverChanged,
      // LS_N_0076 (in app) — the e-LR is ready.
      'load.elr_ready': loadAlertResolvers.elrReady,
      'load.indent_accepted': loadAlertResolvers.indentAccepted,
      'load.truck_assigned': loadAlertResolvers.truckAssigned,
      'load.trip_started': loadAlertResolvers.tripStarted,
      'load.add_receiver': loadAlertResolvers.addReceiver,
      'load.add_receiver_reminder': loadAlertResolvers.addReceiver,
      'load.memo_truck_unavailable': loadAlertResolvers.memoTruckUnavailable,
      // Log a call (spec p.36) — null once the reminder was closed or changed. `loads` is built
      // further down; the worker only runs this after start-up.
      'call.reminder': async (_tenantId: string, context: CallReminderContext) => {
        const open = await loads.loadCallService.openReminder(context.callId, context.reminderAt);
        if (!open) return null;
        return {
          ...context,
          loadCode: open.loadCode,
          notes: open.call.notes,
          parties: open.call.parties.map((party) => party.role),
        };
      },
      'load.vehicle_loaded': loadAlertResolvers.vehicleLoaded,
      'load.vehicle_in_transit': loadAlertResolvers.vehicleInTransit,
      // LS_N_0083 truck stopped (from tracking's HALT-GPS alert; once, 30 min into the halt).
      'load.vehicle_halted': loadAlertResolvers.vehicleHalted,
      // LS_N_0028 off route / LS_N_0029 signal lost (tracking notices); LS_N_0082 running late
      // (the 15-minute late-delivery check).
      'load.route_deviation': loadAlertResolvers.routeDeviation,
      'load.tracking_signal_lost': loadAlertResolvers.trackingSignalLost,
      'load.delivery_late': loadAlertResolvers.deliveryLate,
      // INACT-SIM (tracking's alert.opened): no SIM location for 60 min.
      'load.sim_tracking_inactive': loadAlertResolvers.simTrackingInactive,
      // DELAY-SIM / DEV-SIM (tracking's alert.opened): a basic notice per alert.
      'load.sim_delay': loadAlertResolvers.simDelay,
      'load.sim_night_driving': loadAlertResolvers.simNightDriving,
      'load.sim_route_deviation': loadAlertResolvers.simRouteDeviation,
      // LS_N_0021 not reported / LS_N_0022 reached loading point / LS_N_0023 detention at loading.
      'load.vehicle_not_reported': loadAlertResolvers.vehicleNotReported,
      'load.vehicle_reached_pickup': loadAlertResolvers.vehicleReachedPickup,
      'load.detention_at_loading': loadAlertResolvers.detentionAtLoading,
      // LS_N_0031 reached unloading point / LS_N_0032 detention at unloading / LS_N_0033 trip
      // completed (E-POD + tracking's exit from the drop).
      'load.vehicle_reached_drop': loadAlertResolvers.vehicleReachedDrop,
      // Tracking's drop-geofence entry ("will reach shortly") and its 24 h detention flag.
      'load.vehicle_nearing_drop': loadAlertResolvers.vehicleNearingDrop,
      'load.detention_detected': loadAlertResolvers.detentionDetected,
      'load.detention_at_unloading': loadAlertResolvers.detentionAtUnloading,
      'load.trip_completed': loadAlertResolvers.tripCompleted,
      'load.pickup_reminder': loadAlertResolvers.pickupReminder,
      'load.drop_reminder': loadAlertResolvers.dropReminder,
      'load.invoice_due_reminder': loadAlertResolvers.invoiceDueReminder,
      // LS_N_0055 — reads the closed workshop visit; cost shown only to cost viewers.
      'vehicle.back_in_service': createBackInServiceResolver({
        scheduledAlertRepository: notifications.scheduledAlertRepository,
        listUsersWithPermission,
      }),
    },
  );

  // No cross-module deps of its own — built before dashboards, which reads its service directly
  // (Settings → Approvals aggregates pending customers alongside pending vehicles/drivers).
  const customers = createCustomersModule(
    dataSource,
    audit.service,
    masters.gstVerificationService,
    masters.gstRateGate,
    masterApprovalNotifier,
  );

  // Built after customers/masters/storage — the Load module reads customers.service
  // (unloading-point validation) and masters' vehicle/transporter/truckType/loadingPoint/
  // product services (capacity matching + master-record validation) and storage.service
  // (invoice/e-way-bill/E-LR/E-POD uploads) directly, no gateway — same "consumer takes producer
  // services as direct constructor args" pattern dashboards uses below.
  const ulipClient = new UlipClient();
  // Super Admin → Settings (S03) — read by the loads and Loadsmart ops modules, so built first.
  const settings = createSettingsModule(dataSource, { auditService: audit.service });
  // Load-flow WhatsApp notices (memo, confirmations, papers, payments, original POD) to the
  // shipper, Loadsmart's partners, own transporters and drivers (modules/messaging/integration).
  const loadNotices = messaging.createLoadNotices({
    settings: settings.service,
    // LS_N_0080's {{eta}} and LS_N_0081's reminder time; none when tracking can't say.
    tripEta: async (tenantId, loadId) =>
      (await trackingClient.getTripEta(tenantId, loadId).catch(() => null))?.etaAt ?? null,
    // Track truck buttons: the token of tracking's share link (…/track/{token}) — the trip's
    // active link, or a new one.
    trackingCode: async (tenantId, loadId) =>
      trackingTokenOf(await trackingClient.getShareLinkUrl(tenantId, loadId)),
    linkFile: (fileKey) =>
      storage.service.getPresignedDownloadUrlForKey(fileKey, WHATSAPP_DOCUMENT_LINK_EXPIRY_SECONDS),
  });
  const notifyLoadEventInApp = createLoadEventNotifier(
    notifications.triggers,
    notifications.loadAlertRepository,
  );
  const loadEventFanOut = async (event: Parameters<typeof notifyLoadEventInApp>[0]) => {
    await notifyLoadEventInApp(event);
    await loadNotices.onLoadEvent(event);
    // Placement console v2: the memo's status and alerts on the console.
    await loadsmart.placementMemo.onLoadEvent(event);
  };
  const onLoadEvent = async (event: Parameters<typeof notifyLoadEventInApp>[0]) => {
    await notifyLoadEventInApp(event);
    await loadNotices.onLoadEvent(event);
  };
  const loads = createLoadsModule(dataSource, {
    auditService: audit.service,
    authService: auth.service,
    storageService: storage.service,
    customerService: customers.service,
    vehicleService: masters.vehicleService,
    transporterService: masters.transporterService,
    truckTypeService: masters.truckTypeService,
    loadingPointService: masters.loadingPointService,
    productService: masters.productService,
    assignmentComplianceService,
    trackingClient,
    // LS_N_0054 — a driver-reported breakdown alerts maintenance holders and org admins.
    onIssueReported: createIssueReportedNotifier(notifications.triggers),
    // Stage handoffs, e-way bill expiry, E-POD uploaded, advance due, truck assigned / blocked
    // (notifications/load-alerts.ts).
    // …and the same events drive the load-flow WhatsApp notices.
    onLoadEvent: (event) => loadEventFanOut(event),
    // Load-time truck (VAHAN via ULIP) and driver (Sarathi) checks.
    vehicleRegistry: ulipClient,
    dlVerificationClient: driver.dlVerificationClient,
    notificationTriggers: notifications.triggers,
    // E-POD reminders and load updates (new load, loading contact/point changed) to the driver
    // app — one in-app card always, plus a push to each signed-in device.
    driverTripNotifier: driver.driverPushNotifier,
    settings: settings.service,
    // Posted loads go to transporters as WhatsApp offers (modules/messaging/integration).
    loadDispatchNotifier: messaging.dispatchNotifier,
  });
  // LS_N_0128 — "New trip" on WhatsApp to a driver not on the app, as a load enters Truck assigned.
  loads.stageHooks.push(loadNotices.onStageEntered);

  // A driver logging into the app moves their SIM/FASTag loads to driver_app, so the tracking
  // service starts taking the phone's points for them.
  driverAuth.service.setOnDriverLogin(loads.reevaluateDriverTracking);

  // Loadsmart loads — the ops console (/loadsmart-ops) and the shipper's side of a Loadsmart load
  // (on /loads). Hooks itself into posting, bids, stage moves and the balance payment.
  // Lane matching: a load goes only to the brokers and transporters whose lane covers it.
  const laneMatching = createLaneMatchingModule(dataSource);
  loads.loadPosting.postingService.setTransporterMatcher(laneMatching.laneMatchService);
  const loadsmart = createLoadsmartOpsModule(dataSource, {
    loadingArrivalService: loads.loadingArrivalService,
    brokerMatcher: laneMatching.laneMatchService,
    auditService: audit.service,
    storageService: storage.service,
    loadActivityService: loads.loadActivityService,
    loadRepository: loads.loadRepository,
    loadService: loads.loadService,
    loadStageService: loads.loadStageService,
    loadBidService: loads.loadBidService,
    loadMemoService: loads.loadMemoService,
    truckCancellationService: loads.truckCancellationService,
    loadVerificationService: loads.loadVerificationService,
    loadPaymentService: loads.loadPaymentService,
    postingHooks: loads.postingHooks,
    stageHooks: loads.stageHooks,
    settings: settings.service,
    loadDocumentService: loads.loadDocumentService,
    loadPostingService: loads.loadPosting.postingService,
    loadPostingLookupService: loads.loadPosting.lookupService,
    elrService: loads.elrService,
    placesService: places.service,
    trackingClient,
    loadCancelService: loads.loadCancelService,
    partyNotifier: loadNotices.notify,
    onLoadEvent,
    notificationTriggers: notifications.triggers,
  });
  ewayBillRiskHook.notify = loadsmart.notifyEwayBillAtRisk;
  // WhatsApp: board loads go to partners; replies (accept / rate / truck number) from transporters
  // and partners become bids, indent acceptances and partner bids (modules/messaging/integration).
  loadsmart.sourcingService.setLoadBoardNotifier(messaging.createPartnerBoardNotifier());
  // Placement console v2: BID-T5 / BID-T8 / PLC-01 / PLC-03 / PLC-04 to brokers, LS_N_0139 to the
  // shipper in app, and the minute timer sweep.
  loadsmart.placementBidding.setMessenger(messaging.createPlacementBrokerNotifier());
  loadsmart.placementOffer.setCallRateNotifier((event) =>
    notifyLoadEventInApp({ kind: 'call_rate_agreed', at: new Date(), ...event }),
  );
  loadsmart.placementBidding.setNoTruckNotifier((event) =>
    notifyLoadEventInApp({ kind: 'no_truck_yet', at: new Date(), ...event }),
  );
  loads.loadCancelService.setShipperNotifier((event) =>
    notifyLoadEventInApp({ kind: 'load_cancelled', at: new Date(), ...event }),
  );
  loadsmart.placementBidding.setReportingChangedNotifier((event) =>
    notifyLoadEventInApp({ kind: 'reporting_changed', at: new Date(), ...event }),
  );
  loadsmart
    .schedulePlacementTimers()
    .catch((error) => console.error('Failed to register the Placement timer sweep', error));
  // Masters → Drivers: drivers Placement names on a broker's load join that broker's drivers.
  loadsmart.sourcingService.setBrokerDriverRecorder((driver) =>
    loads.brokerDriverService.recordFromPlacement(driver),
  );
  messaging.connectReplies({
    transporterBids: loads.loadBidService,
    transporterDrivers: loads.loadMemoService,
    partnerBoard: loadsmart.sourcingService,
    memos: loads.loadMemoService,
    shipperBids: loads.loadBidService,
    shipperCharges: loadsmart.shipperService,
    driverDocuments: loads.whatsappResubmissionService,
    receiverContacts: loads.loadService,
    // LS_N_0137 Not confirmed by me; LS_N_0138 Placed elsewhere / Still need it (Placement v2).
    callRates: loadsmart.placementOffer,
    noTruck: loadsmart.placementBidding,
    // LS_N_0074 — Not reached and the papers form act as the app's buttons do.
    loadingArrivals: loads.loadingArrivalService,
    // LS_N_0091 — the WhatsApp payment form reports the payment like the app's Record payment.
    paymentReports: {
      reportInvoicePayment: async (input) => {
        const proofFile = input.proof
          ? await storage.service.uploadTenantFile(
              input.tenantId,
              input.actorId,
              {
                purpose: 'loads/payment-proof',
                fileName: input.proof.fileName,
                mimeType: input.proof.mimeType,
                sizeBytes: input.proof.bytes.length,
              },
              input.proof.bytes,
            )
          : null;
        const payment = await loads.loadPaymentService.recordBalance(
          input.tenantId,
          input.actorId,
          ORG_ADMIN_ROLE,
          input.loadId,
          {
            utrReference: input.utrReference,
            proofFileKey: proofFile?.key,
            paymentDate: istDateOf(new Date()),
          },
        );
        // The payment is for what is open on the invoice; the form's amount is only compared.
        return { amountDue: Number(payment.amount) };
      },
      // LS_N_0079 — the shipper's advance, reported like the app's Record advance (pending until
      // Receivables matches it against the bank).
      reportAdvancePayment: async (input) => {
        const proofFile = input.proof
          ? await storage.service.uploadTenantFile(
              input.tenantId,
              input.actorId,
              {
                purpose: 'loads/payment-proof',
                fileName: input.proof.fileName,
                mimeType: input.proof.mimeType,
                sizeBytes: input.proof.bytes.length,
              },
              input.proof.bytes,
            )
          : null;
        await loads.loadPaymentService.recordAdvance(
          input.tenantId,
          input.actorId,
          ORG_ADMIN_ROLE,
          input.loadId,
          {
            amount: input.amount,
            utrReference: input.utrReference,
            paymentMode: 'neft',
            account: 'Reported on WhatsApp',
            proofFileKey: proofFile?.key,
            paymentDate: istDateOf(new Date()),
          },
        );
      },
    },
  });
  // The memo's and bids' WhatsApp notices also raise Placement's alerts (check failed, memo
  // rejected, shipper still wants the truck).
  const notifyAndAlertPlacement: typeof loadNotices.notify = async (notice) => {
    await loadNotices.notify(notice);
    await loadsmart.placementMemo.onPartyNotice(notice);
  };
  // LS_N_0081 — the in-app reminder goes with the WhatsApp one, 4 h before the ETA.
  loadNotices.setReceiverReminderHook((tenantId, loadId) =>
    notifications.triggers.enqueue('load.add_receiver_reminder', tenantId, { loadId }),
  );
  loads.loadMemoService.setPartyNotifier(notifyAndAlertPlacement);
  // BID-T9 Remind (POST /loads/:loadId/details-reminder).
  loads.loadMemoService.setDetailsReminder(loadNotices.remindDetails);
  loads.loadPaymentService.setPartyNotifier(loadNotices.notify);
  loads.loadBidService.setPartyNotifier(notifyAndAlertPlacement);
  // LS_N_0129 — "Photo not accepted" on WhatsApp for a driver not on the app.
  loads.photoRejectionNotifier.setPartyNotifier(loadNotices.notify);
  loads.tripCancelledNotifier.setPartyNotifier(loadNotices.notify);
  // LS_N_0131 — "Delivery point" on WhatsApp for a driver not on the app.
  loads.deliveryPointNotifier.setPartyNotifier(loadNotices.notify);
  loads.papersApprovedNotifier.setPartyNotifier(loadNotices.notify);
  loadNotices
    .schedule()
    .catch((error) => console.error('Failed to register the WhatsApp follow-up schedule', error));
  loads.protectedRouter.use(loadsmart.shipperRouter);
  // GET /v1/loads/loads/:loadId/messages — the shipper-safe sent log (task 3).
  loads.protectedRouter.use(messaging.shipperSentLogRouter);
  // Super Admin → Settings on the ops console: /loadsmart-ops/settings.
  loadsmart.opsRouter.use('/settings', settings.router);

  // Super Admin → Blacklist (/loadsmart-ops/blacklist), and its one match check handed to every
  // sign-up, posting, bid, truck and driver step.
  const blacklist = createBlacklistModule(dataSource, {
    auditService: audit.service,
    settings: settings.service,
    vehicleRegistry: ulipClient,
  });
  loadsmart.opsRouter.use('/blacklist', blacklist.router);
  loads.setBlacklist(blacklist.guard);
  loadsmart.setBlacklist(blacklist.guard);
  assignmentComplianceService.setBlacklist(blacklist.guard);
  driver.driverService.setBlacklist(blacklist.guard);
  auth.service.setBlacklist(blacklist.guard);
  auth.tenancyGateway.setBlacklist(blacklist.guard);
  admin.service.setBlacklist(blacklist.guard);

  // Geofences — CRUD here; the inside/outside check runs in the tracking service, which reports
  // enter/exit on its tracking.events stream.
  const geofences = createGeofencesModule(dataSource, {
    auditService: audit.service,
    authService: auth.service,
    notificationsService: notifications.service,
  });

  // The driver's own (tenant-independent) identity layer — self-registration and cross-tenant
  // relation management. Built after driverAuth (registerSelf issues sessions through
  // driverAuth.service.issueIdentitySession) and after notifyByType exists (requestJoin/
  // respondToInvite notify fleet-owner staff on the tenant side of the same workflow).
  const driverIdentity = createDriverIdentityModule(dataSource, {
    driverRepository: driver.driverRepository,
    driverTenantRelationRepository: driver.driverTenantRelationRepository,
    dlVerificationClient: driver.dlVerificationClient,
    otpService,
    storageService: storage.service,
    organizationService: organization.organizationService,
    driverAuthService: driverAuth.service,
    auditService: audit.service,
    idfyClient: driver.idfyClient,
    notifyByType,
  });

  // Driver-app self-service ("my loads") — built here, not alongside driverAuth above, since it
  // needs loads.loadService, which doesn't exist until this point. See docs/driver-auth.md.
  const driverPortal = createDriverPortalModule({
    dataSource,
    driverRepository: driver.driverRepository,
    driverTenantRelationRepository: driver.driverTenantRelationRepository,
    driverService: driver.driverService,
    organizationService: organization.organizationService,
    loadService: loads.loadService,
    storageService: storage.service,
    notificationsService: notifications.service,
  });

  // Last — reads other modules' services directly, and (via DashboardsRepository) LoadEntity
  // directly, same as the analytics/* modules below.
  const dashboards = createDashboardsModule(dataSource, {
    vehicleService: masters.vehicleService,
    driverService: driver.driverService,
    customerService: customers.service,
  });
  const analytics = createAnalyticsModule(dataSource);
  const fleetAnalytics = createFleetAnalyticsModule(dataSource);
  const driverAnalytics = createDriverAnalyticsModule(dataSource);

  return {
    tenancyGateway: auth.tenancyGateway,
    authMiddleware,
    auditMiddleware,
    publicRouters: [
      { path: '/auth', router: auth.publicRouter },
      // Full path inside (/driver-invites/open/:token) — see the router.
      { path: '', router: driver.inviteTrackingRouter },
      // POST /webhooks/msg91/whatsapp?token=… — MSG91's WhatsApp inbound + reports (messaging.routes.ts).
      { path: '', router: messaging.webhookRouter },
      // POST /demo-requests — the landing page's "Book a Demo" form; per-IP rate limited.
      { path: '/demo-requests', router: demoRequests.router },
    ],
    authenticatedRouters: [
      { path: '/auth', router: auth.protectedRouter },
      { path: '/auth', router: organizationOnboarding.router },
      // Not tenant-scoped: onboarding users (org_admin before an organization exists) need place
      // lookup too, and it's reference data rather than a tenant-owned resource.
      { path: '/places', router: places.router },
    ],
    routers: [
      {
        path: '/roles',
        router: roles.router,
        scope: 'crossTenant',
        reason:
          'Shared by platform_admin and org_admin; role.service assertCanManage/assertCanView enforce scope and own-tenant.',
      },
      { path: '/masters', router: masters.protectedRouter, scope: 'tenant' },
      { path: '/tracking', router: tracking.router, scope: 'tenant' },
      { path: '/geofences', router: geofences.router, scope: 'tenant' },
      // TEMPORARY QA endpoint — mounted ahead of the main router; non-production + flag only.
      ...(env.notificationsTestEndpoint
        ? [
            {
              path: '/notifications/test',
              router: createNotificationsTestRoutes({
                notificationsService: notifications.service,
                authRepository: auth.authRepository,
                authService: auth.service,
              }),
              scope: 'tenant' as const,
            },
          ]
        : []),
      { path: '/notifications', router: notifications.router, scope: 'tenant' },
      { path: '/payments', router: payments.router, scope: 'tenant' },
      { path: '/maintenance', router: maintenance.router, scope: 'tenant' },
      {
        path: '/admin',
        router: admin.router,
        scope: 'crossTenant',
        reason:
          'Platform console; every route requires a platform permission (admin / KYC review).',
      },
      { path: '/dashboards', router: dashboards.router, scope: 'tenant' },
      { path: '/analytics', router: analytics.router, scope: 'tenant' },
      { path: '/fleet-analytics', router: fleetAnalytics.router, scope: 'tenant' },
      { path: '/driver-analytics', router: driverAnalytics.router, scope: 'tenant' },
      { path: '/customers', router: customers.router, scope: 'tenant' },
      { path: '/loads', router: loads.protectedRouter, scope: 'tenant' },
      {
        path: '/loadsmart-ops',
        router: loadsmart.opsRouter,
        scope: 'crossTenant',
        reason:
          'Loadsmart ops console across shippers; every route requires an ls_* team permission.',
      },
      // The load's message log and WhatsApp log for Loadsmart's teams (tasks 3, 4).
      {
        path: '/loadsmart-ops',
        router: messaging.opsSentLogRouter,
        scope: 'crossTenant',
        reason:
          'Loadsmart ops message / WhatsApp logs across shippers; every route requires an ls_* team permission.',
      },
      // Log a call — any Loadsmart team, on any load (spec p.36).
      {
        path: '/loadsmart-ops',
        router: loads.loadCallOpsRouter,
        scope: 'crossTenant',
        reason: 'Loadsmart ops call log on any load; every route requires an ls_* team permission.',
      },
      // The Brokers page (Masters → Brokers).
      {
        path: '/loadsmart-ops',
        router: loads.brokerOpsRouter,
        scope: 'crossTenant',
        reason: 'Platform-wide broker directory; every route requires an ls_* permission.',
      },
      {
        path: '/files',
        router: storage.router,
        scope: 'crossTenant',
        reason:
          'Tenant and staff uploads (KYC review, ops); StorageService scopes reads by tenant, or for staff by permission + purpose; DELETE requires a tenant.',
      },
    ],
    driverRouters: [
      { path: '/driver-auth', router: driverIdentity.authPublicRouter },
      { path: '/driver-auth', router: driverIdentity.authProtectedRouter },
      { path: '/driver-portal', router: driverPortal.router },
    ],
    backgroundWorkers: [
      notifications.worker,
      messaging.inboundWorker,
      messaging.outboundWorker,
      loadNotices.worker,
      loadsmart.placementTimersWorker,
      loadsmart.approvalRemindersWorker,
      notificationTriggerWorker,
      notificationScheduleWorker,
      organization.documentVerificationWorker,
      // tracking → backend events (tracking's outbox relay writes to this Redis): geofence
      // arrival / departure (load status, LS_N_0022 / LS_N_0026), geofence alerts and LS_N_0027's
      // HALT-GPS alert.opened.
      startTrackingEventsConsumer(
        env.redisUrl,
        createTrackingEventHandlers(notifications.triggers, {
          markTripStarted: (tenantId, loadId, at) =>
            loads.loadService.markTripStarted(tenantId, loadId, at),
          markArrivedAtPickup: (tenantId, loadId, at) =>
            loads.loadService.markArrivedAtPickup(tenantId, loadId, at),
          markDepartedPickup: (tenantId, loadId, at) =>
            loads.loadService.markDepartedPickup(tenantId, loadId, at),
          markDepartedDrop: (tenantId, loadId, at) =>
            loads.loadService.markDepartedDrop(tenantId, loadId, at),
          markDetentionDetected: (tenantId, loadId, point, at) =>
            loads.loadService.markDetentionDetected(tenantId, loadId, point, at),
          markReachedDeliveryPoint: (tenantId, loadId, at) =>
            loads.loadService.markReachedDeliveryPoint(tenantId, loadId, at),
          notifyGeofenceTransition: (notice) => geofences.service.notifyTransition(notice),
        }),
      ),
      // One worker for every background GSTIN check, so one limiter covers them all.
      createGstVerificationWorker([
        customers.gstBackgroundVerification,
        masters.transporterGstVerification,
      ] as GstBackgroundVerification<GstTargetRecord>[]),
      createVehicleVahanVerificationWorker(
        masters.vehicleVahanVerification,
        new VahanIpRateGate(redisManager),
      ),
      createDriverSarathiVerificationWorker(
        driver.sarathiVerification,
        new VahanIpRateGate(
          redisManager,
          env.sarathiVerificationRateLimitMs,
          SARATHI_SLOT_KEY_PREFIX,
        ),
      ),
      loads.loadRemindersWorker,
    ],
  };
}
