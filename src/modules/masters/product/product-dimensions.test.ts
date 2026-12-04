import { describe, expect, it } from 'vitest';
import { TEMPLATE_COLUMNS } from './product-import.columns';
import { productValidators } from './product.validators';

const create = (body: Record<string, unknown>) =>
  productValidators.create.safeParse({ body: { productDetails: 'Steel Rods', ...body } });
const update = (body: Record<string, unknown>) =>
  productValidators.update.safeParse({
    params: { productId: '0b7c2f0e-9a8c-4c1e-9f4a-1d2b3c4d5e6f' },
    body,
  });
const failedSides = (result: ReturnType<typeof create> | ReturnType<typeof update>) =>
  result.success ? [] : result.error.issues.map((issue) => issue.path.at(-1));

describe('a product size is all three sides or none (U39)', () => {
  it('accepts all three, or none', () => {
    expect(create({ length: 6, width: 0.5, height: 0.5, dimensionUnit: 'm' }).success).toBe(true);
    expect(create({}).success).toBe(true);
  });

  it('refuses a length alone, naming the missing sides', () => {
    expect(failedSides(create({ length: 6 }))).toEqual(['width', 'height']);
  });

  it('on an update, wants all three sides together — or all cleared', () => {
    expect(failedSides(update({ length: 7 }))).toEqual(['width', 'height']);
    expect(update({ length: 7, width: 1, height: 1 }).success).toBe(true);
    expect(update({ length: null, width: null, height: null }).success).toBe(true);
    expect(failedSides(update({ length: null, width: 1, height: 1 }))).toEqual(['length']);
    expect(update({ notes: 'x' }).success).toBe(true);
  });
});

describe('road freight only (U39)', () => {
  it('no longer takes the air conversion model', () => {
    expect(create({ conversionModel: 'express_air' }).success).toBe(false);
    expect(create({ conversionModel: 'surface_road' }).success).toBe(true);
  });

  it('has no Conversion Model column in the template', () => {
    expect(TEMPLATE_COLUMNS.some((column) => column.key === 'conversionModel')).toBe(false);
  });
});
