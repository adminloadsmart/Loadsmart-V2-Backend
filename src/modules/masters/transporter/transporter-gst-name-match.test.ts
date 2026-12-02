import { describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../../../shared/errors';
import type { AuditService } from '../../audit/audit.service';
import type { CodeSequenceRepository } from '../../loads/code-sequence/code-sequence.repository';
import type { IdfyClient } from '../../../adapters/idfy.client';
import type { JobQueue } from '../../../jobs/queue-registry';
import type { GstVerificationEntity } from '../gst/entities/gst-verification.entity';
import type { GstVerificationService } from '../gst/gst.service';
import type { GstRateGate } from '../gst/gst-rate-gate';
import type { MasterUsageRepository } from '../masters.usage';
import type { TransporterEntity } from './entities/transporter.entity';
import { TransporterGstVerificationService } from './transporter-gst-verification.service';
import type { TransporterRepository } from './transporter.repository';
import { TransporterService } from './transporter.service';

const TENANT = 'tenant-1';
const GSTIN = '27AAACB5985C1Z8';
const VERIFIED_AT = new Date('2026-11-01T00:00:00Z');

function lookup(legalName: string): GstVerificationEntity {
  return {
    id: 'gv-1',
    status: 'verified',
    legalName,
    tradeName: legalName,
    constitution: 'Public Limited Company',
    addressParts: { addressLine1: 'Dalal Street', city: 'Mumbai', state: 'Maharashtra' },
    createdAt: VERIFIED_AT,
  } as unknown as GstVerificationEntity;
}

function worker(name: string, legalName: string) {
  const transporter = {
    id: 't-1',
    tenantId: TENANT,
    name,
    gstin: GSTIN,
    gstVerificationStatus: 'pending',
    companyType: null,
    addressLine1: null,
    addressLine2: null,
    city: null,
    state: null,
    pinCode: null,
  } as unknown as TransporterEntity;
  const update = vi.fn().mockResolvedValue(undefined);
  const audit = { log: vi.fn() };
  const svc = new TransporterGstVerificationService(
    { findOneBy: vi.fn().mockResolvedValue(transporter), update } as never,
    {
      isConfigured: () => true,
      verifyInBackground: vi
        .fn()
        .mockResolvedValue({ row: lookup(legalName), transient: false, error: null }),
    } as unknown as GstVerificationService,
    { tryAcquire: vi.fn().mockResolvedValue({ ok: true }) } as unknown as GstRateGate,
    audit as unknown as AuditService,
    {} as JobQueue,
  );
  const run = () => svc.process({ tenantId: TENANT, recordId: 't-1', actorId: 'actor' }, 1, 5);
  return { run, update, audit };
}

describe('bulk-import GST check — name vs GST legal name', () => {
  it("marks a transporter 'failed' when its name is not the GSTIN's legal name", async () => {
    const { run, update, audit } = worker('QA-BU-T2 GST Check Carriers', 'BSE LIMITED');

    const result = await run();

    expect(result).toEqual({
      outcome: 'failed',
      error: 'Name "QA-BU-T2 GST Check Carriers" does not match GST legal name "BSE LIMITED"',
    });
    const columns = update.mock.calls[0][1];
    expect(columns).toMatchObject({
      gstVerificationStatus: 'failed',
      gstNameMatched: false,
      gstRegistryName: 'BSE LIMITED',
      gstVerificationId: 'gv-1',
    });
    // Nothing is copied from another company's register entry.
    expect(columns).not.toHaveProperty('city');
    expect(columns).not.toHaveProperty('constitution');
    expect(audit.log.mock.calls[0][0].newData).toMatchObject({ gstVerificationStatus: 'failed' });
  });

  it("keeps 'verified' when the name matches ignoring legal-form suffixes", async () => {
    const { run, update } = worker('Sharma Logistics Pvt Ltd', 'SHARMA LOGISTICS PRIVATE LIMITED');

    expect(await run()).toEqual({ outcome: 'verified', error: null });
    expect(update.mock.calls[0][1]).toMatchObject({
      gstVerificationStatus: 'verified',
      gstNameMatched: true,
      gstVerificationError: null,
    });
  });
});

describe('renaming a transporter with a checked GSTIN', () => {
  function service(existing: Partial<TransporterEntity>) {
    const update = vi.fn().mockResolvedValue({ id: 't-1' });
    const repository = {
      findById: vi.fn().mockResolvedValue({ id: 't-1', gstin: GSTIN, ...existing }),
      findByPhone: vi.fn().mockResolvedValue(null),
      // Capture the columns, then stop — the rest of update isn't under test here.
      transaction: vi.fn(async (fn: (manager: unknown) => unknown) => {
        await fn({});
        throw new ConflictError('stop');
      }),
      update,
    } as unknown as TransporterRepository;
    const svc = new TransporterService(
      repository,
      { log: vi.fn() } as unknown as AuditService,
      {} as CodeSequenceRepository,
      {} as GstVerificationService,
      {} as MasterUsageRepository,
      {} as IdfyClient,
    );
    return { svc, update };
  }
  const checked = {
    gstRegistryName: 'BSE LIMITED',
    gstVerificationId: 'gv-1',
    gstVerifiedAt: VERIFIED_AT,
  };

  it('clears a name mismatch once the name is fixed', async () => {
    const { svc, update } = service({
      ...checked,
      name: 'QA-BU-T2 GST Check Carriers',
      gstVerificationStatus: 'failed',
      gstNameMatched: false,
    });

    await expect(
      svc.update(TENANT, 'actor', { permissions: [] } as never, 't-1', { name: 'BSE Limited' }),
    ).rejects.toThrow('stop');
    expect(JSON.stringify(update.mock.calls[0])).toContain('"gstVerificationStatus":"verified"');
    expect(JSON.stringify(update.mock.calls[0])).toContain('"gstNameMatched":true');
  });

  it('refuses to rename a verified transporter away from its GST legal name (B66)', async () => {
    const { svc, update } = service({
      ...checked,
      name: 'BSE Limited',
      gstVerificationStatus: 'verified',
      gstNameMatched: true,
    });

    await expect(
      svc.update(TENANT, 'actor', { permissions: [] } as never, 't-1', { name: 'Other Carriers' }),
    ).rejects.toThrow('The name is locked to the GST legal name "BSE LIMITED"');
    expect(update).not.toHaveBeenCalled();
  });

  it('still lets a verified transporter use the same name written differently', async () => {
    const { svc, update } = service({
      ...checked,
      name: 'BSE LIMITED',
      gstVerificationStatus: 'verified',
      gstNameMatched: true,
    });

    await expect(
      svc.update(TENANT, 'actor', { permissions: [] } as never, 't-1', { name: 'BSE Ltd' }),
    ).rejects.toThrow('stop');
    expect(JSON.stringify(update.mock.calls[0])).toContain('"gstNameMatched":true');
  });
});

describe('adding a transporter with a verified GSTIN (B66)', () => {
  function service() {
    const create = vi.fn();
    const svc = new TransporterService(
      {
        findByPhone: vi.fn().mockResolvedValue(null),
        findByGstin: vi.fn().mockResolvedValue(null),
        create,
      } as unknown as TransporterRepository,
      { log: vi.fn() } as unknown as AuditService,
      {} as CodeSequenceRepository,
      {
        resolveVerified: vi.fn().mockResolvedValue(lookup('PARKASH CHAND')),
      } as unknown as GstVerificationService,
      {} as MasterUsageRepository,
      {} as IdfyClient,
    );
    return { svc, create };
  }

  it("refuses a name that isn't the GSTIN's legal name — nothing is saved", async () => {
    const { svc, create } = service();
    await expect(
      svc.create(TENANT, 'actor', { permissions: [] } as never, {
        name: 'Anantra Pvt Lmt',
        phone: '9876543210',
        gstin: GSTIN,
        gstVerificationId: 'gv-1',
      }),
    ).rejects.toThrow('The name is locked to the GST legal name "PARKASH CHAND"');
    expect(create).not.toHaveBeenCalled();
  });
});
