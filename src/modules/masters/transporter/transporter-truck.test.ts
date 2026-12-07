import { describe, expect, it } from 'vitest';
import {
  bodyTruckPickLabel,
  rowsForTransporterBody,
  rowsForTruckPick,
  transporterTruckOptions,
  truckTypeDisplayLabel,
} from './transporter-truck.constants';
import { currentTruckPick } from '../../loads/load-posting/utils/load-posting.types';
import { formatTruckType } from '../../messaging/integration/offer-formatting';
import { transporterValidators } from './transporter.validators';
import { TEMPLATE_COLUMNS } from './transporter-import.columns';
import {
  pickerTruckTypeName,
  TRUCK_TYPE_PICKER_ROWS,
} from '../vehicle/truck-type-picker.constants';

describe('Add Transporter truck type options', () => {
  it('offers the five app bodies and nothing else until a body is picked', () => {
    expect(transporterTruckOptions({})).toEqual({
      bodies: [
        { value: 'open', label: 'Open' },
        { value: 'closed', label: 'Closed' },
        { value: 'single_axle', label: 'Single axle' },
        { value: 'multi_axle', label: 'Multi axle' },
        { value: 'triple_axle', label: 'Triple axle' },
      ],
      capacities: [],
      lengthsFt: [],
    });
  });

  it('gives a single axle its tonnes, then 32 ft', () => {
    expect(transporterTruckOptions({ body: 'single_axle' }).capacities).toEqual([
      7, 7.5, 8.5, 9, 9.5,
    ]);
    expect(transporterTruckOptions({ body: 'single_axle', capacityTons: 9.5 }).lengthsFt).toEqual([
      '32',
    ]);
  });

  it('keeps the axle containers out of Closed', () => {
    expect(rowsForTransporterBody('closed').every((row) => typeof row.wheel === 'number')).toBe(
      true,
    );
    expect(transporterTruckOptions({ body: 'closed', capacityTons: 9 }).lengthsFt).toEqual([
      '22',
      '24',
      '34',
    ]);
  });

  it('covers every row of the truck type list exactly once', () => {
    const bodies = ['open', 'closed', 'single_axle', 'multi_axle', 'triple_axle'] as const;
    const covered = bodies.flatMap((body) => rowsForTransporterBody(body));
    expect(covered).toHaveLength(TRUCK_TYPE_PICKER_ROWS.length);
    expect(new Set(covered).size).toBe(TRUCK_TYPE_PICKER_ROWS.length);
  });
});

describe('Post a Load truck picks (no tyre step)', () => {
  it('maps a pick to its rows; the two ambiguous ones to both', () => {
    expect(
      rowsForTruckPick({ body: 'multi_axle', capacityTons: 18, bodyLengthFt: '32' }),
    ).toHaveLength(1);
    expect(
      rowsForTruckPick({ body: 'open', capacityTons: 35, bodyLengthFt: '30' }).map((r) => r.wheel),
    ).toEqual([16, 18]);
    expect(rowsForTruckPick({ body: 'closed', capacityTons: 18, bodyLengthFt: '32' })).toEqual([]);
  });

  it("reads an older stored pick with tyres in today's shape", () => {
    expect(
      currentTruckPick({ body: 'closed', wheel: 'mxl', capacityTons: 18, bodyLengthFt: '32' }),
    ).toEqual({
      body: 'multi_axle',
      capacityTons: 18,
      bodyLengthFt: '32',
    });
    expect(
      currentTruckPick({ body: 'open', wheel: 10, capacityTons: 18, bodyLengthFt: '24' }),
    ).toEqual({
      body: 'open',
      capacityTons: 18,
      bodyLengthFt: '24',
    });
  });

  it('writes the WhatsApp truck type without tyres', () => {
    expect(formatTruckType({ body: 'multi_axle', capacityTons: 18, bodyLengthFt: '32' }, '')).toBe(
      '32 ft multi axle container, 18 t',
    );
    expect(bodyTruckPickLabel({ body: 'single_axle', capacityTons: 9.5, bodyLengthFt: '32' })).toBe(
      'Single axle · 9.5 T · 32 ft',
    );
  });
});

describe('a transporter runs several truck types', () => {
  const create = transporterValidators.createTransporter.shape.body;
  const base = { name: 'ABC Logistics', phone: '9876500011' };

  it('takes a list, each row from the truck type list, a sheet number read as its text', () => {
    const parsed = create.parse({
      ...base,
      truckTypes: [
        { bodyType: 'open', capacityTons: 16, lengthFt: 22 },
        { bodyType: 'multi_axle', capacityTons: 18, lengthFt: '32' },
      ],
    });
    expect(parsed.truckTypes).toEqual([
      { bodyType: 'open', capacityTons: 16, lengthFt: '22' },
      { bodyType: 'multi_axle', capacityTons: 18, lengthFt: '32' },
    ]);
  });

  it('refuses a combination the list does not offer, and the same truck type twice', () => {
    expect(
      create.safeParse({
        ...base,
        truckTypes: [{ bodyType: 'closed', capacityTons: 18, lengthFt: '32' }],
      }).success,
    ).toBe(false);
    const twice = { bodyType: 'open', capacityTons: 16, lengthFt: '22' };
    expect(create.safeParse({ ...base, truckTypes: [twice, twice] }).success).toBe(false);
  });

  it('gives the bulk template Truck 1–3 groups; Truck 1 still reads the old single headers', () => {
    const truckHeaders = TEMPLATE_COLUMNS.filter(
      (column) => 'group' in column.target && column.target.group === 'truckTypes',
    ).map((column) => column.header);
    expect(truckHeaders).toEqual([
      'Truck 1 Body',
      'Truck 1 Tonnes',
      'Truck 1 Length (ft)',
      'Truck 2 Body',
      'Truck 2 Tonnes',
      'Truck 2 Length (ft)',
      'Truck 3 Body',
      'Truck 3 Tonnes',
      'Truck 3 Length (ft)',
    ]);
    expect(TEMPLATE_COLUMNS.some((column) => /wheel|tyre/i.test(column.header))).toBe(false);
    const first = TEMPLATE_COLUMNS.find((column) => column.header === 'Truck 1 Body');
    expect(first?.aliases).toContain('truckbody');
  });
});

describe('one truck type label everywhere', () => {
  it('shows a saved truck type as body · tonnes · length, without tyres', () => {
    expect(truckTypeDisplayLabel('Open Body · 6 tyre · 12T · 20ft')).toBe('Open · 12 T · 20 ft');
    expect(truckTypeDisplayLabel('LCV Open Body · 6 tyre · 7.5T · 24ft')).toBe(
      'Open · 7.5 T · 24 ft',
    );
    expect(truckTypeDisplayLabel('Container · MXL · 18T · 32ft')).toBe('Multi axle · 18 T · 32 ft');
  });

  it('labels every row of the truck type list the way Post a Load picks it', () => {
    for (const row of TRUCK_TYPE_PICKER_ROWS) {
      for (const length of row.bodyLengthsFt) {
        const label = truckTypeDisplayLabel(pickerTruckTypeName(row, length));
        expect(label).toMatch(
          /^(Open|Closed|Single axle|Multi axle|Triple axle) · [\d.]+ T · \S+ ft$/,
        );
        expect(label).not.toMatch(/tyre|SXL|MXL|TXL/);
      }
    }
  });

  it('leaves a name typed in Settings as it is', () => {
    expect(truckTypeDisplayLabel('45 Feet Container')).toBe('45 Feet Container');
    expect(truckTypeDisplayLabel(null)).toBeNull();
  });
});
