import { describe, expect, it, vi } from 'vitest';
import { renderTemplateBody } from '../../messaging/templates/template-registry';
import { TripCancelledNotifier } from './trip-cancelled';

const load = {
  id: 'load-1',
  tenantId: 't1',
  code: 'LOAD-0042',
  vehicleNumber: 'HR55AB1234',
  driverId: 'd1' as string | null,
  driverName: 'Ramesh',
  driverNumber: '9000000001' as string | null,
};

function setup() {
  const push = vi.fn();
  const parties = vi.fn();
  const notifier = new TripCancelledNotifier(
    { findDetailById: async () => null } as never,
    { notifyTripReminder: push } as never,
  );
  notifier.setPartyNotifier(parties);
  return { notifier, push, parties };
}

describe('LS_N_0133 — trip cancelled (driver)', () => {
  it('pushes to a driver on the app, and hands the same trip to messaging for the WhatsApp fallback', async () => {
    const { notifier, push, parties } = setup();
    await notifier.onTripCancelled(load as never);
    expect(push).toHaveBeenCalledWith(
      't1',
      'd1',
      expect.objectContaining({
        type: 'driver.trip.cancelled',
        params: expect.objectContaining({ vehicleNumber: 'HR55AB1234' }),
      }),
      { loadId: 'load-1' },
    );
    expect(parties).toHaveBeenCalledWith({
      kind: 'trip_cancelled',
      tenantId: 't1',
      loadId: 'load-1',
      trip: {
        driverId: 'd1',
        driverName: 'Ramesh',
        driverPhone: '9000000001',
        vehicleNumber: 'HR55AB1234',
      },
    });
  });

  it('a driver with no app account gets no push, only the WhatsApp notice', async () => {
    const { notifier, push, parties } = setup();
    await notifier.onTripCancelled({ ...load, driverId: null } as never);
    expect(push).not.toHaveBeenCalled();
    expect(parties).toHaveBeenCalledOnce();
  });

  it('tells nobody when the load has no driver', async () => {
    const { notifier, push, parties } = setup();
    await notifier.onTripCancelled({ ...load, driverNumber: null } as never);
    expect(push).not.toHaveBeenCalled();
    expect(parties).not.toHaveBeenCalled();
  });

  it('the WhatsApp text reads as the ticket says', () => {
    expect(renderTemplateBody('LS_N_0133', { vehicle_no: 'HR55AB1234', origin: 'Gurugram' })).toBe(
      "❌ *Trip cancelled*\n\n🚛 Truck: *HR55AB1234*\n📍 From: Gurugram\n\nPlease don't go to the loading point.",
    );
  });
});
