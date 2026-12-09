import { PAPERS_FORM_TEMPLATE_KEY } from '../messaging.constants';
import { LoadingPapersFormReply } from '../messaging.types';
import type { WhatsappProvider } from '../providers/whatsapp-provider.interface';
import { ActionOutcome, RecipientLoadContext } from '../router/reply-router.ports';
import { REPLY_TEXTS } from '../router/reply-texts';
import { LoadingArrivalGateway } from './load-notices.interface';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
};
type PaperKey = 'invoice' | 'ewayBill' | 'lr';
const PAPER_LABELS: Record<PaperKey, string> = {
  invoice: 'goods invoice',
  ewayBill: 'e-way bill',
  lr: 'LR',
};

/**
 * LS_N_0074's Not reached tap and Upload papers form, submitted by a shipper user: the papers land
 * on the load pending Tracking's review as if the user had uploaded them in the app, and "Issue an
 * e-LR for me" asks Loadsmart for the e-LR. Each attachment is downloaded from the form's answer;
 * one that can't be read counts as missing.
 */
export class LoadingPapersFormActions {
  constructor(
    private readonly arrivals: LoadingArrivalGateway,
    private readonly provider?: WhatsappProvider,
  ) {}

  /** Not reached on LS_N_0074. */
  async disputeArrival(context: RecipientLoadContext): Promise<ActionOutcome> {
    if (!context.tenantId || !context.loadId || context.recipientKind !== 'shipper_user') {
      return { resolution: 'needs_review', note: 'Not reached with no shipper load' };
    }
    try {
      const { already } = await this.arrivals.disputeArrival(
        context.tenantId,
        context.recipientRefId,
        context.loadId,
        'whatsapp',
      );
      return {
        resolution: 'accepted',
        note: already ? 'arrival already disputed' : 'arrival disputed on WhatsApp (LS_N_0074)',
        confirmationText: REPLY_TEXTS.arrivalDisputed,
      };
    } catch (error) {
      // The load moved on (or is not ours): Tracking decides.
      return {
        resolution: 'late',
        note: `Not reached not applied: ${error instanceof Error ? error.message : 'unknown'}`,
        confirmationText: REPLY_TEXTS.arrivalNotOpen(context.loadRef),
      };
    }
  }

  async applyPapersForm(
    context: RecipientLoadContext,
    form: LoadingPapersFormReply,
    templateKey: string | null = null,
  ): Promise<ActionOutcome> {
    if (
      templateKey !== PAPERS_FORM_TEMPLATE_KEY ||
      !context.tenantId ||
      !context.loadId ||
      context.recipientKind !== 'shipper_user'
    ) {
      return { resolution: 'needs_review', note: 'papers form with no shipper load' };
    }
    const files: Partial<
      Record<PaperKey, { bytes: Uint8Array; mimeType: string; fileName: string }>
    > = {};
    const refs: Record<PaperKey, string | null> = {
      invoice: form.invoiceRef,
      ewayBill: form.ewayBillRef,
      lr: form.lrRef,
    };
    for (const paper of Object.keys(refs) as PaperKey[]) {
      const file = await this.download(refs[paper], paper);
      if (file) files[paper] = file;
    }
    const result = await this.arrivals.submitPapers({
      tenantId: context.tenantId,
      loadId: context.loadId,
      userId: context.recipientRefId,
      files,
      requestElr: form.requestElr,
      via: 'whatsapp',
    });
    switch (result.status) {
      case 'saved':
        return {
          resolution: 'details_received',
          note: `papers received (${result.saved.join(', ') || 'none new'})${result.elrRequested ? '; e-LR requested' : ''} (LS_N_0074)`,
          confirmationText: REPLY_TEXTS.papersReceived,
        };
      case 'missing':
        return {
          resolution: 'validation_failed',
          note: `papers form without: ${result.missing.join(', ')}`,
          confirmationText: REPLY_TEXTS.papersMissing(result.missing),
        };
      case 'unsupported_file':
        return {
          resolution: 'validation_failed',
          note: `papers form: ${result.paper} is not a file the paper takes`,
          confirmationText: REPLY_TEXTS.papersUnsupportedFile(result.paper),
        };
      default:
        return {
          resolution: 'late',
          note: 'papers form on a load that is no longer at the loading point',
          confirmationText: REPLY_TEXTS.arrivalNotOpen(context.loadRef),
        };
    }
  }

  /** Null when there is no ref, no way to fetch it, the fetch fails, or it isn't a PDF or photo. */
  private async download(ref: string | null, paper: PaperKey) {
    if (!ref || !this.provider) return null;
    try {
      const fetched = await this.provider.fetchMedia(ref);
      const mimeType = (fetched.mimeType ?? '').split(';')[0].trim().toLowerCase();
      const extension = EXTENSIONS[mimeType];
      if (!extension) return null;
      return {
        bytes: fetched.bytes,
        mimeType,
        fileName: `${PAPER_LABELS[paper].replace(/\s+/g, '-')}.${extension}`,
      };
    } catch (error) {
      console.warn(`The ${PAPER_LABELS[paper]} could not be downloaded`, error);
      return null;
    }
  }
}
