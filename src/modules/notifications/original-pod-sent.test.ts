import { describe, expect, it } from 'vitest';
import { NOTIFICATION_CATALOG } from './catalog/notification-catalog';
import { createLoadAlertResolvers } from './load-alerts';

const resolversFor = (repository: never) =>
  createLoadAlertResolvers(repository, {} as never, {} as never, {} as never, {} as never);

const context = {
  loadId: 'load-1',
  loadCode: 'LOAD-0042',
  courierName: 'Delhivery',
  docketNumber: 'DL123',
  sentAt: '2026-12-08T06:00:00.000Z',
};

describe('LS_N_0092 — Original POD on its way', () => {
  it('in app only, P2, once per load, with Mark received', () => {
    const definition = NOTIFICATION_CATALOG['load.original_pod_sent'];
    expect(definition.channels).toEqual([]);
    expect(definition.severity).toBe('p2_action');
    expect(definition.dedupeKey(context)).toBe('load-1');
    const content = definition.buildContent(context);
    expect(content.title).toBe('Original POD sent');
    expect(content.body).toBe(
      'Sent by Delhivery, docket DL123. Mark it received when it reaches you.',
    );
    expect(content.metadata?.cta_label).toBe('Mark received');
    expect(content.metadata?.cta_action).toBe('mark_original_pod_received');
  });

  it('the 5-day reminder is its own card, and copes with no courier details', () => {
    const reminder = NOTIFICATION_CATALOG['load.original_pod_sent_reminder'];
    expect(reminder.dedupeKey(context)).toBe('load-1-reminder');
    const content = reminder.buildContent({
      ...context,
      courierName: null,
      docketNumber: null,
      reminder: true,
    });
    expect(content.title).toBe('Original POD: not marked received');
    expect(content.body).toBe('Sent by courier. Mark it received when it reaches you.');
  });

  it('the resolver drops the card once the shipper has marked it received', async () => {
    const repository = (status: string | null) =>
      ({
        findPayerPodStatus: async () => status,
        findSnapshot: async () => ({ code: 'LOAD-0042', createdBy: 'user-1', route: null }),
      }) as never;
    const open = resolversFor(repository('in_transit'));
    expect(await open.originalPodSent('t', context)).toMatchObject({ createdBy: 'user-1' });
    for (const status of ['received', 'not_sent', null]) {
      const closed = resolversFor(repository(status));
      expect(await closed.originalPodSent('t', context)).toBeNull();
    }
  });
});

describe('LS_N_0095 — Waiting for the original POD', () => {
  it('in app only, P3, once per load, naming the transporter', () => {
    const definition = NOTIFICATION_CATALOG['load.waiting_original_pod'];
    expect(definition.channels).toEqual([]);
    expect(definition.severity).toBe('p3_info');
    expect(definition.dedupeKey({ loadId: 'load-1', deliveredAt: '' })).toBe('load-1');
    const content = definition.buildContent({
      loadId: 'load-1',
      deliveredAt: '2026-12-08T06:00:00.000Z',
      transporterName: 'Shree Transport',
    });
    expect(content.title).toBe('Waiting for the original POD');
    expect(content.body).toBe(
      'Mark it received when Shree Transport sends it. Then upload their invoice.',
    );
    expect(content.metadata?.cta_label).toBe('Mark received');
  });

  it('the resolver drops it once the original POD is marked received', async () => {
    const repository = (receivedAt: Date | null) =>
      ({
        findSnapshot: async () => ({
          code: 'LOAD-0042',
          createdBy: 'user-1',
          originalPodReceivedAt: receivedAt,
        }),
      }) as never;
    const ctx = { loadId: 'load-1', deliveredAt: '2026-12-08T06:00:00.000Z' };
    expect(await resolversFor(repository(null)).waitingOriginalPod('t', ctx)).toMatchObject({
      createdBy: 'user-1',
    });
    expect(await resolversFor(repository(new Date())).waitingOriginalPod('t', ctx)).toBeNull();
  });
});
