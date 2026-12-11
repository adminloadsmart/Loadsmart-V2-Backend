import { z } from 'zod';
import { paginationQuery } from '../../../shared/validators/pagination';
import { isoDateSchema } from '../../../shared/utils/date';
import {
  CONTRACT_BILLING_UNITS,
  CONTRACT_DISPLAY_STATUSES,
  CONTRACT_MAX_PRIORITY,
  CONTRACT_SORT_FIELDS,
} from './contract.types';
import { archivedQuery } from '../../../shared/archive/archive-filter';
import { truckTypePick } from '../transporter/transporter-truck.validators';
import {
  rowsForTruckPick,
  TRANSPORTER_TRUCK_BODIES,
} from '../transporter/transporter-truck.constants';

const uuid = z.string().uuid();
const place = z.string().trim().min(1).max(100);
const params = z.object({ contractId: uuid });

const lane = {
  sourceCity: place,
  sourceState: place,
  destinationCity: place,
  destinationState: place,
};

const fields = {
  transporterId: uuid,
  ...lane,
  truckType: truckTypePick,
  agreedRate: z.number().positive().max(100_000_000),
  billingUnit: z.enum(CONTRACT_BILLING_UNITS),
  validFrom: isoDateSchema,
  validTo: isoDateSchema,
  priority: z.number().int().min(1).max(CONTRACT_MAX_PRIORITY),
  sharePercentage: z.number().min(0).max(100).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
};

const validityOrder = (value: { validFrom?: string; validTo?: string }) =>
  !value.validFrom || !value.validTo || value.validTo >= value.validFrom;
const VALIDITY_MESSAGE = 'Expiry date must not be before the valid-from date';

const listFilters = {
  search: z.string().trim().min(1).optional(),
  status: z.enum(CONTRACT_DISPLAY_STATUSES).optional(),
  transporterId: uuid.optional(),
  sortBy: z.enum(CONTRACT_SORT_FIELDS).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
  archived: archivedQuery,
};

/** One bulk-upload row — the transporter is named by the template's dropdown value
 *  ("TRP-0001 · ABC Logistics"), or by code, GSTIN or exact name. Held to the Add Contract form:
 *  transporter, both ends of the lane (city and state), truck type (body, tonnes, feet), rate and
 *  both dates are mandatory, and the expiry must be after the valid-from date. Billing unit and priority default as on the form
 *  (per ton, P1) when left blank. */
export const contractImportRowSchema = z
  .object({
    transporter: z.string().trim().min(1).optional(),
    transporterCode: z.string().trim().min(1).optional(),
    transporterGstin: z.string().trim().min(1).optional(),
    transporterName: z.string().trim().min(1).optional(),
    ...lane,
    truckBody: z.enum(TRANSPORTER_TRUCK_BODIES),
    truckCapacityTons: z.number().positive().max(100),
    truckLengthFt: z.coerce.string().trim().min(1).max(20),
    agreedRate: fields.agreedRate,
    billingUnit: fields.billingUnit.default('per_ton'),
    validFrom: isoDateSchema,
    validTo: isoDateSchema,
    priority: fields.priority.default(1),
    sharePercentage: fields.sharePercentage,
    notes: fields.notes,
  })
  .strict()
  .refine(
    (row) =>
      rowsForTruckPick({
        body: row.truckBody,
        capacityTons: row.truckCapacityTons,
        bodyLengthFt: row.truckLengthFt,
      }).length > 0,
    { message: 'Not a truck type we offer', path: ['truckLengthFt'] },
  )
  .refine((row) => row.validTo > row.validFrom, {
    message: 'Expiry date must be after the valid-from date',
    path: ['validTo'],
  })
  .refine(
    (row) => row.transporter || row.transporterCode || row.transporterGstin || row.transporterName,
    { message: 'Transporter is required', path: ['transporter'] },
  );

export const contractValidators = {
  create: z.object({ body: z.object(fields).strict().refine(validityOrder, VALIDITY_MESSAGE) }),
  update: z.object({
    params,
    body: z
      .object(fields)
      .partial()
      .strict()
      .refine((value) => Object.keys(value).length > 0, 'At least one field is required')
      .refine(validityOrder, VALIDITY_MESSAGE),
  }),
  list: z.object({ query: paginationQuery.extend(listFilters) }),
  export: z.object({ query: z.object(listFilters) }),
  get: z.object({ params }),
  delete: z.object({ params }),
  restore: z.object({ params }),
  laneAllocation: z.object({
    query: z.object({
      ...lane,
      excludeContractId: uuid.optional(),
      truckBody: z.enum(TRANSPORTER_TRUCK_BODIES).optional(),
      truckCapacityTons: z.coerce.number().positive().optional(),
      truckLengthFt: z.string().trim().min(1).max(20).optional(),
    }),
  }),
};
