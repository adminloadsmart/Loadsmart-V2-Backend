import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import { OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { registry, TAGS } from './core';
import { registerAuthOpenApi } from '../../modules/auth/auth.openapi';
import { registerOrganizationOnboardingOpenApi } from '../../modules/organization/organization.openapi';
import { registerRoleOpenApi } from '../../modules/roles/role.openapi';
import { registerMastersOpenApi } from '../../modules/masters/masters.openapi';
import { registerTripImportOpenApi } from '../../modules/tracking/trip-import/trip-import.openapi';
import { registerAdminOpenApi } from '../../modules/admin/admin.openapi';
import { registerDashboardsOpenApi } from '../../modules/dashboards/dashboards.openapi';
import { registerCustomersOpenApi } from '../../modules/customers/customer.openapi';
import { registerStorageOpenApi } from '../../modules/storage/storage.openapi';
import { registerLoadsOpenApi } from '../../modules/loads/core/loads.openapi';
import { registerLoadSourcingOpenApi } from '../../modules/loads/sourcing/load-sourcing.openapi';
import { registerLoadPostingOpenApi } from '../../modules/loads/load-posting/load-posting.openapi';
import { registerLoadDocumentOpenApi } from '../../modules/loads/documents/load-document.openapi';
import { registerLoadsmartOpenApi } from '../../modules/loadsmart-ops/loadsmart.openapi';
import { registerSettingsOpenApi } from '../../modules/settings/settings.openapi';
import { registerBlacklistOpenApi } from '../../modules/blacklist/blacklist.openapi';
import { registerSentLogOpenApi } from '../../modules/messaging/sent-log/sent-log.openapi';
import { registerLoadCallOpenApi } from '../../modules/loads/calls/load-call.openapi';
import { registerBrokerOpenApi } from '../../modules/brokers/broker.openapi';
import { registerShipperAnalyticsOpenApi } from '../../modules/analytics/shipper/shipper-analytics.openapi';
import { registerFleetAnalyticsOpenApi } from '../../modules/analytics/fleet-analytics/fleet-analytics.openapi';
import { registerDriverAnalyticsOpenApi } from '../../modules/analytics/driver-analytics/driver-analytics.openapi';
import { registerNotificationsOpenApi } from '../../modules/notifications/notifications.openapi';
import { registerDriverAuthOpenApi } from '../../modules/driver/auth/driver-auth.openapi';
import { registerDriverPortalOpenApi } from '../../modules/driver/portal/driver-portal.openapi';
import { registerMaintenanceOpenApi } from '../../modules/maintenance/maintenance.openapi';
import { registerPlacesOpenApi } from '../../modules/places/places.openapi';
import { registerGeofencesOpenApi } from '../../modules/geofences/geofences.openapi';
import { registerDemoRequestsOpenApi } from '../../modules/demo-requests/demo-requests.openapi';

/**
 * Builds the OpenAPI document (once, cached) and serves it as Swagger UI. Mounted only
 * outside production — see app.ts. The only export used elsewhere is `createDocsRouter`.
 */

// Bump manually alongside meaningful API surface changes. Not read from package.json:
// that import would resolve outside tsconfig.json's rootDir ("src") and fail `tsc -p tsconfig.json`.
const API_VERSION = '0.1.0';

let cached: ReturnType<OpenApiGeneratorV31['generateDocument']> | undefined;

/**
 * The exhaustive list of what's currently documented — auth, organization, roles, masters,
 * admin, and notifications are the only modules with real routes/validators today. Explicit
 * calls (not side-effect imports) so a module that's forgotten here is a visible missing line,
 * not a silently empty tag in the UI. registerOrganizationOnboardingOpenApi stays under
 * TAGS.AUTH (not its own tag/entry below) since its routes are still mounted at /auth — see
 * organization.openapi.ts.
 * Future module: add its `register<Name>OpenApi(registry)` call here + a tag below.
 */
function getOpenApiDocument() {
  if (!cached) {
    registerAuthOpenApi(registry);
    registerOrganizationOnboardingOpenApi(registry);
    registerRoleOpenApi(registry);
    registerMastersOpenApi(registry);
    registerTripImportOpenApi(registry);
    registerAdminOpenApi(registry);
    registerDashboardsOpenApi(registry);
    registerCustomersOpenApi(registry);
    registerStorageOpenApi(registry);
    registerLoadsOpenApi(registry);
    registerLoadSourcingOpenApi(registry);
    registerLoadPostingOpenApi(registry);
    registerLoadDocumentOpenApi(registry);
    registerLoadsmartOpenApi(registry);
    registerSettingsOpenApi(registry);
    registerBlacklistOpenApi(registry);
    registerSentLogOpenApi(registry);
    registerLoadCallOpenApi(registry);
    registerBrokerOpenApi(registry);
    registerShipperAnalyticsOpenApi(registry);
    registerFleetAnalyticsOpenApi(registry);
    registerDriverAnalyticsOpenApi(registry);
    registerNotificationsOpenApi(registry);
    registerDriverAuthOpenApi(registry);
    registerDriverPortalOpenApi(registry);
    registerMaintenanceOpenApi(registry);
    registerPlacesOpenApi(registry);
    registerGeofencesOpenApi(registry);
    registerDemoRequestsOpenApi(registry);

    cached = new OpenApiGeneratorV31(registry.definitions).generateDocument({
      openapi: '3.1.0',
      info: {
        title: 'Loadsmart API',
        version: API_VERSION,
        description:
          'Multi-tenant logistics/fleet SaaS API. Every route requires a bearer JWT unless explicitly marked public.',
      },
      tags: [
        { name: TAGS.AUTH, description: 'Signup, login, session, and organization management' },
        { name: TAGS.ROLES, description: 'Role assignment and permission grants for users' },
        {
          name: TAGS.MASTERS,
          description:
            'Vehicles, drivers, loading points, documents, verifications, and fleet-driver links',
        },
        {
          name: TAGS.ADMIN,
          description: 'Platform-admin operations on organizations (status, document verification)',
        },
        {
          name: TAGS.DASHBOARDS,
          description: 'Cross-module read models for fleet dashboards (fleet activity summary)',
        },
        {
          name: TAGS.ANALYTICS,
          description: 'All-time shipper analytics read models',
        },
        { name: TAGS.CUSTOMERS, description: 'Tenant customer management' },
        {
          name: TAGS.STORAGE,
          description:
            'Presigned S3 uploads/downloads: generate an upload URL, confirm completion, and fetch a file plus its download URL',
        },
        {
          name: TAGS.LOADS,
          description:
            'Requisition → Dispatch Planning → Load Assignment → Loading & Documents → Tracking → E-POD → Advance/Balance Payment',
        },
        {
          name: TAGS.NOTIFICATIONS,
          description:
            'List and view the caller’s own notifications (in-app record of every email/SMS/push/WhatsApp sent to them) and mark them read — sending itself is done in-process by other services, not over HTTP. Also: org-wide notification channel preferences ("Choose how your team gets alerted") under /preferences — org_admin manages which channels are on per notification type, any org member can view them.',
        },
        {
          name: TAGS.DRIVER_AUTH,
          description:
            'Driver-app login (phone + OTP only), self-registration, session management, and cross-tenant relation management (a driver profile is global and can be linked, with mutual approval, to more than one fleet owner) — a separate identity domain from TAGS.AUTH, not auth.users/roles. See docs/driver-auth.md.',
        },
        {
          name: TAGS.DRIVER_PORTAL,
          description:
            'Driver-app self-service: the caller’s own profile, operational status, trip metrics, and assigned loads. Authenticated with a driver-access token, not the staff/org bearer token.',
        },
        {
          name: TAGS.MAINTENANCE,
          description:
            'Own-fleet workshop (FMS-MNT-000): headlines, service due, breakdowns (take a truck out of / back into dispatch), tyres, EV batteries and job history.',
        },
        {
          name: TAGS.PLACES,
          description:
            'Place lookup backed by Google Places: search any place by text, then fetch its full details (address, coordinates, city/state/pin) by placeId',
        },
        {
          name: TAGS.GEOFENCES,
          description:
            'Tracking → Geofences: named circle/polygon places with alert rules, plus the location-ping endpoint that detects enter/exit and advances a load’s status at its loading/unloading point',
        },
        {
          name: TAGS.DEMO_REQUESTS,
          description: 'Public: "Book a Demo" requests from the marketing landing page',
        },
      ],
    });
  }

  return cached;
}

export function createDocsRouter(): Router {
  const router = Router();
  const document = getOpenApiDocument();

  // helmet()'s default CSP (app.ts) blocks swagger-ui-bundle.js's eval-like init code,
  // which renders as a silent blank page with no visible error. This router is dev/staging-only
  // (see the NODE_ENV gate in app.ts), so relaxing CSP just here is a scoped, low-risk
  // trade-off — every real API route keeps the strict default untouched.
  router.use((_req, res, next) => {
    res.removeHeader('Content-Security-Policy');
    // Never cache the docs: Cloudflare otherwise keeps swagger-ui-init.js at the edge for hours,
    // so staging's Swagger page showed the API as it was before a deploy. The CDN headers survive
    // express.static (which rewrites Cache-Control on the UI bundle files).
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    next();
  });

  router.get('/openapi.json', (_req, res) => {
    res.json(document);
  });

  // The page fetches the live spec from /docs/openapi.json rather than embedding it (1.3 MB) in
  // swagger-ui-init.js — what it shows is always what this server serves.
  router.use(
    '/',
    swaggerUi.serve,
    swaggerUi.setup(undefined, {
      customSiteTitle: 'Loadsmart API Docs',
      swaggerUrl: '/docs/openapi.json',
      swaggerOptions: { persistAuthorization: true },
    }),
  );

  return router;
}
