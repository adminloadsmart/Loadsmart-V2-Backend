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

/** Env keys naming the MSG91 template of a load-flow WhatsApp notification (LS_N_…). */
// The load-flow spec's message families (docs/load-flow-notifications-spec.md): LS_N_…, and the ones
// added in review (MEMO_02, BID_T1, PLC_01…). MSG91_WHATSAPP_TEMPLATE_<registry key>.
const MSG91_LOAD_TEMPLATE_ENV_PREFIXES = [
  'LS_N_',
  'MEMO_',
  'BID_',
  'PLC_',
  'NEG_',
  'LSB_',
  'IND_',
].map((family) => `MSG91_WHATSAPP_TEMPLATE_${family}`);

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
  // Throttles POST /drivers/verify-dl — it fans out to IDfy's paid Sarathi lookup.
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
  // MSG91's Flow API template id for transactional/notification SMS (SmsChannel) — a separate
  // DLT-approved template from msg91SmsTemplateOtp (the login/signup OTP SMS).
  // Optional: SmsChannel throws a clear per-delivery error when unset instead of crashing the
  // server, same "fails loudly but doesn't crash boot" contract as msg91AuthKey/idfyApiKey.
  msg91NotificationTemplateId: process.env.MSG91_NOTIFICATION_TEMPLATE_ID || undefined,
  // MSG91's WhatsApp Business API (WhatsappChannel) — a Meta-approved template, provisioned on
  // the MSG91/WhatsApp Business dashboard, not composed in code (see Msg91Client.sendWhatsapp).
  // Optional, same "fails loudly but doesn't crash boot" contract as the MSG91 vars above.
  msg91WhatsappIntegratedNumber: process.env.MSG91_WHATSAPP_INTEGRATED_NUMBER || undefined,
  msg91WhatsappNamespace: process.env.MSG91_WHATSAPP_NAMESPACE || undefined,
  msg91WhatsappTemplateName: process.env.MSG91_WHATSAPP_TEMPLATE_NAME || undefined,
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
  // Per-notification-type MSG91 templates (see catalog/notification-catalog.ts's `templates`) —
  // LS_N_0001 "account approved". Optional until provisioned on the MSG91 dashboard.
  msg91WhatsappTemplateOrgApproved: process.env.MSG91_WHATSAPP_TEMPLATE_ORG_APPROVED || undefined,
  msg91SmsTemplateOrgApproved: process.env.MSG91_SMS_TEMPLATE_ORG_APPROVED || undefined,
  msg91EmailTemplateOrgApproved: process.env.MSG91_EMAIL_TEMPLATE_ORG_APPROVED || undefined,
  // LS_N_0029 "tracking signal lost" (WhatsApp: first_name, vehicle_no, time_since,
  // last_location + an "Open load" button) and LS_N_0030 "delivery will be late" (WhatsApp:
  // first_name, load_code, consignee, delay, revised_eta; DLT SMS: load code, revised ETA).
  msg91WhatsappTemplateTrackingSignalLost:
    process.env.MSG91_WHATSAPP_TEMPLATE_TRACKING_SIGNAL_LOST || undefined,
  msg91WhatsappTemplateDeliveryLate: process.env.MSG91_WHATSAPP_TEMPLATE_DELIVERY_LATE || undefined,
  msg91SmsTemplateDeliveryLate: process.env.MSG91_SMS_TEMPLATE_DELIVERY_LATE || undefined,
  // LS_N_0008 login OTP — optional WhatsApp copy of the same code (Meta-approved template whose
  // {{1}} is the OTP). Unset = SMS only, exactly as before.
  // TEMPORARY: mounts POST /v1/notifications/test/trigger-all (modules/notifications/test-trigger.ts)
  // — only when this is 'true' AND NODE_ENV isn't production. Never set it in production.
  notificationsTestEndpoint:
    nodeEnv !== 'production' && process.env.NOTIFICATIONS_TEST_ENDPOINT === 'true',
  msg91WhatsappTemplateOtp: process.env.MSG91_WHATSAPP_TEMPLATE_OTP || undefined,
  // Driver invite (Invitations tab's Send on WhatsApp / Resend) — Meta-approved template whose
  // {{var_1}} is the org name and {{var_2}} the driver app install link (driverAppUrl). Unset
  // (either one) = the invite goes out on push only, as before.
  msg91WhatsappTemplateDriverInvite: process.env.MSG91_WHATSAPP_TEMPLATE_DRIVER_INVITE || undefined,
  driverAppUrl: process.env.DRIVER_APP_URL?.trim() || undefined,
  // This API's public base URL (e.g. https://api.loadsmart.in). Set = the invite's {{var_2}} is a
  // tracked link (GET /v1/driver-invites/open/:token) that records the tap, then redirects to
  // driverAppUrl. Unset = the plain driverAppUrl goes out and taps aren't recorded.
  apiPublicUrl: process.env.API_PUBLIC_URL?.trim().replace(/\/+$/, '') || undefined,
  // Shared secret in the MSG91 WhatsApp delivery-report webhook URL
  // (POST /v1/webhooks/msg91/whatsapp?token=…) — MSG91 doesn't sign its webhooks. Unset = the
  // webhook rejects every call.
  msg91WebhookToken: process.env.MSG91_WEBHOOK_TOKEN || undefined,
  // LS_N_0008's DLT-approved OTP SMS template — a Flow (SMS) template with the code in ##var1##,
  // sent via Msg91Client.sendTransactional for staff signup/login (see OtpService). No fallback.
  msg91SmsTemplateOtp: process.env.MSG91_SMS_TEMPLATE_OTP || undefined,
  // LS_N_0002 "signup received, under review" (SMS + email only).
  msg91SmsTemplateSignupReceived: process.env.MSG91_SMS_TEMPLATE_SIGNUP_RECEIVED || undefined,
  msg91EmailTemplateSignupReceived: process.env.MSG91_EMAIL_TEMPLATE_SIGNUP_RECEIVED || undefined,
  // LS_N_0003 "more information needed" — a KYC document couldn't be verified (SMS + email only).
  msg91SmsTemplateDocumentPending: process.env.MSG91_SMS_TEMPLATE_DOCUMENT_PENDING || undefined,
  msg91EmailTemplateDocumentPending: process.env.MSG91_EMAIL_TEMPLATE_DOCUMENT_PENDING || undefined,
  // LS_N_0004 "account not approved" (email only).
  msg91EmailTemplateOrgNotApproved: process.env.MSG91_EMAIL_TEMPLATE_ORG_NOT_APPROVED || undefined,
  // LS_N_0005 "team member invited" (SMS + email) and LS_N_0006 "your access changed" (email).
  msg91SmsTemplateTeamInvite: process.env.MSG91_SMS_TEMPLATE_TEAM_INVITE || undefined,
  msg91EmailTemplateTeamInvite: process.env.MSG91_EMAIL_TEMPLATE_TEAM_INVITE || undefined,
  msg91EmailTemplateAccessChanged: process.env.MSG91_EMAIL_TEMPLATE_ACCESS_CHANGED || undefined,
  // LS_N_0007 "access removed" (email, to the removed user).
  msg91EmailTemplateAccessRemoved: process.env.MSG91_EMAIL_TEMPLATE_ACCESS_REMOVED || undefined,
  // The web app's address, e.g. https://app.loadsmart.in (no trailing slash needed) — emails send
  // `cta_url` = this + the type's emailCtaPath. Unset → `cta_url` goes out empty.
  frontendBaseUrl: process.env.FRONTEND_BASE_URL?.trim().replace(/\/+$/, '') || undefined,
  // LS_N_0047 vehicle document expiring (SMS + weekly roll-up email) / LS_N_0048 expired (SMS + email).
  msg91SmsTemplateDocExpiring: process.env.MSG91_SMS_TEMPLATE_DOC_EXPIRING || undefined,
  msg91EmailTemplateDocRollup: process.env.MSG91_EMAIL_TEMPLATE_DOC_ROLLUP || undefined,
  msg91SmsTemplateDocExpired: process.env.MSG91_SMS_TEMPLATE_DOC_EXPIRED || undefined,
  msg91EmailTemplateDocExpired: process.env.MSG91_EMAIL_TEMPLATE_DOC_EXPIRED || undefined,
  // LS_N_0049 driver licence expired (SMS).
  msg91SmsTemplateDlExpired: process.env.MSG91_SMS_TEMPLATE_DL_EXPIRED || undefined,
  // LS_N_0054 driver-reported breakdown (SMS + WhatsApp).
  msg91SmsTemplateBreakdown: process.env.MSG91_SMS_TEMPLATE_BREAKDOWN || undefined,
  msg91WhatsappTemplateBreakdown: process.env.MSG91_WHATSAPP_TEMPLATE_BREAKDOWN || undefined,
  // LS_N_0056 service due soon / LS_N_0057 service overdue (SMS).
  msg91SmsTemplateServiceDue: process.env.MSG91_SMS_TEMPLATE_SERVICE_DUE || undefined,
  msg91SmsTemplateServiceOverdue: process.env.MSG91_SMS_TEMPLATE_SERVICE_OVERDUE || undefined,
  // LS_N_0060 daily morning brief (WhatsApp + email).
  msg91WhatsappTemplateDailyBrief: process.env.MSG91_WHATSAPP_TEMPLATE_DAILY_BRIEF || undefined,
  msg91EmailTemplateDailyBrief: process.env.MSG91_EMAIL_TEMPLATE_DAILY_BRIEF || undefined,
  // LS_N_0058 tyre needs attention (SMS).
  msg91SmsTemplateTyreAttention: process.env.MSG91_SMS_TEMPLATE_TYRE_ATTENTION || undefined,
  // LS_N_0016 truck and driver assigned (SMS).
  msg91SmsTemplateVehicleAssigned: process.env.MSG91_SMS_TEMPLATE_VEHICLE_ASSIGNED || undefined,
  // LS_N_0017 assignment blocked on an expired vehicle document / driver licence (SMS + WhatsApp).
  msg91SmsTemplateAssignmentCompliance:
    process.env.MSG91_SMS_TEMPLATE_ASSIGNMENT_COMPLIANCE || undefined,
  msg91WhatsappTemplateAssignmentCompliance:
    process.env.MSG91_WHATSAPP_TEMPLATE_ASSIGNMENT_COMPLIANCE || undefined,
  // LS_N_0025 e-way bill expires before delivery (SMS + WhatsApp).
  msg91SmsTemplateEwayBillExpiry: process.env.MSG91_SMS_TEMPLATE_EWAY_BILL_EXPIRY || undefined,
  msg91WhatsappTemplateEwayBillExpiry:
    process.env.MSG91_WHATSAPP_TEMPLATE_EWAY_BILL_EXPIRY || undefined,
  // LS_N_0021 vehicle not reported for loading (SMS + WhatsApp) / LS_N_0023 detention at loading
  // (WhatsApp).
  msg91SmsTemplateNotReported: process.env.MSG91_SMS_TEMPLATE_NOT_REPORTED || undefined,
  msg91WhatsappTemplateNotReported: process.env.MSG91_WHATSAPP_TEMPLATE_NOT_REPORTED || undefined,
  msg91WhatsappTemplateDetentionLoading:
    process.env.MSG91_WHATSAPP_TEMPLATE_DETENTION_LOADING || undefined,
  // LS_N_0031 vehicle reached unloading point (SMS) / LS_N_0032 detention at unloading (WhatsApp).
  msg91SmsTemplateReachedDrop: process.env.MSG91_SMS_TEMPLATE_REACHED_DROP || undefined,
  msg91WhatsappTemplateDetentionUnloading:
    process.env.MSG91_WHATSAPP_TEMPLATE_DETENTION_UNLOADING || undefined,
  // LS_N_0034 shortage or damage recorded (email) / LS_N_0037 driver reported a problem (SMS +
  // WhatsApp) / LS_N_0038 POD uploaded (SMS + email).
  msg91EmailTemplateShortageRecorded:
    process.env.MSG91_EMAIL_TEMPLATE_SHORTAGE_RECORDED || undefined,
  msg91SmsTemplateDriverProblem: process.env.MSG91_SMS_TEMPLATE_DRIVER_PROBLEM || undefined,
  msg91WhatsappTemplateDriverProblem:
    process.env.MSG91_WHATSAPP_TEMPLATE_DRIVER_PROBLEM || undefined,
  msg91SmsTemplatePodUploaded: process.env.MSG91_SMS_TEMPLATE_POD_UPLOADED || undefined,
  msg91EmailTemplatePodUploaded: process.env.MSG91_EMAIL_TEMPLATE_POD_UPLOADED || undefined,
  // LS_N_0039 POD still pending (WhatsApp).
  msg91WhatsappTemplatePodPending: process.env.MSG91_WHATSAPP_TEMPLATE_POD_PENDING || undefined,
  // The loadsmart-tracking service's REST API (e.g. http://localhost:4100) — LS_N_0025/0026 read a
  // load's ETA from it. Optional: unset means no ETA (the notifications still go out without it).
  trackingApiUrl: process.env.TRACKING_API_URL || undefined,
  // Firebase Cloud Messaging — push notifications (PushChannel). Optional: the app boots fine
  // without these; PushChannel throws a clear per-delivery error instead of crashing the server
  // or silently no-op-ing.
  firebaseProjectId: process.env.FIREBASE_PROJECT_ID || undefined,
  firebaseClientEmail: process.env.FIREBASE_CLIENT_EMAIL || undefined,
  firebasePrivateKey: process.env.FIREBASE_PRIVATE_KEY || undefined,
  // WhatsApp to brokers/transporters/shippers about loads (modules/messaging), through MSG91 (the
  // MSG91_AUTH_KEY / MSG91_WHATSAPP_INTEGRATED_NUMBER / MSG91_WHATSAPP_NAMESPACE above; webhook
  // token MSG91_WEBHOOK_TOKEN). Approved MSG91 template name per load-flow notification id, e.g.
  // MSG91_WHATSAPP_TEMPLATE_LS_N_0105=ls_n_0105_rate_request_lane →
  // { LS_N_0105: 'ls_n_0105_rate_request_lane' }. The target-price rate offer is
  // MSG91_WHATSAPP_TEMPLATE_LS_N_0105_RATE_OFFER=ls_n_0105 (keys renamed 27 Nov 2026).
  // Unset = that template isn't approved yet (the send is logged as suppressed).
  msg91WhatsappLoadTemplateNames: Object.fromEntries(
    Object.entries(process.env)
      .filter(
        ([key, value]) =>
          MSG91_LOAD_TEMPLATE_ENV_PREFIXES.some((prefix) => key.startsWith(prefix)) &&
          Boolean(value?.trim()),
      )
      .map(([key, value]) => [key.slice('MSG91_WHATSAPP_TEMPLATE_'.length), value!.trim()]),
  ) as Record<string, string>,
  whatsappTemplateLanguage: process.env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || 'en',
};
