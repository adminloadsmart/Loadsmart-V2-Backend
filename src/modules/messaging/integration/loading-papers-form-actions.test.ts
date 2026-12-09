import { describe, expect, it, vi } from 'vitest';
import { parseLoadingPapersForm } from '../parsers/reply-value.parsers';
import { REPLY_TEXTS } from '../router/reply-texts';
import { LoadingPapersFormActions } from './loading-papers-form-actions';

const context = {
  tenantId: 't',
  loadId: 'l1',
  loadRef: 'LD-1',
  recipientKind: 'shipper_user',
  recipientRefId: 'u1',
} as never;

const media = (url: string) => [{ url }];

describe('LS_N_0074 — papers form and Not reached on WhatsApp', () => {
  it('reads the form: three attachments and the e-LR tick', () => {
    expect(
      parseLoadingPapersForm({
        goods_invoice: media('https://x/i'),
        eway_bill: media('https://x/e'),
        issue_elr: ['yes'],
      }),
    ).toEqual({
      invoiceRef: 'https://x/i',
      ewayBillRef: 'https://x/e',
      lrRef: null,
      requestElr: true,
    });
  });

  it('downloads the attachments, saves them and answers "We\'re checking the papers."', async () => {
    const arrivals = {
      disputeArrival: vi.fn(),
      submitPapers: vi
        .fn()
        .mockResolvedValue({ status: 'saved', saved: ['invoice'], elrRequested: false }),
    };
    const provider = {
      fetchMedia: vi
        .fn()
        .mockResolvedValue({ bytes: new Uint8Array([1]), mimeType: 'application/pdf' }),
    };
    const actions = new LoadingPapersFormActions(arrivals, provider as never);
    const outcome = await actions.applyPapersForm(
      context,
      { invoiceRef: 'a', ewayBillRef: 'b', lrRef: null, requestElr: true },
      'LS_N_0074',
    );
    expect(outcome.confirmationText).toBe("Thanks. We're checking the papers.");
    const sent = arrivals.submitPapers.mock.calls[0][0];
    expect(Object.keys(sent.files)).toEqual(['invoice', 'ewayBill']);
    expect(sent.requestElr).toBe(true);
  });

  it('asks again when a required paper is missing', async () => {
    const arrivals = {
      disputeArrival: vi.fn(),
      submitPapers: vi.fn().mockResolvedValue({ status: 'missing', missing: ['LR'] }),
    };
    const outcome = await new LoadingPapersFormActions(arrivals).applyPapersForm(
      context,
      { invoiceRef: null, ewayBillRef: null, lrRef: null, requestElr: false },
      'LS_N_0074',
    );
    expect(outcome.resolution).toBe('validation_failed');
    expect(outcome.confirmationText).toBe(REPLY_TEXTS.papersMissing(['LR']));
  });

  it('Not reached replies "Our team will call you in a few minutes."', async () => {
    const arrivals = {
      disputeArrival: vi.fn().mockResolvedValue({ already: false }),
      submitPapers: vi.fn(),
    };
    const outcome = await new LoadingPapersFormActions(arrivals).disputeArrival(context);
    expect(arrivals.disputeArrival).toHaveBeenCalledWith('t', 'u1', 'l1', 'whatsapp');
    expect(outcome.confirmationText).toBe('Thanks. Our team will call you in a few minutes.');
  });
});
