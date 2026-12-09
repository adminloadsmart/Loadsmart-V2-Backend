import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors';
import { StorageService } from '../../storage/storage.service';
import type { UploadPurpose } from '../../storage/storage.constants';
import { LoadActivityService } from '../activity/load-activity.service';
import { LoadRepository, UpdateLoadData } from '../core/load.repository';
import { LoadDocumentService } from '../documents/load-document.service';
import { LoadEntity } from '../entities/load.entity';
import { isLoadsmartLoad } from '../utils/load-stages';

/** The three loading papers a Loadsmart load takes at the loading point, with where each is kept. */
const PAPERS = {
  invoice: { column: 'invoiceFileKey', purpose: 'loads/invoice', label: 'goods invoice' },
  ewayBill: { column: 'ewayBillFileKey', purpose: 'loads/eway-bill', label: 'e-way bill' },
  lr: { column: 'elrFileKey', purpose: 'trips/lr', label: 'LR' },
} as const satisfies Record<
  string,
  { column: keyof UpdateLoadData; purpose: UploadPurpose; label: string }
>;
export type LoadingPaper = keyof typeof PAPERS;

export interface PaperFile {
  bytes: Uint8Array;
  mimeType: string;
  fileName: string;
}

export interface LoadingPapersInput {
  tenantId: string;
  loadId: string;
  /** The shipper user who sent the papers. */
  userId: string;
  files: Partial<Record<LoadingPaper, PaperFile>>;
  /** "Issue an e-LR for me" — instead of the LR. */
  requestElr: boolean;
  via: 'whatsapp' | 'web';
}

export type LoadingPapersResult =
  | { status: 'saved'; saved: LoadingPaper[]; elrRequested: boolean }
  | { status: 'missing'; missing: string[] }
  | { status: 'unsupported_file'; paper: string }
  | { status: 'not_open' };

/** Tracking's console is told through this (the ops staff inbox is the "ticket"). */
export interface LoadingPointStaffNotifier {
  arrivalDisputed(load: LoadEntity): Promise<void>;
  papersToReview(load: LoadEntity, papers: string[]): Promise<void>;
  elrRequested(load: LoadEntity): Promise<void>;
}

/** Stages where the truck is at the loading point and its papers are still being collected. */
const PAPER_STAGES = ['reached_loading'] as const;

/**
 * LS_N_0074 — what the shipper can do once a Loadsmart load's truck reached the loading point:
 * dispute the arrival (Not reached), send the loading papers (the WhatsApp form or the app) and
 * ask for an e-LR instead of an LR. Tracking is told through the staff notifier; its decision on
 * a dispute comes back through `decideDispute`.
 */
export class LoadingArrivalService {
  private staff?: LoadingPointStaffNotifier;

  constructor(
    private readonly loadRepository: LoadRepository,
    private readonly documents: LoadDocumentService,
    private readonly storageService: StorageService,
    private readonly loadActivityService: LoadActivityService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  setStaffNotifier(notifier: LoadingPointStaffNotifier): void {
    this.staff = notifier;
  }

  /** Not reached: the arrival is flagged Disputed until Tracking confirms or reverts it, and
   *  Tracking is asked to call. A second tap is a no-op (`already`). */
  async disputeArrival(
    tenantId: string,
    userId: string,
    loadId: string,
    via: 'whatsapp' | 'web' = 'web',
  ): Promise<{ already: boolean }> {
    const load = await this.assertLoadsmartLoad(tenantId, loadId);
    if (load.status !== 'reached_loading') {
      throw new ConflictError('The truck is not marked as reached at the loading point');
    }
    if (load.arrivalDisputedAt) return { already: true };
    const updated = await this.loadRepository.update(tenantId, loadId, {
      arrivalDisputedAt: this.now(),
      arrivalDisputedBy: userId,
      updatedBy: userId,
    });
    await this.loadActivityService.record(
      tenantId,
      loadId,
      userId,
      'ARRIVAL_DISPUTED',
      null,
      null,
      { via },
    );
    await this.tell(() => this.staff?.arrivalDisputed(updated ?? load));
    return { already: false };
  }

  /** Request e-LR: Loadsmart issues the LR instead of the shipper uploading one. */
  async requestElr(
    tenantId: string,
    userId: string,
    loadId: string,
    via: 'whatsapp' | 'web' = 'web',
  ): Promise<{ already: boolean }> {
    const load = await this.assertLoadsmartLoad(tenantId, loadId);
    if (!PAPER_STAGES.includes(load.status as (typeof PAPER_STAGES)[number])) {
      throw new ConflictError('The e-LR can be requested while the truck is at the loading point');
    }
    if (load.elrRequestedAt || load.elrGeneratedAt) return { already: true };
    const updated = await this.loadRepository.update(tenantId, loadId, {
      elrRequestedAt: this.now(),
      elrRequestedBy: userId,
      updatedBy: userId,
    });
    await this.loadActivityService.record(tenantId, loadId, userId, 'ELR_REQUESTED', null, null, {
      via,
    });
    await this.tell(() => this.staff?.elrRequested(updated ?? load));
    return { already: false };
  }

  /** The papers form: the goods invoice and e-way bill are required, and so is the LR unless an
   *  e-LR is asked for. Papers already on the load count. The files land on the load pending
   *  Tracking's review; nothing is saved when one is missing or not a file the paper takes. */
  async submitPapers(input: LoadingPapersInput): Promise<LoadingPapersResult> {
    const { tenantId, loadId, userId } = input;
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (
      !load ||
      !isLoadsmartLoad(load) ||
      !PAPER_STAGES.includes(load.status as 'reached_loading')
    ) {
      return { status: 'not_open' };
    }
    const have = (paper: LoadingPaper) =>
      Boolean(input.files[paper]) || Boolean(load[PAPERS[paper].column as keyof LoadEntity]);
    const needed: LoadingPaper[] = input.requestElr
      ? ['invoice', 'ewayBill']
      : ['invoice', 'ewayBill', 'lr'];
    const missing = needed.filter((paper) => !have(paper)).map((paper) => PAPERS[paper].label);
    if (missing.length) return { status: 'missing', missing };

    const fields: UpdateLoadData = { updatedBy: userId };
    const saved: LoadingPaper[] = [];
    for (const paper of Object.keys(input.files) as LoadingPaper[]) {
      const file = input.files[paper];
      if (!file) continue;
      try {
        const stored = await this.storageService.uploadTenantFile(
          tenantId,
          userId,
          {
            purpose: PAPERS[paper].purpose,
            fileName: file.fileName,
            mimeType: file.mimeType,
            sizeBytes: file.bytes.byteLength,
          },
          file.bytes,
        );
        (fields as Record<string, unknown>)[PAPERS[paper].column] = stored.key;
        saved.push(paper);
      } catch (error) {
        if (error instanceof ValidationError) {
          return { status: 'unsupported_file', paper: PAPERS[paper].label };
        }
        throw error;
      }
    }
    const asksForElr = input.requestElr && !load.elrRequestedAt && !load.elrGeneratedAt;
    if (asksForElr) Object.assign(fields, { elrRequestedAt: this.now(), elrRequestedBy: userId });
    const updated = await this.documents.save(tenantId, load, fields, {
      userId,
      source: input.via === 'whatsapp' ? 'whatsapp' : 'web',
    });
    await this.loadActivityService.record(
      tenantId,
      loadId,
      userId,
      'DOCUMENT_UPLOADED',
      null,
      null,
      {
        via: input.via,
        papers: saved.map((paper) => PAPERS[paper].label),
      },
    );
    if (asksForElr) {
      await this.loadActivityService.record(tenantId, loadId, userId, 'ELR_REQUESTED', null, null, {
        via: input.via,
      });
    }
    if (saved.length) {
      await this.tell(() =>
        this.staff?.papersToReview(
          updated,
          saved.map((p) => PAPERS[p].label),
        ),
      );
    }
    if (asksForElr) await this.tell(() => this.staff?.elrRequested(updated));
    return { status: 'saved', saved, elrRequested: input.requestElr };
  }

  /** Tracking's answer on a dispute: confirm (the truck is there — the load stays at the loading
   *  point) or revert (it is not — the load goes back to In transit to loading). */
  async decideDispute(
    tenantId: string,
    actorId: string,
    loadId: string,
    decision: 'confirm' | 'revert',
  ): Promise<LoadEntity> {
    const load = await this.assertLoadsmartLoad(tenantId, loadId);
    if (!load.arrivalDisputedAt) throw new ConflictError('This arrival is not disputed');
    const updated = await this.loadRepository.update(tenantId, loadId, {
      arrivalDisputedAt: null,
      arrivalDisputedBy: null,
      updatedBy: actorId,
      ...(decision === 'revert' ? { status: 'in_transit_loading', atPlantAt: null } : {}),
    });
    if (!updated) throw new ConflictError('The arrival could not be updated');
    await this.loadActivityService.record(
      tenantId,
      loadId,
      actorId,
      'ARRIVAL_DISPUTE_DECIDED',
      null,
      decision,
    );
    return updated;
  }

  private async assertLoadsmartLoad(tenantId: string, loadId: string): Promise<LoadEntity> {
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (!load || !isLoadsmartLoad(load)) throw new NotFoundError(`Load ${loadId} not found`);
    return load;
  }

  /** A staff notice that fails never undoes what the shipper just did. */
  private async tell(send: () => Promise<void> | undefined): Promise<void> {
    try {
      await send();
    } catch (error) {
      console.warn('[loads] LS_N_0074 staff notice failed', error);
    }
  }
}
