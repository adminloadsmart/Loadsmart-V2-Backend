import { describe, expect, it } from 'vitest';
import { IMPORT_COLUMNS, TEMPLATE_COLUMNS } from './customer-import.columns';
import { asOnForm, parseCustomerSheet } from './customer-import.mapper';
import { missingCustomerFormFields } from './customer-import.service';
import { CreateCustomerInput } from './customer.types';

const topFields = (columns: typeof TEMPLATE_COLUMNS) =>
  new Set(columns.filter(({ target }) => !('group' in target)).map(({ target }) => target.field));

describe('the customer template carries only what the form shows (U33)', () => {
  it('has no column the customer view and Edit form cannot show', () => {
    const all = new Set(TEMPLATE_COLUMNS.map(({ target }) => target.field));
    for (const hidden of ['mobile', 'isWhatsapp', 'landmark', 'areaLocality', 'pocEmail']) {
      expect(all.has(hidden)).toBe(false);
    }
    expect(all.has('freightBalancePaidByCustomer')).toBe(true);
  });

  it('no longer reads older columns that would be saved out of sight', () => {
    const fields = topFields(IMPORT_COLUMNS);
    for (const hidden of [
      'advancePercentage',
      'balancePercentage',
      'rateContract',
      'billingAddressLine1',
      'email',
    ]) {
      expect(fields.has(hidden)).toBe(false);
    }
  });

  it("saves an unloading point's Area / Locality with its address line, as the form does", () => {
    const input = asOnForm({
      name: 'Acme',
      deliveryPoints: [{ location: 'Bhiwandi', addressLine1: 'Gala 4', addressLine2: 'Rahnal' }],
    } as CreateCustomerInput);
    expect(input.deliveryPoints?.[0]).toMatchObject({
      addressLine1: 'Gala 4, Rahnal',
      addressLine2: null,
    });
  });

  it('reads an uploaded row onto the form fields only', async () => {
    const csv = [
      'Customer Name,Registered Address,Contact 1 Name,Contact 1 Phone,Contact 1 Email,Advance %',
      'Acme,Plot 12 Mumbai,Ravi,9876500001,ravi@acme.example,20',
    ].join('\n');
    const parsed = await parseCustomerSheet(Buffer.from(csv), 'csv');
    expect(parsed.rows[0].input).toEqual({
      name: 'Acme',
      registeredAddress: 'Plot 12 Mumbai',
      contacts: [{ fullName: 'Ravi', phone: '9876500001', email: 'ravi@acme.example' }],
    });
  });
});

describe('an uploaded customer row is held to the form', () => {
  it('lists every missing mandatory field', () => {
    expect(
      missingCustomerFormFields({
        name: 'Acme',
        contacts: [{ phone: '9876500001' }],
        deliveryPoints: [{ location: 'Bhiwandi' }],
      } as CreateCustomerInput),
    ).toEqual([
      'Registered Address',
      'Contact 1 Name',
      'Contact 1 Email',
      'Delivery Point 1 PIN',
      'Delivery Point 1 Receiver Name',
      'Delivery Point 1 Receiver Phone',
    ]);
  });

  it('passes a complete row, the address coming from the GSTIN', () => {
    expect(
      missingCustomerFormFields({
        name: 'Acme',
        gstin: '27AAPFU0939F1ZV',
        contacts: [{ fullName: 'Ravi', phone: '9876500001', email: 'ravi@acme.example' }],
      } as CreateCustomerInput),
    ).toEqual([]);
  });
});
