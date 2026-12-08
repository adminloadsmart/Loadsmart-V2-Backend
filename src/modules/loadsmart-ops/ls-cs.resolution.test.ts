import { describe, expect, it, vi } from 'vitest';
import { LsCsService } from './ls-cs.service';
import { NOTIFICATION_CATALOG } from '../notifications/catalog/notification-catalog';
import { createLoadAlertResolvers } from '../notifications/load-alerts';

const HOUR = 3_600_000;

function build(claimOverrides: Record<string, unknown> = {}) {
  const claim = {
    id: 'claim-1',
    loadId: 'load-1',
    status: 'open',
    issue: 'shortage',
    agreedAmount: '5000',
    recoveryMode: 'carrier',
    history: [],
    resolutionNote: null,
    ...claimOverrides,
  };
  const update = vi.fn(async () => ({ affected: 1 }));
  const repository = {
    findSourcingByLoad: vi.fn(async () => ({
      status: 'won',
      tenantId: 'tenant-1',
      load: {
        id: 'load-1',
        code: 'LD-1',
        status: 'delivered_with_issues',
        route: 'loadsmart',
        postingType: 'market',
      },
    })),
    findClaim: vi.fn(async () => claim),
    claims: { update, findOneBy: vi.fn(async () => claim) },
    creditNotes: { create: vi.fn((value) => value) },
  };
  const transition = vi.fn(async () => ({ id: 'load-1' }));
  const service = new LsCsService(
    repository as never,
    { record: vi.fn() } as never,
    { log: vi.fn() } as never,
    {
      transaction: vi.fn(async (run) =>
        run({ save: async (v: unknown) => ({ ...(v as object), creditNoteNumber: 'LSCN-1001' }) }),
      ),
    } as never,
    {} as never,
    { transition } as never,
    { next: vi.fn(async () => 1) } as never,
    {} as never,
    {} as never,
    { refreshForLoad: vi.fn() } as never,
  );
  const enqueue = vi.fn(async () => undefined);
  service.setNotificationTriggers({ enqueue } as never);
  return { service, update, enqueue, transition, repository };
}

describe('LS_N_0089 — CS resolves, the shipper accepts', () => {
  it('resolving only marks the claim: no credit note, no stage move, and the shipper is asked', async () => {
    const { service, update, enqueue, transition } = build();
    (service as unknown as { step: unknown }).step = vi.fn(async () => undefined);
    await service.resolve('cs-1', 'load-1', 'Carrier agreed to pay ₹5,000');
    expect(update).toHaveBeenCalledWith(
      { id: 'claim-1', status: 'open' },
      expect.objectContaining({
        status: 'resolved',
        resolutionNote: 'Carrier agreed to pay ₹5,000',
      }),
    );
    expect(transition).not.toHaveBeenCalled();
    const calls = enqueue.mock.calls as unknown as [
      string,
      string,
      Record<string, unknown>,
      { delayMs?: number }?,
    ][];
    expect(calls.map((call) => call[0])).toEqual([
      'load.accept_resolution',
      'load.accept_resolution_reminder',
      'load.accept_resolution_reminder',
    ]);
    expect(calls.slice(1).map((call) => [call[2].hours, call[3]?.delayMs])).toEqual([
      [24, 24 * HOUR],
      [72, 72 * HOUR],
    ]);
  });

  it('needs the agreed amount and who bears it before it can be resolved', async () => {
    const { service } = build({ agreedAmount: null });
    await expect(service.resolve('cs-1', 'load-1', 'done')).rejects.toThrow(/Agree the amount/);
  });

  it('accepting settles the claim and moves the load, as the shipper', async () => {
    const { service, update, transition } = build({ status: 'resolved', resolutionNote: 'Agreed' });
    (service as unknown as { step: unknown }).step = vi.fn(async () => undefined);
    await service.accept('tenant-1', 'user-1', 'load-1');
    expect(update).toHaveBeenCalledWith(
      { id: 'claim-1', status: 'resolved' },
      expect.objectContaining({ status: 'settled', settledBy: 'user-1' }),
    );
    expect(transition).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: 'issue_resolved',
        actorType: 'shipper',
        actorId: 'user-1',
      }),
    );
  });

  it('refuses to accept a claim CS has not resolved', async () => {
    const { service } = build({ status: 'open' });
    await expect(service.accept('tenant-1', 'user-1', 'load-1')).rejects.toThrow(/waiting for you/);
  });
});

describe('LS_N_0089 — the card', () => {
  const context = {
    loadId: 'load-1',
    loadCode: 'LD-1',
    claimId: 'claim-1',
    resolvedAt: '2026-12-08T10:00:00.000Z',
    issueType: 'shortage',
  };

  it('is an in-app P2 card, once per claim, with its own key for each reminder', () => {
    const card = NOTIFICATION_CATALOG['load.accept_resolution'];
    const reminder = NOTIFICATION_CATALOG['load.accept_resolution_reminder'];
    expect(card.channels).toEqual([]);
    expect(card.severity).toBe('p2_action');
    expect(card.dedupeKey(context)).toBe('claim-1');
    expect(reminder.dedupeKey({ ...context, hours: 24 })).toBe('claim-1-24h');
    expect(reminder.dedupeKey({ ...context, hours: 72 })).toBe('claim-1-72h');
  });

  it('words it and offers Accept resolution and Reply to support', () => {
    const content = NOTIFICATION_CATALOG['load.accept_resolution'].buildContent(context);
    expect(content.title).toBe('Accept the resolution');
    expect(content.body).toBe(
      'Support has resolved the shortage issue on LD-1. Read it and accept, or reply to support.',
    );
    expect(content.metadata).toMatchObject({
      cta_action: 'accept_resolution',
      secondary_cta_label: 'Reply to support',
    });
  });

  it('resolver is dropped once the claim is accepted', async () => {
    const resolversFor = (status: string) =>
      createLoadAlertResolvers(
        {
          findClaim: vi.fn(async () => ({ status, issue: 'damage', resolutionNote: 'Agreed' })),
          findSnapshot: vi.fn(async () => ({
            status: 'delivered_with_issues',
            code: 'LD-1',
            createdBy: 'u1',
          })),
        } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
    const waiting = await resolversFor('resolved').acceptResolution('tenant-1', context);
    expect(waiting).toMatchObject({
      issueType: 'damage',
      resolutionSummary: 'Agreed',
      createdBy: 'u1',
    });
    expect(await resolversFor('settled').acceptResolution('tenant-1', context)).toBeNull();
  });
});
