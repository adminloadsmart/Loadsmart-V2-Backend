import { describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_CATALOG } from './catalog/notification-catalog';
import { createLoadEventNotifier } from './load-alerts';
import type { NotificationTriggers } from './notifications.interface';

describe('load.stage_changed — every stage change reaches the shipper in the app (spec p.30)', () => {
  function notifier() {
    const enqueued: { type: string; context: unknown }[] = [];
    const triggers = {
      enqueue: vi.fn(async (type: string, _tenantId: string, context: unknown) => {
        enqueued.push({ type, context });
      }),
    } as unknown as NotificationTriggers;
    return { notify: createLoadEventNotifier(triggers), enqueued };
  }
  const at = new Date('2026-11-14T10:00:00Z');

  it('sends the generic card for stages without a notification of their own', async () => {
    const { notify, enqueued } = notifier();
    for (const to of [
      'bids_received',
      'in_transit_loading',
      'invoice_generated',
      'payment',
      'closed',
    ] as const) {
      await notify({
        kind: 'stage_changed',
        tenantId: 'tenant-1',
        loadId: 'load-1',
        to,
        at,
        actorType: 'system',
      });
    }
    // In transit for loading (LS_N_0072) and Closed (LS_N_0098) have their own notifications.
    const generic = enqueued.filter((item) => item.type === 'load.stage_changed');
    expect(generic.map((item) => (item.context as { stage: string }).stage)).toEqual([
      'bids_received',
      'invoice_generated',
      'payment',
    ]);
  });

  it('Closed gets its own LS_N_0098 notification, not the generic card', async () => {
    const { notify, enqueued } = notifier();
    await notify({
      kind: 'stage_changed',
      tenantId: 'tenant-1',
      loadId: 'load-1',
      to: 'closed',
      at,
    });
    expect(enqueued).toEqual([
      { type: 'load.closed', context: { loadId: 'load-1', closedAt: at.toISOString() } },
    ]);
    const definition = NOTIFICATION_CATALOG['load.closed'];
    expect(definition.channels).toEqual([]);
    expect(definition.severity).toBe('p3_info');
    expect(definition.dedupeKey({ loadId: 'load-1', closedAt: at.toISOString() })).toBe('load-1');
    const content = definition.buildContent({
      loadId: 'load-1',
      loadCode: 'LOAD-0042',
      closedAt: at.toISOString(),
    });
    expect(content.title).toBe('Load closed: LOAD-0042');
    expect(content.metadata?.cta_label).toBe('Download files');
    expect(content.metadata?.download_path).toBe('/v1/loads/loads/load-1/documents-bundle/zip');
  });

  it('LS_N_0097: invoice generated on an own route sends Record payment + a 3-day reminder, no generic card', async () => {
    const opts: unknown[] = [];
    const enqueued: { type: string; context: unknown }[] = [];
    const triggers = {
      enqueue: vi.fn(async (type: string, _t: string, context: unknown, options?: unknown) => {
        enqueued.push({ type, context });
        opts.push(options);
      }),
    } as unknown as NotificationTriggers;
    const notify = createLoadEventNotifier(triggers);
    const base = {
      kind: 'stage_changed',
      tenantId: 't',
      loadId: 'load-1',
      to: 'invoice_generated',
      at,
    } as const;
    await notify({ ...base, loadRoute: 'indent' });
    expect(enqueued.map((item) => item.type)).toEqual([
      'load.record_payment',
      'load.record_payment_reminder',
    ]);
    expect(opts[1]).toEqual({ delayMs: 3 * 24 * 60 * 60 * 1000 });

    // A Loadsmart load gets LS_N_0090 (queued by Receivables) instead of the generic card.
    enqueued.length = 0;
    await notify({ ...base, loadRoute: 'loadsmart' });
    expect(enqueued).toEqual([]);

    const content = NOTIFICATION_CATALOG['load.record_payment'].buildContent({
      loadId: 'load-1',
      loadCode: 'LOAD-0042',
      transporterName: 'Shree Transport',
      invoiceAt: at.toISOString(),
    });
    expect(content.title).toBe('Record payment to Shree Transport');
    expect(content.metadata?.cta_label).toBe('Record payment');
    expect(content.metadata?.cta_action).toBe('record_payment');
  });

  it('LS_N_0096: Delivered on an own route sends Upload invoice + a 3-day reminder', async () => {
    const opts: unknown[] = [];
    const enqueued: string[] = [];
    const triggers = {
      enqueue: vi.fn(async (type: string, _t: string, _c: unknown, options?: unknown) => {
        enqueued.push(type);
        opts.push(options);
      }),
    } as unknown as NotificationTriggers;
    const notify = createLoadEventNotifier(triggers);
    const base = {
      kind: 'stage_changed',
      tenantId: 't',
      loadId: 'load-1',
      to: 'delivered_ok',
      at,
    } as const;
    await notify({ ...base, loadRoute: 'own_transporter' });
    // Own transporter: LS_N_0095 on Delivered; LS_N_0096 waits for Mark received.
    expect(enqueued).toEqual(['load.waiting_original_pod']);

    enqueued.length = 0;
    await notify({
      kind: 'original_pod_received',
      tenantId: 't',
      loadId: 'load-1',
      at,
    });
    expect(enqueued).toEqual([
      'load.upload_transporter_invoice',
      'load.upload_transporter_invoice_reminder',
    ]);
    expect(opts.at(-1)).toEqual({ delayMs: 3 * 24 * 60 * 60 * 1000 });

    enqueued.length = 0;
    await notify({ ...base, loadRoute: 'indent' });
    expect(enqueued).toEqual([
      'load.upload_transporter_invoice',
      'load.upload_transporter_invoice_reminder',
    ]);

    enqueued.length = 0;
    // Loadsmart loads get LS_N_0087 (Delivered, with the POD) instead; own fleet gets nothing.
    await notify({ ...base, loadRoute: 'loadsmart' });
    await notify({ ...base, loadRoute: 'own_fleet' });
    expect(enqueued).toEqual(['load.delivered']);

    const content = NOTIFICATION_CATALOG['load.upload_transporter_invoice'].buildContent({
      loadId: 'load-1',
      loadCode: 'LOAD-0042',
      transporterName: 'Shree Transport',
      deliveredAt: at.toISOString(),
    });
    expect(content.title).toBe("Upload Shree Transport's invoice");
    expect(content.body).toBe('Add the invoice they sent for LOAD-0042 to move to payment.');
    expect(content.metadata?.cta_label).toBe('Upload invoice');
  });

  it('LS_N_0086: reaching the unloading point on an own route sends Upload POD + a 6-hour reminder', async () => {
    const opts: unknown[] = [];
    const enqueued: string[] = [];
    const triggers = {
      enqueue: vi.fn(async (type: string, _t: string, _c: unknown, options?: unknown) => {
        enqueued.push(type);
        opts.push(options);
      }),
    } as unknown as NotificationTriggers;
    const notify = createLoadEventNotifier(triggers);
    const base = {
      kind: 'stage_changed',
      tenantId: 't',
      loadId: 'load-1',
      to: 'reached_unloading',
      at,
    } as const;
    for (const loadRoute of ['own_transporter', 'indent', 'own_fleet']) {
      enqueued.length = 0;
      await notify({ ...base, loadRoute });
      expect(enqueued).toEqual(['load.upload_pod', 'load.upload_pod_reminder']);
    }
    expect(opts[1]).toEqual({ delayMs: 6 * 60 * 60 * 1000 });

    enqueued.length = 0;
    await notify({ ...base, loadRoute: 'loadsmart' });
    expect(enqueued).toEqual([]);

    const content = NOTIFICATION_CATALOG['load.upload_pod'].buildContent({
      loadId: 'load-1',
      loadCode: 'LOAD-0042',
      arrivedAt: at.toISOString(),
    });
    expect(content.title).toBe('Upload the POD for LOAD-0042');
    expect(content.body).toBe('Front and back. Add a remark, even if nothing is noted.');
    expect(content.metadata?.cta_label).toBe('Upload POD');
    expect(content.metadata?.cta_action).toBe('upload_pod');
  });

  it('LS_N_0087: Delivered says when, attaches the POD, and goes by email as well', () => {
    const definition = NOTIFICATION_CATALOG['load.delivered'];
    expect(definition.channels).toEqual(['email']);
    const content = definition.buildContent({
      loadId: 'load-1',
      loadCode: 'LOAD-0042',
      deliveredAt: at.toISOString(),
      podFileKeys: ['pod/front.jpg', 'pod/back.jpg'],
    });
    expect(content.title).toBe('Delivered: LOAD-0042');
    expect(content.body).toMatch(/^Delivered at destination on .+\. The POD is attached\.$/);
    expect(content.metadata?.cta_label).toBe('View POD');
    expect(JSON.parse(String(content.metadata?.email_attachments))).toEqual([
      { key: 'pod/front.jpg', name: 'POD LOAD-0042' },
      { key: 'pod/back.jpg', name: 'POD LOAD-0042 (back)' },
    ]);
    expect(definition.dedupeKey({ loadId: 'load-1', deliveredAt: '' })).toBe('load-1');
  });

  it('skips stages that already have their own notification (no double cards)', async () => {
    const { notify, enqueued } = notifier();
    for (const to of [
      'truck_assigned',
      'reached_loading',
      'in_transit_unloading',
      'reached_unloading',
      'delivered_ok',
      'delivered_with_issues',
    ] as const) {
      await notify({
        kind: 'stage_changed',
        tenantId: 'tenant-1',
        loadId: 'load-1',
        to,
        at,
        actorType: 'system',
      });
    }
    expect(enqueued).toEqual([]);
  });

  it('Loaded is LS_N_0077 (load.vehicle_loaded) and LS_N_0094 (load.advance_due)', async () => {
    const { notify, enqueued } = notifier();
    await notify({
      kind: 'stage_changed',
      tenantId: 'tenant-1',
      loadId: 'load-1',
      to: 'loaded',
      at,
      actorType: 'ls_team',
    });
    expect(enqueued.map((item) => item.type)).toEqual(['load.vehicle_loaded', 'load.advance_due']);
  });

  it('Cancelled is LS_N_0101 (load.load_cancelled), not the generic card', async () => {
    const { notify, enqueued } = notifier();
    await notify({
      kind: 'stage_changed',
      tenantId: 'tenant-1',
      loadId: 'load-1',
      to: 'cancelled',
      at,
      actorType: 'shipper',
    });
    expect(enqueued).toEqual([
      {
        type: 'load.load_cancelled',
        context: { loadId: 'load-1', cancelledAt: at.toISOString() },
      },
    ]);
    const content = NOTIFICATION_CATALOG['load.load_cancelled']!.buildContent({
      loadId: 'load-1',
      loadCode: 'LD-1001',
      cancelledAt: at.toISOString(),
    });
    expect(content).toMatchObject({
      title: 'Load cancelled',
      body: "LD-1001 is cancelled. We've told the transporter and stopped tracking.",
    });
  });

  it('In transit for loading is LS_N_0072 (load.trip_started), except when the shipper marked it', async () => {
    const { notify, enqueued } = notifier();
    for (const actorType of ['driver', 'system', 'ls_team', 'shipper'] as const) {
      await notify({
        kind: 'stage_changed',
        tenantId: 'tenant-1',
        loadId: 'load-1',
        to: 'in_transit_loading',
        at,
        actorType,
      });
    }
    expect(enqueued.map((item) => item.type)).toEqual([
      'load.trip_started',
      'load.trip_started',
      'load.trip_started',
    ]);
  });

  it('is in-app only (an update: no WhatsApp, SMS, email or push)', () => {
    const definition = NOTIFICATION_CATALOG['load.stage_changed'];
    expect(definition.channels).toEqual([]);
    expect(definition.intent).toBe('update');
    const content = definition.buildContent({
      loadId: 'load-1',
      loadCode: 'LOAD-0042',
      route: 'Ludhiana to Bhiwandi',
      stage: 'invoice_generated',
      changedAt: at.toISOString(),
    });
    expect(content.title).toBe('LOAD-0042: Invoice generated');
  });
});
