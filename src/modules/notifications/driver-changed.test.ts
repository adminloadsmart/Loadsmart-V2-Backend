import { describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_CATALOG } from './catalog/notification-catalog';
import { LsTrackingEditService } from '../loadsmart-ops/ls-tracking-edit.service';

const context = {
  loadId: 'load-1',
  loadCode: 'LOAD-0042',
  vehicleNo: 'HR55AB1234',
  changedAt: '2026-12-08T10:00:00.000Z',
  oldDriverName: 'Ramesh Kumar',
  newDriverName: 'Suresh Yadav',
  newDriverPhone: '9876543210',
};

describe('LS_N_0102 — driver changed (card)', () => {
  const definition = NOTIFICATION_CATALOG['load.driver_changed'];

  it('is an in-app P2 card, once per change, to the account and the poster', () => {
    expect(definition.severity).toBe('p2_action');
    expect(definition.channels).toEqual([]);
    expect(definition.dedupeKey(context)).not.toBe(
      definition.dedupeKey({ ...context, changedAt: '2026-12-08T11:00:00.000Z' }),
    );
    expect(definition.alsoNotifyUserId?.({ ...context, createdBy: 'u1' })).toBe('u1');
  });

  it('names the new driver, the old one and the truck', () => {
    expect(definition.buildContent(context)).toMatchObject({
      title: 'New driver on HR55AB1234',
      body: 'Suresh Yadav, 9876543210 replaces Ramesh Kumar.',
      metadata: { cta_label: 'View load', cta_path: '/loads/load-1' },
    });
  });
});

describe('LS_N_0102 — when the event is raised', () => {
  it('fires from Tracking changing the driver, naming old and new', async () => {
    const load = {
      id: 'load-1',
      status: 'in_transit_unloading',
      vehicleNumber: 'HR55AB1234',
      driverName: 'Ramesh Kumar',
      driverNumber: '9000000001',
      trackingSource: 'sim',
    };
    const service = new LsTrackingEditService(
      { sourcings: {} } as never,
      { record: async () => undefined } as never,
      { record: async () => undefined } as never,
      { update: async () => ({ ...load, trackingSource: 'sim' }) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { requestSimConsent: async () => ({ ok: false, message: 'x', status: 409 }) } as never,
      async () => null,
      (async () => 'sim') as never,
      () => new Date('2026-12-08T10:00:00.000Z'),
    );
    (service as never as { assertWonLoad: unknown }).assertWonLoad = async () => ({
      tenantId: 't1',
      load,
      partnerBidId: null,
    });
    (service as never as { step: unknown }).step = async () => undefined;
    const onLoadEvent = vi.fn();
    service.setLoadEventNotifier(onLoadEvent);
    await service.changeDriver('staff-1', 'load-1', { phone: '9876543210', name: 'Suresh Yadav' });
    expect(onLoadEvent).toHaveBeenCalledWith({
      kind: 'driver_changed',
      tenantId: 't1',
      loadId: 'load-1',
      vehicleNumber: 'HR55AB1234',
      oldDriverName: 'Ramesh Kumar',
      newDriverName: 'Suresh Yadav',
      newDriverPhone: '9876543210',
      at: new Date('2026-12-08T10:00:00.000Z'),
    });
  });
});
