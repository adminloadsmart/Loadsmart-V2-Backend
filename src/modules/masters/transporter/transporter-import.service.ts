import { ValidationError } from '../../../shared/errors';
import { GstinOwnerLookup, gstinUsedByCustomer } from '../gstin-owner';
import {
  finishReport,
  ImportReport,
  ImportRowError,
  missingFieldErrors,
  rowErrors,
  startReport,
  withMissingFields,
} from '../../../shared/import/report';
import { ImportSource } from '../../../shared/import/upload';
import { AuditService } from '../../audit/audit.service';
import { transporterValidators } from './transporter.validators';
import { PermissionHolder } from '../../../shared/middleware/require-permission.middleware';
import { TransporterService } from './transporter.service';
import { CreateTransporterInput } from './transporter.interface';
import { TransporterRepository } from './transporter.repository';
import { parseTransporterSheet, ParsedTransporterSheet } from './transporter-import.mapper';
import { IMPORT_COLUMNS } from './transporter-import.columns';
import { TransporterGstVerificationService } from './transporter-gst-verification.service';

/**
 * U46: exactly what the Add Transporter form makes mandatory when adding — Transporter Name, Phone,
 * GSTIN, the primary point of contact's phone (Contact 1; the POC's name is optional) and at least
 * one complete truck type (body, tonnes and length). A bulk row is held to the same, so the upload
 * never saves a transporter the form would refuse. Checked on the raw row, so every missing field
 * is reported even when the row has other problems too. Returns the template headers missing.
 */
export function missingFormFields(input: Partial<CreateTransporterInput>): string[] {
  const filled = (value: unknown) =>
    value !== undefined && value !== null && String(value).trim() !== '';
  const missing: string[] = [];
  if (!filled(input.name)) missing.push('Transporter Name');
  if (!filled(input.phone)) missing.push('Phone');
  if (!filled(input.gstin)) missing.push('GSTIN');
  if (!filled(input.contacts?.[0]?.phone)) missing.push('Contact 1 Phone');
  // A truck type started but not finished is reported cell by cell by the schema; here, the one
  // the form always wants.
  if (!input.truckTypes?.length)
    missing.push('Truck 1 Body', 'Truck 1 Tonnes', 'Truck 1 Length (ft)');
  return missing;
}

const FORM = 'Add Transporter';

/** Settings → Transporters "Bulk Upload". Rows are validated like POST /masters/transporters
 *  plus the form's own mandatory fields (missingFormFields),
 *  deduped on phone and GSTIN (in the file and against existing transporters) and created one by one, so a
 *  bad row never stops the rest. GSTIN rows are queued for background GST verification. */
export class TransporterImportService {
  constructor(
    private readonly transporters: TransporterService,
    private readonly repository: Pick<TransporterRepository, 'findByPhone' | 'findByGstin'>,
    private readonly audit: AuditService,
    private readonly gstVerification: TransporterGstVerificationService,
    private readonly gstinOwners?: Pick<GstinOwnerLookup, 'customerWith'>,
  ) {}

  private async inspect(parsed: ParsedTransporterSheet, tenantId: string) {
    const valid: { row: number; input: CreateTransporterInput }[] = [];
    const errors: ImportRowError[] = [];
    const phones = new Set<string>();
    const gstins = new Set<string>();

    for (const item of parsed.rows) {
      const missing = missingFieldErrors(item.row, missingFormFields(item.input), FORM);
      const result = transporterValidators.createTransporter.safeParse({ body: item.input });
      if (!result.success || missing.length) {
        const schemaErrors = result.success
          ? []
          : rowErrors(
              IMPORT_COLUMNS,
              item.row,
              result.error.issues.map((issue) => ({ ...issue, path: issue.path.slice(1) })),
              item.slots,
            );
        errors.push(...withMissingFields(schemaErrors, missing));
        continue;
      }
      const input = result.data.body as CreateTransporterInput;
      if (phones.has(input.phone)) {
        errors.push({
          row: item.row,
          field: 'Phone',
          message: 'Duplicate phone — already used by an earlier row in this file',
        });
        continue;
      }
      if (input.gstin && gstins.has(input.gstin)) {
        errors.push({
          row: item.row,
          field: 'GSTIN',
          message: 'Duplicate GSTIN — already used by an earlier row in this file',
        });
        continue;
      }
      if (await this.repository.findByPhone(tenantId, input.phone)) {
        errors.push({
          row: item.row,
          field: 'Phone',
          message: `A transporter with phone "${input.phone}" already exists`,
        });
        continue;
      }
      if (input.gstin && (await this.repository.findByGstin(tenantId, input.gstin))) {
        errors.push({
          row: item.row,
          field: 'GSTIN',
          message: `A transporter with GSTIN "${input.gstin}" already exists`,
        });
        continue;
      }
      const customer = input.gstin
        ? await this.gstinOwners?.customerWith(tenantId, input.gstin)
        : null;
      if (customer) {
        errors.push({
          row: item.row,
          field: 'GSTIN',
          message: gstinUsedByCustomer(input.gstin!, customer),
        });
        continue;
      }
      // Only a row that will be saved reserves its phone and GSTIN: a rejected row must not
      // make a later row with the same GSTIN look like an in-file duplicate.
      phones.add(input.phone);
      if (input.gstin) gstins.add(input.gstin);
      valid.push({ row: item.row, input });
    }
    return { valid, errors };
  }

  async preview(tenantId: string, source: ImportSource): Promise<ImportReport> {
    const parsed = await this.parse(source);
    const { valid, errors } = await this.inspect(parsed, tenantId);
    return startReport(parsed, valid.length, errors);
  }

  async import(
    tenantId: string,
    actorId: string,
    viewer: PermissionHolder,
    source: ImportSource,
  ): Promise<ImportReport> {
    const parsed = await this.parse(source);
    const { valid, errors } = await this.inspect(parsed, tenantId);
    const report: ImportReport = {
      ...startReport(parsed, valid.length, errors),
      gstVerificationQueued: 0,
    };

    for (const item of valid) {
      let transporter: Awaited<ReturnType<TransporterService['create']>>;
      try {
        // No per-row penny drop: each IDfy bank check can take ~15s. Imported accounts stay
        // unverified until the transporter is next edited.
        transporter = await this.transporters.create(tenantId, actorId, viewer, item.input, {
          verifyBank: false,
          queueGstVerification: true,
        });
        report.created += 1;
      } catch (error) {
        errors.push({
          row: item.row,
          message: error instanceof Error ? error.message : 'Failed to create transporter',
        });
        continue;
      }
      if (transporter.gstin && transporter.gstVerificationStatus === 'pending') {
        const queued = await this.gstVerification.enqueue({
          tenantId,
          recordId: transporter.id,
          actorId,
        });
        if (queued) report.gstVerificationQueued! += 1;
      }
    }
    finishReport(report);

    await this.audit.log({
      tenantId,
      userId: actorId,
      action: 'TRANSPORTER_BULK_IMPORTED',
      resourceType: 'transporter',
      newData: {
        fileName: source.fileName,
        totalRows: report.total,
        created: report.created,
        failed: report.failed,
        gstVerificationQueued: report.gstVerificationQueued,
      },
    });
    return report;
  }

  private async parse(source: ImportSource): Promise<ParsedTransporterSheet> {
    try {
      return await parseTransporterSheet(source.buffer, source.fileType);
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : 'Invalid file');
    }
  }
}
