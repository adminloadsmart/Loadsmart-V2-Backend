import { MasterApprovalNotifier } from '../notifications/notifications.interface';
import { TemplatesRepository } from '../notifications/templates/templates.repository';
import { DataSource } from 'typeorm';
import { createDriverAuth } from '../../shared/middleware/driver-auth.middleware';
import { DriverRepository } from './driver.repository';
import { DriverTenantRelationRepository } from './driver-tenant-relation.repository';
import { DriverService } from './driver.service';
import { createDriverInviteTrackingRoutes } from './driver-invite-tracking.routes';
import { DriverInviteTrackingController } from './driver-invite-tracking.controller';
import { DriverController } from './driver.controller';
import { DriverImportService } from './driver-import.service';
import {
  DriverSarathiVerificationService,
  SARATHI_VERIFICATION_QUEUE,
} from './driver-sarathi-verification.service';
import { createJobQueue } from '../../jobs/queue-registry';
import { DriverImportController } from './driver-import.controller';
import { DriverAnalyticsRepository } from '../analytics/driver-analytics/driver-analytics.repository';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../storage/storage.service';
import { DlVerificationClient } from '../../adapters/sarathi.client';
import { UlipClient } from '../../adapters/ulip.client';
import { OtpService } from '../../shared/services/otp.service';
import { OrganizationService } from '../organization/organization.service';
import { LoadService } from '../loads/core/load.service';
import { DriverSessionRepository } from './auth/driver-auth.repository';
import { DriverPushNotifier } from './auth/driver-push-notifier';
import { DriverAuthService } from './auth/driver-auth.service';
import { DriverAuthController } from './auth/driver-auth.controller';
import {
  createDriverAuthPublicRoutes,
  createDriverAuthProtectedRoutes,
} from './auth/driver-auth.routes';
import { DriverPortalController } from './portal/driver-portal.controller';
import { RedisTrackingEtaReader } from './portal/tracking-eta.reader';
import { DriverPortalService } from './portal/driver-portal.service';
import { createDriverPortalRoutes } from './portal/driver-portal.routes';
import { DriverIdentityService } from './auth/driver-identity.service';
import { DriverAccountService } from './auth/driver-account.service';
import { IdfyClient } from '../../adapters/idfy.client';
import { NotifyByType } from '../notifications/notify-by-type';
import { NotificationsService } from '../notifications/notifications.service';

// Driver is its own top-level module (promoted out of masters/) — see docs/driver-auth.md for
// why: it owns both the staff-facing master-data CRUD below (unchanged behavior, still composed
// into masters.routes.ts's /v1/masters/drivers/... router by composition-root.ts) and the
// driver-app-facing auth/self-service layer (driver-auth.*, driver-portal.*), which is a
// genuinely separate identity domain from auth.users/roles and gets its own composition-root
// wiring — see driver-auth.ts/driver-portal.ts and composition-root.ts.
export function createDriverModule(
  dataSource: DataSource,
  deps: {
    auditService: AuditService;
    storageService: StorageService;
    organizationService: OrganizationService;
    // LS_N_0009/0010 — optional; see modules/notifications/master-approvals.ts.
    masterApprovalNotifier?: MasterApprovalNotifier;
    notificationsService: NotificationsService;
  },
) {
  const driverRepository = new DriverRepository(dataSource);
  const driverTenantRelationRepository = new DriverTenantRelationRepository(dataSource);
  const sarathiClient = new UlipClient();
  const driverSessionRepository = new DriverSessionRepository(dataSource);
  const driverPushNotifier = new DriverPushNotifier(
    driverSessionRepository,
    deps.notificationsService,
    new TemplatesRepository(dataSource),
  );
  const idfyClient = new IdfyClient();
  const driverService = new DriverService(
    driverRepository,
    driverTenantRelationRepository,
    dataSource,
    sarathiClient,
    deps.auditService,
    deps.storageService,
    deps.organizationService,
    driverPushNotifier,
    idfyClient,
    // Detail screen's trip stats + live active-load check — read straight off loads, since the
    // loads module (and its LoadService) is built after this one in composition-root.ts.
    new DriverAnalyticsRepository(dataSource),
    // Roster/detail "app installed" icon — read straight off driver_sessions.
    driverSessionRepository,
    deps.masterApprovalNotifier,
  );
  const driverController = new DriverController(driverService);
  // Bulk-imported drivers' licences are checked against SARATHI in the background.
  const sarathiVerification = new DriverSarathiVerificationService(
    driverRepository,
    dataSource,
    sarathiClient,
    deps.auditService,
    createJobQueue(SARATHI_VERIFICATION_QUEUE),
  );
  const driverImportController = new DriverImportController(
    new DriverImportService(
      driverService,
      driverRepository,
      driverTenantRelationRepository,
      deps.auditService,
      sarathiVerification,
    ),
  );

  return {
    driverRepository,
    driverTenantRelationRepository,
    driverService,
    driverController,
    driverImportController,
    idfyClient,
    dlVerificationClient: sarathiClient,
    sarathiVerification,
    driverPushNotifier,
    // Public: the invite WhatsApp's tracked link and MSG91's delivery-report webhook.
    inviteTrackingRouter: createDriverInviteTrackingRoutes(
      new DriverInviteTrackingController(driverService),
    ),
  };
}

// The driver-app auth/session layer — built separately from createDriverModule above (same
// driverRepository/driverTenantRelationRepository instances, passed in) since it needs
// organizationService (org-active login check, same as auth.service.ts's) and the shared
// otpService, neither of which the staff-facing module needs. See docs/driver-auth.md.
//
// Only builds the service here, not the controller/routers: the controller also serves
// self-registration (requestRegisterOtp/verifyRegisterOtp/register), which needs
// DriverIdentityService — and DriverIdentityService itself needs this service (to issue an
// identity session on registerSelf). So the controller/routers are built by
// createDriverIdentityModule below, once both services exist.
export function createDriverAuthModule(
  dataSource: DataSource,
  deps: {
    driverRepository: DriverRepository;
    driverTenantRelationRepository: DriverTenantRelationRepository;
    organizationService: OrganizationService;
    otpService: OtpService;
  },
) {
  const driverSessionRepository = new DriverSessionRepository(dataSource);
  const service = new DriverAuthService(
    deps.driverRepository,
    deps.driverTenantRelationRepository,
    driverSessionRepository,
    deps.organizationService,
    deps.otpService,
  );

  return { service, driverSessionRepository };
}

// The driver's own (tenant-independent) identity layer — login, self-registration, and
// cross-tenant relation management. Built after driverAuth (registerSelf issues sessions through
// driverAuthService.issueIdentitySession) and after masters/notifications exist (requestJoin/
// respondToInvite notify fleet-owner staff via notifyByType). Also builds the merged
// DriverAuthController/routers: login, self-registration, and relation management are all entry
// points into this one identity domain, so they share a controller and router pair instead of
// separate driver-registration/driver-relations modules.
export function createDriverIdentityModule(
  dataSource: DataSource,
  deps: {
    driverRepository: DriverRepository;
    driverTenantRelationRepository: DriverTenantRelationRepository;
    dlVerificationClient: DlVerificationClient;
    otpService: OtpService;
    storageService: StorageService;
    organizationService: OrganizationService;
    driverAuthService: DriverAuthService;
    auditService: AuditService;
    notifyByType: NotifyByType;
    idfyClient: IdfyClient;
  },
) {
  const service = new DriverIdentityService(
    deps.driverRepository,
    deps.driverTenantRelationRepository,
    dataSource,
    deps.dlVerificationClient,
    deps.otpService,
    deps.storageService,
    deps.organizationService,
    deps.driverAuthService,
    deps.auditService,
    deps.notifyByType,
    deps.idfyClient,
  );

  const accountService = new DriverAccountService(
    deps.driverRepository,
    deps.driverTenantRelationRepository,
    new DriverSessionRepository(dataSource),
    dataSource,
    deps.auditService,
    deps.notifyByType,
  );

  const authController = new DriverAuthController(
    deps.driverAuthService,
    service,
    deps.organizationService,
    deps.storageService,
    accountService,
  );
  const authPublicRouter = createDriverAuthPublicRoutes(authController);
  // requireTenant: false — logout/device-token/select-relation/relations/* must also work from an
  // identity-scoped session (a registered driver with no active tenant relation yet).
  const authProtectedRouter = createDriverAuthProtectedRoutes(
    authController,
    createDriverAuth(deps.driverRepository, deps.driverTenantRelationRepository, {
      requireTenant: false,
    }),
  );

  return { service, authPublicRouter, authProtectedRouter };
}

// The driver-app self-service layer — built last, after `loads` exists, since "my loads" reads
// loads.LoadService directly (no repository of its own — see driver-portal.controller.ts). Same
// "consumer takes producer services directly" pattern dashboards/index.ts already uses.
// storageService backs the driver's own upload handshake (requestUploadUrl/confirmUpload) — the
// same instance already passed into createDriverModule above. loadService also backs "Report An
// Issue" (reportMyIssue). Tenant-scoped (requireTenant: true) for every route except GET /me,
// which also accepts an identity-access token (requireTenant: false) — see
// driver-portal.routes.ts's comment.
export function createDriverPortalModule(deps: {
  dataSource: DataSource;
  driverRepository: DriverRepository;
  driverTenantRelationRepository: DriverTenantRelationRepository;
  driverService: DriverService;
  organizationService: OrganizationService;
  loadService: LoadService;
  storageService: StorageService;
  notificationsService: NotificationsService;
}) {
  const driverPortalService = new DriverPortalService(
    deps.driverService,
    deps.driverRepository,
    deps.driverTenantRelationRepository,
    deps.organizationService,
    deps.loadService,
    deps.notificationsService,
    new RedisTrackingEtaReader(deps.dataSource),
    deps.storageService,
  );
  const controller = new DriverPortalController(
    driverPortalService,
    deps.driverService,
    deps.loadService,
    deps.storageService,
  );
  const router = createDriverPortalRoutes(
    controller,
    createDriverAuth(deps.driverRepository, deps.driverTenantRelationRepository),
    createDriverAuth(deps.driverRepository, deps.driverTenantRelationRepository, {
      requireTenant: false,
    }),
  );

  return { router };
}
