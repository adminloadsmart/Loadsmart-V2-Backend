import {
  enumOptions,
  ImportColumn,
  repeatGroup,
  topColumn,
  YES_NO_OPTIONS,
} from '../../../shared/import/columns';
import {
  TRANSPORTER_TRUCK_BODIES,
  TRANSPORTER_TRUCK_BODY_LABELS,
} from './transporter-truck.constants';
import {
  TRANSPORTER_COMPANY_TYPES,
  TRANSPORTER_GST_TREATMENTS,
  TRANSPORTER_STATUSES,
} from './transporter.types';

/**
 * The transporter bulk-upload sheet — mirrors POST /masters/transporters (transporterValidators.
 * createTransporter). Keys are the payload field names, so headers written by older sheets and
 * the export ("bankAccountNumber", "creditDays"…) still map.
 */

export const CONTACT_GROUPS = 2;
export const LANE_GROUPS = 3;
export const TRUCK_TYPE_GROUPS = 3;

const text = 'Text, up to';

const contacts = repeatGroup(CONTACT_GROUPS, 'contacts', 'Contact', [
  {
    field: 'fullName',
    label: 'Name',
    kind: 'text',
    required: 'no',
    format: `${text} 150 characters`,
    example: 'Rakesh Yadav',
  },
  {
    field: 'designation',
    label: 'Designation',
    kind: 'text',
    required: 'no',
    format: `${text} 100 characters`,
    example: 'Owner',
  },
  {
    field: 'phone',
    label: 'Phone',
    kind: 'text',
    required: 'group',
    format: '10–15 digits',
    example: '9876500011',
  },
  {
    field: 'email',
    label: 'Email',
    kind: 'text',
    required: 'no',
    format: 'Email address',
    example: 'rakesh@abclogistics.example',
  },
  {
    field: 'isWhatsapp',
    label: 'WhatsApp',
    kind: 'yesno',
    required: 'no',
    format: 'Yes or No',
    example: 'Yes',
    options: YES_NO_OPTIONS,
  },
]).map((column) =>
  // The export writes the first contact as POC Name / POC Phone / POC Email. The first contact is
  // the primary POC: its phone is mandatory, as on the form (U46).
  'group' in column.target && column.target.index === 0
    ? {
        ...column,
        ...(column.target.field === 'phone' ? { required: 'yes' as const } : {}),
        aliases: { fullName: ['pocname'], phone: ['pocphone'], email: ['pocemail'] }[
          column.target.field
        ],
      }
    : column,
);

const lanes = repeatGroup(LANE_GROUPS, 'lanes', 'Lane', [
  {
    field: 'originCity',
    label: 'From City',
    kind: 'text',
    required: 'group',
    format: `${text} 100 characters`,
    example: 'Pune',
  },
  {
    field: 'originState',
    label: 'From State',
    kind: 'text',
    required: 'no',
    format: `${text} 100 characters`,
    example: 'Maharashtra',
  },
  {
    field: 'destinationCity',
    label: 'To City',
    kind: 'text',
    required: 'group',
    format: `${text} 100 characters`,
    example: 'Delhi',
  },
  {
    field: 'destinationState',
    label: 'To State',
    kind: 'text',
    required: 'no',
    format: `${text} 100 characters`,
    example: 'Delhi',
  },
  {
    field: 'distanceKm',
    label: 'Distance (km)',
    kind: 'integer',
    required: 'no',
    format: 'Whole number, 1–10000',
    example: 1450,
  },
]);

/** Truck 1…3: body · tonnes · feet, a combination from the truck type list. Truck 1 also takes
 *  the single truck type's headers older sheets had (Truck Body, Truck Capacity (T), Truck
 *  Length (ft)). */
const truckTypes = repeatGroup(TRUCK_TYPE_GROUPS, 'truckTypes', 'Truck', [
  {
    field: 'bodyType',
    label: 'Body',
    kind: 'enum',
    required: 'group',
    format: 'Open, Closed, Single axle, Multi axle or Triple axle',
    example: 'Open',
    options: enumOptions(TRANSPORTER_TRUCK_BODIES, TRANSPORTER_TRUCK_BODY_LABELS),
  },
  {
    field: 'capacityTons',
    label: 'Tonnes',
    kind: 'number',
    required: 'group',
    format: 'Tonnes the body comes in, e.g. 16',
    example: 16,
  },
  {
    field: 'lengthFt',
    label: 'Length (ft)',
    kind: 'text',
    required: 'group',
    format: 'Feet as the truck type list has it, e.g. 22 or 8-10',
    example: '22',
  },
]).map((column) =>
  'group' in column.target && column.target.index === 0
    ? {
        ...column,
        // Truck 1 is the one the form always wants.
        required: 'yes' as const,
        aliases: {
          bodyType: ['truckbody', 'truckbodytype'],
          capacityTons: ['truckcapacityt', 'truckcapacitytons'],
          lengthFt: ['trucklengthft'],
        }[column.target.field],
      }
    : column,
);

const top = (
  field: string,
  header: string,
  kind: ImportColumn['kind'],
  format: string,
  example?: string | number,
  extra: Partial<ImportColumn> = {},
) => topColumn({ key: field, field, header, kind, required: 'no', format, example, ...extra });

export const TEMPLATE_COLUMNS: ImportColumn[] = [
  top('name', 'Transporter Name', 'text', `${text} 150 characters`, 'ABC Logistics', {
    required: 'yes',
    aliases: ['transporter', 'companyname'],
  }),
  top('phone', 'Phone', 'text', '10–15 digits, unique per transporter', '9876543210', {
    required: 'yes',
    aliases: ['mobile', 'mobileno', 'phonenumber'],
  }),
  top(
    'gstin',
    'GSTIN',
    'text',
    '15-character GSTIN, mandatory as on the form. Verified in the background after upload',
    '27ABCDE1234F1Z5',
    {
      required: 'yes',
      aliases: ['gst', 'gstnumber'],
    },
  ),
  top('email', 'Email', 'text', 'Email address', 'accounts@abclogistics.example'),
  top('rate', 'Rate', 'text', `${text} 100 characters`, '25000'),
  top(
    'msmeRegistration',
    'MSME Registration',
    'text',
    `${text} 50 characters`,
    'UDYAM-MH-12-0012345',
    {
      aliases: ['msme', 'udyam'],
    },
  ),
  top('companyType', 'Company Type', 'enum', 'Pick the legal form', 'Private Limited', {
    options: enumOptions(TRANSPORTER_COMPANY_TYPES, {
      private_limited: 'Private Limited',
      public_limited: 'Public Limited',
      llp: 'LLP',
      huf: 'HUF',
    }),
  }),
  top(
    'gstTreatment',
    'GST Treatment',
    'enum',
    'Forward charge or Reverse charge',
    'Reverse charge',
    {
      options: enumOptions(TRANSPORTER_GST_TREATMENTS),
    },
  ),
  top('status', 'Status', 'enum', 'Active or Inactive (default Active)', 'Active', {
    options: enumOptions(TRANSPORTER_STATUSES),
  }),
  top('advancePercentage', 'Advance %', 'number', '0–100', 30, {
    aliases: ['advance'],
  }),
  top('creditDays', 'Credit Days', 'integer', 'Whole number, 0–36500', 7, {
    aliases: ['creditperiod'],
  }),
  top('trucksDeclared', 'Trucks Declared', 'integer', 'Whole number of trucks', 25, {
    aliases: ['fleetcount'],
  }),
  top('addressLine1', 'Address Line 1', 'text', `${text} 255 characters`, '12 MIDC Road'),
  top('addressLine2', 'Address Line 2', 'text', `${text} 255 characters`, 'Warehouse 4'),
  top('landmark', 'Landmark', 'text', `${text} 255 characters`, 'Near Main Gate'),
  top('areaLocality', 'Locality', 'text', `${text} 255 characters`, 'Bhosari'),
  top('city', 'City', 'text', `${text} 100 characters`, 'Pune'),
  top('state', 'State', 'text', `${text} 100 characters`, 'Maharashtra'),
  top('pinCode', 'PIN', 'text', '6 digits', '411026', { aliases: ['pin'] }),
  top('bankAccountNumber', 'Bank Account No', 'text', '6–30 characters', '123456789012'),
  top('bankIfsc', 'Bank IFSC', 'text', '11-character IFSC', 'HDFC0001234', {
    aliases: ['ifsc'],
  }),
  top(
    'bankAccountHolderName',
    'Account Holder Name',
    'text',
    `${text} 150 characters`,
    'ABC Logistics',
  ),
  top(
    'bankNameBranch',
    'Bank Name & Branch',
    'text',
    `${text} 150 characters`,
    'HDFC Bank, Bhosari',
  ),
  top('upiVpa', 'UPI ID', 'text', 'name@bank', 'abclogistics@hdfcbank', {
    aliases: ['upi'],
  }),
  ...truckTypes,
  ...contacts,
  ...lanes,
];

export const IMPORT_COLUMNS: ImportColumn[] = TEMPLATE_COLUMNS;
