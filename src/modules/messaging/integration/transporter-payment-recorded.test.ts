import { describe, expect, it, vi } from 'vitest';
import { LoadPartyWhatsapp } from './load-party-whatsapp';

/** LS_N_0126 — "Payment recorded" to the shipper's own transporter, in the version the proof picks. */

const load = {
  id: 'load-1',
  tenantId: 't1',
  code: 'LD-1001',
  elrNumber: 'LR-77',
  vehicleNumber: 'MH12AB1234',
  route: 'own_transporter',
  awardedParty: 'transporter',
};

function setup(payment: Record<string, unknown>, loadOverrides: Record<string, unknown> = {}) {
  const sendTemplate = vi.fn().mockResolvedValue(undefined);
  const store = {
    findLoad: vi
      .fn()
      .mockResolvedValue({ load: { ...load, ...loadOverrides }, origin: 'A', destination: 'B' }),
    findLoadPayment: vi.fn().mockResolvedValue({
      transporterId: 'tr1',
      amount: '25000.00',
      utrReference: 'UTR55',
      proofFileKey: null,
      ...payment,
    }),
    findTransporter: vi
      .fn()
      .mockResolvedValue({ id: 'tr1', name: 'Transporter', phone: '9876500001' }),
    shipperName: vi.fn().mockResolvedValue('Acme Foods'),
    hasSent: vi.fn().mockResolvedValue(false),
  };
  const notices = new LoadPartyWhatsapp(
    store as never,
    { sendTemplate, sendSession: vi.fn() } as never,
    {} as never,
    (async (key: string) => `https://files/${key}`) as never,
    (async () => undefined) as never,
    { error: vi.fn(), warn: vi.fn() },
  );
  const notify = () =>
    notices.notify({
      kind: 'transporter_payment_recorded',
      tenantId: 't1',
      loadId: 'load-1',
      paymentId: 'pay-1',
    });
  return { notify, sendTemplate };
}

describe('LS_N_0126 Payment recorded', () => {
  it('sends UTR and details only when the shipper attached no proof', async () => {
    const { notify, sendTemplate } = setup({});
    await notify();
    expect(sendTemplate).toHaveBeenCalledTimes(1);
    const call = sendTemplate.mock.calls[0][0];
    expect(call).toMatchObject({
      templateKey: 'LS_N_0126',
      recipient: { kind: 'transporter', refId: 'tr1' },
      variables: {
        lr_no: 'LR-77',
        shipper_name: 'Acme Foods',
        vehicle_no: 'MH12AB1234',
        utr: 'UTR55',
      },
    });
    expect(call.headerDocument).toBeUndefined();
    expect(call.headerImage).toBeUndefined();
  });

  it('a PDF proof goes as the document header', async () => {
    const { notify, sendTemplate } = setup({ proofFileKey: 'loads/payment-proof/a.pdf' });
    await notify();
    const call = sendTemplate.mock.calls[0][0];
    expect(call.templateKey).toBe('LS_N_0126_PDF');
    expect(call.headerDocument.link).toContain('a.pdf');
  });

  it('a photo proof goes as the image header', async () => {
    const { notify, sendTemplate } = setup({ proofFileKey: 'loads/payment-proof/a.jpg' });
    await notify();
    const call = sendTemplate.mock.calls[0][0];
    expect(call.templateKey).toBe('LS_N_0126_IMG');
    expect(call.headerImage.link).toContain('a.jpg');
  });

  it('is not for Loadsmart loads', async () => {
    const { notify, sendTemplate } = setup({}, { route: 'loadsmart', awardedParty: 'loadsmart' });
    await notify();
    expect(sendTemplate).not.toHaveBeenCalled();
  });
});
