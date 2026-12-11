import type { ApStatus, BalanceRequestStatus } from './loadsmart.types';

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Payables (handover §8): the AP status, the carrier balance a load can still ask for, and the
 * checks on the dates and references Payables types. Pure — the service feeds it the facts.
 */

/** "AWB should be 5 to 20 letters or digits". */
export const AWB_PATTERN = /^[A-Za-z0-9]{5,20}$/;
export const AWB_MESSAGE = 'AWB should be 5 to 20 letters or digits';

/** Whole rupees: the amounts Payables types (deductions, requests). */
export function isWholeRupees(amount: number): boolean {
  return Number.isInteger(amount);
}

/** A back-dated business date: not in the future, not before the event it depends on. Dates are
 *  IST `YYYY-MM-DD` strings, which compare as text. Returns the problem, or null when fine. */
export function businessDateProblem(
  date: string,
  today: string,
  notBefore: string | null,
  notBeforeLabel: string,
): string | null {
  if (date > today) return 'The date cannot be in the future';
  if (notBefore && date < notBefore) return `The date cannot be before ${notBeforeLabel}`;
  return null;
}

/** The carrier balance's old single-payment status (`raised` → `approved` → `paid`), worked out
 *  from the AP status, for the screens that still show one balance per load. */
export function balanceStatusOf(status: ApStatus | null): 'raised' | 'approved' | 'paid' | null {
  if (status === 'payment_requested') return 'raised';
  if (status === 'carrier_partially_paid') return 'approved';
  if (status === 'carrier_fully_paid') return 'paid';
  return null;
}

export interface LiveRequest {
  status: BalanceRequestStatus;
  /** The transfers recorded equal the request's net. */
  paid: boolean;
}

export interface ApStatusInput {
  /** Nobody in Payables has claimed the load. */
  unclaimed: boolean;
  requests: LiveRequest[];
  /** What can still be requested (balance before TDS less live requests). */
  availableToRequest: number;
  podLost: boolean;
  podReceived: boolean;
  /** Payables recorded how the original POD is coming. */
  podMethodRecorded: boolean;
  /** Tracking marked the load Delivered with issues. */
  deliveredWithIssues: boolean;
}

/** The one status Payables shows for a load, in the §8.2 order of precedence. */
export function apStatus(input: ApStatusInput): ApStatus {
  if (input.unclaimed) return 'new';
  const live = input.requests.filter(
    (request) => request.status === 'pending' || request.status === 'approved',
  );
  if (live.length) {
    if (live.every((request) => request.paid) && input.availableToRequest <= 0.005) {
      return 'carrier_fully_paid';
    }
    if (live.some((request) => request.status === 'approved')) return 'carrier_partially_paid';
    return 'payment_requested';
  }
  if (input.podLost) return 'pod_lost';
  if (input.podReceived) return 'original_pod_received';
  if (input.podMethodRecorded) return 'original_pod_in_transit';
  return input.deliveredWithIssues ? 'delivered_with_issues' : 'delivered_without_issues';
}

export interface BalanceFigures {
  partnerTrip: number;
  /** Approved charges that go with the balance or the advance (the advance is taken off below). */
  approvedCharges: number;
  /** Only an advance actually paid. */
  advancePaid: number;
  /** The late original POD penalty — nothing for a lost POD. */
  penalty: number;
  /** The deduction Customer Support agreed with the shipper, carried over from the claim. */
  csDeduction: number;
  /** Deductions Payables added. */
  apDeductions: number;
}

/** "Carrier balance before TDS = agreed carrier freight + approved With balance charges −
 *  advance paid − POD penalty − deductions". */
export function balanceBeforeTds(figures: BalanceFigures): number {
  return round2(
    figures.partnerTrip +
      figures.approvedCharges -
      figures.advancePaid -
      figures.penalty -
      figures.csDeduction -
      figures.apDeductions,
  );
}

/** "Available to request = carrier balance before TDS − gross of pending and approved requests." */
export function availableToRequest(beforeTds: number, liveGross: number[]): number {
  return round2(beforeTds - liveGross.reduce((sum, gross) => sum + gross, 0));
}

/** TDS and the net transfer on one request: "Net payable = request gross − TDS on it". */
export function requestAmounts(gross: number, tdsPercent: number) {
  const tds = round2((gross * tdsPercent) / 100);
  return { gross: round2(gross), tds, net: round2(gross - tds) };
}

/** A request is paid when the transfers recorded equal its net. */
export function requestPaid(net: number, transfers: number[]): boolean {
  return round2(transfers.reduce((sum, amount) => sum + amount, 0)) >= round2(net) - 0.005;
}
