import { z } from 'zod';

const ID_SHAPED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A free-text name (product, commodity) — refuses a record id sent where the name belongs
 *  (a picker posting the option's id as typed text saved products named by their UUID). */
export const humanName = (max: number, message = 'Enter a name, not a record id') =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !ID_SHAPED.test(value), message);
