import { RequestHandler, Router } from 'express';
import { ADMIN_TEAM, PLATFORM_ADMIN_ROLE } from '../../shared/constants/roles';
import { AuthorizationError } from '../../shared/errors';
import { asyncHandler } from '../../shared/middleware/async-handler';
import { validate } from '../../shared/middleware/validate.middleware';
import { BlacklistController } from './blacklist.controller';
import { blacklistValidators as v } from './blacklist.validators';

/** Super Admin only — by role, so no granted permission opens it to another team. */
export const superAdminOnly: RequestHandler = (req, _res, next) => {
  if (![PLATFORM_ADMIN_ROLE, ADMIN_TEAM].includes(req.user?.role ?? '')) {
    throw new AuthorizationError('Only Super Admin can use the blacklist');
  }
  next();
};

/** /v1/loadsmart-ops/blacklist */
export function createBlacklistRoutes(c: BlacklistController): Router {
  const router = Router();
  router.use(superAdminOnly);
  router.get('/', asyncHandler(c.list));
  router.get('/reason-codes', asyncHandler(c.reasonCodes));
  router.get('/candidates', validate(v.candidates), asyncHandler(c.candidates));
  router.get('/truck', validate(v.truck), asyncHandler(c.truck));
  router.post('/', validate(v.create), asyncHandler(c.create));
  router.post('/:entryId/lift', validate(v.lift), asyncHandler(c.lift));
  return router;
}
