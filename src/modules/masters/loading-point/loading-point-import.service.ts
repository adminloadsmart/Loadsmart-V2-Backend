import { ValidationError } from '../../../shared/errors';
import { PermissionHolder } from '../../../shared/middleware/require-permission.middleware';
import { ImportReport } from '../../../shared/import/report';
import { importRows } from '../../../shared/import/run';
import { ImportSource } from '../../../shared/import/upload';
import { AuditService } from '../../audit/audit.service';
import { loadingPointValidators } from './loading-point.validators';
import { LoadingPointService } from './loading-point.service';
import { CreateLoadingPointInput } from './loading-point.interface';
import { LoadingPointRepository } from './loading-point.repository';
import { parseLoadingPointSheet, ParsedLoadingPointSheet } from './loading-point-import.mapper';
import { IMPORT_COLUMNS } from './loading-point-import.columns';
import { AddressPinLookup, PIN_MISMATCH_KM, pinFarFromArea } from '../../places/address-pin';

const naturalKey = (input: CreateLoadingPointInput) =>
  `${input.title.trim().toLowerCase()}|${input.pinCode.trim()}`;

/** Settings → Loading Points "Bulk Upload": rows validated like POST /masters/loading-points,
 *  deduped on Title + PIN (in the file and against existing points), created one by one. */
export class LoadingPointImportService {
  constructor(
    private readonly loadingPoints: LoadingPointService,
    private readonly repository: Pick<LoadingPointRepository, 'findByTitleAndPin'>,
    private readonly audit: AuditService,
    private readonly pinLookup?: AddressPinLookup,
  ) {}

  async import(
    tenantId: string,
    actorId: string,
    actor: PermissionHolder,
    source: ImportSource,
  ): Promise<ImportReport> {
    const parsed = await this.parse(source);
    const report = await importRows(parsed, {
      columns: IMPORT_COLUMNS,
      schema: loadingPointValidators.create.shape.body,
      duplicateKey: naturalKey,
      duplicateError: {
        field: 'Title',
        message: 'Duplicate Title + PIN — already used by an earlier row in this file',
      },
      check: async (input) => {
        if (await this.repository.findByTitleAndPin(tenantId, input.title, input.pinCode)) {
          return {
            field: 'Title',
            message: `A loading point "${input.title}" with PIN ${input.pinCode} already exists`,
          };
        }
        return this.checkPin(input);
      },
      create: (input) => this.loadingPoints.create(tenantId, actorId, actor, input),
    });

    await this.audit.log({
      tenantId,
      userId: actorId,
      action: 'LOADING_POINT_BULK_IMPORTED',
      resourceType: 'loading_point',
      newData: {
        fileName: source.fileName,
        totalRows: report.total,
        created: report.created,
        failed: report.failed,
      },
    });
    return report;
  }

  /** U36: a map pin far from the row's city / PIN would put the geofence (and tracking's arrival)
   *  in the wrong place — the row is rejected so the coordinates can be fixed or left blank (the
   *  address is then pinned from the city and PIN). */
  private async checkPin(input: CreateLoadingPointInput) {
    if (input.latitude == null || input.longitude == null) return null;
    const km = await pinFarFromArea(
      this.pinLookup,
      { latitude: input.latitude, longitude: input.longitude },
      input,
    );
    return km === null
      ? null
      : {
          field: 'Latitude',
          message: `The map pin is about ${km} km from ${input.city} ${input.pinCode} (more than ${PIN_MISMATCH_KM} km). Fix Latitude/Longitude, or leave them blank to pin the address.`,
        };
  }

  private async parse(source: ImportSource): Promise<ParsedLoadingPointSheet> {
    try {
      return await parseLoadingPointSheet(source.buffer, source.fileType);
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : 'Invalid file');
    }
  }
}
