import { describe, expect, it } from 'vitest';
import { contractImportRowSchema } from './contract.validators';

const row = {
  transporter: 'TRP-1001 · ABC Logistics',
  sourceCity: 'Zirakpur',
  sourceState: 'Punjab',
  destinationCity: 'Ludhiana',
  destinationState: 'Punjab',
  truckBody: 'multi_axle',
  truckCapacityTons: 18,
  truckLengthFt: '32',
  agreedRate: 12000,
  validFrom: '2026-12-01',
  validTo: '2027-11-30',
};

describe('a contract upload row is held to the Add Contract form', () => {
  it('defaults billing unit and priority as the form does', () => {
    const parsed = contractImportRowSchema.parse(row);
    expect(parsed).toMatchObject({ billingUnit: 'per_ton', priority: 1 });
  });

  it('wants the expiry after the valid-from date', () => {
    const sameDay = contractImportRowSchema.safeParse({ ...row, validTo: row.validFrom });
    expect(sameDay.success).toBe(false);
    expect(sameDay.error?.issues[0]).toMatchObject({ path: ['validTo'] });
  });

  it('refuses a row missing a mandatory field', () => {
    const { sourceState: _sourceState, ...missing } = row;
    expect(contractImportRowSchema.safeParse(missing).success).toBe(false);
  });
});
