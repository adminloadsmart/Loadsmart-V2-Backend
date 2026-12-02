import { ImportColumn, ImportColumnKind, topColumn } from '../../../shared/import/columns';

/**
 * The Tracking → "Bulk upload trips" sheet, in the Create trip drawer's order. Every column is a
 * flat cell of the sheet row (TripImportSheetRow); the service turns a row into the Create trip
 * payload once its places, truck and licence are checked.
 */
export interface TripImportSheetRow {
  customer: string;
  source: string;
  sourcePinCode: string;
  destination: string;
  destinationPinCode: string;
  vehicleNumber: string;
  driverPhone: string;
  loadingDate: string;
  loadingTime: string;
  deliveryDate: string;
  deliveryTime: string;
  appointmentId: string;
  slotDate: string;
  slotFrom: string;
  slotTo: string;
  licenceNumber: string;
  dateOfBirth: string;
  driverName: string;
  transporterName: string;
  transporterPhone: string;
  ewayBillNumber: string;
  ewayBillValidTill: string;
  lrNumber: string;
}

type Field = keyof TripImportSheetRow;

const column = (
  field: Field,
  header: string,
  kind: ImportColumnKind,
  required: 'yes' | 'no',
  format: string,
  example: string | number | undefined,
  aliases: string[] = [],
): ImportColumn =>
  topColumn({ key: field, field, header, kind, required, format, example, aliases });

const DATE = 'Date, DD-MM-YYYY';
const TIME = 'Time, 24-hour HH:MM (IST)';

export const TRIP_IMPORT_COLUMNS: ImportColumn[] = [
  column(
    'customer',
    'Customer',
    'text',
    'no',
    'Name of a customer in your Customers master, exactly as saved. With a customer, the destination is one of its delivery points.',
    'Shree Cement Ltd',
  ),
  column(
    'source',
    'Source',
    'text',
    'yes',
    'Where the trip starts: a Loading point name as saved in your master, or a place to search on Google (name and town).',
    'Tata Steel Plant, Jamshedpur',
    ['from', 'pickup', 'origin', 'loadingpoint'],
  ),
  column(
    'sourcePinCode',
    'Source PIN',
    'text',
    'no',
    '6-digit PIN code — helps Google find a new place',
    '831001',
    ['sourcepin', 'sourcepincode'],
  ),
  column(
    'destination',
    'Destination',
    'text',
    'yes',
    "Where the trip ends: the customer's delivery point name (or, with no customer, a Loading point name), or a place to search on Google.",
    'Bhiwandi Warehouse, Bhiwandi',
    ['to', 'drop', 'deliverypoint'],
  ),
  column(
    'destinationPinCode',
    'Destination PIN',
    'text',
    'no',
    '6-digit PIN code — helps Google find a new place',
    '421302',
    ['destinationpin', 'destinationpincode', 'droppin'],
  ),
  column(
    'vehicleNumber',
    'Truck number',
    'text',
    'yes',
    'Registration number, e.g. MH04AB1234 (checked on VAHAN)',
    'MH04AB1234',
    ['truck', 'vehicle', 'vehiclenumber', 'registrationnumber'],
  ),
  column(
    'driverPhone',
    'Driver mobile',
    'text',
    'yes',
    "Driver's 10-digit mobile — tracked by the app or SIM",
    '9876543210',
    ['driverphone', 'drivernumber'],
  ),
  column(
    'loadingDate',
    'Truck reporting date',
    'date',
    'no',
    `${DATE} at the source`,
    '15-12-2026',
  ),
  column('loadingTime', 'Truck reporting time', 'time', 'no', TIME, '09:00'),
  column(
    'deliveryDate',
    'Delivery reporting date',
    'date',
    'no',
    `${DATE} at the destination. Leave blank when you give an appointment.`,
    '17-12-2026',
  ),
  column('deliveryTime', 'Delivery reporting time', 'time', 'no', TIME, '18:00'),
  column(
    'appointmentId',
    'Appointment ID',
    'text',
    'no',
    "The destination's appointment reference, instead of a delivery reporting time",
    undefined,
  ),
  column('slotDate', 'Slot date', 'date', 'no', `${DATE} of the appointment slot`, undefined),
  column('slotFrom', 'Slot from', 'time', 'no', TIME, undefined),
  column('slotTo', 'Slot to', 'time', 'no', `${TIME}, after Slot from`, undefined),
  column(
    'licenceNumber',
    'DL number',
    'text',
    'no',
    'Driving licence, e.g. MH0420180098765 — checked on SARATHI with the date of birth',
    undefined,
    ['dl', 'licencenumber', 'licensenumber', 'drivinglicence'],
  ),
  column(
    'dateOfBirth',
    'Date of birth',
    'date',
    'no',
    `${DATE} — the driver is 18 or older`,
    undefined,
    ['dob'],
  ),
  column(
    'driverName',
    'Driver name',
    'text',
    'no',
    'Filled from SARATHI when left blank',
    'Ramesh Kumar',
  ),
  column('transporterName', 'Transporter', 'text', 'no', 'Transporter name', undefined),
  column(
    'transporterPhone',
    'Transporter mobile',
    'text',
    'no',
    '10-digit mobile — required when Transporter is filled',
    undefined,
  ),
  column(
    'ewayBillNumber',
    'E-way bill number',
    'text',
    'no',
    '12-digit e-way bill number',
    undefined,
    ['ewaybill', 'ewb'],
  ),
  column(
    'ewayBillValidTill',
    'E-way bill valid till',
    'date',
    'no',
    `${DATE} — still valid, and needs the e-way bill number`,
    undefined,
  ),
  column('lrNumber', 'LR number', 'text', 'no', 'Up to 50 characters', undefined, ['lr']),
];
