import { AppError } from '../../../shared/errors';
import { ADVANCE_FORM_TEMPLATE_KEY } from '../messaging.constants';
import { PaymentFormReply } from '../messaging.types';
import type { WhatsappProvider } from '../providers/whatsapp-provider.interface';
import { ActionOutcome, RecipientLoadContext } from '../router/reply-router.ports';
import { REPLY_TEXTS } from '../router/reply-texts';
import { PaymentReportGateway } from './load-notices.interface';

const PROOF_FALLBACK_NAME = 'payment-proof';
const PROOF_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
};
/** The amount may differ from what is open by this much (rupees) without a note for Receivables. */
const AMOUNT_TOLERANCE = 1;

/**
 * LS_N_0091's Record payment form (ls_payment_form), submitted by a shipper user: the payment on
 * Loadsmart's invoice is reported as if the user had used Record payment in the app, which puts it
 * in Receivables' match queue and moves the load to Payment. The proof is downloaded from the
 * form's answer; when it cannot be, the UTR alone is enough to record it.
 */
export class PaymentFormActions {
  constructor(
    private readonly payments: PaymentReportGateway,
    private readonly provider?: WhatsappProvider,
  ) {}

  async applyPaymentForm(
    context: RecipientLoadContext,
    form: PaymentFormReply,
    templateKey: string | null = null,
  ): Promise<ActionOutcome> {
    if (!context.tenantId || !context.loadId || context.recipientKind !== 'shipper_user') {
      return { resolution: 'needs_review', note: 'payment form with no shipper load' };
    }
    if (!form.amount || !form.utr) {
      return {
        resolution: 'validation_failed',
        note: 'payment form without an amount or a UTR',
        confirmationText: REPLY_TEXTS.paymentFormNotReadable,
      };
    }
    const proof = await this.downloadProof(form.proofRef);
    if (templateKey === ADVANCE_FORM_TEMPLATE_KEY) {
      // LS_N_0079: the shipper's advance, reported for Receivables to match.
      try {
        await this.payments.reportAdvancePayment({
          tenantId: context.tenantId,
          actorId: context.recipientRefId,
          loadId: context.loadId,
          utrReference: form.utr,
          amount: form.amount,
          proof,
        });
        return {
          resolution: 'details_received',
          note:
            `advance ${form.utr} reported (LS_N_0079)` +
            (form.proofRef && !proof ? '; proof could not be downloaded' : ''),
          confirmationText: REPLY_TEXTS.advanceSaved,
        };
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        return { resolution: 'needs_review', note: `advance not recorded: ${error.message}` };
      }
    }
    try {
      const { amountDue } = await this.payments.reportInvoicePayment({
        tenantId: context.tenantId,
        actorId: context.recipientRefId,
        loadId: context.loadId,
        utrReference: form.utr,
        amount: form.amount,
        proof,
      });
      const differs = amountDue !== null && Math.abs(amountDue - form.amount) > AMOUNT_TOLERANCE;
      return {
        resolution: 'details_received',
        note:
          `payment ${form.utr} reported (LS_N_0091)` +
          (differs ? `; shipper says ₹${form.amount}, ₹${amountDue} was open` : '') +
          (form.proofRef && !proof ? '; proof could not be downloaded' : ''),
        confirmationText: REPLY_TEXTS.paymentSaved,
      };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return { resolution: 'needs_review', note: `payment not recorded: ${error.message}` };
    }
  }

  /** Null when there is no proof, no way to fetch it, or the fetch fails. */
  private async downloadProof(ref: string | null) {
    if (!ref || !this.provider) return null;
    try {
      const fetched = await this.provider.fetchMedia(ref);
      const mimeType = (fetched.mimeType ?? '').split(';')[0].trim().toLowerCase();
      const extension = PROOF_EXTENSIONS[mimeType];
      if (!extension) return null;
      return {
        bytes: fetched.bytes,
        mimeType,
        fileName: `${PROOF_FALLBACK_NAME}.${extension}`,
      };
    } catch (error) {
      console.warn('Payment proof could not be downloaded', error);
      return null;
    }
  }
}
