// src/config/env.ts
import dotenv from 'dotenv';
dotenv.config();

function required(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

function numberWithDefault(key: string, defaultValue: number): number {
  const val = process.env[key];
  return val ? Number(val) : defaultValue;
}

const nodeEnv = process.env.NODE_ENV ?? 'development';
const jwtSecret = required('JWT_SECRET');
const corsOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:3000')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
// Express 'trust proxy': how req.ip is read behind a load balancer. Unset → false (req.ip is the
// socket peer — right for local dev, but behind a proxy every client looks like the proxy and
// all per-IP limits collapse into one). A number is a hop count; any other value (e.g.
// "loopback", a CIDR list) is passed to Express as-is.
const trustProxyRaw = process.env.TRUST_PROXY?.trim();
const trustProxy: boolean | number | string =
  !trustProxyRaw || trustProxyRaw === 'false'
    ? false
    : trustProxyRaw === 'true'
      ? true
      : /^\d+$/.test(trustProxyRaw)
        ? Number(trustProxyRaw)
        : trustProxyRaw;
const MIN_JWT_SECRET_LENGTH = 32;
if (jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
  const message = `JWT_SECRET is only ${jwtSecret.length} chars — should be at least ${MIN_JWT_SECRET_LENGTH} for a symmetric HMAC secret`;
  // Hard-fail in production; warn everywhere else so short dev/local secrets keep working.
  if (nodeEnv === 'production') {
    throw new Error(message);
  }
  console.warn(`⚠ ${message}`);
}

export const env = {
  nodeEnv,
  port: Number(process.env.PORT ?? 4000),
  corsOrigins,
  trustProxy,
  databaseUrl: required('DATABASE_URL'),
  jwtSecret,
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  // The tracking service's Redis (ETA/distance-left for the driver app's Home screen). Unset = off.
  trackingRedisUrl: process.env.TRACKING_REDIS_URL || undefined,
  accessTokenTtlSeconds: numberWithDefault('ACCESS_TOKEN_TTL_SECONDS', 15 * 60),
  refreshTokenTtlMs: numberWithDefault('REFRESH_TOKEN_TTL_MS', 30 * 24 * 60 * 60 * 1000),
  signupOtpTtlSeconds: numberWithDefault('SIGNUP_OTP_TTL_SECONDS', 600),
  loginOtpTtlSeconds: numberWithDefault('LOGIN_OTP_TTL_SECONDS', 600),
  loginOtpResendCooldownSeconds: numberWithDefault('LOGIN_OTP_RESEND_COOLDOWN_SECONDS', 30),
  // LS_N_0008 throttle, applied to every OTP request (staff signup/login, driver login) by
  // shared/services/otp.service.ts — separately per phone number and per client IP (req.ip, the
  // same key the existing per-IP rate limiter uses): more than OTP_REQUEST_LIMIT_MAX requests
  // within OTP_REQUEST_LIMIT_WINDOW_SECONDS locks that phone/IP out of OTP requests for
  // OTP_REQUEST_LOCKOUT_SECONDS. Sheet defaults: 3 in 15 minutes, then a 30-minute cool-off.
  otpRequestLimitMax: numberWithDefault('OTP_REQUEST_LIMIT_MAX', 3),
  otpRequestLimitWindowSeconds: numberWithDefault('OTP_REQUEST_LIMIT_WINDOW_SECONDS', 15 * 60),
  otpRequestLockoutSeconds: numberWithDefault('OTP_REQUEST_LOCKOUT_SECONDS', 30 * 60),
  userExistsCacheTtlSeconds: numberWithDefault('USER_EXISTS_CACHE_TTL_SECONDS', 30),
  permissionsVersionCacheTtlSeconds: numberWithDefault('PERMISSIONS_VERSION_CACHE_TTL_SECONDS', 30),
  // Driver-app auth — a separate identity domain from auth.users (see docs/driver-auth.md), with
  // its own TTLs so they can be tuned independently of the staff/org values above.
  driverAccessTokenTtlSeconds: numberWithDefault('DRIVER_ACCESS_TOKEN_TTL_SECONDS', 15 * 60),
  driverRefreshTokenTtlMs: numberWithDefault(
    'DRIVER_REFRESH_TOKEN_TTL_MS',
    30 * 24 * 60 * 60 * 1000,
  ),
  driverLoginOtpTtlSeconds: numberWithDefault('DRIVER_LOGIN_OTP_TTL_SECONDS', 600),
  driverLoginOtpResendCooldownSeconds: numberWithDefault(
    'DRIVER_LOGIN_OTP_RESEND_COOLDOWN_SECONDS',
    30,
  ),
  // Short-lived — just long enough for the client to render a tenant picker and post the choice
  // back; see driver-auth.service.ts's requestOtp/verifyOtp/selectTenant.
  driverTenantSelectTtlSeconds: numberWithDefault('DRIVER_TENANT_SELECT_TTL_SECONDS', 5 * 60),
  // Receiver-code endpoint at E-POD time — see LoadService.sendPodReceiverCode.
  podReceiverOtpRequestRateLimitMax: numberWithDefault('POD_RECEIVER_OTP_RATE_LIMIT_MAX', 10),
  podReceiverOtpRequestRateLimitWindowSeconds: numberWithDefault(
    'POD_RECEIVER_OTP_RATE_LIMIT_WINDOW_SECONDS',
    300,
  ),
  driverLoginOtpRequestRateLimitMax: numberWithDefault(
    'DRIVER_LOGIN_OTP_REQUEST_RATE_LIMIT_MAX',
    20,
  ),
  driverLoginOtpRequestRateLimitWindowSeconds: numberWithDefault(
    'DRIVER_LOGIN_OTP_REQUEST_RATE_LIMIT_WINDOW_SECONDS',
    300,
  ),
  driverLoginOtpVerifyRateLimitMax: numberWithDefault('DRIVER_LOGIN_OTP_VERIFY_RATE_LIMIT_MAX', 20),
  driverLoginOtpVerifyRateLimitWindowSeconds: numberWithDefault(
    'DRIVER_LOGIN_OTP_VERIFY_RATE_LIMIT_WINDOW_SECONDS',
    300,
  ),
  // Per-IP request throttles on the unauthenticated auth endpoints — defense-in-depth alongside
  // the (email, ip)-scoped login lockout and the per-phone OTP attempt cap.
  loginRateLimitMax: numberWithDefault('LOGIN_RATE_LIMIT_MAX', 20),
  loginRateLimitWindowSeconds: numberWithDefault('LOGIN_RATE_LIMIT_WINDOW_SECONDS', 300),
  loginOtpRequestRateLimitMax: numberWithDefault('LOGIN_OTP_REQUEST_RATE_LIMIT_MAX', 20),
  loginOtpRequestRateLimitWindowSeconds: numberWithDefault(
    'LOGIN_OTP_REQUEST_RATE_LIMIT_WINDOW_SECONDS',
    300,
  ),
  loginOtpVerifyRateLimitMax: numberWithDefault('LOGIN_OTP_VERIFY_RATE_LIMIT_MAX', 20),
  loginOtpVerifyRateLimitWindowSeconds: numberWithDefault(
    'LOGIN_OTP_VERIFY_RATE_LIMIT_WINDOW_SECONDS',
    300,
  ),
  verifyOtpRateLimitMax: numberWithDefault('VERIFY_OTP_RATE_LIMIT_MAX', 20),
  verifyOtpRateLimitWindowSeconds: numberWithDefault('VERIFY_OTP_RATE_LIMIT_WINDOW_SECONDS', 300),
  signupRateLimitMax: numberWithDefault('SIGNUP_RATE_LIMIT_MAX', 20),
  signupRateLimitWindowSeconds: numberWithDefault('SIGNUP_RATE_LIMIT_WINDOW_SECONDS', 300),
  awsRegion: required('AWS_REGION'),
  s3Bucket: required('S3_BUCKET'),
  s3AccessKeyId: required('S3_ACCESS_KEY_ID'),
  s3SecretAccessKey: required('S3_SECRET_ACCESS_KEY'),
  // Throttles POST /drivers/verify-dl — it fans out to a ULIP SARATHI lookup.
  driverVerifyDlRateLimitMax: numberWithDefault('DRIVER_VERIFY_DL_RATE_LIMIT_MAX', 3),
  driverVerifyDlRateLimitWindowSeconds: numberWithDefault(
    'DRIVER_VERIFY_DL_RATE_LIMIT_WINDOW_SECONDS',
    60,
  ),
  // Google Maps Places API (GooglePlacesClient) — powers the places search/details lookup. Optional:
  // the lookup endpoints fail loudly per-request when the key is unset instead of crashing boot.
  googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || undefined,
  googleMapsBaseUrl: process.env.GOOGLE_MAPS_BASE_URL || 'https://maps.googleapis.com',
  // Throttles GET /places/search and /places/:placeId — each call is a paid Google request.
  locationLookupRateLimitMax: numberWithDefault('LOCATION_LOOKUP_RATE_LIMIT_MAX', 20),
  locationLookupRateLimitWindowSeconds: numberWithDefault(
    'LOCATION_LOOKUP_RATE_LIMIT_WINDOW_SECONDS',
    300,
  ),
  // IDfy `verify_with_source` credentials (bank-account verification; the licence check no longer
  // uses IDfy). Optional — the app runs fine without them.
  idfyApiKey: process.env.IDFY_API_KEY || undefined,
  idfyAccountId: process.env.IDFY_ACCOUNT_ID || undefined,
  idfyBaseUrl: process.env.IDFY_BASE_URL || 'https://eve.idfy.com',
  // Fixed per this account's IDfy workspace setup, not generated per call.
  idfyTaskId: process.env.IDFY_TASK_ID || undefined,
  idfyGroupId: process.env.IDFY_GROUP_ID || undefined,
  // IDfy's GST lookup allows one call per window, account-wide: the 'gst-verification' worker's
  // limiter and the drawer's Verify button share this window (modules/masters/gst/gst-rate-gate.ts).
  gstVerificationRateLimitMs: numberWithDefault('GST_VERIFICATION_RATE_LIMIT_MS', 120_000),
  // Background VAHAN checks of bulk-imported trucks ('vahan-verification' worker, VahanIpRateGate):
  // one ULIP lookup per window per client IP, across every API instance.
  vahanVerificationRateLimitMs: numberWithDefault('VAHAN_VERIFICATION_RATE_LIMIT_MS', 120_000),
  // Jobs the 'vahan-verification' worker runs at once — roughly how many IP lanes progress in
  // parallel; a job whose lane is busy is re-delayed rather than holding a slot.
  vahanVerificationConcurrency: numberWithDefault('VAHAN_VERIFICATION_CONCURRENCY', 10),
  // Background SARATHI licence checks of bulk-imported drivers ('sarathi-verification' worker): one
  // ULIP lookup per window per client IP, across every API instance.
  sarathiVerificationRateLimitMs: numberWithDefault('SARATHI_VERIFICATION_RATE_LIMIT_MS', 120_000),
  sarathiVerificationConcurrency: numberWithDefault('SARATHI_VERIFICATION_CONCURRENCY', 10),
  // ULIP (DPIIT) VAHAN vehicle lookup (UlipClient). Optional: POST /vehicles/verify-vahan fails
  // loudly per-request when the credentials are unset instead of crashing boot. ULIP only accepts
  // whitelisted server IPs, so this only works from a deployed environment.
  ulipBaseUrl: process.env.ULIP_BASE_URL || 'https://www.ulip.dpiit.gov.in/ulip/v1.0.0',
  ulipUsername: process.env.ULIP_USERNAME || undefined,
  ulipPassword: process.env.ULIP_PASSWORD || undefined,
  // Throttles POST /vehicles/verify-vahan — each call is a ULIP lookup.
  vehicleVerifyVahanRateLimitMax: numberWithDefault('VEHICLE_VERIFY_VAHAN_RATE_LIMIT_MAX', 5),
  vehicleVerifyVahanRateLimitWindowSeconds: numberWithDefault(
    'VEHICLE_VERIFY_VAHAN_RATE_LIMIT_WINDOW_SECONDS',
    60,
  ),
  // MSG91's OTP API (Msg91Client) — generates and verifies signup/login OTPs; we never see the
  // code ourselves. Left optional so the app still boots without them: auth.service.ts falls
  // back to a fixed dev-only OTP outside production when these aren't set (see
  // auth.constants.ts's useDevOtpBypass).
  msg91AuthKey: process.env.MSG91_AUTH_KEY || undefined,
  msg91BaseUrl: process.env.MSG91_BASE_URL || 'https://control.msg91.com',
  // 'true' = skip MSG91 notification SMS/WhatsApp to test numbers (MSG91_SKIPPED_PHONE_PREFIX,
  // 88888…). Off unless set: every number gets everything. The login/signup OTP is sent either way.
  msg91SkipTestNumbers: process.env.MSG91_SKIP_TEST_NUMBERS === 'true',
  // Template ids/names (MSG91 SMS Flow, email, WhatsApp) are NOT env vars: they live in
  // notifications.notification_templates, keyed by their old env var names — see
  // modules/notifications/templates/template-ids.ts.
  // MSG91's WhatsApp Business API (WhatsappChannel) — a Meta-approved template, provisioned on
  // the MSG91/WhatsApp Business dashboard, not composed in code (see Msg91Client.sendWhatsapp).
  // Optional, same "fails loudly but doesn't crash boot" contract as the MSG91 vars above.
  msg91WhatsappIntegratedNumber: process.env.MSG91_WHATSAPP_INTEGRATED_NUMBER || undefined,
  msg91WhatsappNamespace: process.env.MSG91_WHATSAPP_NAMESPACE || undefined,
  // MSG91's WhatsApp send API lives on a different host (api.msg91.com) from the rest of their
  // v5 API (msg91BaseUrl/control.msg91.com) — see Msg91Client.sendWhatsapp.
  msg91WhatsappBaseUrl: process.env.MSG91_WHATSAPP_BASE_URL || 'https://api.msg91.com',
  // MSG91 Email API (EmailChannel) — sends from a domain verified on the MSG91 dashboard, using a
  // template created there. Optional, same "fails loudly but doesn't crash boot" contract.
  msg91EmailDomain: process.env.MSG91_EMAIL_DOMAIN || undefined,
  msg91EmailFrom: process.env.MSG91_EMAIL_FROM || undefined,
  msg91EmailFromName: process.env.MSG91_EMAIL_FROM_NAME || 'Loadsmart',
  // Optional reply-to for notification emails (e.g. a monitored sales/support inbox) — LS_N_0004
  // asks the applicant to "reply to this mail". Unset = no reply-to, replies go to MSG91_EMAIL_FROM.
  msg91EmailReplyTo: process.env.MSG91_EMAIL_REPLY_TO || undefined,
  // LS_N_0128's Get driver app button: the Loadsmart driver app's Google Play package id
  // (play.google.com/store/apps/details?id=…). The driver app team will share the real id; the
  // placeholder keeps the button valid until then.
  driverAppPackageId: process.env.DRIVER_APP_PACKAGE_ID || 'in.loadsmart.driver',
  // TEMPORARY: mounts POST /v1/notifications/test/trigger-all (modules/notifications/test-trigger.ts)
  // — only when this is 'true' AND NODE_ENV isn't production. Never set it in production.
  notificationsTestEndpoint:
    nodeEnv !== 'production' && process.env.NOTIFICATIONS_TEST_ENDPOINT === 'true',
  // Driver app install link — {{var_2}} of the driver invite WhatsApp template
  // (MSG91_WHATSAPP_TEMPLATE_DRIVER_INVITE). Unset = the invite goes out on push only.
  driverAppUrl: process.env.DRIVER_APP_URL?.trim() || undefined,
  // This API's public base URL (e.g. https://api.loadsmart.in). Set = the invite's {{var_2}} is a
  // tracked link (GET /v1/driver-invites/open/:token) that records the tap, then redirects to
  // driverAppUrl. Unset = the plain driverAppUrl goes out and taps aren't recorded.
  apiPublicUrl: process.env.API_PUBLIC_URL?.trim().replace(/\/+$/, '') || undefined,
  // Shared secret in the MSG91 WhatsApp delivery-report webhook URL
  // (POST /v1/webhooks/msg91/whatsapp?token=…) — MSG91 doesn't sign its webhooks. Unset = the
  // webhook rejects every call.
  msg91WebhookToken: process.env.MSG91_WEBHOOK_TOKEN || undefined,
  // The web app's address, e.g. https://app.loadsmart.in (no trailing slash needed) — emails send
  // `cta_url` = this + the type's emailCtaPath. Unset → `cta_url` goes out empty.
  frontendBaseUrl: process.env.FRONTEND_BASE_URL?.trim().replace(/\/+$/, '') || undefined,
  // The super-admin console's address — the login link in a team member's password email. Falls
  // back to the web app's when unset.
  adminConsoleBaseUrl: process.env.ADMIN_CONSOLE_BASE_URL?.trim().replace(/\/+$/, '') || undefined,
  // The loadsmart-tracking service's REST API (e.g. http://localhost:4100) — LS_N_0025/0026 read a
  // load's ETA from it. Optional: unset means no ETA (the notifications still go out without it).
  trackingApiUrl: process.env.TRACKING_API_URL || undefined,
  // Firebase Cloud Messaging — push notifications (PushChannel). Optional: the app boots fine
  // without these; PushChannel throws a clear per-delivery error instead of crashing the server
  // or silently no-op-ing.
  firebaseProjectId: process.env.FIREBASE_PROJECT_ID || undefined,
  firebaseClientEmail: process.env.FIREBASE_CLIENT_EMAIL || undefined,
  firebasePrivateKey: process.env.FIREBASE_PRIVATE_KEY || undefined,
  // Language code sent with every load-flow WhatsApp template.
  whatsappTemplateLanguage: process.env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || 'en',
};
