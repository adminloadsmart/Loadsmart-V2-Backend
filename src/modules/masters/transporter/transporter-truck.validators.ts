import { z } from 'zod';
import { rowsForTruckPick, TRANSPORTER_TRUCK_BODIES } from './transporter-truck.constants';

/** One truck type row; must be a combination the truck type list offers. The length is the
 *  list's own text ("22", "8-10"); a number from a sheet cell is read as that text. */
export const truckTypePick = z
  .object({
    bodyType: z.enum(TRANSPORTER_TRUCK_BODIES),
    capacityTons: z.number().positive().max(100),
    lengthFt: z.coerce.string().trim().min(1).max(20),
  })
  .strict()
  .refine(
    (row) =>
      rowsForTruckPick({
        body: row.bodyType,
        capacityTons: row.capacityTons,
        bodyLengthFt: row.lengthFt,
      }).length > 0,
    'Not a truck type we offer',
  );
/** A list of truck types (transporters, brokers): no repeats. */
export const truckTypePickList = z
  .array(truckTypePick)
  .max(20)
  .refine(
    (rows) =>
      new Set(rows.map((row) => `${row.bodyType}|${row.capacityTons}|${row.lengthFt}`)).size ===
      rows.length,
    'The same truck type is listed twice',
  );

/** The truck type steps' query: the body picked, then the tonnes picked. */
export const truckOptionsQuery = z.object({
  body: z.enum(TRANSPORTER_TRUCK_BODIES).optional(),
  capacityTons: z.coerce.number().positive().optional(),
});
