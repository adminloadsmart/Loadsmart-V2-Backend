import { LoadEntity } from '../entities/load.entity';
import { GOOGLE_MAPS_DIRECTIONS_URL } from './loads.types';
import { mapsDestinationOf } from './new-trip-details';
import { DeliveryPointDetails } from './new-trip.interface';
import { APPOINTMENT_DATE_FORMAT } from './delivery-point.constants';

/** "5 Dec" for an appointment's YYYY-MM-DD date (a calendar date: formatted as UTC). */
function appointmentDateOf(date: string | null): string | null {
  if (!date) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : APPOINTMENT_DATE_FORMAT.format(parsed);
}

/**
 * LS_N_0131's values for a load: the unloading point (the requisition's delivery point, else the
 * posting's drop delivery point or loading point, else the posted drop address), the receiver and
 * the appointment slot on the load, and the directions link. `load` needs its relations
 * (LoadRepository.findDetailById).
 */
export function deliveryPointDetailsOf(load: LoadEntity): DeliveryPointDetails {
  const deliveryPoint =
    load.requisition?.customerDeliveryPoint ?? load.posting?.dropCustomerDeliveryPoint ?? null;
  const dropPoint = load.posting?.dropLoadingPoint ?? null;
  const address = load.posting?.dropAddress ?? null;

  let unloadingPoint: string | null = null;
  let destination: string | null = null;
  if (deliveryPoint) {
    unloadingPoint = [deliveryPoint.location, deliveryPoint.city].filter(Boolean).join(', ');
    destination = mapsDestinationOf(deliveryPoint.latitude, deliveryPoint.longitude, [
      deliveryPoint.addressLine1,
      deliveryPoint.city,
      deliveryPoint.pinCode,
    ]);
  } else if (dropPoint) {
    unloadingPoint = [dropPoint.title, dropPoint.city].filter(Boolean).join(', ');
    destination = mapsDestinationOf(dropPoint.latitude, dropPoint.longitude, [
      dropPoint.title,
      dropPoint.city,
      dropPoint.pinCode,
    ]);
  } else if (address) {
    unloadingPoint =
      [address.label, address.areaLocality || address.city].filter(Boolean).join(', ') || null;
    destination = mapsDestinationOf(address.latitude, address.longitude, [
      address.addressLine1,
      address.areaLocality,
      address.city,
      address.pinCode,
    ]);
  }

  const slot =
    [appointmentDateOf(load.unloadingAppointmentDate), load.unloadingAppointmentSlot]
      .filter(Boolean)
      .join(', ') || null;
  const directionsDestination = destination ? encodeURIComponent(destination) : null;
  return {
    unloadingPoint: unloadingPoint || null,
    receiverName: load.unloadingContactName,
    receiverPhone: load.unloadingContactPhone,
    slot,
    directionsDestination,
    directionsUrl: directionsDestination
      ? `${GOOGLE_MAPS_DIRECTIONS_URL}${directionsDestination}`
      : null,
  };
}
