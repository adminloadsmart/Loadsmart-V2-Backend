import type { LoadChange } from '../../loads/load-posting/utils/load-changes';
import {
  DUE_DATE_FORMAT_OPTIONS,
  INDIAN_NUMBER_LOCALE,
  REPORTING_TIME_FORMAT_OPTIONS,
  TEMPLATE_VALUE_NOT_GIVEN,
  NOTE_NONE_TEXT,
  ODC_NO_TEXT,
  ODC_YES_TEXT,
} from '../messaging.constants';
import { TRANSPORTER_TRUCK_BODY_LABELS } from '../../masters/transporter/transporter-truck.constants';
import {
  currentTruckPick,
  type PostAddress,
  type TruckPick,
} from '../../loads/load-posting/utils/load-posting.types';

const reportingTimeFormat = new Intl.DateTimeFormat(
  INDIAN_NUMBER_LOCALE,
  REPORTING_TIME_FORMAT_OPTIONS,
);

/** "15 Nov, 10:00 am" in India time — the reporting time on an offer. */
export function formatReportingTime(at: Date | null): string {
  return at ? reportingTimeFormat.format(at) : TEMPLATE_VALUE_NOT_GIVEN;
}

const dueDateFormat = new Intl.DateTimeFormat(INDIAN_NUMBER_LOCALE, DUE_DATE_FORMAT_OPTIONS);

/** "25 Nov" in India time — a due date ({{pod_due_date}}). */
export function formatDueDate(at: Date): string {
  return dueDateFormat.format(at);
}

/** "45,000" — rupees without paise, Indian grouping. */
export function formatRupees(rate: string | null): string {
  if (rate === null) return TEMPLATE_VALUE_NOT_GIVEN;
  return Number(rate).toLocaleString(INDIAN_NUMBER_LOCALE, { maximumFractionDigits: 0 });
}

/** "32" or "32.5" tonnes for {{weight}}; "-" when not posted. */
export function formatTonnes(weightTonnes: string | null): string {
  if (!weightTonnes || !Number(weightTonnes)) return TEMPLATE_VALUE_NOT_GIVEN;
  return String(Number(weightTonnes));
}

/** One line, for a template variable: Meta rejects line breaks and tabs in a variable's value. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** "Plot 12, Industrial Area Phase 8, Mohali, Punjab 160055" — the complete address for
 *  {{from_address}} / {{to_address}} (LS_N_0105; user, 27 Nov 2026). Never the point's `label`:
 *  it can be the shipper's own name for the site, and brokers never see the shipper. */
export function formatFullAddress(address: PostAddress | null): string {
  if (!address) return TEMPLATE_VALUE_NOT_GIVEN;
  const stateAndPin = [address.state, address.pinCode].filter(Boolean).join(' ');
  const parts = [address.addressLine1, address.areaLocality, address.city, stateAndPin]
    .map((part) => oneLine(part ?? ''))
    .filter((part) => part.length > 0)
    // A pick from Google often repeats the area in line 1; keep each part once.
    .filter(
      (part, index, all) =>
        all.findIndex((other) => other.toLowerCase() === part.toLowerCase()) === index,
    );
  return parts.length ? parts.join(', ') : TEMPLATE_VALUE_NOT_GIVEN;
}

/** "14 ft open body, 4 t" or "32 ft multi axle container, 18 t" for {{truck_type}}; `fallback`
 *  (the board's "14 ft" label) when the posting has no picker choice. */
export function formatTruckType(stored: TruckPick | null, fallback: string): string {
  if (!stored) return fallback;
  const pick = currentTruckPick(stored);
  const body =
    pick.body === 'open' || pick.body === 'closed'
      ? `${pick.body} body`
      : `${TRANSPORTER_TRUCK_BODY_LABELS[pick.body].toLowerCase()} container`;
  return `${pick.bodyLengthFt} ft ${body}, ${pick.capacityTons} t`;
}

/** {{odc}}: always filled (load-flow spec, BID-T1 / LS_N_0120 v2). */
export function formatOdc(isOdc: boolean): string {
  return isOdc ? ODC_YES_TEXT : ODC_NO_TEXT;
}

/** {{note}}: the shipper's note for transporters on one line ("; " for each line break, as Meta
 *  variables can't hold them), or "None" when there is none. */
export function formatShipperNote(note: string | null): string {
  const oneLineNote = (note ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('; ')
    .replace(/[\t ]+/g, ' ');
  return oneLineNote || NOTE_NONE_TEXT;
}

/** "Cartons" for {{packaging}}. */
export function formatPackaging(packaging: string | null): string {
  if (!packaging) return TEMPLATE_VALUE_NOT_GIVEN;
  return packaging.charAt(0).toUpperCase() + packaging.slice(1);
}

const CHANGE_LABELS = {
  reporting_time: 'Reporting time',
  pickup: 'Pickup address',
  drop: 'Drop address',
  truck_type: 'Truck type',
} as const;

/** PLC-04's {{changed_fields}}: "Reporting time (was …), Drop address". */
export function formatChangedFields(changes: readonly LoadChange[]): string {
  return changes
    .map((change) =>
      change.field === 'reporting_time'
        ? `${CHANGE_LABELS[change.field]} (was ${formatReportingTime(change.previous)})`
        : CHANGE_LABELS[change.field],
    )
    .join(', ');
}

/** The token in a public tracking link ("https://…/track/{token}"), or null. */
export function trackingTokenOf(url: string | null): string | null {
  return url?.match(/\/track\/([^/?#]+)/)?.[1] ?? null;
}
