import { DataSource, EntityManager, Repository } from 'typeorm';
import { LoadDocumentService } from '../documents/load-document.service';
import { ConflictError, NotFoundError, ValidationError, rethrow } from '../../../shared/errors';
import { AuditService } from '../../audit/audit.service';
import { StorageService } from '../../storage/storage.service';
import { LoadActivityService } from '../activity/load-activity.service';
import { LoadRepository, UpdateLoadData } from '../core/load.repository';
import { LoadEntity } from '../entities/load.entity';
import type { LoadStageService } from '../core/load-stage.service';
import type { DriverAccountMatcher } from '../core/tracking-source.hook';
import { istDateOf } from '../verification/verification-rules';
import { buildElrContent } from './elr-content';
import { renderElrPdf } from './elr-pdf';
import { ElrEditInput, ElrInput, GeneratedElr } from '../utils/elr.interface';
import { ElrAction, LoadElrRevisionEntity } from './load-elr-revision.entity';
import { ElrSeriesEntity } from './elr-series.entity';
import type { LoadEventNotifier } from '../../notifications/notifications.interface';

/** The one e-LR series across Loadsmart (loads.elr_series). */
const ELR_SERIES = 'loadsmart';

/** "LSLR-000123". */
export const formatElrNumber = (prefix: string, value: number) =>
  `${prefix}-${String(value).padStart(6, '0')}`;

/** The next number in the series — the row is locked for the transaction, so two issues never
 *  share a number, and a cancelled number is never handed out again. */
async function nextElrNumber(manager: EntityManager): Promise<string> {
  // One atomic UPDATE … RETURNING: the row lock is held to the end of the transaction.
  const result = await manager
    .createQueryBuilder()
    .update(ElrSeriesEntity)
    .set({ nextNumber: () => 'next_number + 1' })
    .where('series = :series', { series: ELR_SERIES })
    .returning(['prefix', 'nextNumber'])
    .execute();
  const row = (result.raw as { prefix: string; next_number: number }[])[0];
  if (!row) throw new Error('The e-LR series is not set up');
  // RETURNING gives the bumped value; the number just taken is one below it.
  return formatElrNumber(row.prefix, Number(row.next_number) - 1);
}

/**
 * The e-LR — Loadsmart loads only, made by Loadsmart's Tracking team from the shipper invoice.
 * One series across Loadsmart; the number and vehicle never change. Tracking can edit it with a
 * reason (carrier replaced the driver, wrong details, relief driver, transhipment), which makes a
 * new PDF under the same number, or cancel it. Every step is a revision (load_elr_revisions), and
 * every PDF goes into the documents register. The *signed* LR the driver brings back is still what
 * completes the loading papers.
 */
export class ElrService {
  private readonly revisions: Repository<LoadElrRevisionEntity>;

  constructor(
    private readonly dataSource: DataSource,
    private readonly loadRepository: LoadRepository,
    private readonly storageService: StorageService,
    private readonly loadActivityService: LoadActivityService,
    private readonly auditService: AuditService,
    /** The generated PDF is recorded in the documents register with the load's columns. */
    private readonly documents: LoadDocumentService,
    /** Closing needs an LR: a paid-up load waiting on its e-LR closes once it is issued. */
    private readonly stageService?: Pick<LoadStageService, 'closeIfReady'>,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.revisions = dataSource.getRepository(LoadElrRevisionEntity);
  }

  /** Issue the e-LR. "e-LR needs the invoice": uploaded, or its number, date and value typed. */
  async issue(
    tenantId: string,
    actorId: string,
    actorRole: string,
    loadId: string,
    input: ElrInput,
  ): Promise<GeneratedElr> {
    try {
      const load = await this.assertLoadsmartLoad(tenantId, loadId);
      if (load.elrNumber) {
        throw new ConflictError(`The e-LR ${load.elrNumber} is already issued — edit it instead`);
      }
      if (load.status !== 'reached_loading' && load.status !== 'loaded') {
        throw new ConflictError('The e-LR is made at the loading point');
      }
      const invoiceNumber = input.invoiceNumber?.trim() || load.invoiceNumber;
      const typedInvoice = Boolean(input.invoiceDate && input.invoiceValue !== undefined);
      if (!invoiceNumber || (!load.invoiceFileKey && !typedInvoice)) {
        throw new ValidationError(
          'The e-LR needs the invoice — upload it, or type its number, date and value',
        );
      }

      const elrNumber = await this.dataSource.transaction(nextElrNumber);
      const fields: UpdateLoadData = {
        elrNumber,
        elrGeneratedAt: this.now(),
        elrPackages: input.packages,
        ...(input.grossWeightTonnes !== undefined && input.tareWeightTonnes !== undefined
          ? { elrNetWeightTonnes: (input.grossWeightTonnes - input.tareWeightTonnes).toFixed(3) }
          : {}),
        elrSealNumber: input.sealNumber ?? null,
        elrShowFreight: Boolean(input.showFreight),
        invoiceNumber,
        ...(input.invoiceDate ? { invoiceDate: input.invoiceDate } : {}),
        ...(input.invoiceValue !== undefined ? { invoiceValue: String(input.invoiceValue) } : {}),
      };
      return await this.render(tenantId, actorId, actorRole, load, fields, input, {
        action: 'issued',
        reason: null,
        note: null,
      });
    } catch (error) {
      rethrow(error, 'Failed to issue the e-LR');
    }
  }

  /** Edit the e-LR with a reason — a new PDF under the same number. The vehicle never changes; a
   *  relief or replacement driver is put on the load with it. */
  async edit(
    tenantId: string,
    actorId: string,
    actorRole: string,
    loadId: string,
    input: ElrEditInput,
  ): Promise<GeneratedElr> {
    try {
      const load = await this.assertLoadsmartLoad(tenantId, loadId);
      if (!load.elrNumber) throw new ConflictError('No e-LR is issued on this load');
      const fields: UpdateLoadData = {
        ...(input.packages !== undefined ? { elrPackages: input.packages } : {}),
        ...(input.sealNumber !== undefined ? { elrSealNumber: input.sealNumber } : {}),
        ...(input.showFreight !== undefined ? { elrShowFreight: input.showFreight } : {}),
        ...(await this.driverChange(load, input)),
      };
      if (!Object.keys(fields).length) throw new ValidationError('Nothing to change on the e-LR');
      const merged = { ...load, ...fields } as LoadEntity;
      return await this.render(
        tenantId,
        actorId,
        actorRole,
        merged,
        fields,
        {
          packages: merged.elrPackages ?? 0,
          sealNumber: merged.elrSealNumber ?? undefined,
          showFreight: merged.elrShowFreight,
        },
        { action: 'edited', reason: input.reason, note: input.note?.trim() || null },
      );
    } catch (error) {
      rethrow(error, 'Failed to edit the e-LR');
    }
  }

  /** A relief driver on the e-LR edit. A new mobile is matched to its driver account again (linked
   *  for the app, and the account's name used); a name alone can't rename a linked driver — the
   *  shipper's lists show the account's name, so the two would differ. */
  private async driverChange(load: LoadEntity, input: ElrEditInput): Promise<UpdateLoadData> {
    const mobile = input.driverMobile?.trim();
    const name = input.driverName?.trim();
    if (mobile !== undefined && mobile !== load.driverNumber) {
      const account = (await this.matchDriverAccount?.(mobile)) ?? null;
      return {
        driverNumber: mobile,
        driverId: account?.id ?? null,
        driverName: account?.fullName || name || load.driverName,
      };
    }
    if (name === undefined || name === load.driverName) return {};
    if (load.driverId) {
      throw new ValidationError(
        `This mobile belongs to driver ${load.driverName ?? 'on record'} — change the mobile for a different driver`,
      );
    }
    return { driverName: name };
  }

  /** Set by the loads module: the driver account behind a mobile number
   *  (tracking-source.hook.ts createDriverAccountMatcher). */
  private matchDriverAccount?: DriverAccountMatcher;
  private onLoadEvent?: LoadEventNotifier;

  /** LS_N_0076 — the shipper hears when Tracking issues the e-LR, and again when it is edited. */
  setLoadEventNotifier(notifier: LoadEventNotifier): void {
    this.onLoadEvent = notifier;
  }

  setDriverAccountMatcher(matcher: DriverAccountMatcher): void {
    this.matchDriverAccount = matcher;
  }

  /** Cancel the e-LR. Its number is never reused; a new e-LR takes the next one. */
  async cancel(tenantId: string, actorId: string, loadId: string, note: string) {
    try {
      const load = await this.assertLoadsmartLoad(tenantId, loadId);
      if (!load.elrNumber) throw new ConflictError('No e-LR is issued on this load');
      const elrNumber = load.elrNumber;
      const updated = await this.documents.save(
        tenantId,
        load,
        { elrNumber: null, elrDocumentFileKey: null, elrGeneratedAt: null, updatedBy: actorId },
        { userId: actorId, source: 'console' },
      );
      await this.saveRevision(tenantId, load.id, elrNumber, actorId, {
        action: 'cancelled',
        reason: null,
        note,
        changes: null,
        fileKey: null,
      });
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'DOCUMENT_UPLOADED',
        elrNumber,
        null,
        {
          elrCancelled: true,
          elrNumber,
          note,
        },
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_ELR_CANCELLED',
        resourceType: 'load',
        newData: { id: loadId, elrNumber, note },
      });
      return updated;
    } catch (error) {
      rethrow(error, 'Failed to cancel the e-LR');
    }
  }

  /** The e-LR's change history, oldest first. */
  async listRevisions(tenantId: string, loadId: string): Promise<LoadElrRevisionEntity[]> {
    try {
      const load = await this.loadRepository.findById(tenantId, loadId);
      if (!load) throw new NotFoundError(`Load ${loadId} not found`);
      return await this.revisions.find({ where: { tenantId, loadId }, order: { revision: 'ASC' } });
    } catch (error) {
      rethrow(error, 'Failed to read the e-LR history');
    }
  }

  private async assertLoadsmartLoad(tenantId: string, loadId: string): Promise<LoadEntity> {
    const load = await this.loadRepository.findDetailById(tenantId, loadId);
    if (!load) throw new NotFoundError(`Load ${loadId} not found`);
    // "No e-LR on own transporter, indent or own fleet": the shipper's own LR is used there.
    if (load.route !== 'loadsmart') {
      throw new ConflictError('The e-LR is made only on Loadsmart loads');
    }
    return load;
  }

  private async render(
    tenantId: string,
    actorId: string,
    actorRole: string,
    load: LoadEntity,
    fields: UpdateLoadData,
    input: ElrInput,
    revision: { action: ElrAction; reason: string | null; note: string | null },
  ): Promise<GeneratedElr> {
    const elrNumber = (fields.elrNumber ?? load.elrNumber)!;
    const view = { ...load, ...fields } as LoadEntity;
    const content = buildElrContent(view, elrNumber, istDateOf(this.now()), {
      ...input,
      invoiceNumber: view.invoiceNumber ?? undefined,
    });
    const pdf = await renderElrPdf(content);
    const file = await this.storageService.uploadTenantFile(
      tenantId,
      actorId,
      {
        purpose: 'trips/lr',
        fileName: `${elrNumber}.pdf`,
        mimeType: 'application/pdf',
        sizeBytes: pdf.length,
      },
      pdf,
    );
    const updated = await this.documents.save(
      tenantId,
      load,
      { ...fields, elrDocumentFileKey: file.key, updatedBy: actorId },
      { userId: actorId, source: 'console' },
    );
    const revisionNumber = await this.saveRevision(tenantId, load.id, elrNumber, actorId, {
      ...revision,
      changes: { ...fields } as Record<string, unknown>,
      fileKey: file.key,
    });
    await this.loadActivityService.record(
      tenantId,
      load.id,
      actorId,
      'DOCUMENT_UPLOADED',
      null,
      null,
      {
        elrNumber,
        elrAction: revision.action,
        reason: revision.reason,
      },
    );
    await this.auditService.log({
      tenantId,
      userId: actorId,
      action: revision.action === 'issued' ? 'LOAD_ELR_GENERATED' : 'LOAD_ELR_EDITED',
      resourceType: 'load',
      newData: { id: load.id, elrNumber, fileKey: file.key, reason: revision.reason },
    });
    const { downloadUrl } = await this.storageService.getByKey(
      { tenantId, role: actorRole },
      file.key,
    );
    const closed = this.stageService
      ? await this.stageService.closeIfReady(tenantId, actorId, updated)
      : updated;
    // LS_N_0076 — a failed notice must not undo an e-LR that is already issued.
    try {
      await this.onLoadEvent?.({
        kind: 'elr_issued',
        tenantId,
        loadId: load.id,
        elrNumber,
        revision: revisionNumber,
        fileKey: file.key,
        at: this.now(),
      });
    } catch (error) {
      console.warn(`[loads] LS_N_0076 for load ${load.id} failed`, error);
    }
    return { load: closed, elrNumber, downloadUrl };
  }

  private async saveRevision(
    tenantId: string,
    loadId: string,
    elrNumber: string,
    actorId: string,
    data: Pick<LoadElrRevisionEntity, 'action' | 'reason' | 'note' | 'changes' | 'fileKey'>,
  ): Promise<number> {
    const last = await this.revisions.findOne({
      where: { tenantId, loadId },
      order: { revision: 'DESC' },
    });
    const revision = (last?.revision ?? 0) + 1;
    await this.revisions.save(
      this.revisions.create({
        tenantId,
        loadId,
        elrNumber,
        revision,
        createdBy: actorId,
        ...data,
      }),
    );
    return revision;
  }
}
