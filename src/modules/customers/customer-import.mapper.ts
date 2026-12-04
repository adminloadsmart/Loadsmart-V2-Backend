import { IMPORT_MAX_ROWS } from '../../shared/import/upload';
import { ImportFileType, parseImportSheet, ParsedImportSheet } from '../../shared/import/parse';
import { CreateCustomerInput } from './customer.types';
import { IMPORT_COLUMNS } from './customer-import.columns';

export type ParsedCustomerSheet = ParsedImportSheet<CreateCustomerInput>;

/** Reads a customer upload: contacts / delivery point groups become the POST /customers arrays. */
export async function parseCustomerSheet(
  buffer: Buffer,
  fileType: ImportFileType = 'xlsx',
): Promise<ParsedCustomerSheet> {
  const parsed = await parseImportSheet<CreateCustomerInput>(buffer, fileType, IMPORT_COLUMNS, {
    maxRows: IMPORT_MAX_ROWS,
    requiredColumns: [['name']],
    // The delivery point schema wants every address key present (nullable), not missing.
    groupDefaults: {
      deliveryPoints: {
        addressLine1: null,
        addressLine2: null,
        landmark: null,
        areaLocality: null,
        city: null,
        state: null,
        pinCode: null,
      },
    },
  });
  return { ...parsed, rows: parsed.rows.map((row) => ({ ...row, input: asOnForm(row.input) })) };
}

/** U33: an unloading point's Area / Locality is saved with its first address line, as the form's
 *  card does — the customer view and Edit form show one address line, so nothing is kept in a
 *  field they don't show. */
export function asOnForm<T extends Partial<CreateCustomerInput>>(input: T): T {
  if (!input.deliveryPoints?.length) return input;
  return {
    ...input,
    deliveryPoints: input.deliveryPoints.map((point) => {
      const line = [point.addressLine1, point.addressLine2]
        .map((part) => part?.trim())
        .filter(Boolean)
        .join(', ');
      return { ...point, addressLine1: line || null, addressLine2: null };
    }),
  };
}
