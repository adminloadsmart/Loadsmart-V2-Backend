import { Router } from 'express';
import { env } from '../../../config/env';
import { importUpload, requireImportFile } from '../../../shared/import/upload';
import { asyncHandler } from '../../../shared/middleware/async-handler';
import { createIpRateLimit } from '../../../shared/middleware/rate-limit.middleware';
import { validate } from '../../../shared/middleware/validate.middleware';
import { TripImportController } from './trip-import.controller';
import { tripImportValidators } from './trip-import.validators';

/** Tracking → "Bulk upload trips", mounted under /tracking. Same access as Create trip (any seat
 *  of the organization; the tracking service takes POST /trips from every tenant user). */
export function createTripImportRoutes(controller: TripImportController): Router {
  const router = Router();
  router.get('/trips/import/sample', asyncHandler(controller.sample));
  // Step 1: reads the sheet and runs a Google search, VAHAN and SARATHI per row — saves nothing.
  // Throttled like the driver import's preview, since every row is a paid lookup.
  router.post(
    '/trips/import/preview',
    createIpRateLimit({
      keyPrefix: 'trip-import-preview',
      limit: env.driverVerifyDlRateLimitMax,
      windowSeconds: env.driverVerifyDlRateLimitWindowSeconds,
    }),
    importUpload,
    requireImportFile,
    asyncHandler(controller.preview),
  );
  // Step 2: saves the new places to the masters and creates the confirmed trips.
  router.post(
    '/trips/import',
    validate(tripImportValidators.importTrips),
    asyncHandler(controller.import),
  );
  return router;
}
