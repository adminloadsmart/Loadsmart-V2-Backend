import type { PostAddress, TruckPick } from './load-posting.types';

/** PLC-04: what a shipper's edit changed that the people asked for a rate must hear about. */
export type LoadChange =
  { field: 'reporting_time'; previous: Date } | { field: 'pickup' | 'drop' | 'truck_type' };

export interface ChangeableLoadDetails {
  pickupAt: Date;
  pickupAddress: PostAddress;
  dropAddress: PostAddress;
  truckPick: TruckPick | null;
  truckLengthFt: number | string | null;
}

/** Only what the rate request showed: the address lines, the reporting time and the truck. */
const placeOf = (address: PostAddress) =>
  [address.addressLine1, address.areaLocality, address.city, address.state, address.pinCode]
    .map((part) => part ?? '')
    .join('|');

const truckOf = (details: ChangeableLoadDetails) =>
  JSON.stringify([
    Object.entries(details.truckPick ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    String(details.truckLengthFt ?? ''),
  ]);

export function loadChanges(
  before: ChangeableLoadDetails,
  after: ChangeableLoadDetails,
): LoadChange[] {
  const changes: LoadChange[] = [];
  if (before.pickupAt.getTime() !== after.pickupAt.getTime())
    changes.push({ field: 'reporting_time', previous: before.pickupAt });
  if (placeOf(before.pickupAddress) !== placeOf(after.pickupAddress))
    changes.push({ field: 'pickup' });
  if (placeOf(before.dropAddress) !== placeOf(after.dropAddress)) changes.push({ field: 'drop' });
  if (truckOf(before) !== truckOf(after)) changes.push({ field: 'truck_type' });
  return changes;
}
