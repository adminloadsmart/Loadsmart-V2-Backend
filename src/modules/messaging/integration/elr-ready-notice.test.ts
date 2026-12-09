import { describe, expect, it, vi } from 'vitest';
import { LoadPartyWhatsapp } from './load-party-whatsapp';
import { renderTemplateBody } from '../templates/template-registry';
import { NOTIFICATION_CATALOG } from '../../notifications/catalog/notification-catalog';

/** LS_N_0076 — "e-LR ready": the shipper's users get the e-LR PDF when Tracking issues or edits it. */

const load = {
  id: 'load-1',
  tenantId: 't1',
  code: 'LS-1001',
  vehicleNumber: 'MH12AB1234',
  route: 'loadsmart',
  awardedParty: 'loadsmart',
};
const at = new Date('2026-12-09T10:00:00.000Z');
const event = {
  kind: 'elr_issued',
  tenantId: 't1',
  loadId: 'load-1',
  elrNumber: 'LSLR-000123',
  revision: 1,
  fileKey: 'trips/lr/LSLR-000123.pdf',
  at,
} as never;

function setup(options: { alreadySent?: boolean; route?: string } = {}) {
  const sendTemplate = vi.fn().mockResolvedValue(undefined);
  const store = {
    findLoad: vi.fn().mockResolvedValue({
      load: { ...load, ...(options.route ? { route: options.route } : {}) },
      origin: 'Gurugram',
      destination: 'Ludhiana',
    }),
    listAccountUsersWithPhone: vi.fn().mockResolvedValue([
      { id: 'u1', name: 'Asha', phone: '9876500001' },
      { id: 'u2', name: 'Ravi', phone: '9876500002' },
    ]),
    hasSent: vi.fn().mockResolvedValue(options.alreadySent ?? false),
  };
  const notices = new LoadPartyWhatsapp(
    store as never,
    { sendTemplate, sendSession: vi.fn() } as never,
    {} as never,
    (async (key: string) => `https://files.test/${key}`) as never,
    (async () => undefined) as never,
    { error: vi.fn(), warn: vi.fn() },
    () => new Date(),
  );
  return { notices, sendTemplate, store };
}

describe('LS_N_0076 e-LR ready', () => {
  it('sends the e-LR PDF to every shipper user', async () => {
    const { notices, sendTemplate } = setup();
    await notices.onLoadEvent(event);
    expect(sendTemplate).toHaveBeenCalledTimes(2);
    expect(sendTemplate.mock.calls[0][0]).toMatchObject({
      templateKey: 'LS_N_0076',
      loadId: 'load-1',
      recipient: { kind: 'shipper_user', refId: 'u1' },
      variables: { lr_no: 'LSLR-000123', vehicle_no: 'MH12AB1234' },
      headerDocument: {
        link: 'https://files.test/trips/lr/LSLR-000123.pdf',
        filename: 'e-LR LSLR-000123.pdf',
      },
    });
  });

  it('skips a user who already got it for this revision, but not an edit', async () => {
    const { notices, sendTemplate, store } = setup({ alreadySent: true });
    await notices.onLoadEvent(event);
    expect(sendTemplate).not.toHaveBeenCalled();
    expect(store.hasSent).toHaveBeenCalledWith('load-1', 'LS_N_0076', 'u1', at);
    // An edit is a later event: nothing was sent since it, so it goes again.
    store.hasSent.mockResolvedValue(false);
    await notices.onLoadEvent({ ...(event as object), revision: 2, at: new Date() } as never);
    expect(sendTemplate).toHaveBeenCalledTimes(2);
  });

  it('is for Loadsmart loads only', async () => {
    const { notices, sendTemplate } = setup({ route: 'own_transporter' });
    await notices.onLoadEvent(event);
    expect(sendTemplate).not.toHaveBeenCalled();
  });

  it('reads as the ticket says', () => {
    expect(
      renderTemplateBody('LS_N_0076', { lr_no: 'LSLR-000123', vehicle_no: 'MH12AB1234' }),
    ).toBe(
      '📄 *Your e-LR is ready*\n\n🧾 e-LR: LSLR-000123\n🚛 Truck: MH12AB1234\n\n' +
        'The e-LR is attached. Print it and give it to the driver before the truck leaves.',
    );
  });
});

describe('LS_N_0076 e-LR ready (card)', () => {
  const definition = NOTIFICATION_CATALOG['load.elr_ready'];
  const context = {
    loadId: 'load-1',
    loadCode: 'LS-1001',
    elrNumber: 'LSLR-000123',
    revision: 1,
    fileKey: 'trips/lr/LSLR-000123.pdf',
  };

  it('is an in-app P2 card, once per revision, to the account and the poster', () => {
    expect(definition.severity).toBe('p2_action');
    expect(definition.channels).toEqual([]);
    expect(definition.dedupeKey(context)).not.toBe(
      definition.dedupeKey({ ...context, revision: 2 }),
    );
    expect(definition.alsoNotifyUserId?.({ ...context, createdBy: 'u1' })).toBe('u1');
  });

  it('names the e-LR and offers the download', () => {
    expect(definition.buildContent(context)).toMatchObject({
      title: 'e-LR ready: LSLR-000123',
      body: 'Print it and give it to the driver before the truck leaves.',
      metadata: { cta_label: 'Download e-LR', cta_path: '/loads/load-1' },
    });
  });
});
