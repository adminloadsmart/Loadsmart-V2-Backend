import { describe, expect, it, vi } from 'vitest';
import type { LoadEntity } from '../entities/load.entity';
import { createSimConsentHook } from './sim-consent.hook';

const load = (over: Record<string, unknown> = {}) =>
  ({
    id: 'load-1',
    tenantId: 't1',
    route: 'loadsmart',
    postingType: 'market_fleet',
    driverNumber: '9876543210',
    ...over,
  }) as unknown as LoadEntity;

function setup() {
  const requestSimConsent = vi.fn(async () => ({ ok: false as const, status: 409, message: 'x' }));
  return { requestSimConsent, hook: createSimConsentHook({ requestSimConsent }) };
}

describe('createSimConsentHook', () => {
  it.each(['loadsmart', 'own_transporter', 'indent'])('asks on acceptance (%s)', async (route) => {
    const { hook, requestSimConsent } = setup();
    await hook(load({ route }), 'truck_assigned');
    expect(requestSimConsent).toHaveBeenCalledExactlyOnceWith('t1', 'load-1');
  });

  it('skips other stages, own fleet, and a load with no driver number', async () => {
    const { hook, requestSimConsent } = setup();
    await hook(load(), 'loaded');
    await hook(load({ route: 'own_fleet' }), 'truck_assigned');
    await hook(load({ postingType: 'own_fleet' }), 'truck_assigned');
    await hook(load({ driverNumber: null }), 'truck_assigned');
    expect(requestSimConsent).not.toHaveBeenCalled();
  });

  it('never holds up or fails the acceptance', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const hook = createSimConsentHook({ requestSimConsent: () => new Promise(() => {}) });
    await hook(load(), 'truck_assigned');
    const failing = createSimConsentHook({ requestSimConsent: () => Promise.reject(new Error()) });
    await failing(load(), 'truck_assigned');
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    warn.mockRestore();
  });
});
