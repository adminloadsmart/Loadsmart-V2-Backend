import type {
  GooglePlaceDetailsResult,
  GooglePlacesClient,
} from '../../../adapters/google-places.client';
import type { TrackingCreateTripResult } from '../../../adapters/tracking.client';
import type { UlipVahanResult } from '../../../adapters/ulip.client';
import { NotFoundError, ServiceUnavailableError, ValidationError } from '../../../shared/errors';
import { ImportFileType, parseImportSheet } from '../../../shared/import/parse';
import { buildImportSample } from '../../../shared/import/sample';
import { AuditService } from '../../audit/audit.service';
import type { VerifyDriverDlResult } from '../../driver/drivers.interface';
import type { TripMasterPoints } from '../../geofences/master-point-geofences';
import { toPlaceDetails } from '../../places/places.service';
import { TRIP_IMPORT_COLUMNS, TripImportSheetRow } from './trip-import.columns';
import { normalizeName, TripImportCustomer, TripImportRepository } from './trip-import.repository';
import { checkTripRow, metresBetween } from './trip-import.rules';
import type {
  TripImportIssue,
  TripImportMasterPlace,
  TripImportNewPlace,
  TripImportPlace,
  TripImportPreview,
  TripImportPreviewRow,
  TripImportReport,
  TripImportResult,
  TripImportTrip,
  TripLicenceStatus,
  TripPlaceKind,
  TripVahanStatus,
} from './trip-import.types';

/** Rows per file: every row is a Google search, a VAHAN and maybe a SARATHI lookup (paid). */
export const TRIP_IMPORT_MAX_ROWS = 100;
/** Lookups in flight at once — gentle on Google and ULIP. */
const CONCURRENCY = 4;
/** Pickup and drop pins closer than this are the same place. */
const SAME_PLACE_METRES = 100;

export const TRIP_IMPORT_SAMPLE_FILENAME = 'trips-bulk-upload-template.xlsx';

export interface TripImportDeps {
  places: Pick<GooglePlacesClient, 'autocomplete' | 'details' | 'geocode'>;
  vahan: { checkVahan(registrationNumber: string): Promise<UlipVahanResult> };
  licences: {
    verifyDrivingLicence(
      tenantId: string,
      licenseNumber: string,
      dateOfBirth: string,
    ): Promise<VerifyDriverDlResult>;
  };
  geofences: { ensure(tenantId: string, points: TripMasterPoints, actorId: string): Promise<void> };
  trips: {
    createTrip(
      tenantId: string,
      actor: { id: string; permissions: string[] },
      body: unknown,
    ): Promise<TrackingCreateTripResult>;
  };
}

/** Runs `task` over `items`, at most `limit` at a time, keeping results in input order. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const VAHAN_PAPERS: [keyof UlipVahanResult['papers'], string][] = [
  ['rcValidTo', 'RC'],
  ['insuranceValidTo', 'Insurance'],
  ['fitnessValidTo', 'Fitness'],
  ['pucValidTo', 'PUC'],
  ['permitValidTo', 'Permit'],
  ['roadTaxValidTo', 'Road tax'],
];

/** "Insurance expired 12 Oct 2026" for each paper whose validity has passed (as Create trip). */
export function expiredPapers(papers: UlipVahanResult['papers'], now: Date): string[] {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return VAHAN_PAPERS.flatMap(([key, label]) => {
    const value = papers?.[key];
    if (typeof value !== 'string') return [];
    const date = new Date(value);
    if (Number.isNaN(date.getTime()) || date >= today) return [];
    return [
      `${label} expired ${date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`,
    ];
  });
}

const newPlaceKey = (place: TripImportNewPlace, customerId: string | undefined) =>
  [
    place.kind,
    place.kind === 'customer_address' ? customerId : '',
    place.googlePlaceId ?? '',
    place.lat,
    place.lng,
    normalizeName(place.name),
  ].join('|');

/**
 * Tracking → "Bulk upload trips", in two steps like the driver import:
 *  - `preview` reads the sheet and resolves every row without saving anything: the customer by
 *    name, each place from its master by exact name or else searched on Google, the truck on
 *    VAHAN and the licence on SARATHI;
 *  - `import` takes the rows the user confirmed, saves each Google place to its master (with its
 *    pin, so it gets its geofence), fences the points and creates the trip on the tracking
 *    service as the user — the same POST /trips the Create trip drawer sends.
 * A trip's places must be masters: the tracking service only takes loading points and customer
 * delivery points, whose geofences come from this backend's master syncs.
 */
export class TripImportService {
  constructor(
    private readonly repository: TripImportRepository,
    private readonly deps: TripImportDeps,
    private readonly audit: AuditService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  sample(): Promise<Buffer> {
    return buildImportSample({
      sheetName: 'Trips',
      columns: TRIP_IMPORT_COLUMNS,
      notes: [
        `Up to ${TRIP_IMPORT_MAX_ROWS} trips per file. Upload shows a preview first; nothing is saved until you confirm.`,
        "Source and Destination: a name saved in your masters is used as it is. Anything else is searched on Google, and on import it is added to your masters (Loading points, or the customer's delivery points) with its map pin and a 2 km geofence. Add the PIN to help Google find the right place.",
        "With a Customer, the Destination is one of that customer's delivery points; without one, it is a Loading point.",
        'Every truck is checked on VAHAN and every licence (with a date of birth) on SARATHI. For a truck VAHAN cannot verify, upload its RC on the review screen and the trip goes for a manual check. A licence SARATHI cannot confirm needs photos: add that trip from Create trip instead.',
        'Dates are DD-MM-YYYY and times 24-hour HH:MM, India time. Give either a delivery reporting date and time or an appointment, not both.',
        'One running trip per truck and per driver: a truck already on a trip is reported when you import.',
      ],
    });
  }

  async preview(
    tenantId: string,
    source: { buffer: Buffer; fileType: ImportFileType },
  ): Promise<TripImportPreview> {
    let parsed;
    try {
      parsed = await parseImportSheet<TripImportSheetRow>(
        source.buffer,
        source.fileType,
        TRIP_IMPORT_COLUMNS,
        {
          maxRows: TRIP_IMPORT_MAX_ROWS,
          requiredColumns: [['source'], ['destination'], ['vehicleNumber'], ['driverPhone']],
        },
      );
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : 'Could not read the file');
    }

    const now = this.now();
    const [customers, loadingPoints] = await Promise.all([
      this.repository.customersByName(tenantId),
      this.repository.loadingPointsByTitle(tenantId),
    ]);
    const deliveryPoints = new Map<string, Promise<Map<string, TripImportMasterPlace>>>();
    const pointsOf = (customerId: string) => {
      if (!deliveryPoints.has(customerId))
        deliveryPoints.set(customerId, this.repository.deliveryPointsByName(tenantId, customerId));
      return deliveryPoints.get(customerId)!;
    };
    // One Google search per distinct place text, however many rows repeat it.
    const searches = new Map<string, Promise<GooglePlaceDetailsResult | null>>();
    const search = (query: string) => {
      const key = normalizeName(query);
      if (!searches.has(key)) searches.set(key, this.searchPlace(query));
      return searches.get(key)!;
    };

    // In-file duplicates first, in sheet order, so "row N" always names the earlier row.
    const trucks = new Map<string, number>();
    const phones = new Map<string, number>();
    const checked = parsed.rows.map((item) => {
      const result = checkTripRow(item.input, now);
      const { vehicleNumber, driverPhone } = result.trip;
      const duplicate = (
        seen: Map<string, number>,
        value: string,
        column: string,
        what: string,
      ) => {
        if (!value) return;
        const first = seen.get(value);
        if (first !== undefined)
          result.errors.push({
            column,
            message: `Same ${what} as row ${first} — one running trip per ${what}`,
          });
        else seen.set(value, item.row);
      };
      duplicate(trucks, vehicleNumber, 'Truck number', 'truck');
      duplicate(phones, driverPhone, 'Driver mobile', 'driver');
      return { row: item.row, result };
    });

    const rows = await mapWithConcurrency(
      checked,
      CONCURRENCY,
      async ({ row, result }): Promise<TripImportPreviewRow> => {
        const errors = [...result.errors];
        const warnings = [...result.warnings];
        const base = {
          row,
          vehicleNumber: result.trip.vehicleNumber || null,
          driverPhone: result.trip.driverPhone || null,
        };
        if (errors.length)
          return { ...base, status: 'invalid', needsRc: false, errors, warnings, trip: null };

        let customer: TripImportCustomer | null = null;
        if (result.customer) {
          customer = customers.get(normalizeName(result.customer)) ?? null;
          if (!customer)
            errors.push({
              column: 'Customer',
              message: `No customer "${result.customer}" — add it in Customers first, or leave Customer blank`,
            });
        }

        const resolve = async (
          end: 'Source' | 'Destination',
          typed: { text: string; pinCode: string | null },
          kind: TripPlaceKind,
        ): Promise<TripImportPlace | null> => {
          const masters =
            kind === 'customer_address' ? await pointsOf(customer!.id) : loadingPoints;
          const master = masters.get(normalizeName(typed.text));
          if (master) return master;
          let found: GooglePlaceDetailsResult | null;
          try {
            found = await search([typed.text, typed.pinCode].filter(Boolean).join(', '));
          } catch (error) {
            if (!(error instanceof ServiceUnavailableError)) throw error;
            errors.push({ column: end, message: error.message });
            return null;
          }
          const place = found ? this.newPlace(kind, typed, found) : null;
          if (!place)
            errors.push({
              column: end,
              message: found
                ? `Google found "${found.formatted_address ?? typed.text}" but not its city, state and PIN — add the ${end} PIN`
                : `Google couldn't find "${typed.text}" — check the name, or add the town and PIN`,
            });
          return place;
        };

        const [source, destination, vahan, licence] = await Promise.all([
          result.source ? resolve('Source', result.source, 'loading_point') : null,
          result.destination && (customer || !result.customer)
            ? resolve(
                'Destination',
                result.destination,
                customer ? 'customer_address' : 'loading_point',
              )
            : null,
          this.checkVahan(result.trip.vehicleNumber, now),
          this.checkLicence(tenantId, result.trip.driver),
        ]);

        if (source && destination && this.samePlace(source, destination))
          errors.push({
            column: 'Destination',
            message: "Pickup and drop can't be the same place",
          });
        errors.push(...vahan.errors, ...licence.errors);
        warnings.push(...vahan.warnings, ...licence.warnings);
        if (errors.length || !source || !destination)
          return { ...base, status: 'invalid', needsRc: false, errors, warnings, trip: null };

        const driver = result.trip.driver
          ? {
              ...result.trip.driver,
              ...(licence.status ? { licenceStatus: licence.status } : {}),
              ...(!result.trip.driver.name && licence.name ? { name: licence.name } : {}),
            }
          : undefined;
        const trip: TripImportTrip = {
          ...result.trip,
          ...(customer ? { customerId: customer.id, customerName: customer.name } : {}),
          source,
          destination,
          vahanStatus: vahan.status,
          ...(driver ? { driver } : {}),
        };
        return {
          ...base,
          status: warnings.length ? 'warning' : 'ready',
          needsRc: vahan.needsRc,
          errors,
          warnings,
          trip,
        };
      },
    );

    return {
      total: rows.length,
      readyRows: rows.filter((row) => row.status === 'ready').length,
      warningRows: rows.filter((row) => row.status === 'warning').length,
      invalidRows: rows.filter((row) => row.status === 'invalid').length,
      columnMapping: parsed.mapping,
      ignoredColumns: parsed.ignoredColumns,
      rows,
    };
  }

  /**
   * Creates the confirmed trips, one at a time in sheet order: a Google place becomes a master
   * point (once, however many rows share it), the trip's points get their geofences, then the
   * trip is created on the tracking service as the user. A row that fails doesn't stop the rest.
   */
  async import(
    tenantId: string,
    actor: { id: string; permissions: string[] },
    trips: TripImportTrip[],
  ): Promise<TripImportReport> {
    const created = new Map<string, string>();
    let newLoadingPoints = 0;
    let newDeliveryPoints = 0;

    const masterId = async (
      place: TripImportPlace,
      customerId: string | undefined,
    ): Promise<string> => {
      if (place.match === 'master') {
        const exists =
          place.kind === 'loading_point'
            ? await this.repository.loadingPointExists(tenantId, place.id)
            : !!customerId &&
              (await this.repository.deliveryPointExists(tenantId, customerId, place.id));
        if (!exists) throw new NotFoundError(`${place.name} is no longer in your masters`);
        return place.id;
      }
      const key = newPlaceKey(place, customerId);
      const saved = created.get(key);
      if (saved) return saved;
      let id: string;
      if (place.kind === 'loading_point') {
        id = await this.repository.createLoadingPoint(tenantId, actor.id, place);
        newLoadingPoints += 1;
      } else {
        if (!customerId) throw new ValidationError('A delivery point needs a customer');
        id = await this.repository.createDeliveryPoint(tenantId, customerId, place);
        newDeliveryPoints += 1;
      }
      created.set(key, id);
      return id;
    };

    const results: TripImportResult[] = [];
    // Sequential: two rows sharing a new place must not both create it.
    for (const [index, trip] of trips.entries()) {
      const base = { index, vehicleNumber: trip.vehicleNumber };
      try {
        // The RC must be one this organization uploaded (storage keys carry the tenant).
        if (trip.rcKey && !trip.rcKey.startsWith(`masters/vehicle/${tenantId}/`))
          throw new ValidationError('Upload the RC again: this file is not from your account');
        if (trip.customerId && !(await this.repository.customerExists(tenantId, trip.customerId)))
          throw new NotFoundError('This customer is no longer in your masters');
        const sourceId = await masterId(trip.source, trip.customerId);
        const destinationId = await masterId(trip.destination, trip.customerId);
        const ends = [
          { place: trip.source, id: sourceId },
          { place: trip.destination, id: destinationId },
        ];
        await this.deps.geofences.ensure(
          tenantId,
          {
            loadingPointIds: ends.filter((e) => e.place.kind === 'loading_point').map((e) => e.id),
            deliveryPointIds: ends
              .filter((e) => e.place.kind === 'customer_address')
              .map((e) => e.id),
          },
          actor.id,
        );
        const outcome = await this.deps.trips.createTrip(tenantId, actor, {
          ...trip,
          direction: null,
          source: this.tripPlace(trip.source, sourceId),
          destination: this.tripPlace(trip.destination, destinationId),
        });
        results.push(
          outcome.ok
            ? { ...base, status: 'created', tripId: outcome.tripId, tripCode: outcome.code }
            : { ...base, status: 'failed', message: outcome.message },
        );
      } catch (error) {
        results.push({
          ...base,
          status: 'failed',
          message: error instanceof Error ? error.message : 'Could not create this trip',
        });
      }
    }

    const report: TripImportReport = {
      total: results.length,
      created: results.filter((result) => result.status === 'created').length,
      failed: results.filter((result) => result.status === 'failed').length,
      newLoadingPoints,
      newDeliveryPoints,
      results,
    };
    await this.audit.log({
      tenantId,
      userId: actor.id,
      action: 'TRACKING_TRIPS_BULK_IMPORTED',
      resourceType: 'tracking_trip',
      newData: { ...report },
    });
    return report;
  }

  /** POST /trips's place: the master's id, with its pin when known. */
  private tripPlace(place: TripImportPlace, id: string) {
    return {
      kind: place.kind,
      id,
      name: place.name.slice(0, 200),
      address: place.address.slice(0, 500),
      city: place.city,
      ...(place.lat !== null && place.lng !== null ? { lat: place.lat, lng: place.lng } : {}),
    };
  }

  private samePlace(a: TripImportPlace, b: TripImportPlace): boolean {
    if (a.match === 'master' && b.match === 'master' && a.kind === b.kind && a.id === b.id)
      return true;
    if (a.lat === null || a.lng === null || b.lat === null || b.lng === null) return false;
    return (
      metresBetween({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng }) < SAME_PLACE_METRES
    );
  }

  /** The place Google's search box would offer first (a business or an address), else the
   *  Geocoding API's match; null when neither finds it. */
  private async searchPlace(query: string): Promise<GooglePlaceDetailsResult | null> {
    try {
      const [first] = await this.deps.places.autocomplete({ query, country: 'in' });
      if (first) {
        const details = await this.deps.places.details({ placeId: first.place_id });
        if (details.geometry?.location) return details;
      }
      return await this.deps.places.geocode({ address: query });
    } catch (error) {
      console.warn(`[trip-import] Google search failed for "${query}"`, error);
      throw new ServiceUnavailableError("Google search isn't available right now — try again");
    }
  }

  private newPlace(
    kind: TripPlaceKind,
    typed: { text: string; pinCode: string | null },
    found: GooglePlaceDetailsResult,
  ): TripImportNewPlace | null {
    const details = toPlaceDetails(found);
    const pinCode = details.pinCode ?? typed.pinCode;
    if (details.lat === null || details.lng === null || !details.city || !details.state || !pinCode)
      return null;
    return {
      kind,
      match: 'new',
      name: typed.text,
      address: details.formattedAddress ?? typed.text,
      city: details.city,
      state: details.state,
      pinCode,
      lat: details.lat,
      lng: details.lng,
      googlePlaceId: details.placeId ?? null,
    };
  }

  /** VAHAN as Create trip reads it: a truck VAHAN can't confirm (not found, or VAHAN down) needs
   *  its RC photo, uploaded on the review screen, and then goes for a manual check; expired
   *  papers only warn. */
  private async checkVahan(
    vehicleNumber: string,
    now: Date,
  ): Promise<{
    status: TripVahanStatus;
    needsRc: boolean;
    errors: TripImportIssue[];
    warnings: TripImportIssue[];
  }> {
    const column = 'Truck number';
    let status: TripVahanStatus;
    let expired: string[] = [];
    try {
      const result = await this.deps.vahan.checkVahan(vehicleNumber);
      expired = result.status === 'verified' ? expiredPapers(result.papers, now) : [];
      status =
        result.status === 'verified'
          ? expired.length
            ? 'non_compliant'
            : 'verified'
          : 'not_found';
    } catch (error) {
      if (!(error instanceof ServiceUnavailableError)) throw error;
      status = 'unavailable';
    }
    if (status === 'not_found' || status === 'unavailable')
      return {
        status,
        needsRc: true,
        errors: [],
        warnings: [
          {
            column,
            message:
              status === 'not_found'
                ? 'Not found on VAHAN — upload the RC to create this trip for a manual check'
                : "VAHAN couldn't be reached — upload the RC to create this trip for a manual check",
          },
        ],
      };
    return {
      status,
      needsRc: false,
      errors: [],
      warnings: expired.length ? [{ column, message: expired.join(' · ') }] : [],
    };
  }

  /** SARATHI as Create trip reads it, when a licence and date of birth are given. A licence
   *  SARATHI can't confirm needs photos of both sides, so that row is sent to Create trip. */
  private async checkLicence(
    tenantId: string,
    driver: TripImportTrip['driver'],
  ): Promise<{
    status?: TripLicenceStatus;
    name?: string;
    errors: TripImportIssue[];
    warnings: TripImportIssue[];
  }> {
    if (!driver?.licenceNumber || !driver.dateOfBirth) return { errors: [], warnings: [] };
    const column = 'DL number';
    try {
      const result = await this.deps.licences.verifyDrivingLicence(
        tenantId,
        driver.licenceNumber,
        driver.dateOfBirth,
      );
      if ('existingDriver' in result)
        return {
          status: 'verified',
          name: result.existingDriver.fullName,
          errors: [],
          warnings: [],
        };
      if (result.status === 'manual_review')
        return {
          status: 'manual_review',
          errors: [
            {
              column,
              message:
                "SARATHI couldn't confirm this licence — add this trip from Create trip with photos of the licence",
            },
          ],
          warnings: [],
        };
      const name =
        result.holderName && !result.holderName.includes('*') ? result.holderName : undefined;
      return { status: 'verified', ...(name ? { name } : {}), errors: [], warnings: [] };
    } catch (error) {
      if (error instanceof ServiceUnavailableError)
        return {
          status: 'unavailable',
          errors: [],
          warnings: [
            { column, message: "SARATHI couldn't be reached — the licence is saved unchecked" },
          ],
        };
      return {
        status: 'not_found',
        errors: [],
        warnings: [
          { column, message: 'Not found on SARATHI — check the DL number and date of birth' },
        ],
      };
    }
  }
}
