import { describe, expect, it } from 'vitest';
import { carrierPaidWith, shipperAdvanceCharges, shipperPaidWith } from './charge-paid-with';

const paidAt = new Date('2026-11-20T10:00:00Z');
const before = new Date('2026-11-20T09:00:00Z');
const after = new Date('2026-11-20T11:00:00Z');

const loading = (overrides: Record<string, unknown> = {}) =>
  ({
    chargeType: 'loading',
    status: 'approved',
    amount: '500.00',
    decidedAt: before,
    partnerPaymentId: null,
    ...overrides,
  }) as never;

describe('what the shipper pays a charge with', () => {
  it('nothing is promised before the charge is approved', () => {
    for (const status of ['pending_admin', 'raised', 'queried', 'rejected']) {
      expect(
        shipperPaidWith(loading({ status, decidedAt: null }), { advancePaidAt: null }),
      ).toBeNull();
      expect(carrierPaidWith(loading({ status }), null)).toBeNull();
    }
  });

  it('an approved loading charge goes with the advance while it is unpaid', () => {
    expect(shipperPaidWith(loading(), { advancePaidAt: null })).toBe('advance');
  });

  it('the reported case: advance paid before the final approval — balance, everywhere', () => {
    expect(shipperPaidWith(loading({ decidedAt: after }), { advancePaidAt: paidAt })).toBe(
      'balance',
    );
    expect(shipperAdvanceCharges([loading({ decidedAt: after })], { advancePaidAt: paidAt })).toBe(
      0,
    );
  });

  it('approved before the advance was paid: with the advance; after: with the balance', () => {
    expect(shipperPaidWith(loading(), { advancePaidAt: paidAt })).toBe('advance');
    expect(shipperPaidWith(loading({ decidedAt: after }), { advancePaidAt: paidAt })).toBe(
      'balance',
    );
  });

  it('unloading-side charges go with the balance; rejected ones with nothing', () => {
    expect(shipperPaidWith(loading({ chargeType: 'unloading' }), { advancePaidAt: null })).toBe(
      'balance',
    );
    expect(shipperPaidWith(loading({ status: 'rejected' }), { advancePaidAt: null })).toBeNull();
  });

  it('the advance carries only the approved charges that go with it, in full', () => {
    const charges = [
      loading(),
      loading({ amount: '200.00', decidedAt: after }),
      loading({ chargeType: 'toll', amount: '300.00' }),
      loading({ status: 'pending_admin', amount: '900.00' }),
    ];
    expect(shipperAdvanceCharges(charges, { advancePaidAt: null })).toBe(700);
    expect(shipperAdvanceCharges(charges, { advancePaidAt: paidAt })).toBe(500);
  });
});

describe('what the carrier is paid a charge with', () => {
  it('attached to the carrier advance: with the advance', () => {
    expect(carrierPaidWith(loading({ partnerPaymentId: 'pp-1' }), { status: 'paid' })).toBe(
      'advance',
    );
  });

  it('a loading charge can still join an advance not yet approved', () => {
    expect(carrierPaidWith(loading(), null)).toBe('advance');
    expect(carrierPaidWith(loading(), { status: 'raised' })).toBe('advance');
    expect(carrierPaidWith(loading(), { status: 'on_hold' })).toBe('advance');
  });

  it('once the advance is approved or paid, a new charge goes with the balance', () => {
    expect(carrierPaidWith(loading(), { status: 'approved' })).toBe('balance');
    expect(carrierPaidWith(loading(), { status: 'paid' })).toBe('balance');
    expect(carrierPaidWith(loading({ chargeType: 'unloading' }), null)).toBe('balance');
  });
});
