import { describe, expect, it } from 'vitest';
import { chargeLockedReason } from './load-charge.service';

describe("which charges the shipper's team can edit from the ledger (U94)", () => {
  const open = { balancePaidAt: null };
  it('its own charge, until the balance is paid', () => {
    expect(chargeLockedReason({ raisedByParty: 'shipper', status: 'approved' }, open)).toBeNull();
    expect(
      chargeLockedReason(
        { raisedByParty: 'shipper', status: 'approved' },
        { balancePaidAt: new Date() },
      ),
    ).toMatch(/balance is paid/);
  });

  it('not one Loadsmart raised — that is queried instead', () => {
    expect(chargeLockedReason({ raisedByParty: 'loadsmart', status: 'approved' }, open)).toMatch(
      /Loadsmart raised/,
    );
  });
});
