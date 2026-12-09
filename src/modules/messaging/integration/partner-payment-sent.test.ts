import { describe, expect, it, vi } from 'vitest';
import { LoadPartyWhatsapp } from './load-party-whatsapp';

/** LS_N_0112 — "Payment sent" to the broker, with Loadsmart's payment advice as the header. */

const load = {
  id: 'load-1',
  tenantId: 't1',
  code: 'LS-1001',
  elrNumber: 'LR-77',
  vehicleNumber: 'MH12AB1234',
};

function setup(
  overrides: { charge?: Record<string, unknown>; payment?: Record<string, unknown> } = {},
) {
  const sendTemplate = vi.fn().mockResolvedValue(undefined);
  const warn = vi.fn();
  const store = {
    findLoad: vi.fn().mockResolvedValue({ load, origin: 'Gurugram', destination: 'Ludhiana' }),
    findLoadPartner: vi
      .fn()
      .mockResolvedValue({ contact: { id: 'p1', name: 'Broker', phone: '9876500000' } }),
    findPartnerPayment: vi.fn().mockResolvedValue({
      paymentType: 'advance',
      netAmount: '41797.00',
      tdsAmount: '422.00',
      utrReference: 'UTR123',
      proofFileKey: 'loads/payment-proof/advice.pdf',
      ...overrides.payment,
    }),
    findLoadCharge: vi.fn().mockResolvedValue({
      paidAt: new Date(),
      amount: '1500.00',
      paidAmount: '1500.00',
      paymentUtr: 'UTR999',
      paymentProofFileKey: 'loads/payment-proof/charge.pdf',
      ...overrides.charge,
    }),
    hasSent: vi.fn().mockResolvedValue(false),
  };
  const notices = new LoadPartyWhatsapp(
    store as never,
    { sendTemplate, sendSession: vi.fn() } as never,
    {} as never,
    (async (key: string) => `https://files/${key}`) as never,
    (async () => undefined) as never,
    { error: vi.fn(), warn },
  );
  return { notices, sendTemplate, warn };
}

describe('LS_N_0112 Payment sent', () => {
  it('sends a forwarded advance with the route, TDS, UTR and the advice as the header', async () => {
    const { notices, sendTemplate } = setup();
    await notices.notify({
      kind: 'partner_paid',
      tenantId: 't1',
      loadId: 'load-1',
      partnerPaymentId: 'pay-1',
    });
    expect(sendTemplate).toHaveBeenCalledTimes(1);
    const call = sendTemplate.mock.calls[0][0];
    expect(call).toMatchObject({
      templateKey: 'LS_N_0112',
      loadId: 'load-1',
      recipient: { kind: 'partner', refId: 'p1' },
      variables: {
        lr_no: 'LR-77',
        from_area: 'Gurugram',
        to_area: 'Ludhiana',
        vehicle_no: 'MH12AB1234',
        payment_head: 'Advance',
        utr: 'UTR123',
      },
    });
    expect(call.variables).not.toHaveProperty('load_id');
    expect(call.headerDocument.link).toContain('advice.pdf');
  });

  it('sends the balance with the head Balance', async () => {
    const { notices, sendTemplate } = setup({ payment: { paymentType: 'balance' } });
    await notices.notify({
      kind: 'partner_paid',
      tenantId: 't1',
      loadId: 'load-1',
      partnerPaymentId: 'pay-2',
    });
    expect(sendTemplate.mock.calls[0][0].variables.payment_head).toBe('Balance');
  });

  it('sends a charge under its own name, with no TDS', async () => {
    const { notices, sendTemplate } = setup();
    await notices.notify({
      kind: 'partner_charge_paid',
      tenantId: 't1',
      loadId: 'load-1',
      chargeId: 'charge-1',
      head: 'Detention at unloading',
    });
    expect(sendTemplate.mock.calls[0][0].variables).toMatchObject({
      payment_head: 'Detention at unloading',
      utr: 'UTR999',
    });
    expect(sendTemplate.mock.calls[0][0].variables.tds_amount).toMatch(/^0/);
  });

  it('sends nothing, and says so, when the payment has no advice to attach', async () => {
    const { notices, sendTemplate, warn } = setup({ payment: { proofFileKey: null } });
    await notices.notify({
      kind: 'partner_paid',
      tenantId: 't1',
      loadId: 'load-1',
      partnerPaymentId: 'pay-1',
    });
    expect(sendTemplate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('sends nothing for a charge that is not paid', async () => {
    const { notices, sendTemplate } = setup({ charge: { paidAt: null } });
    await notices.notify({
      kind: 'partner_charge_paid',
      tenantId: 't1',
      loadId: 'load-1',
      chargeId: 'charge-1',
      head: 'Detention',
    });
    expect(sendTemplate).not.toHaveBeenCalled();
  });
});
