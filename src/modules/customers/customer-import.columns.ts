import {
  ImportColumn,
  legacyColumn,
  normalizeHeader,
  optionValue,
  repeatGroup,
  topColumn,
  YES_NO_OPTIONS,
} from '../../shared/import/columns';
import { numberValue } from '../../shared/import/parse';
import { CUSTOMER_INVOICE_AGAINST } from './utils/customer.status';

/**
 * The customer bulk-upload sheet — the one place a header is tied to a POST /customers field.
 * U33: the template carries exactly what the Add / Edit Customer form captures (and the customer
 * view shows), so nothing an upload saves is hidden from the screens. Older sheets' extra columns
 * (advance / balance %, rate contract, billing address, top-level email, landmark…) are no longer
 * read — they are reported as ignored columns instead of being saved out of sight.
 * customer-import.sample.ts builds the template from TEMPLATE_COLUMNS and customer-import.mapper.ts
 * reads uploads through IMPORT_COLUMNS (template + legacy aliases), so the two can't drift apart.
 */

export const CONTACT_GROUPS = 2;
export const DELIVERY_POINT_GROUPS = 3;

export const INVOICE_AGAINST_LABELS: Record<(typeof CUSTOMER_INVOICE_AGAINST)[number], string> = {
  original_pod: 'Original POD',
  soft_copy: 'Soft copy',
};
const INVOICE_AGAINST_OPTIONS = CUSTOMER_INVOICE_AGAINST.map((value) => ({
  value,
  label: INVOICE_AGAINST_LABELS[value],
}));

/** "Original POD" / "soft copy" / "original" → the enum value. */
function invoiceAgainstValue(raw: string): string {
  const normalized = normalizeHeader(raw);
  if (normalized.includes('original')) return 'original_pod';
  if (normalized.includes('soft')) return 'soft_copy';
  return optionValue(INVOICE_AGAINST_OPTIONS, raw);
}

/** Legacy "Payment Terms" cell — "Credit 30 days, advance 20%" → creditDays. The advance and
 *  balance percentages aren't on the customer form, so they are not taken (U33). */
function applyPaymentTerms(draft: Record<string, unknown>, raw: string) {
  const creditDays = raw.match(/credit\s*(\d+(?:\.\d+)?)\s*days?/i);
  if (creditDays) {
    draft.creditDays = Number(creditDays[1]);
    return;
  }
  // A plain number in this column is credit days.
  if (/^\s*\d+(?:\.\d+)?\s*$/.test(raw)) {
    const parsed = numberValue(raw);
    if (Number.isFinite(parsed)) draft.creditDays = parsed;
  }
}

/** Older templates' headers for the same unloading-point fields, per slot. */
const OLD_POINT_HEADERS: Partial<Record<string, string>> = {
  addressLine2: 'Address Line 2',
  pocName: 'POC Name',
  pocPhone: 'POC Phone',
};

/** Legacy "Delivery Points" cell — a JSON array of POST /customers points, or "Pune | Nashik". */
function applyDeliveryPointList(draft: Record<string, unknown>, raw: string) {
  if (raw.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      draft.deliveryPoints = Array.isArray(parsed) ? parsed : [{ location: '' }];
    } catch {
      draft.deliveryPoints = [{ location: '' }];
    }
    return;
  }
  draft.deliveryPoints = raw
    .split(/[|;]/)
    .map((location) => ({ location: location.trim() }))
    .filter((point) => point.location);
}

export const TEMPLATE_COLUMNS: ImportColumn[] = [
  topColumn({
    key: 'name',
    field: 'name',
    header: 'Customer Name',
    kind: 'text',
    required: 'yes',
    format: 'Text, up to 150 characters',
    example: 'Acme Logistics Pvt Ltd',
    aliases: ['name', 'customer', 'companyname', 'clientname', 'customerfullname'],
  }),
  topColumn({
    key: 'gstin',
    field: 'gstin',
    header: 'GSTIN',
    kind: 'text',
    required: 'no',
    format:
      '15-character GSTIN, optional. Verified in the background after upload; fills the registered address when that is blank',
    example: '27AAPFU0939F1ZV',
    aliases: ['gst', 'gstnumber', 'gstno', 'taxnumber'],
  }),
  topColumn({
    key: 'registeredAddress',
    field: 'registeredAddress',
    header: 'Registered Address',
    kind: 'text',
    required: 'one-of',
    requiredNote: 'Required, unless a GSTIN is given (then filled from the GST register)',
    format: 'Text, up to 1000 characters',
    example: 'Plot 12, MIDC Industrial Area, Andheri East, Mumbai, Maharashtra 400093',
    aliases: ['address', 'gstaddress'],
  }),
  // As on the form: every contact has a name, mobile and email; designation is optional.
  ...repeatGroup(CONTACT_GROUPS, 'contacts', 'Contact', [
    {
      field: 'fullName',
      label: 'Name',
      kind: 'text',
      required: 'group',
      format: 'Text, up to 150 characters',
      example: 'Ravi Kumar',
    },
    {
      field: 'designation',
      label: 'Designation',
      kind: 'text',
      required: 'no',
      format: 'Text, up to 100 characters',
      example: 'Logistics Manager',
    },
    {
      field: 'phone',
      label: 'Phone',
      kind: 'text',
      required: 'group',
      format: '10–15 digits',
      example: '9876500001',
    },
    {
      field: 'email',
      label: 'Email',
      kind: 'text',
      required: 'group',
      format: 'Email address',
      example: 'ravi.kumar@acme.example',
    },
  ]).map((column) =>
    // The first contact is the primary one: mandatory, as on the form.
    'group' in column.target && column.target.index === 0 && column.required === 'group'
      ? { ...column, required: 'yes' as const }
      : column,
  ),
  // As on the form's unloading point card: name, address, area / locality, city, state, PIN and
  // the receiver (name and mobile, mandatory with the name and PIN).
  ...repeatGroup(DELIVERY_POINT_GROUPS, 'deliveryPoints', 'Delivery Point', [
    {
      field: 'location',
      label: 'Location',
      kind: 'text',
      required: 'group',
      format: 'Name of the unloading point, up to 255 characters',
      example: 'Bhiwandi Warehouse',
    },
    {
      field: 'addressLine1',
      label: 'Address Line 1',
      kind: 'text',
      required: 'no',
      format: 'Text, up to 255 characters',
      example: 'Gala 4, Building B2',
    },
    {
      field: 'addressLine2',
      label: 'Area / Locality',
      kind: 'text',
      required: 'no',
      format: 'Text — saved with Address Line 1, as the form does',
      example: 'Rahnal Village',
    },
    {
      field: 'city',
      label: 'City',
      kind: 'text',
      required: 'no',
      format: 'Text, up to 100 characters',
      example: 'Bhiwandi',
    },
    {
      field: 'state',
      label: 'State',
      kind: 'text',
      required: 'no',
      format: 'Text, up to 100 characters',
      example: 'Maharashtra',
    },
    {
      field: 'pinCode',
      label: 'PIN',
      kind: 'text',
      required: 'group',
      format: '6 digits',
      example: '421302',
    },
    {
      field: 'pocName',
      label: 'Receiver Name',
      kind: 'text',
      required: 'group',
      format: 'Receiving person, up to 150 characters',
      example: 'Suresh Patil',
    },
    {
      field: 'pocPhone',
      label: 'Receiver Phone',
      kind: 'text',
      required: 'group',
      format: '10–15 digits',
      example: '9876500002',
    },
  ]).map((column) => {
    if (!('group' in column.target)) return column;
    const old = OLD_POINT_HEADERS[column.target.field];
    return old
      ? {
          ...column,
          aliases: [normalizeHeader(`Delivery Point ${column.target.index + 1} ${old}`)],
        }
      : column;
  }),
  topColumn({
    key: 'invoiceAgainst',
    field: 'invoiceAgainst',
    header: 'Invoice Against',
    kind: 'enum',
    required: 'no',
    format: Object.values(INVOICE_AGAINST_LABELS).join(' or '),
    example: INVOICE_AGAINST_LABELS.original_pod,
    options: INVOICE_AGAINST_OPTIONS,
    parse: invoiceAgainstValue,
    aliases: ['invoicebasis', 'podbasis'],
  }),
  topColumn({
    key: 'freightBalancePaidByCustomer',
    field: 'freightBalancePaidByCustomer',
    header: 'Freight Balance Paid by Customer',
    kind: 'yesno',
    required: 'no',
    format: 'Yes or No',
    example: 'No',
    options: YES_NO_OPTIONS,
  }),
  topColumn({
    key: 'creditDays',
    field: 'creditDays',
    header: 'Credit Days',
    kind: 'integer',
    required: 'no',
    format: 'Whole number, 0–36500',
    example: 30,
    aliases: ['paymentdays', 'creditperiod'],
  }),
  topColumn({
    key: 'creditLimit',
    field: 'creditLimit',
    header: 'Credit Limit (₹)',
    kind: 'number',
    required: 'no',
    format: 'Amount in rupees, 0 or more',
    example: 500000,
  }),
  topColumn({
    key: 'balanceAmount',
    field: 'balanceAmount',
    header: 'Balance Amount (₹)',
    kind: 'number',
    required: 'no',
    format: 'Amount in rupees, 0 or more',
    example: 0,
    aliases: ['outstandingbalance', 'openingbalance'],
  }),
  topColumn({
    key: 'freeHoursAtDrop',
    field: 'freeHoursAtDrop',
    header: 'Free Hours at Drop',
    kind: 'integer',
    required: 'no',
    format: 'Whole number of hours, 0–240',
    example: 24,
    aliases: ['freehours'],
  }),
  topColumn({
    key: 'notes',
    field: 'notes',
    header: 'Notes',
    kind: 'text',
    required: 'no',
    format: 'Text, up to 2000 characters',
    aliases: ['customnotes', 'remarks'],
  }),
];

/** Pre-redesign sheet columns, still read so existing customer files keep importing. */
const LEGACY_COLUMNS: ImportColumn[] = [
  // A sheet with only a mobile (no contact columns) still imports: the mobile becomes the
  // customer's contact, which the form shows and edits.
  legacyColumn({
    key: 'mobile',
    field: 'mobile',
    kind: 'text',
    aliases: ['mobileno', 'mobilenumber', 'phone', 'phonenumber', 'contactnumber', 'contact'],
  }),
  legacyColumn({
    key: 'contactPersonName',
    field: 'contactPersonName',
    kind: 'text',
    aliases: ['contactname', 'personname'],
  }),
  legacyColumn({
    key: 'contactPersonNumber',
    field: 'contactPersonNumber',
    kind: 'text',
    aliases: ['contactpersonmobile', 'contactmobile', 'contactphone'],
  }),
  legacyColumn({
    key: 'contactPersonEmail',
    field: 'contactPersonEmail',
    kind: 'text',
    aliases: ['contactemail'],
  }),
  legacyColumn({
    key: 'contactPersonDesignation',
    field: 'contactPersonDesignation',
    kind: 'text',
    aliases: ['contactdesignation', 'designation'],
  }),
  legacyColumn({
    key: 'paymentTerms',
    field: 'creditDays',
    kind: 'custom',
    apply: applyPaymentTerms,
  }),
  legacyColumn({
    key: 'deliveryPoints',
    field: 'deliveryPoints',
    kind: 'custom',
    apply: applyDeliveryPointList,
    aliases: [
      'deliverypoint',
      'deliveryunloadingpoints',
      'deliverylocations',
      'locations',
      'unloadingpoints',
      'deliveryaddress',
    ],
  }),
];

export const IMPORT_COLUMNS: ImportColumn[] = [...TEMPLATE_COLUMNS, ...LEGACY_COLUMNS];
