import { Request, Response } from 'express';
import { respond } from '../../../shared/responses/respond';
import { requireTenantId } from '../../../shared/middleware/require-tenant.middleware';
import { sendCsv } from '../../../shared/utils/csv';
import { ListTransportersInput } from './transporter.interface';
import { TransporterStatus } from './transporter.types';
import { TransporterService } from './transporter.service';
import { transporterTruckOptions, TransporterTruckBody } from './transporter-truck.constants';

export class TransporterController {
  constructor(private readonly transporterService: TransporterService) {}

  createTransporter = async (req: Request, res: Response) =>
    respond(
      res,
      await this.transporterService.create(requireTenantId(req), req.user!.id, req.user!, req.body),
      201,
    );
  listTransporters = async (req: Request, res: Response) =>
    respond(
      res,
      await this.transporterService.list(
        requireTenantId(req),
        req.user!,
        req.validatedQuery as ListTransportersInput,
      ),
    );
  exportTransporters = async (req: Request, res: Response) =>
    sendCsv(
      res,
      'transporters',
      await this.transporterService.export(
        requireTenantId(req),
        req.user!,
        req.validatedQuery as Omit<ListTransportersInput, 'page' | 'limit'>,
      ),
    );
  listTransporterLoads = async (req: Request, res: Response) =>
    respond(
      res,
      await this.transporterService.listLoads(
        requireTenantId(req),
        String(req.params.transporterId),
        req.validatedQuery as { page: number; limit: number },
      ),
    );
  transporterUsage = async (req: Request, res: Response) =>
    respond(
      res,
      await this.transporterService.usageOf(requireTenantId(req), String(req.params.transporterId)),
    );
  updateTransporterStatus = async (req: Request, res: Response) =>
    respond(
      res,
      await this.transporterService.updateStatus(
        requireTenantId(req),
        req.user!.id,
        req.user!,
        String(req.params.transporterId),
        (req.body as { status: TransporterStatus }).status,
      ),
    );
  /** Add Transporter's truck type steps: body, tonnes, length. */
  truckOptions = async (req: Request, res: Response) =>
    respond(
      res,
      transporterTruckOptions(
        req.validatedQuery as { body?: TransporterTruckBody; capacityTons?: number },
      ),
    );
  getTransporter = async (req: Request, res: Response) =>
    respond(
      res,
      await this.transporterService.get(
        requireTenantId(req),
        req.user!,
        String(req.params.transporterId),
      ),
    );
  updateTransporter = async (req: Request, res: Response) =>
    respond(
      res,
      await this.transporterService.update(
        requireTenantId(req),
        req.user!.id,
        req.user!,
        String(req.params.transporterId),
        req.body,
      ),
    );
  deleteTransporter = async (req: Request, res: Response) => {
    await this.transporterService.delete(
      requireTenantId(req),
      req.user!.id,
      String(req.params.transporterId),
    );
    respond(res, { success: true });
  };
  restoreTransporter = async (req: Request, res: Response) =>
    respond(
      res,
      await this.transporterService.restore(
        requireTenantId(req),
        req.user!.id,
        req.user!,
        String(req.params.transporterId),
      ),
    );
}
