import { describe, expect, it, vi } from 'vitest';
import { LsReceivablesService } from '../loadsmart-ops/ls-receivables.service';
import { TEMPLATE_REGISTRY } from '../messaging/templates/template-registry';
import { NOTIFICATION_CATALOG } from './catalog/notification-catalog';
import { createLoadAlertResolvers } from './load-alerts';
import type { NotificationTriggers } from './notifications.interface';

describe('LS_N_0079 — advance due (Loadsmart load)', () => {
  const context = {
    loadId: 'load-1',
    loadCode: 'LOAD-0042',
    amount: '₹1,25,000',
    dueDate: '2026-12-12',
    daysOverdue: 0,
    remindedAt: null,
    createdBy: 'user-1',
  };

  it('is in app P2 Action; the overdue type is P1; to the account and the poster', () => {
    const due = NOTIFICATION_CATALOG['load.ls_advance_due'];
    const overdue = NOTIFICATION_CATALOG['load.ls_advance_overdue'];
    expect(due.channels).toEqual([]);
    expect(due.severity).toBe('p2_action');
    expect(overdue.severity).toBe('p1_critical');
    expect(due.alsoNotifyUserId?.(context)).toBe('user-1');
  });

  it('is sent once on creation and once per Remind tap', () => {
    const { dedupeKey } = NOTIFICATION_CATALOG['load.ls_advance_due'];
    expect(dedupeKey(context)).toBe('load-1-advance-first');
    expect(dedupeKey({ ...context, remindedAt: 1000 })).toBe('load-1-advance-1000');
  });

  it('words the card and offers Record payment and See bank details', () => {
    const content = NOTIFICATION_CATALOG['load.ls_advance_due'].buildContent(context);
    expect(content.title).toBe('Advance due: ₹1,25,000 by 12 Dec');
    expect(content.body).toBe(
      "For LOAD-0042. Pay to Loadsmart's bank or UPI, then record your payment.",
    );
    expect(content.metadata).toMatchObject({
      cta_label: 'Record payment',
      cta_action: 'record_payment',
      cta_path: '/loads/load-1',
      secondary_cta_label: 'See bank details',
      secondary_cta_action: 'see_bank_details',
      secondary_cta_path: '/loads/load-1',
    });
  });

  it('switches the title once overdue', () => {
    const overdue = NOTIFICATION_CATALOG['load.ls_advance_overdue'];
    expect(overdue.buildContent({ ...context, daysOverdue: 3 }).title).toBe(
      'Advance overdue by 3 days',
    );
    expect(overdue.buildContent({ ...context, daysOverdue: 1 }).title).toBe(
      'Advance overdue by 1 day',
    );
  });

  it('has a WhatsApp template with the Record payment Flow button and no document', () => {
    const template = TEMPLATE_REGISTRY.LS_N_0079;
    expect(template.variables).toEqual(['lr_no', 'amount', 'due_date']);
    expect(template.buttons).toEqual([{ title: 'Record payment', flow: true }]);
    expect('headerDocument' in template).toBe(false);
    expect(template.body).toContain('Due by: {{due_date}}');
  });

  it('resolver fills in the load and drops it once the shipper advance is in', async () => {
    const snapshot = {
      code: 'LOAD-0042',
      vehicleNumber: null,
      route: 'Ludhiana to Bhiwandi',
      transporterName: null,
      consigneeName: null,
      createdBy: 'user-9',
      advancePaidAt: null,
    };
    const findSnapshot = vi
      .fn()
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce({ ...snapshot, advancePaidAt: new Date() })
      .mockResolvedValueOnce(null);
    const resolvers = createLoadAlertResolvers(
      { findSnapshot } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const resolved = await resolvers.loadsmartAdvanceDue('t1', {
      ...context,
      createdBy: undefined,
    });
    expect(resolved).toMatchObject({ loadCode: 'LOAD-0042', createdBy: 'user-9' });
    expect(await resolvers.loadsmartAdvanceDue('t1', context)).toBeNull();
    expect(await resolvers.loadsmartAdvanceDue('t1', context)).toBeNull();
  });
});

describe('LS_N_0079 — the receivables service', () => {
  const sourcing = { tenantId: 't1', load: { id: 'load-1' } };
  const fact = (over: Record<string, unknown> = {}) => ({
    load: { id: 'load-1', loadingConfirmedAt: new Date('2026-12-08T04:00:00Z') },
    invoice: null,
    terms: { shipperAdvanceDays: 2 },
    advanceExpected: 125000,
    advancePayments: [],
    ...over,
  });
  const build = (facts: unknown, now = '2026-12-09T10:00:00Z') => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const notifyParties = vi.fn().mockResolvedValue(undefined);
    const service = Object.create(LsReceivablesService.prototype) as Record<string, unknown>;
    service.now = () => new Date(now);
    service.notifyParties = notifyParties;
    service.notificationTriggers = { enqueue } as unknown as NotificationTriggers;
    service.assertWonLoad = vi.fn().mockResolvedValue(sourcing);
    service.factsFor = vi.fn().mockResolvedValue([facts]);
    return { service: service as unknown as LsReceivablesService, enqueue, notifyParties };
  };

  it('on creation: in app and WhatsApp, due the loading date plus the advance days', async () => {
    const { service, enqueue, notifyParties } = build(fact());
    await service.notifyAdvanceDue('t1', 'load-1');
    expect(enqueue).toHaveBeenCalledWith('load.ls_advance_due', 't1', {
      loadId: 'load-1',
      amount: '₹1,25,000',
      dueDate: '2026-12-10',
      daysOverdue: 0,
      remindedAt: null,
    });
    expect(notifyParties).toHaveBeenCalledWith({
      kind: 'advance_due',
      tenantId: 't1',
      loadId: 'load-1',
      amount: '125000',
      dueDate: '2026-12-10',
      remindedAt: null,
    });
  });

  it('counts a reported advance still being matched, and asks only for what is left', async () => {
    const { service, enqueue } = build(
      fact({ advancePayments: [{ amount: '25000.00', verificationStatus: 'pending' }] }),
    );
    await service.notifyAdvanceDue('t1', 'load-1');
    expect(enqueue.mock.calls[0][2]).toMatchObject({ amount: '₹1,00,000' });
  });

  it('sends nothing once the advance is in, the invoice is out, or none is agreed', async () => {
    for (const over of [
      { advancePayments: [{ amount: '125000.00', verificationStatus: 'pending' }] },
      { invoice: { id: 'inv-1' } },
      { advanceExpected: 0 },
      { load: { id: 'load-1', loadingConfirmedAt: null } },
    ]) {
      const { service, enqueue, notifyParties } = build(fact(over));
      await service.notifyAdvanceDue('t1', 'load-1');
      expect(enqueue).not.toHaveBeenCalled();
      expect(notifyParties).not.toHaveBeenCalled();
    }
  });

  it('never fails the carrier advance payment when a send fails', async () => {
    const { service, enqueue } = build(fact());
    enqueue.mockRejectedValue(new Error('queue down'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(service.notifyAdvanceDue('t1', 'load-1')).resolves.toBeUndefined();
  });

  it('Remind shipper sends again, switches to the overdue type, and refuses when nothing is owed', async () => {
    const late = build(fact(), '2026-12-13T10:00:00Z');
    const result = await late.service.remindAdvance({ id: 'u1', role: 'x' } as never, 'load-1');
    expect(result).toMatchObject({ daysOverdue: 3, dueDate: '2026-12-10' });
    expect(late.enqueue).toHaveBeenCalledWith(
      'load.ls_advance_overdue',
      't1',
      expect.objectContaining({ daysOverdue: 3, remindedAt: expect.any(Number) }),
    );
    const paid = build(
      fact({ advancePayments: [{ amount: '125000.00', verificationStatus: 'verified' }] }),
    );
    await expect(
      paid.service.remindAdvance({ id: 'u1', role: 'x' } as never, 'load-1'),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(paid.enqueue).not.toHaveBeenCalled();
  });
});
