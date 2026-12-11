import type { TransporterTruckType } from '../transporter/transporter-truck.constants';

export function sameTruckType(a?: TransporterTruckType | null, b?: TransporterTruckType | null) {
  if (!a || !b) return !a && !b;
  return (
    a.bodyType === b.bodyType &&
    Number(a.capacityTons) === Number(b.capacityTons) &&
    a.lengthFt === b.lengthFt
  );
}

/** The lane's contracts an indent for `truck` can use: those for that truck type, plus a
 *  transporter's contract with no truck type (made before U64) unless they have one for this truck
 *  that is valid today. */
export function contractsForTruck<
  T extends {
    transporterId: string;
    truckType?: TransporterTruckType | null;
    validFrom: string;
    validTo: string;
  },
>(contracts: T[], truck: TransporterTruckType, today: string): T[] {
  const typed = new Set(
    contracts
      .filter(
        (c) =>
          c.truckType &&
          sameTruckType(c.truckType, truck) &&
          c.validFrom <= today &&
          c.validTo >= today,
      )
      .map((c) => c.transporterId),
  );
  return contracts.filter((c) =>
    c.truckType ? sameTruckType(c.truckType, truck) : !typed.has(c.transporterId),
  );
}

/** Add a contract → "Billing unit": the agreed rate is per ton or per truck. */
export const CONTRACT_BILLING_UNITS = ['per_ton', 'per_truck'] as const;
export type ContractBillingUnit = (typeof CONTRACT_BILLING_UNITS)[number];

/** Derived from validity, never stored: upcoming (starts later), active, expiring (ends within
 *  CONTRACT_EXPIRING_WINDOW_DAYS), expired. */
export const CONTRACT_DISPLAY_STATUSES = ['upcoming', 'active', 'expiring', 'expired'] as const;
export type ContractDisplayStatus = (typeof CONTRACT_DISPLAY_STATUSES)[number];

export const CONTRACT_EXPIRING_WINDOW_DAYS = 30;

/** P1 = primary carrier (gets the load first in dispatch indent automation), P2, … */
export const CONTRACT_MAX_PRIORITY = 9;

export const CONTRACT_SORT_FIELDS = ['share', 'priority', 'validTo', 'createdAt', 'rate'] as const;
export type ContractSortField = (typeof CONTRACT_SORT_FIELDS)[number];
