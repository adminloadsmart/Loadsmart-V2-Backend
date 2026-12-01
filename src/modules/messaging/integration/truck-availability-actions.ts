import { AppError } from '../../../shared/errors';
import { LOADSMART_CUSTOMER_LABEL } from '../messaging.constants';
import { ActionOutcome, RecipientLoadContext } from '../router/reply-router.ports';
import { REPLY_TEXTS } from '../router/reply-texts';
import { TruckAvailabilityGateway } from './load-notices.interface';
import { ShipperNameLookup } from './whatsapp-dispatch-notifier';

/**
 * MEMO-01 taps from the truck's broker or transporter: Yes, truck available reissues the memo to
 * the shipper; Not available releases the truck (LoadMemoService.answerTruckAvailability). The
 * reply never says "memo".
 */
export class TruckAvailabilityActions {
  constructor(
    private readonly memos: TruckAvailabilityGateway,
    private readonly shipperNames: ShipperNameLookup,
  ) {}

  async applyTruckAvailability(
    context: RecipientLoadContext,
    available: boolean,
    memoId: string,
  ): Promise<ActionOutcome> {
    if (!context.tenantId || !context.loadId) {
      return { resolution: 'needs_review', note: 'MEMO-01 tap with no load' };
    }
    try {
      const { result, vehicleNumber } = await this.memos.answerTruckAvailability(
        context.tenantId,
        context.loadId,
        memoId,
        available,
      );
      if (result === 'released') {
        return {
          resolution: 'rejected',
          note: 'truck no longer available (MEMO-01)',
          confirmationText: REPLY_TEXTS.truckUnavailableNoted,
        };
      }
      if (result === 'reissued') {
        const shipperName =
          context.recipientKind === 'partner'
            ? LOADSMART_CUSTOMER_LABEL.toLowerCase()
            : ((await this.shipperNames.nameOf(context.tenantId)) ?? 'the shipper');
        return {
          resolution: 'accepted',
          note: 'truck still available — load memo reissued (MEMO-01)',
          confirmationText: REPLY_TEXTS.truckPlacedAgain(vehicleNumber ?? '-', shipperName),
        };
      }
      return {
        resolution: 'late',
        note: `MEMO-01 answer on a ${result} request`,
        confirmationText: REPLY_TEXTS.truckCheckClosed(context.loadRef),
      };
    } catch (error) {
      // e.g. the truck's checks no longer pass, so the memo can't go out again.
      if (!(error instanceof AppError)) throw error;
      return { resolution: 'needs_review', note: `MEMO-01 Yes refused: ${error.message}` };
    }
  }
}
