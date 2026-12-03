import { AppError } from '../../../shared/errors';
import { ReceiverFormReply } from '../messaging.types';
import { ActionOutcome, RecipientLoadContext } from '../router/reply-router.ports';
import { REPLY_TEXTS } from '../router/reply-texts';
import { ReceiverContactGateway } from './load-notices.interface';

/**
 * LS_N_0081's Add contact form (ls_receiver_form), submitted by a shipper user: the receiver is
 * saved on the load as its unloading contact, as if the user typed it in the app — which also
 * ends the 4 h reminder (it checks the load first).
 */
export class ReceiverFormActions {
  constructor(private readonly loads: ReceiverContactGateway) {}

  async applyReceiverForm(
    context: RecipientLoadContext,
    receiver: ReceiverFormReply,
  ): Promise<ActionOutcome> {
    if (!context.tenantId || !context.loadId || context.recipientKind !== 'shipper_user') {
      return { resolution: 'needs_review', note: 'receiver form with no shipper load' };
    }
    if (!receiver.name || !receiver.phone) {
      return {
        resolution: 'validation_failed',
        note: 'receiver form without a name or a 10-digit mobile',
        confirmationText: REPLY_TEXTS.receiverFormNotReadable,
      };
    }
    try {
      await this.loads.setUnloadingDetails(
        context.tenantId,
        context.recipientRefId,
        context.loadId,
        { receiverName: receiver.name, receiverPhone: receiver.phone },
      );
      return {
        resolution: 'details_received',
        note: `receiver ${receiver.name} saved (LS_N_0081)`,
        confirmationText: REPLY_TEXTS.receiverSaved,
      };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return { resolution: 'needs_review', note: `receiver not saved: ${error.message}` };
    }
  }
}
