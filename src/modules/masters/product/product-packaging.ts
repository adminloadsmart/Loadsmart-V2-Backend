import { z } from 'zod';
import { PRODUCT_PACKAGING_LABELS, PRODUCT_PACKAGINGS } from './product.types';

/** products.packaging is varchar(30) (load_postings.packaging is wider). */
export const PACKAGING_MAX_LENGTH = 30;

/**
 * Packaging — one of the suggested PRODUCT_PACKAGINGS, or the shipper's own ("+ Add packaging"
 * in Add a Product and Post a Load). A value that names a suggested one in any case ("Bags") is
 * stored as its slug ('bags'), so the lists and filters keep one spelling.
 */
export const packagingSchema = z
  .string()
  .trim()
  .min(1)
  .max(PACKAGING_MAX_LENGTH)
  .transform((value) => {
    const slug = value.toLowerCase();
    return (PRODUCT_PACKAGINGS as readonly string[]).includes(slug) ? slug : value;
  });

/** One packaging in the pickers: a suggested one, or a shipper's own already in use. */
export interface PackagingOption {
  value: string;
  label: string;
  suggested: boolean;
}

/** The suggested packagings in their fixed order, then the shipper's own A–Z (case-insensitively
 *  de-duplicated; a value naming a suggested one is that one). */
export function packagingOptions(inUse: readonly string[]): PackagingOption[] {
  const suggested = PRODUCT_PACKAGINGS.map((value) => ({
    value,
    label: PRODUCT_PACKAGING_LABELS[value],
    suggested: true,
  }));
  const seen = new Set<string>(PRODUCT_PACKAGINGS);
  const own: PackagingOption[] = [];
  for (const raw of inUse) {
    const value = raw.trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    own.push({ value, label: value, suggested: false });
  }
  own.sort((a, b) => a.label.localeCompare(b.label));
  return [...suggested, ...own];
}
