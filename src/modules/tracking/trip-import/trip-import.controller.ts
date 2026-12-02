import { Request, Response } from 'express';
import { requireTenantId } from '../../../shared/middleware/require-tenant.middleware';
import { importSource, sendXlsx } from '../../../shared/import/upload';
import { respond } from '../../../shared/responses/respond';
import { TRIP_IMPORT_SAMPLE_FILENAME, TripImportService } from './trip-import.service';
import { TripImportTrip } from './trip-import.types';

export class TripImportController {
  constructor(private readonly service: TripImportService) {}

  sample = async (_req: Request, res: Response) =>
    sendXlsx(res, TRIP_IMPORT_SAMPLE_FILENAME, await this.service.sample());

  preview = async (req: Request, res: Response) =>
    respond(res, await this.service.preview(requireTenantId(req), importSource(req.file!)));

  import = async (req: Request, res: Response) =>
    respond(
      res,
      await this.service.import(
        requireTenantId(req),
        { id: req.user!.id, permissions: req.user!.permissions },
        req.body.trips as TripImportTrip[],
      ),
      201,
    );
}
