import { Request, Response } from 'express';
import { respond } from '../../shared/responses/respond';
import { BlacklistService } from './blacklist.service';
import { BlacklistCandidateType } from './blacklist.types';

export class BlacklistController {
  constructor(private readonly service: BlacklistService) {}

  list = async (_req: Request, res: Response) => respond(res, await this.service.list());

  reasonCodes = async (_req: Request, res: Response) =>
    respond(res, await this.service.reasonCodes());

  candidates = async (req: Request, res: Response) => {
    const { type } = req.validatedQuery as { type: BlacklistCandidateType };
    respond(res, await this.service.candidates(type));
  };

  truck = async (req: Request, res: Response) => {
    const { number } = req.validatedQuery as { number: string };
    respond(res, await this.service.truck(number));
  };

  create = async (req: Request, res: Response) =>
    respond(res, await this.service.create(req.user!.id, req.body), 201);

  lift = async (req: Request<{ entryId: string }>, res: Response) =>
    respond(res, await this.service.lift(req.user!.id, req.params.entryId, req.body.reason));
}
