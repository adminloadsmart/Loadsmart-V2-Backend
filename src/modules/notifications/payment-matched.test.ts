import { PDFDocument } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { EmailChannel } from './channels/email.channel';
import { LsReceivablesService } from '../loadsmart-ops/ls-receivables.service';
import { mapTemplateVariables, NOTIFICATION_CATALOG } from './catalog/notification-catalog';
import { createLoadAlertResolvers, createLoadEventNotifier } from './load-alerts';
import type { NotificationTriggers } from './notifications.interface';

describe('LS_N_0093 — payment matched', () => {
  const context = {
    loadId: 'load-1',
    loadCode: 'LOAD-0042',
    paymentId: 'receipt-1',
    amount: '₹1,25,000',
    matchedTo: 'invoice INV-0042',
    paymentKind: 'invoice' as const,
    matchedAt: '2026-12-08T10:00:00.000Z',
    createdBy: 'user-1',
  };

  it('is an in-app P3 card, once per payment, to the account and the poster', () => {
    const definition = NOTIFICATION_CATALOG['load.payment_matched'];
    expect(definition.channels).toEqual([]);
    expect(definition.severity).toBe('p3_info');
    expect(definition.dedupeKey(context)).toBe('receipt-1');
    expect(definition.alsoNotifyUserId?.(context)).toBe('user-1');
  });

  it('words the card and points View receipt at the load', () => {
    const content = NOTIFICATION_CATALOG['load.payment_matched'].buildContent(context);
    expect(content.title).toBe('Payment received: ₹1,25,000');
    expect(content.body).toBe('Matched to invoice INV-0042. Thank you.');
    expect(content.metadata?.cta_label).toBe('View receipt');
    expect(content.metadata?.cta_path).toBe('/loads/load-1');
  });

  it('resolver fills in the load and the poster, and drops a load that is gone', async () => {
    const snapshot = {
      code: 'LOAD-0042',
      vehicleNumber: null,
      route: 'Ludhiana to Bhiwandi',
      transporterName: null,
      consigneeName: null,
      createdBy: 'user-9',
    };
    const findSnapshot = vi.fn().mockResolvedValueOnce(snapshot).mockResolvedValueOnce(null);
    const resolvers = createLoadAlertResolvers(
      { findSnapshot } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const resolved = await resolvers.paymentMatched('t1', { ...context, createdBy: undefined });
    expect(resolved).toMatchObject({ loadCode: 'LOAD-0042', createdBy: 'user-9' });
    expect(await resolvers.paymentMatched('t1', context)).toBeNull();
  });

  it('the receipts service queues one card per matched payment and never fails the receipt', async () => {
    const enqueue = vi
      .fn()
      .mockRejectedValueOnce(new Error('queue down'))
      .mockResolvedValue(undefined);
    const service = Object.create(LsReceivablesService.prototype) as LsReceivablesService & {
      now: () => Date;
    };
    service.now = () => new Date('2026-12-08T10:00:00Z');
    service.setNotificationTriggers({ enqueue } as unknown as NotificationTriggers);
    const notify = (
      service as unknown as {
        notifyPaymentMatched: (input: unknown) => Promise<void>;
      }
    ).notifyPaymentMatched.bind(service);
    const input = {
      tenantId: 't1',
      loadId: 'load-1',
      paymentId: 'pay-1',
      amount: 125000,
      matchedTo: 'the advance',
      paymentKind: 'advance',
    };
    await expect(notify(input)).resolves.toBeUndefined();
    await notify(input);
    expect(enqueue).toHaveBeenLastCalledWith('load.payment_matched', 't1', {
      loadId: 'load-1',
      paymentId: 'pay-1',
      amount: '₹1,25,000',
      matchedTo: 'the advance',
      paymentKind: 'advance',
      matchedAt: '2026-12-08T10:00:00.000Z',
    });
  });
});

describe('LS_N_0090 — invoice ready (in app)', () => {
  const context = {
    loadId: 'load-1',
    loadCode: 'LOAD-0042',
    invoiceId: 'inv-1',
    invoiceNumber: 'LSI-10042',
    amount: '₹1,25,000',
    dueDate: '2026-12-30',
    createdBy: 'user-1',
  };

  it('is a P2 action card, once per invoice, to the account and the poster, with an email', () => {
    const definition = NOTIFICATION_CATALOG['load.invoice_ready'];
    expect(definition.channels).toEqual(['email']);
    expect(definition.templates?.email?.templateKey).toBe('MSG91_EMAIL_TEMPLATE_INVOICE_READY');
    expect(definition.severity).toBe('p2_action');
    expect(definition.dedupeKey(context)).toBe('inv-1');
    expect(definition.alsoNotifyUserId?.(context)).toBe('user-1');
  });

  it('names the invoice, amount and due date and offers View invoice and Record payment', () => {
    const content = NOTIFICATION_CATALOG['load.invoice_ready'].buildContent(context);
    expect(content.title).toBe('Invoice LSI-10042: ₹1,25,000');
    expect(content.body).toContain('LOAD-0042');
    expect(content.body).toContain('due 30 Dec');
    expect(content.metadata).toMatchObject({
      cta_label: 'View invoice',
      cta_action: 'view_invoice',
      secondary_cta_label: 'Record payment',
      secondary_cta_action: 'record_payment',
      cta_path: '/loads/load-1',
    });
  });

  it('skips the generic stage card for a Loadsmart load only; other routes keep it', async () => {
    const enqueue = vi.fn();
    const notify = createLoadEventNotifier({ enqueue } as unknown as NotificationTriggers);
    const event = {
      kind: 'stage_changed' as const,
      tenantId: 't1',
      loadId: 'load-1',
      to: 'invoice_generated' as const,
      at: new Date('2026-12-08T10:00:00Z'),
      actorType: 'ls_team' as const,
    };
    await notify({ ...event, loadRoute: 'loadsmart' });
    expect(enqueue).not.toHaveBeenCalled();
    await notify(event);
    expect(enqueue.mock.calls.map((c) => c[0])).toEqual(['load.stage_changed']);
  });
});

describe('LS_N_0090 — invoice ready (email)', () => {
  const context = {
    loadId: 'load-1',
    loadCode: 'LOAD-0042',
    invoiceId: 'inv-1',
    invoiceNumber: 'LSI-10042',
    amount: '₹1,25,000',
    dueDate: '2026-12-30',
    invoiceFileKey: 'invoices/t1/inv.pdf',
    podFileKey: 'invoices/t1/pod.pdf',
  };

  it('maps the email variables and lists the invoice and POD as separate attachments', () => {
    const definition = NOTIFICATION_CATALOG['load.invoice_ready'];
    const { metadata } = definition.buildContent(context);
    expect(mapTemplateVariables(definition.templates!.email!.variables, metadata ?? null)).toEqual({
      invoice_no: 'LSI-10042',
      load_ref: 'LOAD-0042',
      due_date: '30 Dec',
      amount: '₹1,25,000',
    });
    expect(JSON.parse(metadata!.email_attachments)).toEqual([
      { key: 'invoices/t1/inv.pdf', name: 'Invoice LSI-10042.pdf' },
      { key: 'invoices/t1/pod.pdf', name: 'POD LOAD-0042.pdf' },
    ]);
  });

  it('leaves the POD off when it could not be built', () => {
    const { metadata } = NOTIFICATION_CATALOG['load.invoice_ready'].buildContent({
      ...context,
      podFileKey: null,
    });
    expect(JSON.parse(metadata!.email_attachments)).toHaveLength(1);
  });

  it('the email channel attaches fresh signed links, and none when no linker is set', async () => {
    const sendEmail = vi.fn().mockResolvedValue(undefined);
    const templates = { getTemplateId: vi.fn().mockResolvedValue('ls_n_0090') };
    const { metadata } = NOTIFICATION_CATALOG['load.invoice_ready'].buildContent(context);
    const notification = { type: 'load.invoice_ready', metadata } as never;

    await new EmailChannel({ sendEmail } as never, templates as never).send(notification, 'a@b.co');
    expect(sendEmail.mock.calls[0]![3]).toEqual([]);

    const links = { link: async (key: string) => `https://s3/${key}?sig` };
    await new EmailChannel({ sendEmail } as never, templates as never, links).send(
      notification,
      'a@b.co',
    );
    expect(sendEmail.mock.calls[1]![3]).toEqual([
      { filePath: 'https://s3/invoices/t1/inv.pdf?sig', fileName: 'Invoice LSI-10042.pdf' },
      { filePath: 'https://s3/invoices/t1/pod.pdf?sig', fileName: 'POD LOAD-0042.pdf' },
    ]);
  });
});

describe('LS_N_0090 — Receivables prepares the copies', () => {
  const PNG = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    ),
  );

  async function setup() {
    const invoicePdf = await PDFDocument.create();
    invoicePdf.addPage([200, 200]);
    const invoiceBytes = await invoicePdf.save();
    const uploads: string[] = [];
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const notifyParties = vi.fn().mockResolvedValue(undefined);
    const service = Object.create(LsReceivablesService.prototype) as Record<string, unknown>;
    service.notificationTriggers = { enqueue };
    service.notifyParties = notifyParties;
    service.storageService = {
      readBytesForKey: async (key: string) => (key.endsWith('inv.pdf') ? invoiceBytes : PNG),
      uploadTenantFile: async (_t: string, _a: string, input: { fileName: string }) => {
        uploads.push(input.fileName);
        return { key: `stored/${input.fileName}` };
      },
    };
    const notify = (sendWhatsapp: boolean) =>
      (
        service as unknown as { notifyInvoiceReady: (input: unknown) => Promise<void> }
      ).notifyInvoiceReady({
        tenantId: 't1',
        load: {
          id: 'load-1',
          code: 'LOAD-0042',
          podFileKey: 'pod/front.png',
          podBackFileKey: 'pod/back.png',
        },
        invoiceId: 'inv-1',
        invoiceNumber: 'LSI-10042',
        invoiceFileKey: 'invoices/inv.pdf',
        amount: 125000,
        dueDate: '2026-12-30',
        sendWhatsapp,
        actorId: 'u1',
      });
    return { notify, uploads, enqueue, notifyParties };
  }

  it('card and email always (with the POD PDF); no WhatsApp unless Receivables ticked it', async () => {
    const { notify, uploads, enqueue, notifyParties } = await setup();
    await notify(false);
    expect(uploads).toEqual(['POD LOAD-0042.pdf']);
    expect(enqueue).toHaveBeenCalledWith(
      'load.invoice_ready',
      't1',
      expect.objectContaining({
        invoiceId: 'inv-1',
        amount: '₹1,25,000',
        invoiceFileKey: 'invoices/inv.pdf',
        podFileKey: 'stored/POD LOAD-0042.pdf',
      }),
    );
    expect(notifyParties).not.toHaveBeenCalled();
  });

  it('when ticked, also merges the invoice and POD and hands the PDF to WhatsApp', async () => {
    const { notify, uploads, notifyParties } = await setup();
    await notify(true);
    expect(uploads).toEqual(['POD LOAD-0042.pdf', 'Invoice LSI-10042.pdf']);
    expect(notifyParties).toHaveBeenCalledWith({
      kind: 'invoice_issued',
      tenantId: 't1',
      loadId: 'load-1',
      invoiceNumber: 'LSI-10042',
      amount: '125000',
      dueDate: '2026-12-30',
      mergedFileKey: 'stored/Invoice LSI-10042.pdf',
    });
  });
});
