import { describe, expect, it, vi } from 'vitest';
import { TruckCancellationService } from '../loads/sourcing/truck-cancellation.service';
import { NOTIFICATION_CATALOG } from './catalog/notification-catalog';

const context = {
  loadId: 'load-1',
  loadCode: 'LOAD-0042',
  cancellationId: 'c1',
  vehicleNumber: 'HR55AB1234',
  next: 'new_truck' as const,
};

describe('LS_N_0100 — truck cancelled (card)', () => {
  it('is an in-app P1 card, once per cancellation, to the account and the poster', () => {
    const definition = NOTIFICATION_CATALOG['load.truck_cancelled'];
    expect(definition.severity).toBe('p1_critical');
    expect(definition.dedupeKey(context)).toBe('c1');
    expect(definition.alsoNotifyUserId?.({ ...context, createdBy: 'u1' })).toBe('u1');
  });

  it('names the truck and says another memo is coming, or a new truck is being found', () => {
    const build = NOTIFICATION_CATALOG['load.truck_cancelled'].buildContent;
    expect(build(context)).toMatchObject({
      title: 'Truck HR55AB1234 cancelled',
      body: "The transporter cancelled this truck. We're arranging another and will send a new load memo.",
      metadata: { cta_label: 'View load', cta_path: '/loads/load-1' },
    });
    expect(build({ ...context, next: 'reopen' }).body).toBe(
      "The transporter cancelled this truck. We're finding a new truck.",
    );
  });
});

function serviceFor(route: string) {
  const load = { id: 'load-1', status: 'truck_assigned', route, vehicleNumber: 'HR55AB1234' };
  const service = new TruckCancellationService(
    {
      getRepository: () => ({ create: (x: unknown) => x, save: async () => ({ id: 'c1' }) }),
    } as never,
    { findById: async () => load } as never,
    { transition: async () => load } as never,
    { record: async () => undefined } as never,
    {
      forLoad: async () => ({
        values: { reasonCodes: [{ code: 'r1', active: true, label: 'R' }] },
      }),
    } as never,
  );
  const onLoadEvent = vi.fn();
  service.setLoadEventNotifier(onLoadEvent);
  return { service, onLoadEvent };
}

describe('LS_N_0100 — when the event is raised', () => {
  const input = { reasonCode: 'r1', next: 'reopen' as const };

  it('fires when Placement cancels the truck on a Loadsmart load, naming the truck that came off', async () => {
    const { service, onLoadEvent } = serviceFor('loadsmart');
    await service.cancel('t1', 'staff-1', 'load-1', input, 'ls_team');
    expect(onLoadEvent).toHaveBeenCalledWith({
      kind: 'truck_cancelled',
      tenantId: 't1',
      loadId: 'load-1',
      cancellationId: 'c1',
      vehicleNumber: 'HR55AB1234',
      next: 'reopen',
    });
  });

  it('stays quiet when the shipper cancels their own truck, or the load is not a Loadsmart load', async () => {
    const own = serviceFor('loadsmart');
    await own.service.cancel('t1', 'u1', 'load-1', input, 'shipper');
    expect(own.onLoadEvent).not.toHaveBeenCalled();
    const other = serviceFor('own_transporter');
    await other.service.cancel('t1', 'staff-1', 'load-1', input, 'ls_team');
    expect(other.onLoadEvent).not.toHaveBeenCalled();
  });
});
