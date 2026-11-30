import {
  DUE_DATE_FORMAT_OPTIONS,
  INDIAN_NUMBER_LOCALE,
  REPORTING_TIME_FORMAT_OPTIONS,
  TEMPLATE_VALUE_NOT_GIVEN,
} from '../messaging.constants';
import type { PostAddress, TruckPick } from '../../loads/load-posting/utils/load-posting.types';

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

/** "14 ft open body, 6 wheel, 4 t" for {{truck_type}}; `fallback` (the board's "14 ft" label)
 *  when the posting has no picker choice. */
export function formatTruckType(pick: TruckPick | null, fallback: string): string {
  if (!pick) return fallback;
  return `${pick.bodyLengthFt} ft ${pick.body} body, ${pick.wheel} wheel, ${pick.capacityTons} t`;
}
