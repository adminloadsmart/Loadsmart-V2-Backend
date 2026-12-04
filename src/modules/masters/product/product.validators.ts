import { z } from 'zod';
import { humanName } from '../../../shared/validators/name';
import { paginationQuery } from '../../../shared/validators/pagination';
import {
  PRODUCT_CLASSIFICATIONS,
  PRODUCT_DIMENSION_UNITS,
  PRODUCT_INPUT_CONVERSION_MODELS,
  PRODUCT_STATUSES,
} from './product.types';
import { archivedQuery } from '../../../shared/archive/archive-filter';
import { packagingSchema } from './product-packaging';

const uuid = z.string().uuid();
const fields = {
  productDetails: humanName(255, "Enter the product's name, not a record id"),
  hsnCode: z
    .string()
    .trim()
    .regex(/^\d{4,8}$/, 'HSN code must contain 4 to 8 digits'),
  packaging: packagingSchema,
  invoiceValue: z.number().nonnegative(),
  standardRate: z.number().nonnegative(),
  billingUnit: z.string().trim().max(30),
  dimensions: z.string().trim().max(100),
  weight: z.number().nonnegative(),
  weightUnit: z.string().trim().max(30),
  length: z.number().positive().max(100000),
  width: z.number().positive().max(100000),
  height: z.number().positive().max(100000),
  dimensionUnit: z.enum(PRODUCT_DIMENSION_UNITS),
  conversionModel: z.enum(PRODUCT_INPUT_CONVERSION_MODELS, {
    message: 'Only Surface / Road (1:4000) — Loadsmart moves goods by road',
  }),
  /** e.g. "Long Products" — Shipper Analytics' Business unit. */
  businessUnit: z.string().trim().min(1).max(80),
  notes: z.string().trim().max(2000),
};
const SIDES = ['length', 'width', 'height'] as const;
const DIMENSIONS_TOGETHER = 'Enter length, width and height together — or leave all three blank';

/**
 * U39 / U58: a product's size is all three sides or none — a length alone gives no volume (and
 * no volumetric weight). On an update, sending any side means sending all three (numbers, or all
 * null to clear them). The error lands on each missing side, so an upload row names its columns.
 */
function sidesTogether(data: Record<string, unknown>, ctx: z.RefinementCtx, update = false) {
  const sent = SIDES.filter((side) => (update ? side in data : data[side] != null));
  if (sent.length === 0 || sent.length === SIDES.length) {
    if (update && sent.length === SIDES.length) {
      const cleared = SIDES.filter((side) => data[side] === null).length;
      if (cleared !== 0 && cleared !== SIDES.length) {
        for (const side of SIDES.filter((key) => data[key] === null)) {
          ctx.addIssue({ code: 'custom', path: [side], message: DIMENSIONS_TOGETHER });
        }
      }
    }
    return;
  }
  for (const side of SIDES.filter((key) => !sent.includes(key))) {
    ctx.addIssue({ code: 'custom', path: [side], message: DIMENSIONS_TOGETHER });
  }
}

const subItem = z.object({ name: z.string().trim().min(1).max(255) }).strict();
const params = z.object({ productId: uuid });
export const productValidators = {
  list: z.object({
    query: paginationQuery.extend({
      search: z.string().trim().min(1).optional(),
      status: z.enum(PRODUCT_STATUSES).optional(),
      archived: archivedQuery,
    }),
  }),
  get: z.object({ params }),
  export: z.object({
    query: z.object({
      search: z.string().trim().min(1).optional(),
      status: z.enum(PRODUCT_STATUSES).optional(),
      archived: archivedQuery,
    }),
  }),
  create: z.object({
    body: z
      .object({
        productDetails: fields.productDetails,
        hsnCode: fields.hsnCode.optional(),
        packaging: fields.packaging.optional(),
        invoiceValue: fields.invoiceValue.optional(),
        standardRate: fields.standardRate.optional(),
        billingUnit: fields.billingUnit.optional(),
        dimensions: fields.dimensions.optional(),
        weight: fields.weight.optional(),
        weightUnit: fields.weightUnit.optional(),
        classification: z.enum(PRODUCT_CLASSIFICATIONS).optional(),
        length: fields.length.optional(),
        width: fields.width.optional(),
        height: fields.height.optional(),
        dimensionUnit: fields.dimensionUnit.optional(),
        conversionModel: fields.conversionModel.optional(),
        businessUnit: fields.businessUnit.optional(),
        notes: fields.notes.optional(),
        subItems: z.array(subItem).max(100).optional(),
      })
      .strict()
      .superRefine((data, ctx) => sidesTogether(data, ctx)),
  }),
  update: z.object({
    params,
    body: z
      .object({
        ...Object.fromEntries(
          Object.entries(fields).map(([key, value]) => [key, value.nullable().optional()]),
        ),
        classification: z.enum(PRODUCT_CLASSIFICATIONS).optional(),
        status: z.enum(PRODUCT_STATUSES).optional(),
        subItems: z
          .object({
            add: z.array(subItem).max(100).optional(),
            update: z
              .array(z.object({ id: uuid, name: z.string().trim().min(1).max(255) }))
              .max(100)
              .optional(),
            remove: z.array(uuid).max(100).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .refine((data) => Object.keys(data).length > 0, 'At least one field is required')
      .superRefine((data, ctx) => sidesTogether(data, ctx, true)),
  }),
  delete: z.object({ params }),
  restore: z.object({ params }),
  status: z.object({ params, body: z.object({ status: z.enum(PRODUCT_STATUSES) }).strict() }),
};
