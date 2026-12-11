import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import {
  MessageRecipientKind,
  OfferAction,
  RateFormReply,
  PaymentFormReply,
  LoadingPapersFormReply,
  ReceiverFormReply,
  RecipientLoadStage,
  ReplyValueKind,
} from '../messaging.types';
import { DispatchDetails } from '../parsers/reply-value.parsers';
import { NormalizedMedia } from '../providers/whatsapp-provider.interface';
import {
  ActionOutcome,
  OpenRecipientLoad,
  RecipientLoadContext,
  ReplyActions,
  SenderIdentity,
} from '../router/reply-router.ports';
import { TruckAvailabilityActions } from './truck-availability-actions';
import { PaymentFormActions } from './payment-form-actions';
import { LoadingPapersFormActions } from './loading-papers-form-actions';
import { ReceiverFormActions } from './receiver-form-actions';
import { TruckReplacementActions } from './truck-replacement-actions';

/**
 * One ReplyActions over several recipient kinds (shipper's transporters, Loadsmart partners…): a
 * phone's open loads are the union across kinds (one person may be both — finding G3); every
 * other call goes to the actions for the context's recipient kind.
 */
export class CompositeReplyActions implements ReplyActions {
  constructor(
    private readonly byKind: Partial<Record<MessageRecipientKind, ReplyActions>>,
    /** MEMO-01 answers — the same for brokers and transporters. */
    private readonly truckAvailability?: TruckAvailabilityActions,
    /** LS_N_0108 new truck forms — the same for brokers and transporters. */
    private readonly truckReplacement?: TruckReplacementActions,
    /** LS_N_0081 receiver forms — shipper users. */
    private readonly receiverForm?: ReceiverFormActions,
    /** LS_N_0091 payment forms — shipper users. */
    private readonly paymentForm?: PaymentFormActions,
    /** LS_N_0074 papers forms — shipper users. */
    private readonly papersForm?: LoadingPapersFormActions,
  ) {}

  async applyQuestion(
    context: RecipientLoadContext,
    text: string,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const actions = this.byKind[context.recipientKind];
    if (!actions?.applyQuestion) {
      return { resolution: 'needs_review', note: 'questions are not taken from this recipient' };
    }
    return actions.applyQuestion(context, text, inbound);
  }

  async applyPaymentForm(
    context: RecipientLoadContext,
    form: PaymentFormReply,
    _inbound?: unknown,
    templateKey: string | null = null,
  ): Promise<ActionOutcome> {
    if (!this.paymentForm) {
      return { resolution: 'needs_review', note: 'payment forms are not taken on WhatsApp' };
    }
    return this.paymentForm.applyPaymentForm(context, form, templateKey);
  }

  async applyPapersForm(
    context: RecipientLoadContext,
    form: LoadingPapersFormReply,
    _inbound?: unknown,
    templateKey: string | null = null,
  ): Promise<ActionOutcome> {
    if (!this.papersForm) {
      return { resolution: 'needs_review', note: 'papers forms are not taken on WhatsApp' };
    }
    return this.papersForm.applyPapersForm(context, form, templateKey);
  }

  async applyReceiverForm(
    context: RecipientLoadContext,
    receiver: ReceiverFormReply,
  ): Promise<ActionOutcome> {
    if (!this.receiverForm) {
      return { resolution: 'needs_review', note: 'receiver forms are not taken on WhatsApp' };
    }
    return this.receiverForm.applyReceiverForm(context, receiver);
  }

  async applySetPriceAccept(
    context: RecipientLoadContext,
    truckNumber: string,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const actions = this.byKind[context.recipientKind];
    if (!actions?.applySetPriceAccept) {
      return { resolution: 'needs_review', note: 'set-price accept is not taken on WhatsApp' };
    }
    return actions.applySetPriceAccept(context, truckNumber, inbound);
  }

  async applyTruckReplacement(
    context: RecipientLoadContext,
    truckNumber: string,
  ): Promise<ActionOutcome> {
    if (!this.truckReplacement) {
      return { resolution: 'needs_review', note: 'new truck forms are not taken on WhatsApp' };
    }
    return this.truckReplacement.applyTruckReplacement(context, truckNumber);
  }

  async applyTruckAvailability(
    context: RecipientLoadContext,
    available: boolean,
    memoId: string,
  ): Promise<ActionOutcome> {
    if (!this.truckAvailability) {
      return { resolution: 'needs_review', note: 'MEMO-01 answers are not taken on WhatsApp' };
    }
    return this.truckAvailability.applyTruckAvailability(context, available, memoId);
  }

  async findOpenLoadsForSender(sender: SenderIdentity): Promise<OpenRecipientLoad[]> {
    const lists = await Promise.all(
      Object.values(this.byKind).map((actions) => actions!.findOpenLoadsForSender(sender)),
    );
    return lists.flat();
  }

  async stageOf(context: RecipientLoadContext): Promise<RecipientLoadStage> {
    return this.byKind[context.recipientKind]?.stageOf(context) ?? 'closed';
  }

  async whyNotAccepted(
    context: RecipientLoadContext,
    kind: ReplyValueKind,
  ): Promise<string | null> {
    return (await this.byKind[context.recipientKind]?.whyNotAccepted?.(context, kind)) ?? null;
  }

  applyOfferAction(
    context: RecipientLoadContext,
    action: OfferAction,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    return this.for(context).applyOfferAction(context, action, inbound);
  }

  applyRate(
    context: RecipientLoadContext,
    rate: number,
    truckNumber: string | null,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    return this.for(context).applyRate(context, rate, truckNumber, inbound);
  }

  async applyStillNeedIt(
    context: RecipientLoadContext,
    reportingAt: Date | null,
  ): Promise<ActionOutcome> {
    const actions = this.for(context);
    if (!actions.applyStillNeedIt) {
      return { resolution: 'needs_review', note: `Still need it from a ${context.recipientKind}` };
    }
    return actions.applyStillNeedIt(context, reportingAt);
  }

  async applyRateForm(
    context: RecipientLoadContext,
    form: RateFormReply,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const actions = this.for(context);
    if (!actions.applyRateForm) {
      return {
        resolution: 'needs_review',
        note: `a rate form from a ${context.recipientKind} is not taken on WhatsApp`,
      };
    }
    return actions.applyRateForm(context, form, inbound);
  }

  async applyReduceBidForm(
    context: RecipientLoadContext,
    newRate: number | null,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    const actions = this.for(context);
    if (!actions.applyReduceBidForm) {
      return {
        resolution: 'needs_review',
        note: `a reduce-bid form from a ${context.recipientKind} is not taken on WhatsApp`,
      };
    }
    return actions.applyReduceBidForm(context, newRate, inbound);
  }

  applyTruck(
    context: RecipientLoadContext,
    truckNumber: string,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    return this.for(context).applyTruck(context, truckNumber, inbound);
  }

  applyDispatch(
    context: RecipientLoadContext,
    details: DispatchDetails,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    return this.for(context).applyDispatch(context, details, inbound);
  }

  applySlip(
    context: RecipientLoadContext,
    media: NormalizedMedia,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    return this.for(context).applySlip(context, media, inbound);
  }

  private for(context: RecipientLoadContext): ReplyActions {
    const actions = this.byKind[context.recipientKind];
    if (!actions) throw new Error(`no reply actions for recipient kind "${context.recipientKind}"`);
    return actions;
  }
}
