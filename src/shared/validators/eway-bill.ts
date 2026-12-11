import { z } from 'zod';

/** An e-way bill's "valid till": a date still ahead. A bill that has already expired can't move
 *  goods, so it is never accepted as the load's validity. */
export const ewayValidTillSchema = z.coerce.date().refine((date) => date.getTime() > Date.now(), {
  message: 'The e-way bill validity must be in the future',
});
