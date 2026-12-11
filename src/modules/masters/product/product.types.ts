export const PRODUCT_STATUSES = ['active', 'inactive'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

/** Add a Product → "Classification". */
export const PRODUCT_CLASSIFICATIONS = [
  'non_hazardous',
  'hazardous',
  'fragile',
  'perishable',
] as const;
export type ProductClassification = (typeof PRODUCT_CLASSIFICATIONS)[number];

export const PRODUCT_PACKAGINGS = [
  'bags',
  'drums',
  'pallets',
  'pieces',
  'boxes',
  'cartons',
  'tonnes',
  'bundles',
  'coils',
] as const;

export type ProductPackaging = (typeof PRODUCT_PACKAGINGS)[number];

/** How each suggested packaging reads in the pickers (GET /masters/products/packagings). */
export const PRODUCT_PACKAGING_LABELS: Record<ProductPackaging, string> = {
  bags: 'Bags',
  drums: 'Drums',
  pallets: 'Pallets',
  pieces: 'Pieces',
  boxes: 'Boxes',
  cartons: 'Cartons',
  tonnes: 'Loose (by tonne)',
  bundles: 'Bundles',
  coils: 'Coils',
};

/** Suggested "Unit" values (stored in billing_unit, which stays free text for older rows). */
export const PRODUCT_UNITS = ['MT', 'KG', 'QTL', 'PCS', 'LTR', 'CBM'] as const;

/** "Scale unit" for length × width × height, with its size in metres. */
export const PRODUCT_DIMENSION_UNITS = ['m', 'cm', 'ft', 'in'] as const;
export type ProductDimensionUnit = (typeof PRODUCT_DIMENSION_UNITS)[number];
export const METRES_PER_DIMENSION_UNIT: Record<ProductDimensionUnit, number> = {
  m: 1,
  cm: 0.01,
  ft: 0.3048,
  in: 0.0254,
};

export const CFT_PER_CBM = 35.3147;
