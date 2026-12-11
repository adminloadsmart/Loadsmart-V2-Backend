import { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { authValidators } from './auth.validators';
import { API_VERSION_PREFIX } from '../../shared/constants/api';
import {
  TAGS,
  authenticated,
  SuccessResponseSchema,
  errorContent,
  json,
} from '../../shared/openapi/core';

/**
 * OpenAPI docs for the auth module: registers every route in auth.routes.ts (public +
 * protected) under the `auth` tag.
 *
 * auth.validators.ts is never imported for anything but its Zod schemas — request shapes here
 * are the literal same schema objects used by the `validate()` middleware, not redescribed.
 * Success response *bodies* aren't documented (see core.ts) — only status code + description —
 * except for the fixed `{ success: true }` shape on delete-style endpoints.
 */

const BASE = `${API_VERSION_PREFIX}/auth`; // absolute path — must match its mount in app.ts

export function registerAuthOpenApi(registry: OpenAPIRegistry): void {
  /**
   * A distinct scheme from the main bearerAuth: same transport (Authorization: Bearer <token>,
   * see signup-token.middleware.ts), but a short-lived, purpose-scoped JWT, not the access/
   * refresh pair — only valid for POST /v1/auth/verify-otp. Registered here (not core.ts) since
   * it's a concept owned entirely by this module.
   */
  const signupTokenAuth = registry.registerComponent('securitySchemes', 'signupTokenAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description:
      'The short-lived signup token returned by POST /v1/auth/signup. Send as `Authorization: Bearer <signupToken>`.',
  });
  const loginTokenAuth = registry.registerComponent('securitySchemes', 'loginTokenAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description:
      'The short-lived login token returned by POST /v1/auth/login/otp/request. Send as `Authorization: Bearer <loginToken>`.',
  });

  // --- Public ---

  registry.registerPath({
    method: 'post',
    path: `${BASE}/signup`,
    tags: [TAGS.AUTH],
    operationId: 'auth.signup',
    summary: 'Send OTP to a phone number',
    description:
      'Sends an OTP to the phone number and returns a short-lived signup token. Follow up with POST /v1/auth/verify-otp. ' +
      'Repeat calls for the same phone number are subject to a short cooldown.',
    request: { body: json(authValidators.signup.shape.body) },
    responses: {
      201: { description: 'OTP sent — { signupToken, expiresIn, message }' },
      400: { description: 'Validation failed', ...errorContent },
      429: {
        description: 'On cooldown for this phone number, or too many requests from this IP',
        ...errorContent,
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/verify-otp`,
    tags: [TAGS.AUTH],
    operationId: 'auth.verifyOtp',
    summary: 'Verify the OTP and obtain tokens',
    description:
      'Requires the signup token returned by POST /v1/auth/signup, sent via the Authorization header ' +
      '(checked by verifySignupToken before this handler runs) — not the main access/refresh pair. ' +
      'On first verification, creates the user if needed and returns onboarding state. ' +
      'Optionally send fcmToken + deviceType (and deviceInfo) to register this device for push ' +
      'notifications at the same time — see POST /v1/auth/device-token to update it later without logging in again.',
    security: [{ [signupTokenAuth.name]: [] }],
    request: { body: json(authValidators.verifyOtp.shape.body) },
    responses: {
      200: { description: 'Tokens issued — includes user summary and onboarding state' },
      400: { description: 'Validation failed', ...errorContent },
      401: {
        description:
          'Missing/invalid/expired signup token, invalid OTP, or too many incorrect attempts',
        ...errorContent,
      },
      429: { description: 'Too many requests from this IP', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/login/otp/request`,
    tags: [TAGS.AUTH],
    operationId: 'auth.requestLoginOtp',
    summary: 'Send an OTP for passwordless login',
    description:
      'Sends a short-lived OTP to an existing user and returns a purpose-scoped login token. ' +
      'Follow up with POST /v1/auth/login/otp/verify using the returned token in the Authorization header.',
    request: { body: json(authValidators.requestLoginOtp.shape.body) },
    responses: {
      200: { description: 'OTP sent — { loginToken, expiresIn, message }' },
      400: { description: 'Validation failed', ...errorContent },
      401: { description: 'Unable to send OTP for this account', ...errorContent },
      429: { description: 'Too many requests from this IP', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/login/otp/verify`,
    tags: [TAGS.AUTH],
    operationId: 'auth.verifyLoginOtp',
    summary: 'Verify the OTP and obtain tokens for login',
    description:
      'Requires the login token returned by POST /v1/auth/login/otp/request, sent via the Authorization header. ' +
      'On success, returns the normal access/refresh token pair plus the user session payload. ' +
      'Optionally send fcmToken + deviceType (and deviceInfo) to register this device for push ' +
      'notifications at the same time — see POST /v1/auth/device-token to update it later without logging in again.',
    security: [{ [loginTokenAuth.name]: [] }],
    request: { body: json(authValidators.verifyLoginOtp.shape.body) },
    responses: {
      200: {
        description:
          'Tokens issued — includes role, permissions, user summary, and onboarding state',
      },
      400: { description: 'Validation failed', ...errorContent },
      401: {
        description:
          'Missing/invalid/expired login token, invalid OTP, or too many incorrect attempts',
        ...errorContent,
      },
      403: { description: 'Organization is not active', ...errorContent },
      429: { description: 'Too many requests from this IP', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/login`,
    tags: [TAGS.AUTH],
    operationId: 'auth.login',
    summary: 'Log in with mobile number + password',
    description:
      'Traditional password-based login. Use the OTP endpoints for passwordless login. ' +
      'Optionally send fcmToken + deviceType (and deviceInfo) to register this device for push ' +
      'notifications at the same time — see POST /v1/auth/device-token to update it later without logging in again.',
    request: { body: json(authValidators.login.shape.body) },
    responses: {
      200: {
        description:
          'Tokens issued — includes role, permissions, user summary, accessToken, refreshToken, onboardingStatus, and nextStep',
      },
      400: { description: 'Validation failed', ...errorContent },
      401: {
        description: 'Invalid credentials, or too many recent failed attempts',
        ...errorContent,
      },
      403: { description: 'Organization is not active', ...errorContent },
      429: { description: 'Too many requests from this IP', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/password`,
    tags: [TAGS.AUTH],
    operationId: 'auth.createPassword',
    ...authenticated("Create the caller's password after OTP login."),
    request: { body: json(authValidators.createPassword.shape.body) },
    responses: {
      200: { description: 'Password created' },
      400: { description: 'Validation failed', ...errorContent },
      401: { description: 'Missing/invalid access token', ...errorContent },
      409: { description: 'Password already exists', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/user-details`,
    tags: [TAGS.AUTH],
    operationId: 'auth.saveUserDetails',
    summary: "Save the caller's first-step user details",
    ...authenticated(
      'Saves the authenticated user name, password, and optional email, designation, and department. ' +
        'Select Others for designation to provide manualDesignation.',
    ),
    request: { body: json(authValidators.saveUserDetails.shape.body) },
    responses: {
      200: { description: 'User details saved' },
      400: { description: 'Validation failed', ...errorContent },
      401: { description: 'Missing/invalid access token', ...errorContent },
      409: { description: 'A user with this email already exists', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/refresh`,
    tags: [TAGS.AUTH],
    operationId: 'auth.refresh',
    summary: 'Exchange a refresh token for a new token pair',
    description:
      'The refresh token is single-use: this call revokes it and issues a new pair. ' +
      'Any push token previously registered for this device carries forward onto the new session ' +
      'automatically — no client action needed here.',
    request: { body: json(authValidators.refresh.shape.body) },
    responses: {
      200: { description: 'Tokens issued — { accessToken, refreshToken }' },
      400: { description: 'Validation failed', ...errorContent },
      401: { description: 'Invalid or expired refresh token', ...errorContent },
    },
  });

  // --- Protected ---

  registry.registerPath({
    method: 'get',
    path: `${BASE}/me`,
    tags: [TAGS.AUTH],
    operationId: 'auth.me',
    ...authenticated("Get the caller's current profile details."),
    responses: {
      200: { description: 'Current user profile' },
      401: { description: 'Missing/invalid access token', ...errorContent },
      404: { description: 'User not found', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${BASE}/me`,
    tags: [TAGS.AUTH],
    operationId: 'auth.updateProfile',
    ...authenticated(
      'Update the caller’s own profile (shipper and superadmin/staff alike): name and profile photo. Email, phone and admin-managed fields cannot be changed here. profilePhotoKey must be the caller’s own confirmed `profile` upload; null removes the photo.',
    ),
    request: { body: json(authValidators.updateProfile.shape.body) },
    responses: {
      200: { description: 'Updated — returns the refreshed profile (same shape as GET /me)' },
      400: { description: 'Validation failed', ...errorContent },
      404: { description: 'User not found', ...errorContent },
      409: { description: 'Photo is not the caller’s own confirmed upload', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/password/change`,
    tags: [TAGS.AUTH],
    operationId: 'auth.changePassword',
    ...authenticated(
      'Change the caller’s own password (shipper and superadmin/staff). Requires the current password; new password needs 8+ chars with an uppercase letter, a number and a special character. Signs out other devices; the current session stays active.',
    ),
    request: { body: json(authValidators.changePassword.shape.body) },
    responses: {
      200: { description: 'Password changed — returns { success }' },
      400: { description: 'Validation failed', ...errorContent },
      401: { description: 'Current password is incorrect', ...errorContent },
      409: { description: 'No password set yet — use POST /password', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${BASE}/me/whatsapp-opt-in`,
    tags: [TAGS.AUTH],
    operationId: 'auth.updateWhatsappOptIn',
    ...authenticated(
      'Record the caller’s WhatsApp notification consent — the settings opt-in/opt-out toggle (WhatsApp is on by default). Only `true` enables WhatsApp; SMS, email, and in-app notifications are unaffected.',
    ),
    request: { body: json(authValidators.updateWhatsappOptIn.shape.body) },
    responses: {
      200: { description: 'Updated — returns { whatsappOptIn }' },
      400: { description: 'Validation failed', ...errorContent },
      404: { description: 'User not found', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/logout`,
    tags: [TAGS.AUTH],
    operationId: 'auth.logout',
    ...authenticated(
      'Revoke the caller’s current session and block the current access token. No request body — everything needed comes from the access token itself.',
    ),
    responses: {
      200: { description: 'Logged out', ...json(SuccessResponseSchema) },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/device-token`,
    tags: [TAGS.AUTH],
    operationId: 'auth.updateDeviceToken',
    ...authenticated(
      'Update the FCM push token for the caller’s current session — call any time the client’s token changes (Firebase’s onNewToken/didReceiveRegistrationToken), independent of login.',
    ),
    request: { body: json(authValidators.updateDeviceToken.shape.body) },
    responses: {
      200: { description: 'Updated', ...json(SuccessResponseSchema) },
      404: { description: 'No active session found for this access token', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'delete',
    path: `${BASE}/account`,
    tags: [TAGS.AUTH],
    operationId: 'auth.deleteAccount',
    ...authenticated(
      "Soft-delete the caller's own account and revoke all of their refresh tokens.",
    ),
    responses: {
      200: { description: 'Account deleted', ...json(SuccessResponseSchema) },
    },
  });
}
