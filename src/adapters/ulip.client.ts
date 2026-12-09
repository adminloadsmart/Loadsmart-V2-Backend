import { env } from '../config/env';
import { SARATHI_DL_PREFIX_LENGTH } from '../modules/loads/verification/verification.constants';
import { ageFromDateOfBirth } from '../shared/utils/date';
import { DlVerificationClient, SarathiDrivingLicenceResult } from './sarathi.client';

/**
 * Result of a VAHAN lookup through ULIP. Shaped after vehicle.validators.ts's
 * vehicleVerificationBody so the client can hand it straight to /vehicles/onboard or
 * /vehicles/:vehicleId/verifications. Every registry field is optional — VAHAN leaves many blank
 * for older registrations — and `rawResponse` is always included so the mapping can be checked
 * against what ULIP actually returned.
 */
export interface UlipVahanResult {
  status: 'verified' | 'not_found';
  registrationNumber: string;
  registeredName?: string;
  registeredOn?: string;
  vehicleClass?: string;
  makerModel?: string;
  fuelType?: string;
  chassisNumber?: string;
  engineNumber?: string;
  registeringAuthority?: string;
  financierName?: string;
  addressLine1?: string;
  /** VAHAN's own body-type wording, e.g. "OPEN BODY". */
  bodyType?: string;
  unladenWeightKg?: number;
  /** VAHAN's gross vehicle (passing) weight — decides the licence class a driver needs. */
  grossVehicleWeightKg?: number;
  papers: {
    insuranceValidTo?: string;
    rcValidTo?: string;
    permitValidTo?: string;
    pucValidTo?: string;
    fitnessValidTo?: string;
    roadTaxValidTo?: string;
    insuranceProvider?: string;
    /** True when VAHAN carries any National Permit field (rc_np_no / rc_np_upto / …). */
    hasNationalPermit?: boolean;
  };
  rawResponse?: unknown;
}

/** Thrown for every failed ULIP call — the service maps `code` to an AppError. */
export class UlipError extends Error {
  constructor(
    public readonly code:
      'NOT_CONFIGURED' | 'AUTH_FAILED' | 'NETWORK_ERROR' | 'TIMEOUT' | 'UPSTREAM_ERROR',
    message: string,
  ) {
    super(message);
    this.name = 'UlipError';
  }
}

/** ULIP wraps every response in this envelope; `response` is the API-specific payload. */
interface UlipEnvelope<T> {
  error?: string; // 'true' | 'false'
  code?: string;
  message?: string;
  response?: T;
}

interface UlipLoginPayload {
  id?: string;
  token?: string;
}

interface UlipRecordItem {
  response?: unknown;
  responseStatus?: string;
}

// ~15s ceiling, same budget as the IDfy client.
const REQUEST_TIMEOUT_MS = 15_000;
// Refresh the token this long before its `exp` so an in-flight call never carries a stale one.
const TOKEN_EXPIRY_SKEW_MS = 60_000;
// Used when the token isn't a decodable JWT with an `exp` claim.
const FALLBACK_TOKEN_TTL_MS = 25 * 60_000;

/**
 * Wraps ULIP's (DPIIT's Unified Logistics Interface Platform) VAHAN vehicle-registration and
 * SARATHI driving-licence lookups. Every API call needs a bearer token from POST /user/login; the
 * token is cached in memory and reused until shortly before it expires, and concurrent callers
 * share one in-flight login. A 401/403 drops the cached token and retries once with a fresh login.
 * ULIP only accepts calls from whitelisted server IPs, so this only works from a deployed
 * environment.
 */
export class UlipClient implements DlVerificationClient {
  private token?: { value: string; expiresAt: number };
  private loginInFlight?: Promise<string>;

  async lookupVehicle(vehicleNumber: string): Promise<UlipVahanResult> {
    const body = await this.post<UlipRecordItem[]>('/VAHAN/04', { vehiclenumber: vehicleNumber });
    return this.mapResult(vehicleNumber, body);
  }

  /**
   * SARATHI driving-licence lookup. A licence the registry doesn't recognise (or one that isn't
   * Active) resolves `manual_review` — that is a registry answer. A ULIP outage, a timeout or
   * missing credentials throw a UlipError so the caller can tell "couldn't check" from "checked".
   */
  async lookupDrivingLicence(
    licenseNumber: string,
    dateOfBirth: string,
  ): Promise<SarathiDrivingLicenceResult> {
    const body = await this.post<UlipRecordItem[]>('/SARATHI/01', {
      dlnumber: spacedLicenceNumber(licenseNumber),
      dob: dateOfBirth,
    });
    return mapDrivingLicence(dateOfBirth, body);
  }

  /** One authenticated ULIP call: retries once on a stale token and rejects a failed envelope. */
  private async post<T>(path: string, payload: unknown): Promise<UlipEnvelope<T>> {
    if (!env.ulipUsername || !env.ulipPassword) {
      throw new UlipError('NOT_CONFIGURED', 'ULIP_USERNAME/ULIP_PASSWORD not configured');
    }

    let response = await this.request(path, payload, await this.getToken());
    if (response.status === 401 || response.status === 403) {
      this.token = undefined;
      response = await this.request(path, payload, await this.getToken());
    }

    const { body, text } = await readBody<UlipEnvelope<T>>(response);
    if (!response.ok || !body || body.error === 'true') {
      throw new UlipError(
        'UPSTREAM_ERROR',
        `ULIP ${path} failed with status ${response.status}: ${failureReason(body, text)}`,
      );
    }
    return body;
  }

  private async getToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) return this.token.value;
    this.loginInFlight ??= this.login().finally(() => {
      this.loginInFlight = undefined;
    });
    return this.loginInFlight;
  }

  private async login(): Promise<string> {
    const response = await this.request('/user/login', {
      username: env.ulipUsername,
      password: env.ulipPassword,
    });
    const { body, text } = await readBody<UlipEnvelope<UlipLoginPayload> & { token?: string }>(
      response,
    );
    const value = body?.response?.id ?? body?.response?.token ?? body?.token;

    if (!response.ok || !value) {
      throw new UlipError(
        'AUTH_FAILED',
        `ULIP login failed with status ${response.status}: ${failureReason(body, text)}`,
      );
    }

    this.token = { value, expiresAt: tokenExpiry(value) };
    return value;
  }

  private async request(path: string, payload: unknown, token?: string): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    try {
      return await fetch(`${env.ulipBaseUrl}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError') {
        throw new UlipError('TIMEOUT', `ULIP ${path} timed out`);
      }
      throw new UlipError('NETWORK_ERROR', `ULIP ${path} request failed: ${String(err)}`);
    }
  }

  private mapResult(vehicleNumber: string, body: UlipEnvelope<UlipRecordItem[]>): UlipVahanResult {
    const item = body.response?.[0];
    const record = parseRecord(item?.response);

    if (!record || item?.responseStatus?.toUpperCase() === 'FAILURE') {
      return {
        status: 'not_found',
        registrationNumber: vehicleNumber,
        papers: {},
        rawResponse: body,
      };
    }

    // ULIP returns camelCase keys (rcMakerModel) while older VAHAN payloads use snake_case
    // (rc_maker_model), so keys are matched case- and underscore-insensitively.
    const normalizeKey = (key: string) => key.replace(/_/g, '').toLowerCase();
    const fields = new Map(
      Object.entries(record).map(([key, value]) => [normalizeKey(key), value]),
    );
    const pick = (...keys: string[]) => {
      for (const key of keys) {
        const value = fields.get(normalizeKey(key));
        if (typeof value === 'string' && value.trim() && value.trim().toUpperCase() !== 'NA') {
          return value.trim();
        }
        if (typeof value === 'number') return String(value);
      }
      return undefined;
    };
    const date = (...keys: string[]) => toIsoDate(pick(...keys));
    const maker = pick('rc_maker_desc');
    const model = pick('rc_maker_model');
    const unladenWeight = Number(pick('rc_unld_wt'));
    const grossWeight = Number(pick('rc_gvw'));

    return {
      status: 'verified',
      registrationNumber: pick('rc_regn_no') ?? vehicleNumber,
      registeredName: pick('rc_owner_name'),
      registeredOn: date('rc_regn_dt'),
      vehicleClass: pick('rc_vh_class_desc', 'rc_vch_catg'),
      makerModel: maker && model ? `${maker} ${model}` : (model ?? maker),
      fuelType: pick('rc_fuel_desc'),
      chassisNumber: pick('rc_chasi_no'),
      engineNumber: pick('rc_eng_no'),
      registeringAuthority: pick('rc_registered_at', 'rc_off_cd'),
      financierName: pick('rc_financer'),
      addressLine1: pick('rc_permanent_address', 'rc_present_address'),
      bodyType: pick('rc_body_type_desc'),
      unladenWeightKg:
        Number.isFinite(unladenWeight) && unladenWeight > 0 ? unladenWeight : undefined,
      grossVehicleWeightKg:
        Number.isFinite(grossWeight) && grossWeight > 0 ? grossWeight : undefined,
      papers: {
        insuranceValidTo: date('rc_insurance_upto'),
        // A goods vehicle's RC stays valid only while its fitness certificate does, and ULIP's
        // VAHAN/04 has no separate registration-validity field for them — so fitness is the
        // fallback when no dedicated rc_regn_upto is returned.
        rcValidTo: date('rc_regn_upto', 'rc_fit_upto'),
        permitValidTo: date('rc_permit_valid_upto', 'rc_np_upto'),
        pucValidTo: date('rc_pucc_upto'),
        fitnessValidTo: date('rc_fit_upto'),
        roadTaxValidTo: date('rc_tax_upto'),
        insuranceProvider: pick('rc_insurance_comp'),
        hasNationalPermit: Boolean(
          pick('rc_np_no', 'rc_np_upto', 'rc_np_issued_by', 'rc_np_valid_upto'),
        ),
      },
      rawResponse: body,
    };
  }
}

/** ULIP's SARATHI lookup matches the licence number as printed ("HR31 20200006161"), and the
 *  validators strip whitespace for storage — so the space after the state + RTO code is restored. */
function spacedLicenceNumber(licenseNumber: string): string {
  const compact = licenseNumber.replace(/[\s-]+/g, '').toUpperCase();
  return compact.length > SARATHI_DL_PREFIX_LENGTH
    ? `${compact.slice(0, SARATHI_DL_PREFIX_LENGTH)} ${compact.slice(SARATHI_DL_PREFIX_LENGTH)}`
    : compact;
}

/** SARATHI's long class wording → the short codes the load checks understand (LMV, MCWG, HMV…).
 *  First match wins; wording not listed is kept upper-cased so nothing is silently dropped. */
const CLASS_CODES: [RegExp, string][] = [
  [/HEAVY\s+GOODS/, 'HGMV'],
  [/HEAVY\s+PASSENGER/, 'HPMV'],
  [/MEDIUM\s+GOODS/, 'MGV'],
  [/MEDIUM\s+PASSENGER/, 'MPMV'],
  [/LIGHT\s+GOODS/, 'LGV'],
  [/M\/HMV|MEDIUM\/HEAVY|TRANSPORT\s+VEHICLE/, 'HMV'],
  [/LIGHT\s+MOTOR\s+VEHICLE/, 'LMV'],
  [/MOTOR\s*CYCLE\s+WITH\s+GEAR/, 'MCWG'],
  [/MOTOR\s*CYCLE\s+WITHOUT\s+GEAR|GEARLESS/, 'MCWOG'],
];
const TRANSPORT_CODES = new Set(['HGMV', 'HPMV', 'MGV', 'MPMV', 'LGV', 'HMV']);

const classCode = (phrase: string): string => {
  const upper = phrase.toUpperCase();
  return CLASS_CODES.find(([pattern]) => pattern.test(upper))?.[1] ?? upper;
};

const splitList = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

const unique = (values: string[]): string[] => [...new Set(values)];

/** A SARATHI field, or undefined when it is empty or masked (ULIP stars out personal data). */
function recordText(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && !/^\*+$/.test(trimmed) ? trimmed : undefined;
}

/**
 * The production SARATHI/01 record is flat at `response[0].response`. Name, date of birth,
 * addresses and the photo come back fully masked, so none of them are mapped. Only an Active
 * licence counts as `verified`; expiry and class checks stay with the callers.
 */
function mapDrivingLicence(
  dateOfBirth: string,
  body: UlipEnvelope<UlipRecordItem[]>,
): SarathiDrivingLicenceResult {
  const age = ageFromDateOfBirth(dateOfBirth);
  const item = body.response?.[0];
  const record = parseRecord(item?.response);

  if (!record || item?.responseStatus?.toUpperCase() === 'FAILURE') {
    return { status: 'manual_review', age, rawResponse: { ...body } };
  }

  // The photo is a large base64 string — kept out of the stored response.
  const { photograph: _photograph, ...storedRecord } = record;
  const rawResponse = { ...body, response: [{ ...item, response: storedRecord }] };

  const phrases = splitList(recordText(record, 'classOfVehicleDetails'));
  const categories = splitList(recordText(record, 'dlCategory')).map((part) => part.toUpperCase());
  // dlCategory ("NT, NT, TR") lines up with the classes one-to-one; when it doesn't, fall back to
  // the wording ("Non Transport" vs "Transport Vehicle").
  const aligned = categories.length === phrases.length;
  const classes = phrases.map((phrase, index) => {
    const code = classCode(phrase);
    const upper = phrase.toUpperCase();
    const transport = aligned
      ? categories[index].startsWith('T')
      : TRANSPORT_CODES.has(code) || (/TRANSPORT/.test(upper) && !/NON[\s-]*TRANSPORT/.test(upper));
    return { code: transport && code === 'LMV' ? 'LMV-TR' : code, transport };
  });
  const transportClasses = unique(classes.filter((cls) => cls.transport).map((cls) => cls.code));

  const transportValidity = toIsoDate(recordText(record, 'transportValidity'));
  const nonTransportValidity = toIsoDate(recordText(record, 'nonTransportValidity'));
  const licenseStatus = recordText(record, 'currentLicenseStatus');

  return {
    status: licenseStatus?.toLowerCase() === 'active' ? 'verified' : 'manual_review',
    validUntil: transportClasses.length
      ? (transportValidity ?? nonTransportValidity)
      : (nonTransportValidity ?? transportValidity),
    licenseClass: classes.length ? unique(classes.map((cls) => cls.code)).join(', ') : undefined,
    transportClass: transportClasses.length ? transportClasses.join(', ') : undefined,
    age,
    licenseStatus,
    rawResponse,
  };
}

/** Reads the body as text first so a non-JSON error page (gateway/WAF) isn't lost, then parses it. */
async function readBody<T>(response: Response): Promise<{ body: T | null; text: string }> {
  const text = await response.text().catch(() => '');
  try {
    return { body: JSON.parse(text) as T, text };
  } catch {
    return { body: null, text };
  }
}

/** ULIP's own reason for a failure — never contains the request payload, so safe to log. */
function failureReason(body: UlipEnvelope<unknown> | null, text: string): string {
  const reason = body?.message || (body?.error !== 'true' && body?.error) || body?.code;
  return reason ? String(reason) : text.slice(0, 500) || 'empty response';
}

/** VAHAN's payload arrives either as an object or as a JSON string; anything else (an XML string
 *  from an older VAHAN API version, or empty) yields null and is surfaced via rawResponse only. */
function parseRecord(payload: unknown): Record<string, unknown> | null {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }
  if (typeof payload === 'string' && payload.trim().startsWith('{')) {
    try {
      return JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

/** VAHAN dates come as e.g. "15-Mar-2019", "15/03/2019" or ISO; normalised to YYYY-MM-DD. */
function toIsoDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);

  const months = [
    'JAN',
    'FEB',
    'MAR',
    'APR',
    'MAY',
    'JUN',
    'JUL',
    'AUG',
    'SEP',
    'OCT',
    'NOV',
    'DEC',
  ];
  const match = value.match(/^(\d{1,2})[-/ ]([A-Za-z]{3}|\d{1,2})[-/ ](\d{4})$/);
  if (!match) return undefined;

  const [, day, rawMonth, year] = match;
  const month = /^\d+$/.test(rawMonth)
    ? Number(rawMonth)
    : months.indexOf(rawMonth.toUpperCase()) + 1;
  if (month < 1 || month > 12) return undefined;
  return `${year}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/** Reads the JWT `exp` claim without verifying it — we only need to know when to re-login. */
function tokenExpiry(token: string): number {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as {
      exp?: number;
    };
    if (typeof payload.exp === 'number') return payload.exp * 1000 - TOKEN_EXPIRY_SKEW_MS;
  } catch {
    // Not a decodable JWT — fall through to the fixed TTL.
  }
  return Date.now() + FALLBACK_TOKEN_TTL_MS;
}
