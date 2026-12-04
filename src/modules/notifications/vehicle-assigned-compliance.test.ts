import { describe, expect, it } from 'vitest';
import { NOTIFICATION_CATALOG, VehicleAssignedContext } from './catalog/notification-catalog';

// E2E-21: after accepting a bid, the message must not contradict the bid card's "VAHAN verified".
const body = (context: Partial<VehicleAssignedContext>) =>
  NOTIFICATION_CATALOG['load.vehicle_assigned'].buildContent({
    loadId: 'load-1',
    loadCode: 'LOAD-1161',
    vehicleNo: 'HR55AQ1146',
    assignedAt: '2026-12-04T10:00:00.000Z',
    vehicleChecked: false,
    driverChecked: false,
    ...context,
  } as VehicleAssignedContext).body;

describe('LS_N_0016 truck check sentence', () => {
  it("says VAHAN verified on a market / Loadsmart load, never 'not in your fleet list'", () => {
    const text = body({ isOwnFleet: false, vehicleVerifiedOnVahan: true, driverName: 'Ramesh' });
    expect(text).toContain('Truck verified on VAHAN.');
    expect(text).not.toMatch(/fleet list|weren't checked/);
  });

  it('says nothing about the fleet list on a market load the VAHAN check has not passed', () => {
    expect(body({ isOwnFleet: false, vehicleVerifiedOnVahan: false })).not.toMatch(/fleet list/);
  });

  it('still explains an unchecked truck on an own fleet load', () => {
    expect(body({ isOwnFleet: true })).toContain("isn't in your fleet list");
  });
});
