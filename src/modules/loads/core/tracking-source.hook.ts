import { DataSource, In, IsNull, Not } from 'typeorm';
import { DriverEntity } from '../../driver/entities/driver.entity';
import { DriverSessionEntity } from '../../driver/entities/driver-session.entity';
import { VehicleTelemetryMetaEntity } from '../../masters/vehicle/entities/vehicle-telemetry-meta.entity';
import { normalizePhoneNumber } from '../../../shared/utils/phone-number';
import { LoadEntity } from '../entities/load.entity';
import { LoadRepository } from './load.repository';
import { LoadStatus, ON_ROAD_LOAD_STATUSES, TrackingSource } from '../utils/loads.types';
import { initialTrackingSource } from '../utils/tracking-source';

/** A 10-digit Indian mobile number (a leading 91 / 0 is dropped) — the form the SIM provider accepts. */
function hasMobileNumber(value: string | null): boolean {
  const digits = normalizePhoneNumber(value ?? '');
  const national = digits.length > 10 ? digits.replace(/^(91|0)/, '') : digits;
  return /^[6-9]\d{9}$/.test(national);
}

/** The forms a mobile number may be stored in on masters.drivers.phone_number (digits only —
 *  normally the 10-digit national number, sometimes with the 91). Empty for a non-mobile value. */
function storedPhoneForms(value: string | null): string[] {
  const digits = normalizePhoneNumber(value ?? '');
  const national = digits.length > 10 ? digits.replace(/^(91|0)/, '') : digits;
  if (!/^[6-9]\d{9}$/.test(national)) return [];
  return [...new Set([national, `91${national}`, digits])];
}

/**
 * A market or indent load only carries the driver's free-text mobile number. When that number
 * belongs to a driver account, the load is linked to it (loads.driver_id) so the app can track
 * it — see createTrackingSourceResolver. Returns the account's id, or null when no account has
 * the number, or more than one does (legacy duplicates: never guess). Never creates a driver.
 */
/** The driver account behind a mobile number. A load linked to it shows this name everywhere —
 *  the shipper's lists read the account, the console and Tracking read the load's own name. */
export interface DriverAccount {
  id: string;
  fullName: string;
}

export function createDriverAccountMatcher(dataSource: DataSource) {
  const drivers = dataSource.getRepository(DriverEntity);
  return async (driverNumber: string | null): Promise<DriverAccount | null> => {
    const forms = storedPhoneForms(driverNumber);
    if (forms.length === 0) return null;
    const found = await drivers.find({
      where: { phoneNumber: In(forms), deletedAt: IsNull() },
      select: { id: true, fullName: true },
      take: 2,
    });
    return found.length === 1 ? { id: found[0].id, fullName: found[0].fullName } : null;
  };
}

export type DriverAccountMatcher = ReturnType<typeof createDriverAccountMatcher>;

/** A driver already on file, found by licence number. */
export interface DriverOnRecord {
  id: string;
  fullName: string;
  /** The 10-digit national number; null when the stored value isn't a mobile number. */
  mobile: string | null;
  /** As stored, spaces/hyphens removed; null when not on file. */
  licenceNumber: string | null;
  /** YYYY-MM-DD; null when not on file. */
  dateOfBirth: string | null;
}

const licenceKey = (value: string | null | undefined) =>
  (value ?? '').replace(/[\s-]+/g, '').toUpperCase();

/**
 * The driver already on file (masters.drivers is global, one row per person) by licence number or
 * by mobile number. Exactly one match or nothing — legacy duplicates are never guessed between.
 */
export function createDriverLicenceLookup(dataSource: DataSource) {
  const drivers = dataSource.getRepository(DriverEntity);
  const toRecord = (driver: DriverEntity): DriverOnRecord => ({
    id: driver.id,
    fullName: driver.fullName,
    mobile: storedPhoneForms(driver.phoneNumber)[0] ?? null,
    licenceNumber: licenceKey(driver.licenseNumber) || null,
    dateOfBirth: driver.dateOfBirth,
  });
  const columns = [
    'driver.id',
    'driver.fullName',
    'driver.phoneNumber',
    'driver.licenseNumber',
    'driver.dateOfBirth',
  ];
  const byLicence = async (licenceNumber: string): Promise<DriverOnRecord | null> => {
    const key = licenceKey(licenceNumber);
    if (!key) return null;
    const found = await drivers
      .createQueryBuilder('driver')
      .select(columns)
      .where("UPPER(REGEXP_REPLACE(driver.license_number, '[\\s-]+', '', 'g')) = :key", { key })
      .andWhere('driver.deleted_at IS NULL')
      .take(2)
      .getMany();
    return found.length === 1 ? toRecord(found[0]) : null;
  };
  const byMobile = async (mobile: string): Promise<DriverOnRecord | null> => {
    const forms = storedPhoneForms(mobile);
    if (forms.length === 0) return null;
    const found = await drivers
      .createQueryBuilder('driver')
      .select(columns)
      .where('driver.phone_number IN (:...forms)', { forms })
      .andWhere('driver.deleted_at IS NULL')
      .take(2)
      .getMany();
    return found.length === 1 ? toRecord(found[0]) : null;
  };
  return { byLicence, byMobile };
}

export type DriverLicenceLookup = ReturnType<typeof createDriverLicenceLookup>;

/**
 * Works out how a load's truck can be tracked right now: GPS comes from the vehicle master (own
 * fleet: has_gps + gps_enabled); the driver's mobile counts when the load's driver has logged into
 * the app at least once (a masters.driver_sessions row — revoked and expired ones too, so it means
 * "has logged in", not "is installed now"); otherwise SIM when the load has a valid driver number;
 * otherwise the truck number means FASTag. Shared by the assignment hook and the driver-login
 * re-evaluation below, so the priority lives in one place.
 */
export function createTrackingSourceResolver(dataSource: DataSource) {
  const telemetry = dataSource.getRepository(VehicleTelemetryMetaEntity);
  const sessions = dataSource.getRepository(DriverSessionEntity);
  return async (
    load: Pick<
      LoadEntity,
      'tenantId' | 'vehicleId' | 'driverId' | 'driverNumber' | 'vehicleNumber'
    >,
  ): Promise<TrackingSource | null> => {
    const meta = load.vehicleId
      ? await telemetry.findOneBy({ tenantId: load.tenantId, vehicleId: load.vehicleId })
      : null;
    const hasGps = Boolean(meta?.hasGps && meta.gpsEnabled);
    // Only looked up when GPS does not already decide.
    const hasDriverApp =
      !hasGps && load.driverId ? await sessions.existsBy({ driverId: load.driverId }) : false;
    return initialTrackingSource({
      hasGps,
      hasDriverApp,
      hasDriverNumber: hasMobileNumber(load.driverNumber),
      hasVehicleNumber: Boolean(load.vehicleNumber),
    });
  };
}

/**
 * Stage hook: when a truck is assigned to a load, save how it will be tracked on
 * loads.tracking_source (see createTrackingSourceResolver for the order). Decided on assignment;
 * a load saved as `sim`/`fastag` is moved to `driver_app` later by
 * createDriverTrackingReevaluator when the driver logs into the app. Live tracking itself
 * (consent, pings) belongs to the tracking service, which reads the column.
 */
export function createTrackingSourceHook(dataSource: DataSource, loadRepository: LoadRepository) {
  const resolveSource = createTrackingSourceResolver(dataSource);
  return async (load: LoadEntity, to: LoadStatus): Promise<void> => {
    if (to !== 'truck_assigned') return;
    const trackingSource = await resolveSource(load);
    if (trackingSource !== load.trackingSource) {
      await loadRepository.update(load.tenantId, load.id, { trackingSource });
    }
  };
}

/**
 * Called when a driver logs into the app. A load that was tracked by SIM (or FASTag, or nothing)
 * because the app wasn't there yet is moved to `driver_app`, so the driver's pings are accepted
 * by the tracking service (it only takes phone points for loads whose source is driver_app) and
 * the SIM trip is ended there. Upgrade-only: GPS loads are left alone, and a load is never moved
 * away from `driver_app`. Only loads still on the road are looked at.
 *
 * Market and indent loads named with this driver's mobile number before they had an account
 * carry no driver_id; those are linked to the driver first (from Bids received on, so a load not
 * yet at Truck assigned picks the app when it gets there).
 * Returns the ids of the loads that were switched.
 */
export function createDriverTrackingReevaluator(
  dataSource: DataSource,
  loadRepository: LoadRepository,
) {
  const loads = dataSource.getRepository(LoadEntity);
  const drivers = dataSource.getRepository(DriverEntity);
  const resolveSource = createTrackingSourceResolver(dataSource);
  const matchAccount = createDriverAccountMatcher(dataSource);

  /** Links this driver's unlinked market / indent loads to the account. */
  const linkByPhone = async (driverId: string): Promise<void> => {
    const driver = await drivers.findOne({
      where: { id: driverId, deletedAt: IsNull() },
      select: { id: true, phoneNumber: true, fullName: true },
    });
    const forms = storedPhoneForms(driver?.phoneNumber ?? null);
    if (forms.length === 0) return;
    // A number shared by two accounts is never linked (same rule as at naming).
    if ((await matchAccount(driver!.phoneNumber))?.id !== driverId) return;
    const unlinked = await loads.find({
      where: {
        driverId: IsNull(),
        postingType: Not('own_fleet'),
        status: In(['bids_received', ...ON_ROAD_LOAD_STATUSES]),
        driverNumber: In(forms),
      },
    });
    for (const load of unlinked) {
      // The account's name with it, so the console and the shipper never show two names.
      await loadRepository.update(load.tenantId, load.id, {
        driverId,
        driverName: driver!.fullName || load.driverName,
      });
      console.info(`[loads] load ${load.id} linked to driver ${driverId} by mobile number`);
    }
  };

  return async (driverId: string): Promise<string[]> => {
    await linkByPhone(driverId);
    const candidates = await loads.find({
      where: [
        { driverId, status: In([...ON_ROAD_LOAD_STATUSES]), trackingSource: In(['sim', 'fastag']) },
        { driverId, status: In([...ON_ROAD_LOAD_STATUSES]), trackingSource: IsNull() },
      ],
    });
    const switched: string[] = [];
    for (const load of candidates) {
      if (load.podStatus === 'accepted') continue;
      if ((await resolveSource(load)) !== 'driver_app') continue;
      await loadRepository.update(load.tenantId, load.id, { trackingSource: 'driver_app' });
      console.info(
        `[loads] load ${load.id} tracking source ${load.trackingSource ?? 'none'} -> driver_app (driver ${driverId} logged in)`,
      );
      switched.push(load.id);
    }
    return switched;
  };
}
