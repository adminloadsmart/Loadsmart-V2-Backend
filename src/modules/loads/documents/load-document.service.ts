import { ConflictError, NotFoundError, rethrow, ValidationError } from '../../../shared/errors';
import { AuditService } from '../../audit/audit.service';
import { StorageService } from '../../storage/storage.service';
import { LoadActivityService } from '../activity/load-activity.service';
import { LoadRepository, UpdateLoadData } from '../core/load.repository';
import { LoadEntity } from '../entities/load.entity';
import { isLoadsmartLoad } from '../utils/load-stages';
import { initialReviewStatus, planDocumentChanges, reviewBlocker } from './document-rules';
import { LoadDocumentEntity } from './load-document.entity';
import { LoadDocumentRepository } from './load-document.repository';
import {
  DOCUMENT_COLUMNS,
  DocumentActor,
  DocumentRejectionNotifier,
  DRIVER_DOCUMENT_SOURCES,
  LoadDocumentType,
  DocumentReviewDecision,
  ExtraDocument,
  LoadDocumentView,
  POD_DOCUMENT_TYPES,
  SHIPPER_PRECEDENCE_TYPES,
} from './load-document.types';

/**
 * The load's documents register. Every upload goes through `save`: the load's columns (including
 * the pointer to each type's current file) and the register rows are written in one transaction,
 * so the register always agrees with the load and nothing uploaded is ever lost to a re-upload.
 */
export class LoadDocumentService {
  private onRejected?: DocumentRejectionNotifier;

  constructor(
    private readonly repository: LoadDocumentRepository,
    private readonly loadRepository: LoadRepository,
    private readonly storageService: StorageService,
    private readonly loadActivityService: LoadActivityService,
    private readonly auditService: AuditService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** LS_N_0129 — the driver is asked again for a rejected paper they sent, or the POD. */
  setRejectionNotifier(notifier: DocumentRejectionNotifier): void {
    this.onRejected = notifier;
  }

  /** Writes `fields` to the load and records every document they (and `extras`) change. Returns
   *  the updated load. The load row is updated first, which locks it — two uploads to one load
   *  take their versions one after the other — so `fields` always carries at least updatedBy. */
  async save(
    tenantId: string,
    load: LoadEntity,
    fields: UpdateLoadData,
    actor: DocumentActor,
    extras: ExtraDocument[] = [],
    /** Type-specific fields for a file written through the load's columns (the weighing slip's
     *  number…); kept on its register row beside the number column's value. */
    extractedByType: Partial<Record<LoadDocumentType, Record<string, unknown>>> = {},
  ): Promise<LoadEntity> {
    return this.repository.transaction(async (manager) => {
      const updated = await this.loadRepository.update(tenantId, load.id, fields, manager);
      if (!updated) throw new ConflictError('Saving the load documents failed');

      const current = await this.repository.listCurrent(manager, tenantId, load.id);
      const plan = planDocumentChanges(
        current,
        await this.repository.maxVersions(manager, load.id),
        fields,
        extras,
      );
      const at = this.now();
      await this.repository.supersede(manager, plan.supersede, at);
      const loadsmart = isLoadsmartLoad(updated);
      await this.repository.insert(
        manager,
        plan.add.map((doc) => {
          const numberColumn = DOCUMENT_COLUMNS[doc.docType]?.numberColumn;
          // An extra invoice carries its own number; the load's column holds the first one's.
          const number =
            numberColumn && !doc.extracted?.additional
              ? (updated[numberColumn as keyof LoadEntity] ?? null)
              : null;
          const extracted = {
            ...(number ? { number } : {}),
            ...extractedByType[doc.docType],
            ...doc.extracted,
          };
          return {
            tenantId,
            loadId: load.id,
            docType: doc.docType,
            fileKey: doc.fileKey,
            version: doc.version,
            supersedesId: doc.supersedesId,
            source: actor.source,
            uploadedBy: actor.userId,
            uploadedByDriverId: actor.driverId ?? null,
            reviewStatus: initialReviewStatus(doc.docType, loadsmart),
            extracted: Object.keys(extracted).length ? extracted : null,
          };
        }),
      );
      return updated;
    });
  }

  /** File keys of the load's current documents of the given types (no download URLs). */
  async currentFileKeys(
    tenantId: string,
    loadId: string,
    docTypes: string[],
  ): Promise<Record<string, string>> {
    const docs = await this.repository.list(tenantId, loadId, false);
    const keys: Record<string, string> = {};
    for (const doc of docs) if (docTypes.includes(doc.docType)) keys[doc.docType] = doc.fileKey;
    return keys;
  }

  /** The load's current documents (or every version, with `includeHistory`), with download URLs.
   *  The shipper (`audience` shipper) sees a Loadsmart load's driver papers only once Loadsmart's
   */
  async list(
    tenantId: string,
    actorRole: string,
    loadId: string,
    includeHistory = false,
    audience: 'shipper' | 'staff' = 'staff',
  ): Promise<LoadDocumentView[]> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      const docs = await this.repository.list(tenantId, loadId, includeHistory);
      const shown =
        audience === 'shipper' && isLoadsmartLoad(load)
          ? docs.filter(
              (doc) =>
                !DRIVER_DOCUMENT_SOURCES.includes(doc.source) || doc.reviewStatus === 'approved',
            )
          : docs;
      return Promise.all(shown.map((doc) => this.toView(doc, tenantId, actorRole)));
    } catch (error) {
      rethrow(error, 'Failed to list the load documents');
    }
  }

  /** Approve or reject one current document. The shipper reviews documents on their own loads;
   *  on a Loadsmart load Loadsmart's Tracking team does (from the ops console). A rejected
   *  document waits for a re-upload, which comes in as the next version. */
  async review(
    tenantId: string,
    actorId: string,
    actorRole: string,
    loadId: string,
    documentId: string,
    decision: DocumentReviewDecision,
    reason: string | undefined,
    reviewer: 'shipper' | 'ls_team',
  ): Promise<LoadDocumentView> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      const doc = await this.repository.findById(tenantId, loadId, documentId);
      if (!doc) throw new NotFoundError(`Document ${documentId} not found on load ${loadId}`);
      const blocker = reviewBlocker(doc, isLoadsmartLoad(load), reviewer);
      if (blocker) throw new ConflictError(blocker);
      if (decision === 'rejected' && !reason?.trim()) {
        throw new ValidationError('reason is required when rejecting a document');
      }

      const fields = {
        reviewStatus: decision,
        rejectionReason: decision === 'rejected' ? reason!.trim() : null,
        reviewedBy: actorId,
        reviewedAt: this.now(),
      };
      if (!(await this.repository.decide(doc, fields))) {
        throw new ConflictError('A newer version of this document arrived — review that one');
      }
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'DOCUMENT_REVIEWED',
        doc.reviewStatus,
        decision,
        { documentId, docType: doc.docType, version: doc.version, reason: fields.rejectionReason },
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: decision === 'approved' ? 'LOAD_DOCUMENT_APPROVED' : 'LOAD_DOCUMENT_REJECTED',
        resourceType: 'load_document',
        oldData: { id: documentId, reviewStatus: doc.reviewStatus },
        newData: { id: documentId, loadId, docType: doc.docType, ...fields },
      });
      if (decision === 'rejected') {
        await this.onRejected?.(tenantId, { ...doc, ...fields }, fields.rejectionReason!);
      }
      return this.toView({ ...doc, ...fields }, tenantId, actorRole);
    } catch (error) {
      rethrow(error, 'Failed to review the document');
    }
  }

  /** The POD decision, applied to the POD's current files. */
  async decidePod(
    tenantId: string,
    loadId: string,
    actorId: string,
    decision: DocumentReviewDecision,
    reason: string | null,
  ): Promise<void> {
    const fields = {
      reviewStatus: decision,
      rejectionReason: decision === 'rejected' ? reason : null,
      reviewedBy: actorId,
      reviewedAt: this.now(),
    };
    await this.repository.decideCurrent(tenantId, loadId, POD_DOCUMENT_TYPES, fields);
    if (decision !== 'rejected') return;
    // LS_N_0129 — one message for the POD, named by its front.
    const podFront = (await this.repository.list(tenantId, loadId, false)).find(
      (doc) => doc.docType === 'pod_front',
    );
    if (podFront) {
      await this.onRejected?.(tenantId, { ...podFront, ...fields }, reason ?? '-');
    }
  }

  private async assertLoad(tenantId: string, loadId: string): Promise<LoadEntity> {
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (!load) throw new NotFoundError(`Load ${loadId} not found`);
    return load;
  }

  private async toView(
    doc: LoadDocumentEntity,
    tenantId: string,
    actorRole: string,
  ): Promise<LoadDocumentView> {
    let downloadUrl: string | null = null;
    try {
      ({ downloadUrl } = await this.storageService.getByKey(
        { tenantId, role: actorRole },
        doc.fileKey,
      ));
    } catch {
      // A file the caller can't read (or one gone from storage) is listed without a link.
    }
    return {
      id: doc.id,
      docType: doc.docType,
      version: doc.version,
      fileKey: doc.fileKey,
      downloadUrl,
      current: doc.supersededAt === null,
      supersedesId: doc.supersedesId,
      supersededAt: doc.supersededAt?.toISOString() ?? null,
      source: doc.source,
      uploadedBy: doc.uploadedBy,
      uploadedByDriverId: doc.uploadedByDriverId,
      uploadedAt: doc.createdAt.toISOString(),
      reviewStatus: doc.reviewStatus,
      rejectionReason: doc.rejectionReason,
      reviewedBy: doc.reviewedBy,
      reviewedAt: doc.reviewedAt?.toISOString() ?? null,
      extracted: doc.extracted,
      referenceOnly: doc.source === 'console' && SHIPPER_PRECEDENCE_TYPES.includes(doc.docType),
    };
  }
}
