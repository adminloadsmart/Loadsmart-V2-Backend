import { DRIVING_LICENCE_REGEX } from '../../driver/driver.constants';
import { TRIP_IMPORT_COLUMNS, TripImportSheetRow } from './trip-import.columns';
import { TripImportIssue, TripImportTrip } from './trip-import.types';

const HEADERS = new Map(TRIP_IMPORT_COLUMNS.map((column) => [column.key, column.header]));
const headerOf = (field: keyof TripImportSheetRow) => HEADERS.get(field) ?? field;

const STATE_PLATE = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/;
const BH_PLATE = /^\d{2}BH\d{4}[A-Z]{1,2}$/;
const MOBILE = /^[6-9]\d{9}$/;
const PIN = /^\d{6}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const EWAY_BILL = /^\d{12}$/;

/** "MH 04 ab-1234" → "MH04AB1234". */
export const normalizeVehicleNumber = (value: string) =>
  value.replace(/[\s.-]+/g, '').toUpperCase();

/** "+91 98765 43210" / "098765 43210" → "9876543210"; anything else as its digits. */
export function normalizeMobile(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

/** A sheet date + time as an IST instant (the drawer works in local India time). */
export const istIso = (date: string, time: string) => `${date}T${time}:00+05:30`;

/** The cells of one sheet row, checked like the Create trip drawer, as the parts of the trip
 *  that need no lookup. Places, VAHAN and SARATHI are the service's. */
export interface CheckedTripRow {
  errors: TripImportIssue[];
  warnings: TripImportIssue[];
  customer: string | null;
  source: { text: string; pinCode: string | null } | null;
  destination: { text: string; pinCode: string | null } | null;
  /** Everything of the trip except customer, places, vahanStatus and driver.licenceStatus. */
  trip: Omit<TripImportTrip, 'source' | 'destination' | 'customerId' | 'customerName'>;
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

function adultBy(now: Date): string {
  const cutoff = new Date(now);
  cutoff.setFullYear(cutoff.getFullYear() - 18);
  return cutoff.toISOString().slice(0, 10);
}

export function checkTripRow(row: Partial<TripImportSheetRow>, now: Date): CheckedTripRow {
  const errors: TripImportIssue[] = [];
  const warnings: TripImportIssue[] = [];
  const fail = (field: keyof TripImportSheetRow, message: string) =>
    errors.push({ column: headerOf(field), message });
  const cell = (field: keyof TripImportSheetRow) => text(row[field]);

  const place = (field: 'source' | 'destination', pinField: keyof TripImportSheetRow) => {
    const value = cell(field);
    const pinCode = cell(pinField);
    if (!value) {
      fail(field, field === 'source' ? 'Add where the trip starts' : 'Add where the trip ends');
      return null;
    }
    if (pinCode && !PIN.test(pinCode)) fail(pinField, 'Enter a 6-digit PIN code');
    return { text: value.slice(0, 200), pinCode: pinCode || null };
  };
  const source = place('source', 'sourcePinCode');
  const destination = place('destination', 'destinationPinCode');

  const vehicleNumber = normalizeVehicleNumber(cell('vehicleNumber'));
  if (!vehicleNumber) fail('vehicleNumber', 'Add the truck number');
  else if (!STATE_PLATE.test(vehicleNumber) && !BH_PLATE.test(vehicleNumber))
    fail('vehicleNumber', 'Enter an Indian registration like MH04AB1234');

  const driverPhone = normalizeMobile(cell('driverPhone'));
  if (!cell('driverPhone')) fail('driverPhone', "Add the driver's mobile");
  else if (!MOBILE.test(driverPhone)) fail('driverPhone', "Enter the driver's 10-digit mobile");

  // A date and its time go together; each is checked for shape first.
  const when = (
    dateField: keyof TripImportSheetRow,
    timeField: keyof TripImportSheetRow,
  ): string | null => {
    const date = cell(dateField);
    const time = cell(timeField);
    if (!date && !time) return null;
    if (date && !DATE.test(date)) {
      fail(dateField, 'Enter a date like 15-12-2026');
      return null;
    }
    if (time && !TIME.test(time)) {
      fail(timeField, 'Enter a 24-hour time like 09:00');
      return null;
    }
    if (!date) {
      fail(dateField, `Add the date for ${headerOf(timeField)}`);
      return null;
    }
    if (!time) {
      fail(timeField, `Add the time for ${headerOf(dateField)}`);
      return null;
    }
    return istIso(date, time);
  };
  const passed = (iso: string) => Date.parse(iso) <= now.getTime();

  const trip: CheckedTripRow['trip'] = { vehicleNumber, driverPhone };

  const loadingAt = when('loadingDate', 'loadingTime');
  if (loadingAt) {
    if (passed(loadingAt)) fail('loadingTime', 'This time has passed');
    trip.loading = { reportingAt: loadingAt };
  }

  const appointmentGiven = ['appointmentId', 'slotDate', 'slotFrom', 'slotTo'].some((field) =>
    cell(field as keyof TripImportSheetRow),
  );
  const deliveryGiven = !!(cell('deliveryDate') || cell('deliveryTime'));
  if (appointmentGiven && deliveryGiven) {
    fail('appointmentId', 'Give either a delivery reporting time or an appointment, not both');
  } else if (appointmentGiven) {
    const slotDate = cell('slotDate');
    const slotFrom = cell('slotFrom');
    const slotTo = cell('slotTo');
    const anySlot = !!(slotDate || slotFrom || slotTo);
    let from: string | undefined;
    let to: string | undefined;
    if (anySlot) {
      if (!slotDate || !DATE.test(slotDate))
        fail('slotDate', 'Enter the slot date like 15-12-2026');
      if (!slotFrom || !TIME.test(slotFrom)) fail('slotFrom', 'Enter the slot start like 10:00');
      if (!slotTo || !TIME.test(slotTo)) fail('slotTo', 'Enter the slot end like 12:00');
      if (DATE.test(slotDate) && TIME.test(slotFrom) && TIME.test(slotTo)) {
        from = istIso(slotDate, slotFrom);
        to = istIso(slotDate, slotTo);
        if (passed(from)) fail('slotFrom', 'This slot has passed');
        if (slotTo <= slotFrom) fail('slotTo', 'Must be after Slot from');
      }
    }
    trip.delivery = {
      mode: 'appointment',
      ...(cell('appointmentId') ? { appointmentId: cell('appointmentId').slice(0, 100) } : {}),
      ...(from ? { slotFrom: from } : {}),
      ...(to ? { slotTo: to } : {}),
    };
  } else if (deliveryGiven) {
    const deliveryAt = when('deliveryDate', 'deliveryTime');
    if (deliveryAt) {
      if (passed(deliveryAt)) fail('deliveryTime', 'This time has passed');
      else if (loadingAt && deliveryAt <= loadingAt)
        fail('deliveryTime', 'Must be after the truck reporting time');
      trip.delivery = { mode: 'reporting', reportingAt: deliveryAt };
    }
  }

  // Driver: optional, but what's given must be a real licence and an adult.
  const licenceNumber = cell('licenceNumber')
    .replace(/[\s-]+/g, '')
    .toUpperCase();
  const dateOfBirth = cell('dateOfBirth');
  const driverName = cell('driverName').slice(0, 150);
  if (licenceNumber && !DRIVING_LICENCE_REGEX.test(licenceNumber))
    fail('licenceNumber', 'Enter a DL like MH0420180098765');
  if (dateOfBirth) {
    if (!DATE.test(dateOfBirth)) fail('dateOfBirth', 'Enter a date like 21-04-1990');
    else if (dateOfBirth > adultBy(now)) fail('dateOfBirth', 'The driver must be at least 18');
  }
  if (licenceNumber && !dateOfBirth)
    warnings.push({
      column: headerOf('dateOfBirth'),
      message: 'No date of birth: the licence is saved without a SARATHI check',
    });
  if (licenceNumber || dateOfBirth || driverName)
    trip.driver = {
      ...(licenceNumber ? { licenceNumber } : {}),
      ...(dateOfBirth ? { dateOfBirth } : {}),
      ...(driverName ? { name: driverName } : {}),
    };

  const transporterName = cell('transporterName').slice(0, 200);
  const transporterPhone = normalizeMobile(cell('transporterPhone'));
  if (transporterName && !MOBILE.test(transporterPhone))
    fail('transporterPhone', "Enter the transporter's 10-digit mobile");
  else if (!transporterName && cell('transporterPhone'))
    fail('transporterName', 'Add the transporter name for this mobile');
  if (transporterName) trip.transporter = { name: transporterName, phone: transporterPhone };

  const ewayBillNumber = cell('ewayBillNumber').replace(/\s+/g, '');
  const ewayBillValidTill = cell('ewayBillValidTill');
  if (ewayBillNumber && !EWAY_BILL.test(ewayBillNumber))
    fail('ewayBillNumber', 'Enter the 12-digit e-way bill number');
  if (ewayBillValidTill && !ewayBillNumber)
    fail('ewayBillNumber', 'Add the e-way bill number for this validity');
  let validTill: string | undefined;
  if (ewayBillValidTill) {
    if (!DATE.test(ewayBillValidTill)) fail('ewayBillValidTill', 'Enter a date like 20-12-2026');
    else {
      // Valid through the end of that day.
      validTill = istIso(ewayBillValidTill, '23:59');
      if (passed(validTill)) fail('ewayBillValidTill', 'The e-way bill must still be valid');
    }
  }
  if (ewayBillNumber)
    trip.ewayBill = { number: ewayBillNumber, ...(validTill ? { validTill } : {}) };

  const lrNumber = cell('lrNumber');
  if (lrNumber.length > 50) fail('lrNumber', 'Up to 50 characters');
  else if (lrNumber) trip.lrNumber = lrNumber;

  return {
    errors,
    warnings,
    customer: cell('customer') || null,
    source,
    destination,
    trip,
  };
}

/** Straight-line metres between two pins. */
export function metresBetween(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}
