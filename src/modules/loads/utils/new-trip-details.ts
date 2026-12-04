import { LoadEntity } from '../entities/load.entity';
import { GOOGLE_MAPS_DIRECTIONS_URL } from './loads.types';
import { resolveLoadOrigin } from './load-origin';
import { NewTripDetails } from './new-trip.interface';

/** "lat,lng" when both are known, else the address parts joined; null when there is nothing. */
export function mapsDestinationOf(
  latitude: string | number | null | undefined,
  longitude: string | number | null | undefined,
  addressParts: (string | null | undefined)[],
): string | null {
  if (latitude != null && longitude != null && latitude !== '' && longitude !== '') {
    return `${latitude},${longitude}`;
  }
  const address = addressParts.filter(Boolean).join(', ');
  return address || null;
}

/**
 * LS_N_0128's values for a load: the loading point (the load's own point, else the requisition's,
 * else the posting's pickup point, else the posted pickup address), the reporting time, the
 * loading contact and the directions link. `load` needs its origin relations
 * (LoadRepository.findDetailById).
 */
export function newTripDetailsOf(load: LoadEntity): NewTripDetails {
  const point =
    load.loadingPoint ?? load.requisition?.loadingPoint ?? load.posting?.pickupLoadingPoint ?? null;
  const address = load.posting?.pickupAddress ?? null;

  let loadingPoint: string | null = null;
  let destination: string | null = null;
  if (point) {
    loadingPoint = [point.title, point.city].filter(Boolean).join(', ');
    destination = mapsDestinationOf(point.latitude, point.longitude, [
      point.title,
      point.city,
      point.pinCode,
    ]);
  } else if (address) {
    loadingPoint =
      [address.label, address.areaLocality || address.city].filter(Boolean).join(', ') || null;
    destination = mapsDestinationOf(address.latitude, address.longitude, [
      address.addressLine1,
      address.areaLocality,
      address.city,
      address.pinCode,
    ]);
  }

  const contactName = load.loadingContactName ?? point?.contactPersonName ?? null;
  const contactPhone = load.loadingContactPhone ?? point?.contactPersonNumber ?? null;
  const loadingContact = [contactName, contactPhone].filter(Boolean).join(', ') || null;

  const directionsDestination = destination ? encodeURIComponent(destination) : null;
  return {
    loadingPoint,
    reportingAt: load.posting?.pickupAt ?? null,
    reportingDate: resolveLoadOrigin(load).pickupDate,
    loadingContact,
    directionsDestination,
    directionsUrl: directionsDestination
      ? `${GOOGLE_MAPS_DIRECTIONS_URL}${directionsDestination}`
      : null,
  };
}
