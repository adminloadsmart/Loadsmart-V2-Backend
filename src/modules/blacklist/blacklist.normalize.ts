import { BlacklistKind, BlacklistLookup } from './blacklist.types';

const alphanumeric = (value: string) => value.replace(/[^a-z0-9]/gi, '').toUpperCase();

/** Digits only, last 10; null when there aren't 10. */
export const normalisePhone = (value: string): string | null => {
  const digits = value.replace(/\D/g, '').slice(-10);
  return digits.length === 10 ? digits : null;
};

export const normaliseGstin = alphanumeric;
export const normalisePan = alphanumeric;
export const normaliseDl = alphanumeric;
export const normaliseTruck = alphanumeric;

/** A GSTIN's characters 3 to 12 are the holder's PAN. */
export const panOfGstin = (gstin: string): string | null =>
  gstin.length === 15 ? gstin.slice(2, 12) : null;

const STATE_SERIES = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/;
const BHARAT_SERIES = /^(\d{2})(BH)(\d{4})([A-Z]{1,2})$/;

export const isTruckNumber = (value: string): boolean => {
  const plate = normaliseTruck(value);
  return /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/.test(plate) || BHARAT_SERIES.test(plate);
};

/** The number spaced as on the RC: "PB 10 AB 1234", "22 BH 1234 AA". */
export const formatTruckNumber = (value: string): string => {
  const plate = normaliseTruck(value);
  const parts = plate.match(BHARAT_SERIES) ?? plate.match(STATE_SERIES);
  return parts ? parts.slice(1).filter(Boolean).join(' ') : plate;
};

export interface BlacklistKey {
  kind: BlacklistKind;
  value: string;
}

/** The normalised identifiers of a lookup — what is stored and what is matched. */
export function blacklistKeys(lookup: BlacklistLookup): BlacklistKey[] {
  const keys: BlacklistKey[] = [];
  const add = (kind: BlacklistKind, value: string | null | undefined) => {
    if (value && !keys.some((key) => key.kind === kind && key.value === value)) {
      keys.push({ kind, value });
    }
  };
  const gstin = lookup.gstin ? normaliseGstin(lookup.gstin) : null;
  add('gstin', gstin);
  if (lookup.pan) add('pan', normalisePan(lookup.pan));
  if (gstin) add('pan', panOfGstin(gstin));
  for (const phone of lookup.phones ?? []) if (phone) add('phone', normalisePhone(phone));
  if (lookup.dlNo) add('dl', normaliseDl(lookup.dlNo));
  for (const vehicle of lookup.vehicles ?? []) if (vehicle) add('vehicle', normaliseTruck(vehicle));
  return keys;
}
