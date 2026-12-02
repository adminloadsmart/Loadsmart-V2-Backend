import { describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableError } from '../../../shared/errors';
import type { AuditService } from '../../audit/audit.service';
import type { TripImportRepository } from './trip-import.repository';
import { checkTripRow } from './trip-import.rules';
import { TripImportDeps, TripImportService } from './trip-import.service';
import type { TripImportMasterPlace, TripImportTrip } from './trip-import.types';
import { tripImportValidators } from './trip-import.validators';

const TENANT = 'tenant-1';
const NOW = new Date('2026-12-02T10:00:00+05:30');
const HEADER =
  'Customer,Source,Source PIN,Destination,Destination PIN,Truck number,Driver mobile,Truck reporting date,Truck reporting time';

const plant: TripImportMasterPlace = {
  kind: 'loading_point',
  match: 'master',
  id: 'lp-1',
  name: 'Jamshedpur Plant',
  address: 'Gate 2, Jamshedpur, Jharkhand 831001',
  city: 'Jamshedpur',
  lat: 22.8,
  lng: 86.2,
};

/** A Google result in Bhiwandi (or wherever `lat` says). */
const googlePlace = (lat = 19.3, placeId = 'g-bhiwandi') => ({
  place_id: placeId,
  formatted_address: 'Bhiwandi, Maharashtra 421302, India',
  geometry: { location: { lat, lng: 73.06 } },
  address_components: [
    { long_name: 'Bhiwandi', short_name: 'Bhiwandi', types: ['locality'] },
    { long_name: 'Maharashtra', short_name: 'MH', types: ['administrative_area_level_1'] },
    { long_name: '421302', short_name: '421302', types: ['postal_code'] },
  ],
});

function fixture(overrides: Partial<TripImportDeps> = {}) {
  const repository = {
    customersByName: vi
      .fn()
      .mockResolvedValue(new Map([['shree cement', { id: 'cu-1', name: 'Shree Cement' }]])),
    loadingPointsByTitle: vi.fn().mockResolvedValue(new Map([['jamshedpur plant', plant]])),
    deliveryPointsByName: vi.fn().mockResolvedValue(new Map()),
    customerExists: vi.fn().mockResolvedValue(true),
    loadingPointExists: vi.fn().mockResolvedValue(true),
    deliveryPointExists: vi.fn().mockResolvedValue(true),
    createLoadingPoint: vi.fn().mockResolvedValue('lp-new'),
    createDeliveryPoint: vi.fn().mockResolvedValue('dp-new'),
  };
  const deps: TripImportDeps = {
    places: {
      autocomplete: vi
        .fn()
        .mockResolvedValue([{ place_id: 'g-bhiwandi', description: 'Bhiwandi' }]),
      details: vi.fn().mockResolvedValue(googlePlace()),
      geocode: vi.fn().mockResolvedValue(null),
    },
    vahan: {
      checkVahan: vi.fn().mockResolvedValue({
        status: 'verified',
        registrationNumber: 'MH04AB1234',
        papers: { insuranceValidTo: '2027-06-01' },
      }),
    },
    licences: { verifyDrivingLicence: vi.fn() },
    geofences: { ensure: vi.fn().mockResolvedValue(undefined) },
    trips: {
      createTrip: vi.fn().mockResolvedValue({ ok: true, tripId: 't-1', code: 'TRP-0001' }),
    },
    ...overrides,
  };
  const audit = { log: vi.fn() } as unknown as AuditService;
  const service = new TripImportService(
    repository as unknown as TripImportRepository,
    deps,
    audit,
    () => NOW,
  );
  const preview = (...rows: string[]) =>
    service.preview(TENANT, {
      buffer: Buffer.from([HEADER, ...rows].join('\n')),
      fileType: 'csv',
    });
  return { service, repository, deps, preview };
}

describe('trip import preview', () => {
  it('uses a master by exact name and finds a new delivery point on Google', async () => {
    const { preview } = fixture();
    const result = await preview(
      'Shree Cement, jamshedpur  PLANT,,Bhiwandi Warehouse,421302,MH 04 AB 1234,+91 98765 43210,15-12-2026,09:00',
    );
    expect(result.readyRows).toBe(1);
    const trip = result.rows[0].trip!;
    expect(trip.customerId).toBe('cu-1');
    expect(trip.source).toEqual(plant);
    expect(trip.destination).toMatchObject({
      kind: 'customer_address',
      match: 'new',
      name: 'Bhiwandi Warehouse',
      city: 'Bhiwandi',
      state: 'Maharashtra',
      pinCode: '421302',
      lat: 19.3,
    });
    expect(trip).toMatchObject({
      vehicleNumber: 'MH04AB1234',
      driverPhone: '9876543210',
      vahanStatus: 'verified',
      loading: { reportingAt: '2026-12-15T09:00:00+05:30' },
    });
  });

  it("marks a place Google can't find as invalid", async () => {
    const { preview } = fixture({
      places: {
        autocomplete: vi.fn().mockResolvedValue([]),
        details: vi.fn(),
        geocode: vi.fn().mockResolvedValue(null),
      },
    });
    const result = await preview(',Jamshedpur Plant,,Nowhere Depot,,MH04AB1234,9876543210,,');
    expect(result.rows[0].status).toBe('invalid');
    expect(result.rows[0].errors[0]).toMatchObject({ column: 'Destination' });
  });

  it('refuses the same place at both ends', async () => {
    const { preview } = fixture();
    const result = await preview(',Jamshedpur Plant,,Jamshedpur Plant,,MH04AB1234,9876543210,,');
    expect(result.rows[0].errors.map((e) => e.message)).toContain(
      "Pickup and drop can't be the same place",
    );
  });

  it('asks for the RC of a truck VAHAN cannot find, and only warns on expired papers', async () => {
    const checkVahan = vi
      .fn()
      .mockResolvedValueOnce({ status: 'not_found', registrationNumber: 'MH04AB1234', papers: {} })
      .mockResolvedValueOnce({
        status: 'verified',
        registrationNumber: 'MH04AB9999',
        papers: { insuranceValidTo: '2026-01-01' },
      });
    const { preview } = fixture({ vahan: { checkVahan } });
    const result = await preview(
      ',Jamshedpur Plant,,Bhiwandi Warehouse,,MH04AB1234,9876543210,,',
      ',Jamshedpur Plant,,Bhiwandi Warehouse,,MH04AB9999,9876543211,,',
    );
    expect(result.rows[0]).toMatchObject({ status: 'warning', needsRc: true, errors: [] });
    expect(result.rows[0].warnings[0].message).toMatch(/Not found on VAHAN — upload the RC/);
    expect(result.rows[0].trip?.vahanStatus).toBe('not_found');
    expect(result.rows[1]).toMatchObject({ status: 'warning', needsRc: false });
    expect(result.rows[1].trip?.vahanStatus).toBe('non_compliant');
  });

  it('asks for the RC when VAHAN is down, instead of failing the file', async () => {
    const { preview } = fixture({
      vahan: { checkVahan: vi.fn().mockRejectedValue(new ServiceUnavailableError('down')) },
    });
    const result = await preview(',Jamshedpur Plant,,Bhiwandi,,MH04AB1234,9876543210,,');
    expect(result.rows[0].needsRc).toBe(true);
    expect(result.rows[0].trip?.vahanStatus).toBe('unavailable');
    expect(result.rows[0].warnings[0].message).toMatch(/VAHAN couldn't be reached/);
  });

  it('allows one running trip per truck in the file', async () => {
    const { preview } = fixture();
    const result = await preview(
      ',Jamshedpur Plant,,Bhiwandi,,MH04AB1234,9876543210,,',
      ',Jamshedpur Plant,,Bhiwandi,,MH04AB1234,9876543211,,',
    );
    expect(result.rows[0].status).toBe('ready');
    expect(result.rows[1].errors[0].message).toBe(
      'Same truck as row 2 — one running trip per truck',
    );
  });

  it('asks for an existing customer', async () => {
    const { preview } = fixture();
    const result = await preview('Unknown Co,Jamshedpur Plant,,Bhiwandi,,MH04AB1234,9876543210,,');
    expect(result.rows[0].errors[0]).toMatchObject({ column: 'Customer' });
  });
});

describe('trip import rules', () => {
  it('rejects a reporting time already gone, and a delivery plus an appointment', () => {
    const result = checkTripRow(
      {
        source: 'A',
        destination: 'B',
        vehicleNumber: 'MH04AB1234',
        driverPhone: '9876543210',
        loadingDate: '2026-12-01',
        loadingTime: '09:00',
        deliveryDate: '2026-12-05',
        deliveryTime: '09:00',
        appointmentId: 'APT-1',
      },
      NOW,
    );
    expect(result.errors.map((e) => e.column)).toEqual(['Truck reporting time', 'Appointment ID']);
  });
});

describe('trip import', () => {
  const newBhiwandi = {
    kind: 'loading_point' as const,
    match: 'new' as const,
    name: 'Bhiwandi Warehouse',
    address: 'Bhiwandi, Maharashtra 421302, India',
    city: 'Bhiwandi',
    state: 'Maharashtra',
    pinCode: '421302',
    lat: 19.3,
    lng: 73.06,
    googlePlaceId: 'g-bhiwandi',
  };
  const trip = (vehicleNumber: string): TripImportTrip => ({
    source: plant,
    destination: newBhiwandi,
    vehicleNumber,
    driverPhone: '9876543210',
    vahanStatus: 'verified',
  });

  it('saves a new place once, fences it and creates each trip as the user', async () => {
    const { service, repository, deps } = fixture();
    vi.mocked(deps.trips.createTrip)
      .mockResolvedValueOnce({ ok: true, tripId: 't-1', code: 'TRP-0001' })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        message: 'MH04AB9999 is already on trip TRP-0002',
      });
    const actor = { id: 'user-1', permissions: [] };
    const report = await service.import(TENANT, actor, [trip('MH04AB1234'), trip('MH04AB9999')]);

    expect(repository.createLoadingPoint).toHaveBeenCalledTimes(1);
    expect(deps.geofences.ensure).toHaveBeenCalledWith(
      TENANT,
      { loadingPointIds: ['lp-1', 'lp-new'], deliveryPointIds: [] },
      'user-1',
    );
    expect(deps.trips.createTrip).toHaveBeenCalledWith(
      TENANT,
      actor,
      expect.objectContaining({
        direction: null,
        source: expect.objectContaining({ kind: 'loading_point', id: 'lp-1' }),
        destination: expect.objectContaining({ id: 'lp-new', lat: 19.3, lng: 73.06 }),
      }),
    );
    expect(report).toMatchObject({ created: 1, failed: 1, newLoadingPoints: 1 });
    expect(report.results[1]).toMatchObject({
      status: 'failed',
      message: 'MH04AB9999 is already on trip TRP-0002',
    });
  });

  it("sends an RC-checked trip on, but not with another organization's RC", async () => {
    const { service, deps } = fixture();
    vi.mocked(deps.trips.createTrip).mockResolvedValue({ ok: true, tripId: 't-1', code: 'T-1' });
    const actor = { id: 'user-1', permissions: [] };
    const own = `masters/vehicle/${TENANT}/rc.jpg`;
    const report = await service.import(TENANT, actor, [
      { ...trip('MH04AB1234'), vahanStatus: 'not_found', rcKey: own },
      { ...trip('MH04AB9999'), vahanStatus: 'not_found', rcKey: 'masters/vehicle/other/rc.jpg' },
    ]);
    expect(deps.trips.createTrip).toHaveBeenCalledTimes(1);
    expect(deps.trips.createTrip).toHaveBeenCalledWith(
      TENANT,
      actor,
      expect.objectContaining({ vahanStatus: 'not_found', rcKey: own }),
    );
    expect(report.results[1]).toMatchObject({ status: 'failed' });
  });

  it('needs the RC when the trip says VAHAN could not verify the truck', () => {
    const source = { ...plant, id: '00000000-0000-4000-8000-000000000001' };
    const body = { trips: [{ ...trip('MH04AB1234'), source, vahanStatus: 'not_found' }] };
    expect(tripImportValidators.importTrips.safeParse({ body }).success).toBe(false);
    body.trips[0] = { ...body.trips[0], rcKey: 'masters/vehicle/t/rc.jpg' } as never;
    expect(tripImportValidators.importTrips.safeParse({ body }).success).toBe(true);
  });

  it('fails a row whose master was removed since the preview', async () => {
    const { service, repository, deps } = fixture();
    repository.loadingPointExists.mockResolvedValue(false);
    const report = await service.import(TENANT, { id: 'user-1', permissions: [] }, [
      trip('MH04AB1234'),
    ]);
    expect(report.results[0]).toMatchObject({ status: 'failed' });
    expect(deps.trips.createTrip).not.toHaveBeenCalled();
  });
});

describe('trip import sample', () => {
  it('is a template whose own example row previews as a trip', async () => {
    const { service } = fixture();
    const sample = await service.sample();
    const result = await service.preview(TENANT, { buffer: sample, fileType: 'xlsx' });
    expect(result.ignoredColumns).toEqual([]);
    expect(result.total).toBe(1);
    expect(result.rows[0].errors).toEqual([
      expect.objectContaining({ column: 'Customer' }), // the example customer isn't in this tenant
    ]);
  });
});
