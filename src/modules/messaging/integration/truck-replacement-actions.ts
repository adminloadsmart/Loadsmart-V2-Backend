import { AppError } from '../../../shared/errors';
import { ActionOutcome, RecipientLoadContext } from '../router/reply-router.ports';
import { REPLY_TEXTS } from '../router/reply-texts';
import { TruckReplacementGateway } from './load-notices.interface';
import { refusedEntryOf, RefusedEntryGateway } from './refused-entry-notice';

/**
 * LS_N_0108's Send new truck form, submitted by the broker (Loadsmart load) or transporter: the
 * truck on the load is replaced and VAHAN runs again (LoadMemoService). A failed check sends
 * LS_N_0108 again with the new reason; a pass lets the memo go out.
 */
export class TruckReplacementActions {
  constructor(
    private readonly memos: TruckReplacementGateway,
    private readonly refusals: RefusedEntryGateway,
  ) {}

  async applyTruckReplacement(
    context: RecipientLoadContext,
    truckNumber: string,
  ): Promise<ActionOutcome> {
    if (!context.tenantId || !context.loadId) {
      return { resolution: 'needs_review', note: 'new truck form with no load' };
    }
    try {
      await this.memos.replaceTruckFromWhatsapp(context.tenantId, context.loadId, truckNumber);
      return {
        resolution: 'details_received',
        note: `new truck ${truckNumber} (LS_N_0108)`,
        confirmationText: REPLY_TEXTS.newTruckChecking,
      };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      const refused = refusedEntryOf(error);
      if (refused && (await this.refusals.send(context, refused))) {
        return { resolution: 'validation_failed', note: error.message, silent: true };
      }
      return { resolution: 'needs_review', note: `new truck refused: ${error.message}` };
    }
  }
}
