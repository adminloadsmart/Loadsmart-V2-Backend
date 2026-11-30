import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service';
import type { CodeSequenceRepository } from '../loads/code-sequence/code-sequence.repository';
import type { GstVerificationService } from '../masters/gst/gst.service';
import type { GstinOwnerLookup } from '../masters/gstin-owner';
import type { MasterUsageRepository } from '../masters/masters.usage';
import type { CustomerRepository } from './customer.repository';
import { CustomerService } from './customer.service';

const TENANT = 'tenant-1';
const GSTIN = '27AAPFU0939F1ZV';
const ownedByTransporter = {
  transporterWith: vi
    .fn()
    .mockResolvedValue({ id: 't-1', name: 'Speed Logistics', code: 'TRP-1001' }),
} as unknown as GstinOwnerLookup;

function service(repository: Partial<CustomerRepository>) {
  return new CustomerService(
    repository as CustomerRepository,
    {} as DataSource,
    { log: vi.fn() } as unknown as AuditService,
    {} as CodeSequenceRepository,
    {} as GstVerificationService,
    {} as MasterUsageRepository,
    undefined,
    undefined,
    undefined,
    ownedByTransporter,
  );
}

describe('a GSTIN already on a transporter', () => {
  it('refuses it on a new customer', async () => {
    const svc = service({
      findByMobile: vi.fn().mockResolvedValue(null),
      findByGstin: vi.fn().mockResolvedValue(null),
    });
    await expect(
      svc.create(TENANT, 'actor', { permissions: [] } as never, { name: 'Acme', gstin: GSTIN }),
    ).rejects.toThrow(`GSTIN "${GSTIN}" is already used by transporter Speed Logistics (TRP-1001)`);
    expect(ownedByTransporter.transporterWith).toHaveBeenCalledWith(TENANT, GSTIN);
  });
});
