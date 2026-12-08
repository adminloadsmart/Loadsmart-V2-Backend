import type { CustomerDeliveryPointEntity } from '../customers/entities/customer-delivery-point.entity';
import type { LoadPostingEntity } from '../loads/load-posting/entities/load-posting.entity';
import type { PostAddress } from '../loads/load-posting/utils/load-posting.types';
import type { LoadEntity } from '../loads/entities/load.entity';
import type { LoadingPointEntity } from '../masters/loading-point/entities/loading-point.entity';

/** One end of the lane on the Tracking load page (Scope of Work §4): the full address to copy and
 *  where Google Maps opens when it is clicked. */
export interface PlaceView {
  label: string;
  /** The full address on one line — what the copy icon copies. */
  address: string;
  city: string | null;
  state: string | null;
  pinCode: string | null;
  lat: number | null;
  lng: number | null;
  mapsUrl: string;
}

/** A person to call, as the contacts card shows them — numbers in full, never masked. */
export interface ContactView {
  name: string | null;
  phone: string | null;
  designation?: string | null;
}

interface PlaceParts {
  label: string;
  lines: (string | null | undefined)[];
  city: string | null;
  state: string | null;
  pinCode: string | null;
  lat: string | number | null;
  lng: string | number | null;
}

const toNumber = (value: string | number | null): number | null => {
  if (value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/** Google Maps at the point's pin when it has one, else a search for its address. */
export function mapsUrl(lat: number | null, lng: number | null, address: string): string {
  const query = lat !== null && lng !== null ? `${lat},${lng}` : address;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

function placeView(parts: PlaceParts): PlaceView {
  const pieces = [
    parts.label,
    ...parts.lines,
    parts.city,
    [parts.state, parts.pinCode].filter(Boolean).join(' '),
  ]
    .map((piece) => piece?.trim())
    .filter((piece): piece is string => !!piece);
  // "Plant 2, Plant 2, Pune" — a label repeated in the first line is said once.
  const address = [...new Set(pieces)].join(', ');
  const lat = toNumber(parts.lat);
  const lng = toNumber(parts.lng);
  return {
    label: parts.label,
    address,
    city: parts.city,
    state: parts.state,
    pinCode: parts.pinCode,
    lat,
    lng,
    mapsUrl: mapsUrl(lat, lng, address),
  };
}

function fromLoadingPoint(point: LoadingPointEntity): PlaceView {
  return placeView({
    label: point.title,
    lines: [point.addressLine1, point.addressLine2, point.landmark, point.areaLocality],
    city: point.city,
    state: point.state,
    pinCode: point.pinCode,
    lat: point.latitude,
    lng: point.longitude,
  });
}

function fromDeliveryPoint(point: CustomerDeliveryPointEntity): PlaceView {
  return placeView({
    label: point.location,
    lines: [point.addressLine1, point.addressLine2, point.landmark, point.areaLocality],
    city: point.city,
    state: point.state,
    pinCode: point.pinCode,
    lat: point.latitude,
    lng: point.longitude,
  });
}

function fromAddress(address: PostAddress): PlaceView {
  return placeView({
    label: address.label,
    lines: [address.addressLine1, address.areaLocality],
    city: address.city,
    state: address.state,
    pinCode: address.pinCode,
    lat: address.latitude,
    lng: address.longitude,
  });
}

type PanelPosting = Pick<
  LoadPostingEntity,
  | 'pickupLoadingPoint'
  | 'pickupAddress'
  | 'dropCustomerDeliveryPoint'
  | 'dropLoadingPoint'
  | 'dropAddress'
>;

/** Where the truck loads: the point changed on the load, else the posting's saved point, else the
 *  address typed on Post a load. Needs the relations loaded. */
export function pickupPlace(
  load: Pick<LoadEntity, 'loadingPoint'>,
  posting: PanelPosting | null,
): PlaceView | null {
  if (load.loadingPoint) return fromLoadingPoint(load.loadingPoint);
  if (posting?.pickupLoadingPoint) return fromLoadingPoint(posting.pickupLoadingPoint);
  return posting?.pickupAddress ? fromAddress(posting.pickupAddress) : null;
}

/** Where it unloads: the customer's unloading point, the shipper's own location, else the typed
 *  address. */
export function dropPlace(posting: PanelPosting | null): PlaceView | null {
  if (posting?.dropCustomerDeliveryPoint)
    return fromDeliveryPoint(posting.dropCustomerDeliveryPoint);
  if (posting?.dropLoadingPoint) return fromLoadingPoint(posting.dropLoadingPoint);
  return posting?.dropAddress ? fromAddress(posting.dropAddress) : null;
}

const person = (name: string | null, phone: string | null): ContactView | null =>
  name || phone ? { name, phone } : null;

/** Who meets the truck at loading: the contact set on this load first, then the point's own
 *  contacts (primary first, then the others), each number once. */
export function loadingContacts(
  load: Pick<LoadEntity, 'loadingContactName' | 'loadingContactPhone' | 'loadingPoint'>,
  posting: Pick<LoadPostingEntity, 'pickupLoadingPoint'> | null,
): ContactView[] {
  const point = load.loadingPoint ?? posting?.pickupLoadingPoint ?? null;
  const candidates: (ContactView | null)[] = [
    person(load.loadingContactName, load.loadingContactPhone),
    point ? person(point.contactPersonName, point.contactPersonNumber) : null,
    ...(point?.contacts ?? []).map((contact) =>
      contact.fullName || contact.phone
        ? { name: contact.fullName, phone: contact.phone, designation: contact.designation }
        : null,
    ),
  ];
  return uniqueByPhone(candidates);
}

/** Who receives the truck: the receiver added on the load, then the unloading point's POC. */
export function unloadingContacts(
  load: Pick<LoadEntity, 'unloadingContactName' | 'unloadingContactPhone'>,
  posting: Pick<LoadPostingEntity, 'dropCustomerDeliveryPoint' | 'dropLoadingPoint'> | null,
): ContactView[] {
  const delivery = posting?.dropCustomerDeliveryPoint;
  const own = posting?.dropLoadingPoint;
  return uniqueByPhone([
    person(load.unloadingContactName, load.unloadingContactPhone),
    delivery ? person(delivery.pocName, delivery.pocPhone) : null,
    own ? person(own.contactPersonName, own.contactPersonNumber) : null,
  ]);
}

function uniqueByPhone(candidates: (ContactView | null)[]): ContactView[] {
  const seen = new Set<string>();
  const out: ContactView[] = [];
  for (const contact of candidates) {
    if (!contact) continue;
    const key = (contact.phone ?? contact.name ?? '').replace(/\D/g, '').slice(-10) || contact.name;
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(contact);
  }
  return out;
}
