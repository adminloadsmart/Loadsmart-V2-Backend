import { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { API_VERSION_PREFIX } from '../../../shared/constants/api';
import { authenticated, errorContent, json, TAGS } from '../../../shared/openapi/core';
import { tripImportValidators } from './trip-import.validators';

const BASE = `${API_VERSION_PREFIX}/tracking`; // absolute path — must match its mount

export function registerTripImportOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: `${BASE}/trips/import/sample`,
    tags: [TAGS.LOADS],
    operationId: 'tracking.tripImportSample',
    ...authenticated(
      'Download the trips bulk-upload template (.xlsx): the columns the import reads, in the ' +
        'Create trip order, with an example row and an "Instructions" sheet.',
    ),
    responses: {
      200: {
        description: 'trips-bulk-upload-template.xlsx',
        content: {
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
            schema: { type: 'string', format: 'binary' },
          },
        },
      },
    },
  });
  registry.registerPath({
    method: 'post',
    path: `${BASE}/trips/import/preview`,
    tags: [TAGS.LOADS],
    operationId: 'tracking.previewTripImport',
    ...authenticated(
      'Bulk upload trips, step 1: reads an .xlsx/.csv (max 100 rows) and resolves every row ' +
        'without saving anything — the customer by name; Source / Destination from the masters by ' +
        'exact name, else searched on Google (match "new", saved to the master on import); the ' +
        'truck on VAHAN and the licence on SARATHI. Each row is ready, warning or invalid; ' +
        'ready / warning rows carry the `trip` to send to step 2.',
    ),
    request: {
      body: {
        content: {
          'multipart/form-data': {
            schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } },
          },
        },
      },
    },
    responses: {
      200: {
        description:
          '{ total, readyRows, warningRows, invalidRows, rows: [{ row, status, errors, warnings, trip }] }',
      },
      400: { description: 'Unreadable file, too many rows or a missing column', ...errorContent },
    },
  });
  registry.registerPath({
    method: 'post',
    path: `${BASE}/trips/import`,
    tags: [TAGS.LOADS],
    operationId: 'tracking.importTrips',
    ...authenticated(
      "Bulk upload trips, step 2: the confirmed rows (the preview's `trip`). New places are " +
        "saved to Loading points or the customer's delivery points with their pin and geofence, " +
        'then each trip is created on the tracking service (POST /trips) as the user. A failed ' +
        'row (e.g. the truck is already on a trip) does not stop the rest.',
    ),
    request: { body: json(tripImportValidators.importTrips.shape.body) },
    responses: {
      201: {
        description: '{ total, created, failed, newLoadingPoints, newDeliveryPoints, results }',
      },
      400: { description: 'Validation failed', ...errorContent },
    },
  });
}
