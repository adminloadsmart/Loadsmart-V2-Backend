import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import {
  DOCUMENT_ID_VARIABLE,
  DRIVER_DOCUMENT_NAMES,
  DRIVER_PHOTO_FALLBACK_NAME,
} from '../messaging.constants';
import { RecipientLoadStage } from '../messaging.types';
import { NormalizedMedia, WhatsappProvider } from '../providers/whatsapp-provider.interface';
import {
  ActionOutcome,
  OpenRecipientLoad,
  RecipientLoadContext,
  ReplyActions,
  SenderIdentity,
} from '../router/reply-router.ports';
import { REPLY_TEXTS } from '../router/reply-texts';
import { DriverDocumentGateway, DriverPhotoStore } from './driver-photo.interface';

/** What a driver sends that isn't a photo: not taken on WhatsApp. */
const NOT_TAKEN: ActionOutcome = {
  resolution: 'needs_review',
  note: 'drivers only send photos of rejected documents on WhatsApp',
};

/**
 * The driver's side of the WhatsApp router (LS_N_0129): a photo (or PDF) sent after "Photo not
 * accepted" is the rejected document's next version. The router places it (C13): the message it
 * replies to, else the driver's only load waiting for a document, else the load we last asked
 * (LS_N_0129 within the last-ask window). A load waits while a document the driver sent, or the
 * POD, is rejected. Anything else from a driver goes to review.
 */
export class DriverReplyActions implements ReplyActions {
  constructor(
    private readonly store: DriverPhotoStore,
    private readonly documents: DriverDocumentGateway,
    private readonly provider: WhatsappProvider | null,
  ) {}

  async findOpenLoadsForSender(sender: SenderIdentity): Promise<OpenRecipientLoad[]> {
    const loads = await this.store.findLoadsForPhone(sender.phone);
    const open: OpenRecipientLoad[] = [];
    for (const load of loads) {
      if (!(await this.documents.isWaiting(load.tenantId, load.loadId))) continue;
      open.push({
        tenantId: load.tenantId,
        loadId: load.loadId,
        loadRef: load.loadCode,
        recipientKind: 'driver',
        recipientRefId: load.recipientRefId,
        messageLogId: null,
        stage: 'awaiting_slip',
        laneLabel: load.laneLabel,
      });
    }
    return open;
  }

  async stageOf(context: RecipientLoadContext): Promise<RecipientLoadStage> {
    if (!context.tenantId || !context.loadId) return 'closed';
    return (await this.documents.isWaiting(context.tenantId, context.loadId))
      ? 'awaiting_slip'
      : 'closed';
  }

  async applySlip(
    context: RecipientLoadContext,
    media: NormalizedMedia,
    inbound: WhatsappInboundEntity,
  ): Promise<ActionOutcome> {
    if (!context.tenantId || !context.loadId) {
      return { resolution: 'needs_review', note: 'driver photo without a load' };
    }
    if (!this.provider) {
      return { resolution: 'needs_review', note: 'no WhatsApp provider to download the photo' };
    }
    const variables = context.messageLogId
      ? await this.store.findMessageVariables(context.messageLogId)
      : null;
    const documentId = variables?.[DOCUMENT_ID_VARIABLE];
    const fetched = await this.provider.fetchMedia(media.ref);
    const mimeType = (fetched.mimeType ?? media.mimeType ?? '').split(';')[0].trim();
    const result = await this.documents.resubmit({
      tenantId: context.tenantId,
      loadId: context.loadId,
      documentId: typeof documentId === 'string' ? documentId : null,
      file: {
        bytes: fetched.bytes,
        mimeType,
        fileName: media.filename ?? `${DRIVER_PHOTO_FALLBACK_NAME}-${inbound.id}`,
      },
    });
    switch (result.status) {
      case 'saved':
        return {
          resolution: 'slip_received',
          confirmationText: REPLY_TEXTS.driverPhotoSaved(
            context.loadRef,
            (DRIVER_DOCUMENT_NAMES[result.docType] ?? result.docType).toLowerCase(),
          ),
        };
      case 'unsupported_file':
        return {
          resolution: 'validation_failed',
          note: `driver photo of type "${mimeType}" not taken`,
          confirmationText: REPLY_TEXTS.driverPhotoUnsupported(context.loadRef),
        };
      default:
        return { resolution: 'needs_review', note: 'no rejected document waits for this photo' };
    }
  }

  async applyOfferAction(): Promise<ActionOutcome> {
    return NOT_TAKEN;
  }

  async applyRate(): Promise<ActionOutcome> {
    return NOT_TAKEN;
  }

  async applyTruck(): Promise<ActionOutcome> {
    return NOT_TAKEN;
  }

  async applyDispatch(): Promise<ActionOutcome> {
    return NOT_TAKEN;
  }
}
