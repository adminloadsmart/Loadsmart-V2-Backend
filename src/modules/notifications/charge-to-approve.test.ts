import { describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_CATALOG } from './catalog/notification-catalog';
import { createLoadAlertResolvers } from './load-alerts';

const context = { loadId: 'load-1', chargeId: 'charge-1', step: 'first' as const };

const resolversFor = (chargeStatus: string | null, onChargeToApprove = vi.fn()) => {
  const repository = {
    findSnapshot: vi.fn().mockResolvedValue({ code: 'LOAD-0042', createdBy: 'u1' }),
    findCharge: vi
      .fn()
      .mockResolvedValue(
        chargeStatus
          ? { status: chargeStatus, chargeType: 'extra_labour', amount: '1200.00', note: 'Loaders' }
          : null,
      ),
  };
  return createLoadAlertResolvers(
    repository as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    undefined,
    onChargeToApprove,
  );
};

describe('LS_N_0078 — charge to approve', () => {
  it('is an in-app P2 card, once per charge and send, to the account and the poster', () => {
    const definition = NOTIFICATION_CATALOG['load.charge_to_approve'];
    expect(definition.severity).toBe('p2_action');
    expect(definition.dedupeKey(context)).toBe('charge-1-first');
    expect(definition.dedupeKey({ ...context, step: '6h' })).toBe('charge-1-6h');
    expect(definition.alsoNotifyUserId?.({ ...context, createdBy: 'u1' })).toBe('u1');
  });

  it('shows the amount, head and reason, with Approve charge and Raise query', () => {
    const content = NOTIFICATION_CATALOG['load.charge_to_approve'].buildContent({
      ...context,
      loadCode: 'LOAD-0042',
      chargeHead: 'Extra labour',
      amount: '1200.00',
      remark: 'Two loaders',
    });
    expect(content.title).toBe('Approve charge: ₹1,200');
    expect(content.body).toBe(
      'Extra labour on LOAD-0042: Two loaders. Approve it or raise a query.',
    );
    expect(content.metadata).toMatchObject({
      charge_id: 'charge-1',
      cta_label: 'Approve charge',
      secondary_cta_label: 'Raise query',
      cta_path: '/loads/load-1',
    });
  });

  it('sends while the charge waits for the shipper, and tells WhatsApp', async () => {
    const hook = vi.fn();
    const sent = await resolversFor('raised', hook).chargeToApprove('t1', context);
    expect(sent).toMatchObject({ chargeHead: 'Extra labour', amount: '1200.00', createdBy: 'u1' });
    expect(hook).toHaveBeenCalledWith('t1', expect.objectContaining({ chargeId: 'charge-1' }));
  });

  it.each(['pending_admin', 'approved', 'rejected', 'queried', null])(
    'sends nothing once the charge is %s',
    async (status) => {
      const hook = vi.fn();
      expect(await resolversFor(status, hook).chargeToApprove('t1', context)).toBeNull();
      expect(hook).not.toHaveBeenCalled();
    },
  );
});
