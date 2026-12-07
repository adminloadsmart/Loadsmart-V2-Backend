import { ValidationError } from '../../../shared/errors';
import { LoadEventNotifier } from '../../notifications/notifications.interface';
import { StorageService } from '../../storage/storage.service';
import { LoadActivityService } from '../activity/load-activity.service';
import { LoadRepository, UpdateLoadData } from '../core/load.repository';
import { LoadDocumentEntity } from './load-document.entity';
import { LoadDocumentRepository } from './load-document.repository';
import { LoadDocumentService } from './load-document.service';
import {
  DOCUMENT_COLUMNS,
  DRIVER_DOCUMENT_SOURCES,
  POD_DOCUMENT_TYPES,
  WHATSAPP_RESUBMIT_PURPOSES,
  WhatsappResubmission,
  WhatsappResubmissionResult,
} from './load-document.types';

/** A rejected document the driver is asked for again: one they sent, or the POD (LS_N_0129). */
function waitsForDriver(doc: LoadDocumentEntity): boolean {
  return (
    !doc.supersededAt &&
    doc.reviewStatus === 'rejected' &&
    (POD_DOCUMENT_TYPES.includes(doc.docType) || DRIVER_DOCUMENT_SOURCES.includes(doc.source))
  );
}

/**
 * LS_N_0129's reply: the driver sent a photo (or PDF) on WhatsApp for a rejected document. It is
 * stored and saved as that document's next version (source `whatsapp`), which waits for review
 * again. A rejected POD's photo replaces the POD front and puts the POD back to pending review
 * (the receiver's details stay from the first submission); the reviewers are told as for any POD
 * upload (pod_uploaded). The WhatsApp router (messaging) calls it.
 */
export class WhatsappResubmissionService {
  constructor(
    private readonly loadRepository: LoadRepository,
    private readonly documentRepository: LoadDocumentRepository,
    private readonly documents: LoadDocumentService,
    private readonly storageService: StorageService,
    private readonly loadActivityService: LoadActivityService,
    private readonly onLoadEvent?: LoadEventNotifier,
  ) {}

  /** Whether this load still waits for the driver to resend a rejected document. */
  async isWaiting(tenantId: string, loadId: string): Promise<boolean> {
    return Boolean(await this.rejectedDocument(tenantId, loadId, null));
  }

  async resubmit(input: WhatsappResubmission): Promise<WhatsappResubmissionResult> {
    const { tenantId, loadId } = input;
    const load = await this.loadRepository.findById(tenantId, loadId);
    const rejected = load ? await this.rejectedDocument(tenantId, loadId, input.documentId) : null;
    if (!load || !rejected) return { status: 'nothing_waiting' };

    const pod = POD_DOCUMENT_TYPES.includes(rejected.docType);
    // A POD reply is the POD's front (the photo the receiver signs).
    const docType = pod ? 'pod_front' : rejected.docType;
    const purpose = WHATSAPP_RESUBMIT_PURPOSES[docType];
    const column = DOCUMENT_COLUMNS[docType];
    if (!purpose || !column) return { status: 'unsupported_file' };
    if (pod && load.podStatus !== 'rejected') return { status: 'nothing_waiting' };

    // The file is filed under the driver's account, else the shipper user who posted the load
    // (as a memo sent from a WhatsApp reply is).
    const uploader = load.driverId ?? load.createdBy;
    if (!uploader) return { status: 'nothing_waiting' };
    let fileKey: string;
    try {
      const file = await this.storageService.uploadTenantFile(
        tenantId,
        uploader,
        {
          purpose,
          fileName: input.file.fileName,
          mimeType: input.file.mimeType,
          sizeBytes: input.file.bytes.byteLength,
        },
        input.file.bytes,
      );
      fileKey = file.key;
    } catch (error) {
      if (error instanceof ValidationError) return { status: 'unsupported_file' };
      throw error;
    }

    let fields: UpdateLoadData;
    if (column.multiple) {
      // Loading photos: the new photo takes the rejected one's place.
      const current = (load[column.column as keyof typeof load] as string[] | null) ?? [];
      fields = {
        [column.column]: [...current.filter((key) => key !== rejected.fileKey), fileKey],
      };
    } else {
      fields = { [column.column]: fileKey };
    }
    if (pod) fields = { ...fields, podStatus: 'pending', podRejectionReason: null };

    await this.documents.save(tenantId, load, fields, {
      userId: null,
      driverId: load.driverId,
      source: 'whatsapp',
    });
    await this.loadActivityService.record(tenantId, loadId, null, 'DOCUMENT_UPLOADED', null, null, {
      docType,
      via: 'whatsapp',
      replaces: rejected.id,
      ...(pod ? { pod: true } : {}),
    });
    if (pod) {
      await this.onLoadEvent?.({
        kind: 'pod_uploaded',
        tenantId,
        loadId,
        at: new Date(),
        byDriver: true,
      });
    }
    return { status: 'saved', docType };
  }

  /** The rejected document a reply answers: the one named (if still waiting), else the load's
   *  latest rejected one. */
  private async rejectedDocument(
    tenantId: string,
    loadId: string,
    documentId: string | null,
  ): Promise<LoadDocumentEntity | null> {
    if (documentId) {
      const named = await this.documentRepository.findById(tenantId, loadId, documentId);
      if (named && waitsForDriver(named)) return named;
    }
    const waiting = (await this.documentRepository.list(tenantId, loadId, false))
      .filter(waitsForDriver)
      .sort(
        (left, right) => (right.reviewedAt?.getTime() ?? 0) - (left.reviewedAt?.getTime() ?? 0),
      );
    return waiting[0] ?? null;
  }
}
