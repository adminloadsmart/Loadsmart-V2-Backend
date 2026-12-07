import { buildImportSample } from '../../shared/import/sample';
import { TEMPLATE_COLUMNS } from './customer-import.columns';

export const CUSTOMER_IMPORT_SAMPLE_FILENAME = 'customer-bulk-upload-template.xlsx';

/** The Customers "Download Sample Excel" workbook, built from TEMPLATE_COLUMNS. */
export function buildCustomerImportSample(): Promise<Buffer> {
  return buildImportSample({
    sheetName: 'Customers',
    columns: TEMPLATE_COLUMNS,
    notes: [
      'The columns are the Add Customer form fields. Mandatory, as on the form: Customer Name, Registered Address (unless a GSTIN is given — then it is filled from the GST register), and Contact 1 Name, Phone and Email. A row missing any of them is not added — the result lists every missing column of the row.',
      'Contact 2 and Delivery Points 1–3 are optional groups: leave a group blank, or fill its required columns (a contact: Name, Phone, Email; a delivery point: Location, PIN, Receiver Name, Receiver Phone). Add more in the app after upload.',
      'GSTIN must be unique, and so must Contact 1 Phone within the file — rows repeating one, or matching an existing customer, are reported and skipped.',
      'Customers with a GSTIN are verified against the GST register in the background (one lookup every 2 minutes) and show Pending until then.',
    ],
  });
}
