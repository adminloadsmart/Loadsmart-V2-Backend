import { env } from '../config/env';
import { signToken } from '../shared/utils/token';
import {
  MAX_TRIPS_PER_LIST,
  REQUEST_TIMEOUT_MS,
  SERVICE_TOKEN_TTL_SECONDS,
  SERVICE_USER_ID,
  SHARE_LINK_PERMISSION,
  SIM_CONSENT_REQUEST_TIMEOUT_MS,
  SIM_CONSENT_RESEND_PERMISSION,
} from './tracking.constants';
import type {
  ErrorResponse,
  SimConsentResendResult,
  SimConsentResponse,
  TrackingClient,
  TripEta,
  TripListResponse,
  TripPosition,
  TripResponse,
  TripSimConsent,
  TripLookupOptions,
  TrackingActionResult,
} from './tracking.types';

// Callers import the client's types from here.
export type {
  SimConsentResendResult,
  TrackingClient,
  TripEta,
  TripPosition,
  TripSimConsent,
  TripLookupOptions,
  TrackingActionResult,
} from './tracking.types';

function toSimConsent(body: SimConsentResponse): TripSimConsent {
  const data = body.data ?? {};
  const applicable = Boolean(data.applicable);
  return {
    applicable,
    status: applicable ? (data.status ?? null) : null,
    phone: data.phone ?? null,
    sentAt: data.sentAt ?? null,
    canResend: applicable && Boolean(data.canResend),
    resendBlockedReason: data.resendBlockedReason ?? null,
    suggestion: data.suggestion ?? null,
  };
}

/** POST /trips's outcome: the new trip, or why tracking refused it. */
export type TrackingCreateTripResult =
  | { ok: true; tripId: string | null; code: string | null }
  | { ok: false; status: number; message: string };

const validDate = (value: string | undefined): Date | null => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export class HttpTrackingClient implements TrackingClient {
  constructor(private readonly baseUrl: string | undefined = env.trackingApiUrl) {}

  async getTripEta(tenantId: string, loadId: string): Promise<TripEta | null> {
    return (await this.getTrip(tenantId, loadId)).eta;
  }

  async getTrip(
    tenantId: string,
    loadId: string,
    options: TripLookupOptions = {},
  ): Promise<{ eta: TripEta | null; position: TripPosition | null }> {
    const none = { eta: null, position: null };
    try {
      const query = options.address === false ? '?address=false' : '';
      const body = await this.get<TripResponse>(
        tenantId,
        `/v1/trips/${encodeURIComponent(loadId)}${query}`,
      );
      if (!body) return none;
      const data = body.data;
      const etaAt = validDate(data?.eta?.etaAt);
      const recordedAt = validDate(data?.position?.recordedAt ?? undefined);
      const { lat, lng } = data?.position ?? {};
      const projectedDelayMin = Number(data?.eta?.projectedDelayMin);
      return {
        eta: etaAt
          ? {
              etaAt,
              remainingKm: Number(data?.eta?.remainingKm ?? 0),
              stale: Boolean(data?.eta?.stale),
              projectedDelayMin:
                data?.eta?.projectedDelayMin != null && Number.isFinite(projectedDelayMin)
                  ? projectedDelayMin
                  : null,
            }
          : null,
        position:
          recordedAt && typeof lat === 'number' && typeof lng === 'number'
            ? {
                lat,
                lng,
                recordedAt,
                stale: Boolean(data?.position?.stale),
                placeName: data?.position?.address?.trim() || null,
              }
            : null,
      };
    } catch (error) {
      console.warn(`Tracking lookup failed for load ${loadId}`, error);
      return none;
    }
  }

  async listRunningLateTripIds(tenantId: string): Promise<string[] | null> {
    try {
      const body = await this.get<TripListResponse>(
        tenantId,
        `/v1/trips?state=active&limit=${MAX_TRIPS_PER_LIST}`,
      );
      if (!body) return null;
      return (body.data?.trips ?? [])
        .filter((trip) => !trip.eta?.stale && Number(trip.eta?.projectedDelayMin) > 0)
        .flatMap((trip) => (trip.tripId ? [trip.tripId] : []));
    } catch (error) {
      console.warn(`Tracking trip list failed for tenant ${tenantId}`, error);
      return null;
    }
  }

  async getSimConsent(tenantId: string, loadId: string): Promise<TripSimConsent | null> {
    try {
      const body = await this.get<SimConsentResponse>(
        tenantId,
        `/v1/trips/${encodeURIComponent(loadId)}/sim-consent`,
      );
      return body ? toSimConsent(body) : null;
    } catch (error) {
      console.warn(`Tracking SIM consent lookup failed for load ${loadId}`, error);
      return null;
    }
  }

  async getShareLinkUrl(tenantId: string, loadId: string): Promise<string | null> {
    if (!this.baseUrl) return null;
    try {
      // POST returns the trip's active link when there is one, so this never piles up links.
      const response = await this.request(
        tenantId,
        `/v1/trips/${encodeURIComponent(loadId)}/share-links`,
        { method: 'POST', permissions: [SHARE_LINK_PERMISSION] },
      );
      if (!response.ok) return null;
      const body = (await response.json()) as { data?: { url?: string } };
      return body.data?.url ?? null;
    } catch (error) {
      console.warn(`Tracking share link lookup failed for load ${loadId}`, error);
      return null;
    }
  }

  resendSimConsent(tenantId: string, loadId: string): Promise<SimConsentResendResult> {
    return this.postSimConsent(tenantId, loadId, 'resend', REQUEST_TIMEOUT_MS);
  }

  requestSimConsent(tenantId: string, loadId: string): Promise<SimConsentResendResult> {
    return this.postSimConsent(tenantId, loadId, 'request', SIM_CONSENT_REQUEST_TIMEOUT_MS);
  }

  private async postSimConsent(
    tenantId: string,
    loadId: string,
    action: 'resend' | 'request',
    timeoutMs: number,
  ): Promise<SimConsentResendResult> {
    if (!this.baseUrl) {
      return { ok: false, status: 503, message: 'Tracking is not configured on this server' };
    }
    try {
      const response = await this.request(
        tenantId,
        `/v1/trips/${encodeURIComponent(loadId)}/sim-consent/${action}`,
        { method: 'POST', permissions: [SIM_CONSENT_RESEND_PERMISSION], timeoutMs },
      );
      const body = (await response.json().catch(() => ({}))) as SimConsentResponse & ErrorResponse;
      if (response.ok) return { ok: true, consent: toSimConsent(body) };
      return {
        ok: false,
        status: response.status,
        message:
          body.error?.message ??
          body.message ??
          "Couldn't send the consent link. Please try again.",
      };
    } catch (error) {
      console.warn(`Tracking SIM consent ${action} failed for load ${loadId}`, error);
      return { ok: false, status: 503, message: "Tracking can't be reached right now" };
    }
  }

  /**
   * POST /trips as `actor` (not the service user), so the trip's created_by is the person who
   * ran the bulk upload. The body is the Create trip drawer's payload with master place ids.
   * Never throws: a refusal (400, 409 truck busy…) comes back with tracking's own message.
   */
  async createTrip(
    tenantId: string,
    actor: { id: string; permissions: string[] },
    body: unknown,
  ): Promise<TrackingCreateTripResult> {
    if (!this.baseUrl) {
      return { ok: false, status: 503, message: 'Tracking is not configured on this server' };
    }
    try {
      const response = await this.request(tenantId, '/v1/trips', {
        method: 'POST',
        permissions: actor.permissions,
        userId: actor.id,
        body,
      });
      const json = (await response.json().catch(() => ({}))) as {
        data?: { tripId?: string; code?: string; loadCode?: string };
      } & ErrorResponse;
      if (response.ok) {
        return {
          ok: true,
          tripId: json.data?.tripId ?? null,
          code: json.data?.code ?? json.data?.loadCode ?? null,
        };
      }
      return {
        ok: false,
        status: response.status,
        message:
          json.error?.message ?? json.message ?? `Tracking refused the trip (${response.status})`,
      };
    } catch (error) {
      console.warn(`Tracking trip create failed for tenant ${tenantId}`, error);
      return { ok: false, status: 503, message: "Tracking can't be reached right now" };
    }
  }

  closeAlert(
    tenantId: string,
    actorId: string,
    alertId: string,
    remark: string,
  ): Promise<TrackingActionResult> {
    return this.action(tenantId, actorId, `/v1/alerts/${encodeURIComponent(alertId)}/close`, {
      reason: remark,
    });
  }

  /** POST an action to tracking as `actorId`; tracking's refusal comes back as `ok: false`, and
   *  a network failure throws. */
  private async action(
    tenantId: string,
    actorId: string,
    path: string,
    body: unknown,
  ): Promise<TrackingActionResult> {
    if (!this.baseUrl) {
      return { ok: false, status: 503, message: 'Tracking is not configured on this server' };
    }
    const response = await this.request(tenantId, path, { method: 'POST', userId: actorId, body });
    if (response.ok) return { ok: true };
    const json = (await response.json().catch(() => ({}))) as ErrorResponse;
    return {
      ok: false,
      status: response.status,
      message: json.error?.message ?? json.message ?? `Tracking refused it (${response.status})`,
    };
  }

  /** GET against tracking as this tenant; null when tracking isn't configured or answers non-2xx. */
  private async get<T>(tenantId: string, path: string): Promise<T | null> {
    if (!this.baseUrl) return null;
    const response = await this.request(tenantId, path);
    return response.ok ? ((await response.json()) as T) : null;
  }

  /** A call to tracking as this tenant. Only call with `baseUrl` set. */
  private request(
    tenantId: string,
    path: string,
    {
      method = 'GET',
      permissions = [],
      userId = SERVICE_USER_ID,
      body,
      timeoutMs = REQUEST_TIMEOUT_MS,
    }: {
      method?: 'GET' | 'POST';
      permissions?: string[];
      userId?: string;
      body?: unknown;
      timeoutMs?: number;
    } = {},
  ): Promise<Response> {
    // A short-lived token scoped to this tenant, signed with the shared JWT secret — tracking's
    // staff auth reads the tenant (and, for actions, the permission) from it.
    const token = signToken(
      {
        id: userId,
        tenantId,
        role: 'system',
        permissions,
        portal: 'organization',
        purpose: 'access',
      },
      SERVICE_TOKEN_TTL_SECONDS,
    );
    return fetch(`${this.baseUrl!.replace(/\/+$/, '')}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }
}
