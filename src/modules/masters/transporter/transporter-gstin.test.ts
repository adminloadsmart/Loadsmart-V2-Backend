import { describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../../../shared/errors';
import type { AuditService } from '../../audit/audit.service';
import type { CodeSequenceRepository } from '../../loads/code-sequence/code-sequence.repository';
import type { IdfyClient } from '../../../adapters/idfy.client';
import type { GstVerificationService } from '../gst/gst.service';
import type { MasterUsageRepository } from '../masters.usage';
import type { TransporterGstVerificationService } from './transporter-gst-verification.service';
import type { TransporterRepository } from './transporter.repository';
import { TransporterImportService } from './transporter-import.service';
import { TransporterService } from './transporter.service';
import type { CreateTransporterInput } from './transporter.interface';

const TENANT = 'tenant-1';
const GSTIN = '27AAPFU0939F1ZV';
const viewer = { permissions: [] } as never;

function service(repository: Partial<TransporterRepository>) {
  return new TransporterService(
    repository as TransporterRepository,
    { log: vi.fn() } as unknown as AuditService,
    {} as CodeSequenceRepository,
    {} as GstVerificationService,
    {} as MasterUsageRepository,
    {} as IdfyClient,
  );
}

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

describe('transporter import GSTIN checks', () => {
  function importService(repository: Pick<TransporterRepository, 'findByPhone' | 'findByGstin'>) {
    return new TransporterImportService(
      {} as TransporterService,
      repository,
      {} as AuditService,
      {} as TransporterGstVerificationService,
    );
  }
  const row = (row: number, input: CreateTransporterInput) => ({ row, input, slots: {} });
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
