import { describe, expect, it, vi } from 'vitest';
import { QueryFailedError } from 'typeorm';
import { ConflictError } from '../../../shared/errors';
import type { AuditService } from '../../audit/audit.service';
import type { CodeSequenceRepository } from '../../loads/code-sequence/code-sequence.repository';
import type { IdfyClient } from '../../../adapters/idfy.client';
import type { GstVerificationService } from '../gst/gst.service';
import type { MasterUsageRepository } from '../masters.usage';
import type { TransporterGstVerificationService } from './transporter-gst-verification.service';
import type { TransporterRepository } from './transporter.repository';
import { missingFormFields, TransporterImportService } from './transporter-import.service';
import { TransporterService } from './transporter.service';
import type { CreateTransporterInput } from './transporter.interface';
import type { GstinOwnerLookup } from '../gstin-owner';

const TENANT = 'tenant-1';
const GSTIN = '27AAPFU0939F1ZV';
const viewer = { permissions: [] } as never;

function service(repository: Partial<TransporterRepository>, gstinOwners?: GstinOwnerLookup) {
  return new TransporterService(
    repository as TransporterRepository,
    { log: vi.fn() } as unknown as AuditService,
    {} as CodeSequenceRepository,
    {} as GstVerificationService,
    {} as MasterUsageRepository,
    {} as IdfyClient,
    gstinOwners,
  );
}
const customerOwner = { id: 'c-1', name: 'Acme Foods', code: 'CUS-1001' };
const ownedByCustomer = {
  customerWith: vi.fn().mockResolvedValue(customerOwner),
} as unknown as GstinOwnerLookup;

describe('transporter GSTIN uniqueness', () => {
  it('rejects creating a transporter whose GSTIN another transporter already has', async () => {
    const findByGstin = vi.fn().mockResolvedValue({ id: 'other' });
    const svc = service({ findByPhone: vi.fn().mockResolvedValue(null), findByGstin });

    await expect(
      svc.create(TENANT, 'actor', viewer, { name: 'B', phone: '9876543210', gstin: GSTIN }),
    ).rejects.toThrow(ConflictError);
    expect(findByGstin).toHaveBeenCalledWith(TENANT, GSTIN, undefined);
  });

  it('rejects changing a transporter to a GSTIN another transporter already has', async () => {
    const findByGstin = vi.fn().mockResolvedValue({ id: 'other' });
    const svc = service({
      findById: vi.fn().mockResolvedValue({ id: 't-1', gstin: null, name: 'A' }),
      findByGstin,
    });

    await expect(svc.update(TENANT, 'actor', viewer, 't-1', { gstin: GSTIN })).rejects.toThrow(
      `A transporter with GSTIN "${GSTIN}" already exists`,
    );
    expect(findByGstin).toHaveBeenCalledWith(TENANT, GSTIN, 't-1');
  });

  it('does not look the GSTIN up again when an edit keeps it unchanged', async () => {
    const findByGstin = vi.fn();
    const svc = service({
      findById: vi.fn().mockResolvedValue({ id: 't-1', gstin: GSTIN, name: 'A' }),
      findByGstin,
      // Stop right after the GSTIN step; the rest of update isn't under test here.
      transaction: vi.fn().mockRejectedValue(new ConflictError('stop')),
    });

    await expect(svc.update(TENANT, 'actor', viewer, 't-1', { gstin: GSTIN })).rejects.toThrow(
      'stop',
    );
    expect(findByGstin).not.toHaveBeenCalled();
  });
});

describe('a GSTIN already on a customer', () => {
  it('refuses it on a new transporter', async () => {
    const svc = service(
      {
        findByPhone: vi.fn().mockResolvedValue(null),
        findByGstin: vi.fn().mockResolvedValue(null),
      },
      ownedByCustomer,
    );
    await expect(
      svc.create(TENANT, 'actor', viewer, { name: 'B', phone: '9876543210', gstin: GSTIN }),
    ).rejects.toThrow(`GSTIN "${GSTIN}" is already used by customer Acme Foods (CUS-1001)`);
  });

  it('refuses it when a transporter is edited to that GSTIN', async () => {
    const svc = service(
      {
        findById: vi.fn().mockResolvedValue({ id: 't-1', gstin: null, name: 'A' }),
        findByGstin: vi.fn().mockResolvedValue(null),
      },
      ownedByCustomer,
    );
    await expect(svc.update(TENANT, 'actor', viewer, 't-1', { gstin: GSTIN })).rejects.toThrow(
      /already used by customer/,
    );
  });
});

describe('transporter import GSTIN checks', () => {
  function importService(
    repository: Pick<TransporterRepository, 'findByPhone' | 'findByGstin'>,
    gstinOwners?: GstinOwnerLookup,
  ) {
    return new TransporterImportService(
      {} as TransporterService,
      repository,
      {} as AuditService,
      {} as TransporterGstVerificationService,
      gstinOwners,
    );
  }

  // What the Add Transporter form makes mandatory beyond name and phone (U46).
  const formFields = {
    contacts: [{ phone: '9876500011' }],
    truckTypes: [{ bodyType: 'open', capacityTons: 16, lengthFt: '22' }],
  } as Partial<CreateTransporterInput>;
  const row = (row: number, input: CreateTransporterInput, full = true) => ({
    row,
    input: full ? { ...formFields, ...input } : input,
    slots: {},
  });

  it('flags a row whose GSTIN belongs to a customer', async () => {
    const svc = importService(
      {
        findByPhone: vi.fn().mockResolvedValue(null),
        findByGstin: vi.fn().mockResolvedValue(null),
      },
      ownedByCustomer,
    );
    const result = await inspect(svc)(
      { rows: [row(2, { name: 'A', phone: '9876543210', gstin: GSTIN })] },
      TENANT,
    );
    expect(result.valid).toHaveLength(0);
    expect(result.errors[0]).toMatchObject({
      row: 2,
      field: 'GSTIN',
      message: `GSTIN "${GSTIN}" is already used by customer Acme Foods (CUS-1001)`,
    });
  });
  type Inspect = (
    parsed: unknown,
    tenantId: string,
  ) => Promise<{ valid: unknown[]; errors: { row: number; field?: string; message: string }[] }>;
  const inspect = (svc: TransporterImportService) =>
    (svc as unknown as { inspect: Inspect }).inspect.bind(svc);

  it('flags a GSTIN repeated within the file', async () => {
    const svc = importService({
      findByPhone: vi.fn().mockResolvedValue(null),
      findByGstin: vi.fn().mockResolvedValue(null),
    });
    const result = await inspect(svc)(
      {
        rows: [
          row(2, { name: 'A', phone: '9876543210', gstin: GSTIN }),
          row(3, { name: 'B', phone: '9876543211', gstin: GSTIN }),
        ],
      },
      TENANT,
    );
    expect(result.valid).toHaveLength(1);
    expect(result.errors).toEqual([
      {
        row: 3,
        field: 'GSTIN',
        message: 'Duplicate GSTIN — already used by an earlier row in this file',
      },
    ]);
  });

  it('does not treat a GSTIN as an in-file duplicate when the earlier row was rejected', async () => {
    const svc = importService({
      findByPhone: vi
        .fn()
        .mockImplementation((_t: string, phone: string) =>
          Promise.resolve(phone === '9876543210' ? { id: 'existing' } : null),
        ),
      findByGstin: vi.fn().mockResolvedValue(null),
    });
    const result = await inspect(svc)(
      {
        rows: [
          row(2, { name: 'A', phone: '9876543210', gstin: GSTIN }),
          row(3, { name: 'B', phone: '9876543211', gstin: GSTIN }),
        ],
      },
      TENANT,
    );
    expect(result.valid).toHaveLength(1);
    expect(result.errors).toEqual([expect.objectContaining({ row: 2, field: 'Phone' })]);
  });

  it('reports each missing field as its own row error, with any other problem', async () => {
    const svc = importService({
      findByPhone: vi.fn().mockResolvedValue(null),
      findByGstin: vi.fn().mockResolvedValue(null),
    });
    const result = await inspect(svc)(
      // A bad phone, and no GSTIN, contact or truck type.
      { rows: [row(4, { name: 'QA-BU-T1', phone: '12' } as CreateTransporterInput, false)] },
      TENANT,
    );
    expect(result.valid).toHaveLength(0);
    expect(result.errors.map((error) => error.field)).toEqual([
      'Phone',
      'GSTIN',
      'Contact 1 Phone',
      'Truck 1 Body',
      'Truck 1 Tonnes',
      'Truck 1 Length (ft)',
    ]);
    expect(result.errors[1]).toEqual({
      row: 4,
      field: 'GSTIN',
      message: 'GSTIN is missing (mandatory on the Add Transporter form) — row not added',
    });
  });

  it('flags a GSTIN that already belongs to a transporter', async () => {
    const svc = importService({
      findByPhone: vi.fn().mockResolvedValue(null),
      findByGstin: vi.fn().mockResolvedValue({ id: 'other' }),
    });
    const result = await inspect(svc)(
      { rows: [row(2, { name: 'A', phone: '9876543210', gstin: GSTIN })] },
      TENANT,
    );
    expect(result.valid).toHaveLength(0);
    expect(result.errors[0]).toMatchObject({ row: 2, field: 'GSTIN' });
  });
});

describe('transporter bulk upload holds rows to the form (U46)', () => {
  it('lists every field the Add Transporter form makes mandatory that a row is missing', () => {
    expect(missingFormFields({} as CreateTransporterInput)).toEqual([
      'Transporter Name',
      'Phone',
      'GSTIN',
      'Contact 1 Phone',
      'Truck 1 Body',
      'Truck 1 Tonnes',
      'Truck 1 Length (ft)',
    ]);
    expect(
      missingFormFields({
        name: 'A',
        phone: '9876543210',
        gstin: '27AAPFU0939F1ZV',
        contacts: [{ phone: '9876500011' }],
        truckTypes: [{ bodyType: 'open', capacityTons: 16, lengthFt: '22' }],
      } as CreateTransporterInput),
    ).toEqual([]);
  });
});

describe('two saves of one GSTIN at the same time', () => {
  it('turns the unique-index violation into a 409', async () => {
    const violation = new QueryFailedError('INSERT', [], {
      code: '23505',
      constraint: 'transporters_tenant_gstin_active_unique',
    } as unknown as Error);
    const svc = new TransporterService(
      {
        findByPhone: vi.fn().mockResolvedValue(null),
        findByGstin: vi.fn().mockResolvedValue(null),
        transaction: vi.fn().mockRejectedValue(violation),
      } as unknown as TransporterRepository,
      { log: vi.fn() } as unknown as AuditService,
      {} as CodeSequenceRepository,
      { resolveVerified: vi.fn().mockResolvedValue(null) } as unknown as GstVerificationService,
      {} as MasterUsageRepository,
      {} as IdfyClient,
    );

    const save = svc.create(TENANT, 'actor', viewer, {
      name: 'B',
      phone: '9876543210',
      gstin: GSTIN,
    });
    await expect(save).rejects.toThrow(ConflictError);
    await expect(save).rejects.toThrow(`A transporter with GSTIN "${GSTIN}" already exists`);
  });
});
