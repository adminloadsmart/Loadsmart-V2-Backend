import {
  NEW_REPORTING_FORM_FIELDS,
  BARE_LOAD_CODE_PATTERN,
  BUTTON_ID_SEPARATOR,
  INDIAN_MOBILE_DIGITS,
  INDIAN_MOBILE_PATTERN,
  INDIAN_TRUCK_NUMBER_PATTERN,
  LIST_ROW_ID_PREFIX,
  LOAD_CODE_IN_TEXT_PATTERN,
  BID_ROW_ID_PREFIX,
  PRICE_FORM_FIELDS,
  RATE_FORM_FIELDS,
  RECEIVER_FORM_FIELDS,
  DISPATCH_FORM_FIELDS,
  PAPERS_FORM_FIELDS,
  PAYMENT_FORM_FIELDS,
  TRUCK_FORM_FIELDS,
  RATE_SUFFIX_MULTIPLIER,
  TYPED_RATE_RANGE,
} from '../messaging.constants';
import {
  OFFER_ACTIONS,
  OfferAction,
  RateFormReply,
  LoadingPapersFormReply,
  PaymentFormReply,
  ReceiverFormReply,
  ReplyValueKind,
} from '../messaging.types';

const onlyDigits = (value: string): string => value.replace(/\D/g, '');

/**
 * A typed rate: "45000", "45,000/-", "₹45000", "Rs 45000", "45k", "45 K", "45 hazar".
 * Returns null outside TYPED_RATE_RANGE so times or counts ("10 baje") are never read as a rate.
 */
export function parseTypedRate(text: string): number | null {
  const rateMatch = text.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(k|hazar|thousand)?/i);
  if (!rateMatch) return null;
  const amount = Math.round(Number(rateMatch[1]) * (rateMatch[2] ? RATE_SUFFIX_MULTIPLIER : 1));
  return amount >= TYPED_RATE_RANGE.min && amount <= TYPED_RATE_RANGE.max ? amount : null;
}

export interface DispatchDetails {
  truckNumber: string | null;
  driverName: string;
  driverMobile: string | null;
  /** The driving licence, normalised (HR3120210000616), or null. */
  licenceNumber: string | null;
  /** The driver's date of birth as YYYY-MM-DD, or null. */
  dateOfBirth: string | null;
  /** A driver name and a valid mobile are in. The truck, licence and date of birth are checked
   *  by whoever takes the details (the truck may already be on the load). */
  isComplete: boolean;
}

/** An Indian driving licence: state, RTO, year of issue, 7 digits — "HR3120210000616",
 *  "HR-31 2021 0000616", "PB10 20190012345". */
const LICENCE_PATTERN = /\b[A-Za-z]{2}[\s-]?\d{2}[\s-]?(?:19|20)\d{2}[\s-]?\d{7}\b/;

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** "12 MAY 1990", "12 May, 1990", "12-05-1990", "12/05/1990", "12.05.1990" or "1990-05-12". */
const DATE_PATTERNS: { pattern: RegExp; parts: (match: RegExpMatchArray) => number[] | null }[] = [
  {
    pattern: /\b(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{4})\b/,
    parts: (match) => {
      const month = MONTHS[match[2].slice(0, 3).toLowerCase()];
      return month ? [Number(match[3]), month, Number(match[1])] : null;
    },
  },
  {
    pattern: /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/,
    parts: (match) => [Number(match[1]), Number(match[2]), Number(match[3])],
  },
  {
    pattern: /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b/,
    parts: (match) => [Number(match[3]), Number(match[2]), Number(match[1])],
  },
];

/** Years a driver's date of birth can fall in — keeps a spaced truck number ("MH 12 MAR 1234")
 *  from reading as a date. */
const BIRTH_YEAR_MIN = 1920;
const BIRTH_YEAR_MAX = 2015;

/** A real calendar date as YYYY-MM-DD, or null (31 Feb, month 13, an unlikely birth year…). */
function isoDateOf(year: number, month: number, day: number): string | null {
  if (year < BIRTH_YEAR_MIN || year > BIRTH_YEAR_MAX) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1) return null;
  if (date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function findDate(text: string): { iso: string; matched: string } | null {
  for (const { pattern, parts } of DATE_PATTERNS) {
    const match = text.match(pattern);
    const ymd = match ? parts(match) : null;
    const iso = ymd ? isoDateOf(ymd[0], ymd[1], ymd[2]) : null;
    if (match && iso) return { iso, matched: match[0] };
  }
  return null;
}

/**
 * Truck and driver details in one message, any order, one per line or not:
 * "PB10AB1234 Ramesh Kumar 9876543210", "hr26 ab 4321, Mohan, +91 99887 76655",
 * "RJ11GC9628\nSHUBHAM\n7973805477\nHR3120210000616\n12 MAY 1990".
 * The licence and the date go first: a licence starts like a truck number (HR31 2021…).
 */
export function parseDispatchDetails(text: string): DispatchDetails {
  let rest = ` ${text} `;
  const licenceMatch = rest.match(LICENCE_PATTERN);
  if (licenceMatch) rest = rest.replace(licenceMatch[0], ' ');
  const date = findDate(rest);
  if (date) rest = rest.replace(date.matched, ' ');
  const truckMatch = rest.match(/\b[A-Za-z]{2}[\s-]?\d{1,2}[\s-]?[A-Za-z]{0,3}[\s-]?\d{4}(?!\d)/);
  if (truckMatch) rest = rest.replace(truckMatch[0], ' ');
  const mobileMatch = rest.match(/(?:\+?91[\s-]?)?[6-9](?:[\s-]?\d){9}/);
  if (mobileMatch) rest = rest.replace(mobileMatch[0], ' ');
  const driverName = rest
    .replace(/[,;|:]/g, ' ')
    .replace(
      /\b(truck|driver|mobile|no|number|naam|name|dl|licence|license|dob|date|of|birth)\b\.?/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  const truckNumber = truckMatch ? truckMatch[0].toUpperCase().replace(/[\s-]/g, '') : null;
  const driverMobile = mobileMatch ? onlyDigits(mobileMatch[0]).slice(-INDIAN_MOBILE_DIGITS) : null;
  return {
    truckNumber: truckNumber && INDIAN_TRUCK_NUMBER_PATTERN.test(truckNumber) ? truckNumber : null,
    driverName,
    driverMobile,
    licenceNumber: licenceMatch ? licenceMatch[0].toUpperCase().replace(/[\s-]/g, '') : null,
    dateOfBirth: date?.iso ?? null,
    isComplete:
      driverMobile !== null && INDIAN_MOBILE_PATTERN.test(driverMobile) && driverName.length > 1,
  };
}

/** A truck number anywhere in the text, normalised (PB10AB1234), or null. */
export function findTruckNumber(text: string): { truckNumber: string; matched: string } | null {
  const truckMatch = text.match(/\b[A-Za-z]{2}[\s-]?\d{1,2}[\s-]?[A-Za-z]{0,3}[\s-]?\d{4}(?!\d)/);
  if (!truckMatch) return null;
  const truckNumber = truckMatch[0].toUpperCase().replace(/[\s-]/g, '');
  return INDIAN_TRUCK_NUMBER_PATTERN.test(truckNumber)
    ? { truckNumber, matched: truckMatch[0] }
    : null;
}

/** The load codes a text names ("LOAD-0042 42000" → ["LOAD-0042"]), upper-cased, no repeats. */
export function loadCodesIn(text: string): string[] {
  return [
    ...new Set((text.match(LOAD_CODE_IN_TEXT_PATTERN) ?? []).map((code) => code.toUpperCase())),
  ];
}

/** A text that is only a load code ("LOAD-0042", "load-42 ") — the answer to a "Which load?" list. */
export function bareLoadCodeOf(text: string): string | null {
  return text.match(BARE_LOAD_CODE_PATTERN)?.[1].toUpperCase() ?? null;
}

export type ClassifiedText =
  | { kind: Extract<ReplyValueKind, 'rate'>; rate: number; truckNumber: string | null }
  | { kind: Extract<ReplyValueKind, 'truck'>; truckNumber: string }
  | { kind: Extract<ReplyValueKind, 'dispatch'>; dispatch: DispatchDetails }
  | { kind: null };

/**
 * Decides what a free-text reply is (catalog CTAs: "Type your rate in ₹ and the truck number";
 * "Send the truck number if you have it"):
 * - a driver mobile in it → truck/driver details (not taken on WhatsApp yet; a mobile is not a rate);
 * - a rate, with or without a truck number → rate (+ truck);
 * - only a truck number → truck.
 */
export function classifyTypedReply(typedText: string): ClassifiedText {
  // "LOAD-1008" names a load; its digits must never become a ₹1,008 rate.
  const text = typedText.replace(LOAD_CODE_IN_TEXT_PATTERN, ' ');
  const dispatch = parseDispatchDetails(text);
  if (dispatch.driverMobile) return { kind: 'dispatch', dispatch };
  const truck = findTruckNumber(text);
  const rate = parseTypedRate(truck ? text.replace(truck.matched, ' ') : text);
  if (rate !== null) return { kind: 'rate', rate, truckNumber: truck?.truckNumber ?? null };
  if (truck) return { kind: 'truck', truckNumber: truck.truckNumber };
  return { kind: null };
}

// ---------------------------------------------------------------- our ids inside interactive messages

export interface OfferButtonId {
  action: OfferAction;
  loadRef: string;
  recipientRef: string;
}

export function encodeOfferButtonId({ action, loadRef, recipientRef }: OfferButtonId): string {
  return [action, loadRef, recipientRef].join(BUTTON_ID_SEPARATOR);
}

export function decodeOfferButtonId(buttonId: string | null): OfferButtonId | null {
  if (!buttonId) return null;
  const [action, loadRef, recipientRef] = buttonId.split(BUTTON_ID_SEPARATOR);
  if (
    !action ||
    !loadRef ||
    !recipientRef ||
    !(OFFER_ACTIONS as readonly string[]).includes(action)
  )
    return null;
  return { action: action as OfferAction, loadRef, recipientRef };
}

export const encodeBidRowId = (bidId: string): string => `${BID_ROW_ID_PREFIX}${bidId}`;

export function decodeBidRowId(rowId: string | null): string | null {
  return rowId?.startsWith(BID_ROW_ID_PREFIX)
    ? rowId.slice(BID_ROW_ID_PREFIX.length) || null
    : null;
}

/** The bid a Compare bids detail button is about: the 4th part of `action:loadRef:recipientRef:bidId`. */
export function bidIdOfButton(buttonId: string | null): string | null {
  return buttonId?.split(BUTTON_ID_SEPARATOR)[3] || null;
}

export const encodeLoadRowId = (loadRef: string): string => `${LIST_ROW_ID_PREFIX}${loadRef}`;

export function decodeLoadRowId(rowId: string | null): string | null {
  return rowId?.startsWith(LIST_ROW_ID_PREFIX)
    ? rowId.slice(LIST_ROW_ID_PREFIX.length) || null
    : null;
}

/** The Give rate form's answer (WhatsApp Flow response_json). The rate field is numbers-only in
 *  the form, but is still checked here: a whole rupee amount inside TYPED_RATE_RANGE. The truck
 *  number is optional and normalised like a typed one (PB10AB1234). */
export function parseRateForm(response: Record<string, unknown> | null): RateFormReply {
  const rawRate = response?.[RATE_FORM_FIELDS.rate];
  const amount = Number(String(rawRate ?? '').replace(/[,\s₹]/g, ''));
  const rate =
    Number.isInteger(amount) && amount >= TYPED_RATE_RANGE.min && amount <= TYPED_RATE_RANGE.max
      ? amount
      : null;
  const rawTruck = response?.[RATE_FORM_FIELDS.truckNumber];
  const truckNumber =
    typeof rawTruck === 'string' && rawTruck.trim()
      ? (findTruckNumber(rawTruck)?.truckNumber ?? null)
      : null;
  return { rate, truckNumber };
}

/** LS_N_0138 Still need it (WhatsApp Flow ls_new_reporting_form): the new reporting time from its
 *  date (YYYY-MM-DD) and time (HH:mm, India time), or null when either is missing or unreadable. */
export function parseNewReportingForm(response: Record<string, unknown> | null): Date | null {
  const date = response?.[NEW_REPORTING_FORM_FIELDS.date];
  const time = response?.[NEW_REPORTING_FORM_FIELDS.time];
  if (typeof date !== 'string' || typeof time !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim()) || !/^\d{1,2}:\d{2}$/.test(time.trim())) return null;
  const [hours, minutes] = time.trim().split(':');
  const at = new Date(`${date.trim()}T${hours.padStart(2, '0')}:${minutes}:00+05:30`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** The price form's answer (WhatsApp Flow ls_price_form, LS_N_0067 Negotiate): whole rupees inside
 *  TYPED_RATE_RANGE, or null. */
export function parsePriceForm(response: Record<string, unknown> | null): number | null {
  for (const field of PRICE_FORM_FIELDS) {
    const amount = Number(String(response?.[field] ?? '').replace(/[,\s₹]/g, ''));
    if (
      Number.isInteger(amount) &&
      amount >= TYPED_RATE_RANGE.min &&
      amount <= TYPED_RATE_RANGE.max
    )
      return amount;
  }
  return null;
}

/** The truck form's answer (WhatsApp Flow ls_truck_form, field truck_no): the truck number,
 *  normalised like a typed one (MH12AB1234), or null when it isn't one. */
export function parseTruckForm(response: Record<string, unknown> | null): string | null {
  const rawTruck = response?.[TRUCK_FORM_FIELDS.truckNumber];
  return typeof rawTruck === 'string' ? (findTruckNumber(rawTruck)?.truckNumber ?? null) : null;
}

/** The truck and driver form's answer (WhatsApp Flow ls_truck_driver_form, LS_N_0121): the same
 *  details as a typed reply, from the form's fields. The DL photos come as Meta media ids, with
 *  no download link yet, so only their presence is read; the ids stay on the inbound record. */
export function parseDispatchForm(response: Record<string, unknown> | null): DispatchDetails & {
  hasDlPhotos: boolean;
} {
  const field = (name: string): string => {
    const value = response?.[name];
    return typeof value === 'string'
      ? value.trim()
      : typeof value === 'number'
        ? String(value)
        : '';
  };
  const mobile = onlyDigits(field(DISPATCH_FORM_FIELDS.driverMobile)).slice(-INDIAN_MOBILE_DIGITS);
  const driverMobile = INDIAN_MOBILE_PATTERN.test(mobile) ? mobile : null;
  const licenceMatch = field(DISPATCH_FORM_FIELDS.licenceNumber).match(LICENCE_PATTERN);
  const driverName = field(DISPATCH_FORM_FIELDS.driverName).replace(/\s+/g, ' ');
  const hasPhoto = (name: string) => {
    const value = response?.[name];
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  };
  return {
    truckNumber: findTruckNumber(field(DISPATCH_FORM_FIELDS.truckNumber))?.truckNumber ?? null,
    driverName,
    driverMobile,
    licenceNumber: licenceMatch ? licenceMatch[0].toUpperCase().replace(/[\s-]/g, '') : null,
    dateOfBirth: findDate(field(DISPATCH_FORM_FIELDS.dateOfBirth))?.iso ?? null,
    isComplete: driverMobile !== null && driverName.length > 1,
    hasDlPhotos: hasPhoto(DISPATCH_FORM_FIELDS.dlFront) && hasPhoto(DISPATCH_FORM_FIELDS.dlBack),
  };
}

/** The receiver form's answer (WhatsApp Flow ls_receiver_form, LS_N_0081): the name, and the
 *  mobile as 10 digits — null where a field is empty or the mobile isn't a valid one. */
export function parseReceiverForm(response: Record<string, unknown> | null): ReceiverFormReply {
  const rawName = response?.[RECEIVER_FORM_FIELDS.name];
  const rawPhone = response?.[RECEIVER_FORM_FIELDS.phone];
  const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : null;
  const digits =
    typeof rawPhone === 'string' || typeof rawPhone === 'number'
      ? onlyDigits(String(rawPhone)).slice(-INDIAN_MOBILE_DIGITS)
      : '';
  return { name, phone: INDIAN_MOBILE_PATTERN.test(digits) ? digits : null };
}

/** The first download link in a Flow media answer: a link itself, or a media object / list of them
 *  carrying `url`, `cdn_url`, `link` or `media_url`. */
function mediaRefOf(value: unknown): string | null {
  if (typeof value === 'string') return /^https?:\/\//i.test(value.trim()) ? value.trim() : null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const ref = mediaRefOf(item);
      if (ref) return ref;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const key of ['url', 'cdn_url', 'link', 'media_url']) {
      const ref = mediaRefOf((value as Record<string, unknown>)[key]);
      if (ref) return ref;
    }
  }
  return null;
}

/** The papers form's answer (WhatsApp Flow ls_papers_form, LS_N_0074). */
export function parseLoadingPapersForm(
  response: Record<string, unknown> | null,
): LoadingPapersFormReply {
  const ticked = response?.[PAPERS_FORM_FIELDS.elr];
  const requestElr = Array.isArray(ticked)
    ? ticked.length > 0
    : ticked === true || ticked === 'true' || ticked === 'yes';
  return {
    invoiceRef: mediaRefOf(response?.[PAPERS_FORM_FIELDS.invoice]),
    ewayBillRef: mediaRefOf(response?.[PAPERS_FORM_FIELDS.ewayBill]),
    lrRef: mediaRefOf(response?.[PAPERS_FORM_FIELDS.lr]),
    requestElr,
  };
}

/** The payment form's answer (WhatsApp Flow ls_payment_form, LS_N_0091): the amount in rupees
 *  ("1,25,000", "₹ 5000.50"), the UTR or reference, and the link to the proof when there is one. */
export function parsePaymentForm(response: Record<string, unknown> | null): PaymentFormReply {
  const rawAmount = response?.[PAYMENT_FORM_FIELDS.amount];
  const rawUtr = response?.[PAYMENT_FORM_FIELDS.utr];
  const amount =
    typeof rawAmount === 'number'
      ? rawAmount
      : typeof rawAmount === 'string'
        ? Number(rawAmount.replace(/[₹,\s]/g, ''))
        : NaN;
  return {
    amount: Number.isFinite(amount) && amount > 0 ? amount : null,
    utr: typeof rawUtr === 'string' && rawUtr.trim() ? rawUtr.trim() : null,
    proofRef: mediaRefOf(response?.[PAYMENT_FORM_FIELDS.proof]),
  };
}
