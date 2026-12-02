import { z } from 'zod';
import { TRIP_IMPORT_MAX_ROWS } from './trip-import.service';

const kind = z.enum(['loading_point', 'customer_address']);
const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);
const isoDateTime = z.string().datetime({ offset: true });

/** A trip end as the preview returned it: a master (re-checked against the tenant on import)
 *  or a Google result to save to the master. */
const place = z.discriminatedUnion('match', [
  z.object({
    kind,
    match: z.literal('master'),
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(255),
    address: z.string().trim().max(500),
    city: z.string().max(100).nullable(),
    lat: lat.nullable(),
    lng: lng.nullable(),
  }),
  z.object({
    kind,
    match: z.literal('new'),
    name: z.string().trim().min(1).max(200),
    address: z.string().trim().min(1).max(500),
    city: z.string().trim().min(1).max(100),
    state: z.string().trim().min(1).max(100),
    pinCode: z.string().regex(/^\d{6}$/),
    lat,
    lng,
    googlePlaceId: z.string().max(255).nullable(),
  }),
]);

/** One confirmed row: the preview's `trip`. */
const trip = z
  .object({
    customerId: z.string().uuid().optional(),
    customerName: z.string().trim().max(200).optional(),
    source: place,
    destination: place,
    vehicleNumber: z.string().regex(/^[A-Z0-9]{6,12}$/),
    driverPhone: z.string().regex(/^[6-9]\d{9}$/),
    lrNumber: z.string().trim().max(50).optional(),
    vahanStatus: z
      .enum(['verified', 'non_compliant', 'not_found', 'manual_review', 'unavailable'])
      .optional(),
    /** The RC photo uploaded on the review screen; required when VAHAN couldn't verify. */
    rcKey: z
      .string()
      .trim()
      .max(500)
      .refine((key) => key.startsWith('masters/vehicle/') && !key.includes('..'), 'Upload the RC')
      .optional(),
    loading: z.object({ reportingAt: isoDateTime.optional() }).optional(),
    delivery: z
      .discriminatedUnion('mode', [
        z.object({ mode: z.literal('reporting'), reportingAt: isoDateTime.optional() }),
        z.object({
          mode: z.literal('appointment'),
          appointmentId: z.string().trim().max(100).optional(),
          slotFrom: isoDateTime.optional(),
          slotTo: isoDateTime.optional(),
        }),
      ])
      .optional(),
    driver: z
      .object({
        licenceNumber: z.string().trim().max(30).optional(),
        dateOfBirth: z.string().date().optional(),
        name: z.string().trim().max(150).optional(),
        // A licence SARATHI couldn't confirm needs photos — not importable from a sheet.
        licenceStatus: z.enum(['verified', 'not_found', 'unavailable']).optional(),
      })
      .optional(),
    transporter: z
      .object({
        name: z.string().trim().max(200).optional(),
        phone: z.string().trim().max(20).optional(),
      })
      .optional(),
    ewayBill: z
      .object({ number: z.string().trim().min(1).max(30), validTill: isoDateTime.optional() })
      .optional(),
  })
  .refine(
    (value) =>
      !['not_found', 'manual_review', 'unavailable'].includes(value.vahanStatus ?? '') ||
      !!value.rcKey,
    { message: "Upload the RC: VAHAN couldn't verify this truck", path: ['rcKey'] },
  )
  .refine((value) => value.destination.kind !== 'customer_address' || !!value.customerId, {
    message: "A customer delivery point needs the trip's customer",
    path: ['destination'],
  });

export const tripImportValidators = {
  importTrips: z.object({
    body: z.object({ trips: z.array(trip).min(1).max(TRIP_IMPORT_MAX_ROWS) }),
  }),
};
