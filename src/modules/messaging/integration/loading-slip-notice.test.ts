import { describe, expect, it, vi } from 'vitest';
import { LoadPartyWhatsapp } from './load-party-whatsapp';
import { PartnerReplyActions } from './partner-reply-actions';

/** LS_N_0111 — "Send the loading slip" to the broker of a Loadsmart load that is Loaded. */

const load = {
  id: 'load-1',
  tenantId: 't1',
  code: 'LS-1001',
  elrNumber: 'LR-77',
  vehicleNumber: 'MH12AB1234',
  status: 'loaded',
  route: 'loadsmart',
  awardedParty: 'loadsmart',
};

function setup(overrides: {
  load?: Record<string, unknown>;
  hasSlip?: boolean;
  partner?: boolean;
}) {
  const sendTemplate = vi.fn().mockResolvedValue(undefined);
  const scheduled: Array<[unknown, number]> = [];
  const store = {
    findLoad: vi.fn().mockResolvedValue({
      load: { ...load, ...overrides.load },
      origin: 'Gurugram',
      destination: 'Ludhiana',
    }),
    hasLoadingSlip: vi.fn().mockResolvedValue(overrides.hasSlip ?? false),
    findLoadPartner: vi
      .fn()
      .mockResolvedValue(
        overrides.partner === false
          ? null
          : { contact: { id: 'p1', name: 'Broker', phone: '9876500000' }, partnerRate: null },
      ),
    hasSent: vi.fn().mockResolvedValue(false),
    findLoadDriverStub: undefined,
  };
  const notices = new LoadPartyWhatsapp(
    store as never,
    { sendTemplate, sendSession: vi.fn() } as never,
    {} as never,
    {} as never,
    (async () => undefined) as never,
    { error: vi.fn(), warn: vi.fn() },
    () => new Date(),
    undefined,
    undefined,
    undefined,
    async (job, delay) => {
      scheduled.push([job, delay]);
    },
  );
  return { notices, sendTemplate, scheduled, store };
}

const loaded = { kind: 'stage_changed', tenantId: 't1', loadId: 'load-1', to: 'loaded' } as never;

describe('LS_N_0111 Send the loading slip', () => {
  it('asks the broker when the Loadsmart load is Loaded with no slip, and schedules the 2 h reminder', async () => {
    const { notices, sendTemplate, scheduled } = setup({});
    await notices.onLoadEvent(loaded);
    const sent = sendTemplate.mock.calls.filter(([call]) => call.templateKey === 'LS_N_0111');
    expect(sent).toHaveLength(1);
    expect(sent[0][0]).toMatchObject({
      loadId: 'load-1',
      recipient: { kind: 'partner', refId: 'p1' },
      variables: {
        lr_no: 'LR-77',
        from_area: 'Gurugram',
        to_area: 'Ludhiana',
        vehicle_no: 'MH12AB1234',
      },
    });
    expect(scheduled).toEqual([
      [{ tenantId: 't1', loadId: 'load-1', kind: 'send_loading_slip' }, 2 * 60 * 60 * 1000],
    ]);
  });

  it('sends nothing when a loading slip is already on the load', async () => {
    const { notices, sendTemplate } = setup({ hasSlip: true });
    await notices.runLoadNoticeReminder({
      tenantId: 't1',
      loadId: 'load-1',
      kind: 'send_loading_slip',
    });
    expect(sendTemplate).not.toHaveBeenCalled();
  });

  it('the reminder asks again while there is no slip', async () => {
    const { notices, sendTemplate } = setup({});
    await notices.runLoadNoticeReminder({
      tenantId: 't1',
      loadId: 'load-1',
      kind: 'send_loading_slip',
    });
    expect(sendTemplate).toHaveBeenCalledTimes(1);
  });

  it('is only for Loadsmart loads, and only while Loaded', async () => {
    for (const override of [
      { route: 'own_transporter', awardedParty: 'transporter' },
      { status: 'in_transit_loading' },
    ]) {
      const { notices, sendTemplate } = setup({ load: override });
      await notices.runLoadNoticeReminder({
        tenantId: 't1',
        loadId: 'load-1',
        kind: 'send_loading_slip',
      });
      expect(sendTemplate).not.toHaveBeenCalled();
    }
  });

  it('sends nothing without a broker on the load', async () => {
    const { notices, sendTemplate } = setup({ partner: false });
    await notices.runLoadNoticeReminder({
      tenantId: 't1',
      loadId: 'load-1',
      kind: 'send_loading_slip',
    });
    expect(sendTemplate).not.toHaveBeenCalled();
  });
});

describe("the broker's photo reply", () => {
  const offer = { loadId: 'load-1', loadCode: 'LS-1001' };
  const context = {
    recipientKind: 'partner',
    recipientRefId: 'p1',
    loadId: 'load-1',
    loadRef: 'LS-1001',
  } as never;

  it('is taken as the loading slip while the load waits for one', async () => {
    const board = {
      wonLoadsAwaitingSlip: vi.fn().mockResolvedValue([offer]),
      wonLoadsAwaitingDriver: vi.fn().mockResolvedValue([]),
    };
    const actions = new PartnerReplyActions(board as never, {} as never, {} as never);
    expect(await actions.applySlip(context)).toMatchObject({ resolution: 'slip_received' });
  });

  it('goes to review when the load needs no slip', async () => {
    const board = {
      wonLoadsAwaitingSlip: vi.fn().mockResolvedValue([]),
      wonLoadsAwaitingDriver: vi.fn().mockResolvedValue([]),
    };
    const actions = new PartnerReplyActions(board as never, {} as never, {} as never);
    expect(await actions.applySlip(context)).toMatchObject({ resolution: 'needs_review' });
  });
});
