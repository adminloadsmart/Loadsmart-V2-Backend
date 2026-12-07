import {
  pickerTruckTypeName,
  TRUCK_TYPE_PICKER_ROWS,
  TruckTypePickerRow,
} from '../vehicle/truck-type-picker.constants';

/**
 * The truck type bodies Add Transporter and Post a Load offer: the interim truck types sheet's
 * "app bodies". Unlike Add Truck (open / closed, then tyres or axle) there is no tyre step: the
 * axle containers are bodies of their own, then tonnes, then length.
 */
export const TRANSPORTER_TRUCK_BODIES = [
  'open',
  'closed',
  'single_axle',
  'multi_axle',
  'triple_axle',
] as const;
export type TransporterTruckBody = (typeof TRANSPORTER_TRUCK_BODIES)[number];

export const TRANSPORTER_TRUCK_BODY_LABELS: Record<TransporterTruckBody, string> = {
  open: 'Open',
  closed: 'Closed',
  single_axle: 'Single axle',
  multi_axle: 'Multi axle',
  triple_axle: 'Triple axle',
};

/** Which rows of the truck type list (TRUCK_TYPE_PICKER_ROWS) a transporter body covers. Closed
 *  is the containers with a tyre count; the 32 ft containers go by their axle. */
const COVERS: Record<TransporterTruckBody, (row: TruckTypePickerRow) => boolean> = {
  open: (row) => row.body === 'open',
  closed: (row) => row.body === 'closed' && typeof row.wheel === 'number',
  single_axle: (row) =>
    row.wheel === 'sxl' || row.wheel === 'sxl_hc_9_5' || row.wheel === 'sxl_hc_10',
  multi_axle: (row) => row.wheel === 'mxl',
  triple_axle: (row) => row.wheel === 'txl',
};

export function rowsForTransporterBody(body: TransporterTruckBody): TruckTypePickerRow[] {
  return TRUCK_TYPE_PICKER_ROWS.filter(COVERS[body]);
}

/** One of a transporter's truck types, as stored and sent: e.g. Multi axle · 18 T · "32" ft
 *  (the length as the truck type list writes it, so "8-10" stays a range). */
export interface TransporterTruckType {
  bodyType: TransporterTruckBody;
  capacityTons: number;
  lengthFt: string;
}

/** A truck type picked without tyres: body, tonnes, length. */
export interface BodyTruckPick {
  body: TransporterTruckBody;
  capacityTons: number;
  bodyLengthFt: string;
}

/** The rows of the truck type list a pick stands for. Usually one; Open 35 T 30 ft (16 or 18
 *  tyre) and Single axle 9.5 T 32 ft (two heights) are two. Empty when the list doesn't offer it. */
export function rowsForTruckPick(pick: BodyTruckPick): TruckTypePickerRow[] {
  return rowsForTransporterBody(pick.body).filter(
    (row) =>
      row.capacityTons === pick.capacityTons && row.bodyLengthsFt.includes(pick.bodyLengthFt),
  );
}

/** "Multi axle · 18 T · 32 ft": the one way a truck type is shown everywhere (Post a Load, the
 *  load page, Own fleet, transporters, brokers, admin). Tyres are left out: Post a Load doesn't
 *  ask for them. */
export function bodyTruckPickLabel(pick: BodyTruckPick): string {
  return `${TRANSPORTER_TRUCK_BODY_LABELS[pick.body]} · ${Number(pick.capacityTons)} T · ${pick.bodyLengthFt} ft`;
}

/** A saved truck type list (transporter, broker) as its common labels, in order. */
export function truckTypeListLabels(list: readonly TransporterTruckType[] | null | undefined) {
  return (list ?? []).map((row) =>
    bodyTruckPickLabel({
      body: row.bodyType,
      capacityTons: row.capacityTons,
      bodyLengthFt: row.lengthFt,
    }),
  );
}

/** The body a row of the truck type list is picked under without tyres. */
function transporterBodyOf(row: TruckTypePickerRow): TransporterTruckBody {
  return TRANSPORTER_TRUCK_BODIES.find((body) => COVERS[body](row)) ?? 'open';
}

/** Saved truck type name ("Open Body · 6 tyre · 12T · 20ft") → its common label. */
const LABEL_BY_TRUCK_TYPE_NAME = new Map(
  TRUCK_TYPE_PICKER_ROWS.flatMap((row) =>
    row.bodyLengthsFt.map(
      (bodyLengthFt) =>
        [
          pickerTruckTypeName(row, bodyLengthFt),
          bodyTruckPickLabel({
            body: transporterBodyOf(row),
            capacityTons: row.capacityTons,
            bodyLengthFt,
          }),
        ] as const,
    ),
  ),
);

/** How a saved truck type is shown: "Open · 12 T · 20 ft" for a type from the truck type list
 *  (its stored name, which spells out tyres, stays as it is: it is the type's key). A name typed
 *  in Settings → Truck Types is shown as typed. */
export function truckTypeDisplayLabel(name: string): string;
export function truckTypeDisplayLabel(name: string | null | undefined): string | null;
export function truckTypeDisplayLabel(name: string | null | undefined): string | null {
  if (!name) return name ?? null;
  return LABEL_BY_TRUCK_TYPE_NAME.get(name) ?? name;
}

/** The Add Transporter truck type steps: body, then the tonnes that body comes in, then the
 *  lengths for that tonnage. Each step lists only what is left after the earlier picks. */
export function transporterTruckOptions(filters: {
  body?: TransporterTruckBody;
  capacityTons?: number;
}) {
  const byBody = filters.body ? rowsForTransporterBody(filters.body) : [];
  const byTonnes = byBody.filter(
    (row) => filters.capacityTons === undefined || row.capacityTons === filters.capacityTons,
  );
  const distinct = <T>(values: T[]) => [...new Set(values)];
  return {
    bodies: TRANSPORTER_TRUCK_BODIES.map((value) => ({
      value,
      label: TRANSPORTER_TRUCK_BODY_LABELS[value],
    })),
    capacities: distinct(byBody.map((row) => row.capacityTons)).sort((a, b) => a - b),
    lengthsFt:
      filters.capacityTons === undefined
        ? []
        : distinct(byTonnes.flatMap((row) => [...row.bodyLengthsFt])).sort(
            (a, b) => parseFloat(a) - parseFloat(b),
          ),
  };
}
