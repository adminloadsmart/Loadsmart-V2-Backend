import { describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../../../shared/errors';
import { parsePaymentForm } from '../parsers/reply-value.parsers';
import { PaymentFormActions } from './payment-form-actions';

const context = {
  tenantId: 'tenant-1',
  loadId: 'load-1',
  recipientKind: 'shipper_user',
  recipientRefId: 'user-1',
} as never;

describe('parsePaymentForm (ls_payment_form)', () => {
  it('reads the amount, UTR and a proof link', () => {
    expect(
      parsePaymentForm({
        amount: '₹ 1,25,000.50',
        utr: ' UTR123 ',
        payment_proof: [{ cdn_url: 'https://cdn.example.com/p.jpg' }],
      }),
    ).toEqual({ amount: 125000.5, utr: 'UTR123', proofRef: 'https://cdn.example.com/p.jpg' });
  });

  it('leaves out what is missing or not a positive number', () => {
    expect(parsePaymentForm({ amount: 'abc', utr: '  ' })).toEqual({
      amount: null,
      utr: null,
      proofRef: null,
    });
    expect(parsePaymentForm({ amount: 0, payment_proof: 'media-id' }).amount).toBeNull();
    expect(parsePaymentForm(null).proofRef).toBeNull();
  });
});

describe('PaymentFormActions (LS_N_0091 Record payment)', () => {
  const form = { amount: 5000, utr: 'UTR1', proofRef: 'https://cdn.example.com/p.pdf' };
  const provider = {
    fetchMedia: vi.fn(async () => ({
      bytes: Buffer.from('pdf'),
      mimeType: 'application/pdf; charset=binary',
    })),
  } as never;

  it('reports the payment with the downloaded proof and confirms', async () => {
    const reportInvoicePayment = vi.fn(async () => ({ amountDue: 5000 }));
    const outcome = await new PaymentFormActions(
      { reportInvoicePayment },
      provider,
    ).applyPaymentForm(context, form);
    expect(outcome.resolution).toBe('details_received');
    expect(outcome.confirmationText).toMatch(/recorded your payment/);
    expect(reportInvoicePayment).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        actorId: 'user-1',
        loadId: 'load-1',
        utrReference: 'UTR1',
        proof: expect.objectContaining({
          mimeType: 'application/pdf',
          fileName: 'payment-proof.pdf',
        }),
      }),
    );
  });

  it('still records it on the UTR when the proof cannot be downloaded, and says so', async () => {
    const reportInvoicePayment = vi.fn(async () => ({ amountDue: 5000 }));
    const broken = { fetchMedia: vi.fn().mockRejectedValue(new Error('gone')) } as never;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const outcome = await new PaymentFormActions({ reportInvoicePayment }, broken).applyPaymentForm(
      context,
      form,
    );
    expect(outcome.resolution).toBe('details_received');
    expect(outcome.note).toContain('proof could not be downloaded');
    expect(reportInvoicePayment).toHaveBeenCalledWith(expect.objectContaining({ proof: null }));
  });

  it('notes an amount that differs from what was open', async () => {
    const outcome = await new PaymentFormActions({
      reportInvoicePayment: async () => ({ amountDue: 9000 }),
    }).applyPaymentForm(context, { ...form, proofRef: null });
    expect(outcome.note).toContain('shipper says ₹5000, ₹9000 was open');
  });

  it('asks again when the amount or UTR is missing, and records nothing', async () => {
    const reportInvoicePayment = vi.fn();
    const outcome = await new PaymentFormActions({ reportInvoicePayment }).applyPaymentForm(
      context,
      { amount: null, utr: 'UTR1', proofRef: null },
    );
    expect(outcome.resolution).toBe('validation_failed');
    expect(reportInvoicePayment).not.toHaveBeenCalled();
  });

  it('flags for review when the invoice is already settled or paid', async () => {
    const outcome = await new PaymentFormActions({
      reportInvoicePayment: async () => {
        throw new ConflictError("Loadsmart's invoice is already settled");
      },
    }).applyPaymentForm(context, form);
    expect(outcome.resolution).toBe('needs_review');
    expect(outcome.note).toContain('already settled');
  });
});
