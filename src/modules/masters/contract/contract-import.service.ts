import { DataSource, IsNull } from 'typeorm';
import { z } from 'zod';
import { ValidationError } from '../../../shared/errors';
import { GSTIN_REGEX } from '../../../shared/constants/gst-state-codes';
import { ImportReport } from '../../../shared/import/report';
import { importRows } from '../../../shared/import/run';
import { buildImportSample } from '../../../shared/import/sample';
import { ImportFileType, parseImportSheet, ParsedImportSheet } from '../../../shared/import/parse';
import { IMPORT_MAX_ROWS, ImportSource } from '../../../shared/import/upload';
import { AuditService } from '../../audit/audit.service';
import { TransporterEntity } from '../transporter/entities/transporter.entity';
import { ContractService } from './contract.service';
import { contractImportRowSchema } from './contract.validators';
import { CreateContractInput } from './contract.interface';
import {
  IMPORT_COLUMNS,
  TEMPLATE_COLUMNS,
  TRANSPORTER_LIST,
  transporterOptionLabel,
} from './contract-import.columns';

export const CONTRACT_IMPORT_SAMPLE_FILENAME = 'contract-bulk-upload-template.xlsx';

/** Transporters listed in the template's dropdown — beyond this, type the code instead. */
const TEMPLATE_TRANSPORTER_LIMIT = 2000;

type ContractImportRow = z.infer<typeof contractImportRowSchema>;
type TransporterRef = Pick<TransporterEntity, 'id' | 'code' | 'name'>;
type TransporterResolution = { transporter: TransporterRef } | { error: string };

/** Enough matches to name them in the error; a reference never legitimately fits this many. */
const MATCH_LIMIT = 5;

/** "GSTIN "X" matches 2 transporters (TRP-1001 · A, TRP-1002 · B) — enter the transporter code…" */
function ambiguousMessage(refs: string[], candidates: TransporterRef[]): string {
  const ref = refs.join(' / ');
  const kind = refs.every((r) => GSTIN_REGEX.test(r.trim().toUpperCase()))
    ? 'GSTIN'
    : 'Transporter';
  const names = candidates.map((c) => (c.code ? `${c.code} · ${c.name}` : c.name)).join(', ');
  const count = candidates.length >= MATCH_LIMIT ? `${MATCH_LIMIT}+` : String(candidates.length);
  return (
    `${kind} "${ref}" matches ${count} transporters (${names}) — enter the transporter code ` +
    '(e.g. TRP-1001) or exact name to choose one'
  );
}

export function parseContractSheet(
  buffer: Buffer,
  fileType: ImportFileType = 'xlsx',
): Promise<ParsedImportSheet<ContractImportRow>> {
  return parseImportSheet<ContractImportRow>(buffer, fileType, IMPORT_COLUMNS, {
    maxRows: IMPORT_MAX_ROWS,
    requiredColumns: [
      ['transporter', 'transporterCode', 'transporterGstin', 'transporterName'],
      ['sourceCity'],
      ['destinationCity'],
      ['truckBody'],
      ['truckCapacityTons'],
      ['truckLengthFt'],
      ['agreedRate'],
      ['validFrom'],
      ['validTo'],
    ],
  });
}

/** A validated sheet row → the POST /masters/contracts payload, with the resolved transporter. */
function toContractInput(row: ContractImportRow, transporterId: string): CreateContractInput {
  return {
    transporterId,
    sourceCity: row.sourceCity,
    sourceState: row.sourceState,
    destinationCity: row.destinationCity,
    destinationState: row.destinationState,
    truckType: {
      bodyType: row.truckBody,
      capacityTons: row.truckCapacityTons,
      lengthFt: row.truckLengthFt,
    },
    agreedRate: row.agreedRate,
    billingUnit: row.billingUnit,
    validFrom: row.validFrom,
    validTo: row.validTo,
    priority: row.priority,
    sharePercentage: row.sharePercentage,
    notes: row.notes,
  };
}

/** Settings → Contracts "Bulk Upload". Each row goes through ContractService.create, so the same
 *  lane rules (one per transporter, unique priority, ≤100% share) apply row by row. */
export class ContractImportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly contracts: ContractService,
    private readonly audit: AuditService,
  ) {}

  /** The template with this tenant's active transporters as the Transporter dropdown. */
  async sample(tenantId: string): Promise<Buffer> {
    const transporters = await this.dataSource.getRepository(TransporterEntity).find({
      select: { id: true, code: true, name: true },
      where: { tenantId, status: 'active', deletedAt: IsNull() },
      order: { code: 'ASC' },
      take: TEMPLATE_TRANSPORTER_LIMIT,
    });
    const options = transporters.map(transporterOptionLabel);
    return buildImportSample({
      sheetName: 'Contracts',
      columns: TEMPLATE_COLUMNS,
      lists: { [TRANSPORTER_LIST]: options },
      examples: options.length ? { transporter: options[0] } : {},
      notes: [
        options.length
          ? 'Transporter: pick from the dropdown (your active transporters), or type a transporter code, GSTIN or exact name.'
          : 'You have no active transporters yet — add them first (Transporters tab), then type their code, GSTIN or name in the Transporter column.',
        'A transporter can hold one contract per lane and truck type; priorities must be unique and shares add up to 100% at most, per lane and truck type. Rows breaking these are reported and skipped.',
      ],
    });
  }

  async import(tenantId: string, actorId: string, source: ImportSource): Promise<ImportReport> {
    const parsed = await this.parse(source);
    const resolve = this.transporterResolver(tenantId);
    const report = await importRows(parsed, {
      columns: IMPORT_COLUMNS,
      schema: contractImportRowSchema,
      check: async (row) => {
        const resolved = await resolve(row);
        return 'error' in resolved ? { field: 'Transporter', message: resolved.error } : null;
      },
      create: async (row) => {
        const resolved = await resolve(row);
        if ('error' in resolved) throw new ValidationError(resolved.error);
        return this.contracts.create(
          tenantId,
          actorId,
          toContractInput(row, resolved.transporter.id),
        );
      },
    });
    await this.audit.log({
      tenantId,
      userId: actorId,
      action: 'TRANSPORTER_CONTRACT_BULK_IMPORTED',
      resourceType: 'transporter_contract',
      newData: {
        fileName: source.fileName,
        totalRows: report.total,
        created: report.created,
        failed: report.failed,
      },
    });
    return report;
  }

  /** Row → transporter, cached per import. The Transporter cell may be the dropdown value
   *  ("TRP-1049 · ABC Logistics"), a code, a GSTIN or the exact name (any case). Every filled
   *  transporter column must point at the same transporter; a reference that fits more than one
   *  (a GSTIN or name on two transporters) is rejected rather than guessed. */
  private transporterResolver(tenantId: string) {
    const cache = new Map<string, Promise<TransporterRef[]>>();
    const repo = this.dataSource.getRepository(TransporterEntity);
    const base = { tenantId, deletedAt: IsNull() };
    const select = { id: true, code: true, name: true } as const;

    const lookup = (ref: string): Promise<TransporterRef[]> => {
      const value = ref.trim();
      const code = value.split('·')[0].trim().toUpperCase();
      if (/^[A-Z]{2,5}-\d+$/.test(code))
        return repo.find({ select, where: { ...base, code }, take: MATCH_LIMIT });
      if (GSTIN_REGEX.test(value.toUpperCase()))
        return repo.find({
          select,
          where: { ...base, gstin: value.toUpperCase() },
          order: { code: 'ASC' },
          take: MATCH_LIMIT,
        });
      return repo
        .createQueryBuilder('transporter')
        .select(['transporter.id', 'transporter.code', 'transporter.name'])
        .where('transporter.tenant_id = :tenantId', { tenantId })
        .andWhere('transporter.deleted_at IS NULL')
        .andWhere('LOWER(TRIM(transporter.name)) = LOWER(:name)', { name: value })
        .orderBy('transporter.code', 'ASC')
        .take(MATCH_LIMIT)
        .getMany();
    };
    const matches = (ref: string) => {
      let found = cache.get(ref);
      if (!found) {
        found = lookup(ref);
        cache.set(ref, found);
      }
      return found;
    };

    return async (row: ContractImportRow): Promise<TransporterResolution> => {
      const refs = [
        row.transporter,
        row.transporterCode,
        row.transporterGstin,
        row.transporterName,
      ].filter((ref): ref is string => Boolean(ref));
      let candidates: TransporterRef[] | null = null;
      for (const ref of refs) {
        const found = await matches(ref);
        candidates = candidates
          ? candidates.filter((c) => found.some((f) => f.id === c.id))
          : found;
      }
      if (!candidates?.length) return { error: 'Transporter not found' };
      if (candidates.length > 1) return { error: ambiguousMessage(refs, candidates) };
      return { transporter: candidates[0] };
    };
  }

  private async parse(source: ImportSource): Promise<ParsedImportSheet<ContractImportRow>> {
    try {
      return await parseContractSheet(source.buffer, source.fileType);
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : 'Invalid file');
    }
  }
}
