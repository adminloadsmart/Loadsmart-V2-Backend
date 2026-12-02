import { describe, expect, it, vi } from 'vitest';
import { ConflictError, NotFoundError } from '../../shared/errors';
import type { AuditService } from '../audit/audit.service';
import type { MasterUsageRepository } from './masters.usage';
import type { LoadingPointRepository } from './loading-point/loading-point.repository';
import type { LoadingPointGeofenceSync } from './loading-point/loading-point-geofence.sync';
import { LoadingPointService } from './loading-point/loading-point.service';
import type { ContractRepository } from './contract/contract.repository';
import { ContractService } from './contract/contract.service';
import type { ProductRepository } from './product/product.repository';
import { ProductService } from './product/product.service';
import type { TransporterRepository } from './transporter/transporter.repository';
import type { CodeSequenceRepository } from '../loads/code-sequence/code-sequence.repository';
import type { GstVerificationService } from './gst/gst.service';
import type { IdfyClient } from '../../adapters/idfy.client';
import { TransporterService as RealTransporterService } from './transporter/transporter.service';
import type { CustomerRepository } from '../customers/customer.repository';
import type { CustomerDeliveryPointGeofenceSync } from '../customers/customer-delivery-point-geofence.sync';
import { CustomerService } from '../customers/customer.service';

const TENANT = 'tenant-1';
const ARCHIVED_AT = new Date('2026-11-01T10:00:00.000Z');
const audit = () =>
  ({ log: vi.fn() }) as unknown as AuditService & { log: ReturnType<typeof vi.fn> };
const usageWith = (activeLoads: unknown[]) =>
  ({ activeLoads: vi.fn().mockResolvedValue(activeLoads) }) as unknown as MasterUsageRepository;
const RUNNING = [{ id: 'l-1', code: 'LOAD-1049', status: 'in_transit_unloading' }];

describe('loading point archive / restore', () => {
  const point = { id: 'lp-1', tenantId: TENANT, title: 'Plant A', status: 'active' };

  function setup(repo: Partial<LoadingPointRepository>) {
    const geofence = { upsert: vi.fn(), remove: vi.fn() };
    const auditService = audit();
    const svc = new LoadingPointService(
      repo as LoadingPointRepository,
      auditService,
      { activeLoads: vi.fn().mockResolvedValue([]) } as unknown as MasterUsageRepository,
      undefined,
      geofence as unknown as LoadingPointGeofenceSync,
    );
    return { svc, geofence, auditService };
  }

  it('restores an archived point, re-fences it and audits the restore', async () => {
    const restore = vi.fn().mockResolvedValue(true);
    const { svc, geofence, auditService } = setup({
      findByIdIncludingArchived: vi.fn().mockResolvedValue({ ...point, deletedAt: ARCHIVED_AT }),
      findById: vi.fn().mockResolvedValue({ ...point, deletedAt: null }),
      restore,
    });

    const view = await svc.restore(TENANT, 'actor', 'lp-1');

    expect(restore).toHaveBeenCalledWith(TENANT, 'lp-1', 'actor');
    expect(geofence.upsert).toHaveBeenCalled();
    expect(auditService.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'LOADING_POINT_RESTORED' }),
    );
    expect(view?.archivedAt).toBeNull();
  });

  it('refuses to restore a point that is not archived', async () => {
    const { svc } = setup({
      findByIdIncludingArchived: vi.fn().mockResolvedValue({ ...point, deletedAt: null }),
    });
    await expect(svc.restore(TENANT, 'actor', 'lp-1')).rejects.toThrow(ConflictError);
  });

  it('keeps archived points readable for usage (past loads link to them)', async () => {
    const { svc } = setup({
      findByIdIncludingArchived: vi.fn().mockResolvedValue({ ...point, deletedAt: ARCHIVED_AT }),
    });
    await expect(svc.usageOf(TENANT, 'lp-1')).resolves.toEqual({ inUse: false, activeLoads: [] });
  });
});

describe('contract restore', () => {
  const contract = {
    id: 'ct-1',
    tenantId: TENANT,
    transporterId: 'tr-1',
    sourceCity: 'Pune',
    sourceState: 'MH',
    destinationCity: 'Delhi',
    destinationState: 'DL',
    agreedRate: '100',
    billingUnit: 'per_trip',
    validFrom: '2026-01-01',
    validTo: '2027-12-31',
    priority: 1,
    sharePercentage: '60',
    notes: null,
    deletedAt: ARCHIVED_AT,
    transporter: null,
  };
  const activeTransporter = {
    getTransporter: vi.fn().mockResolvedValue({ status: 'active', name: 'T' }),
  } as unknown as RealTransporterService;

  it('blocks a restore when another contract has taken its priority on the lane', async () => {
    const restore = vi.fn();
    const svc = new ContractService(
      {
        findByIdIncludingArchived: vi.fn().mockResolvedValue(contract),
        findOverlapping: vi
          .fn()
          .mockResolvedValue([
            { id: 'ct-2', transporterId: 'tr-2', priority: 1, sharePercentage: '10' },
          ]),
        restore,
      } as unknown as ContractRepository,
      activeTransporter,
      audit(),
      usageWith([]),
    );
    await expect(svc.restore(TENANT, 'actor', 'ct-1')).rejects.toThrow(/P1 on this lane/);
    expect(restore).not.toHaveBeenCalled();
  });

  it('restores when the lane slot is still free', async () => {
    const restore = vi.fn().mockResolvedValue(true);
    const auditService = audit();
    const svc = new ContractService(
      {
        findByIdIncludingArchived: vi.fn().mockResolvedValue(contract),
        findOverlapping: vi.fn().mockResolvedValue([]),
        findById: vi.fn().mockResolvedValue({ ...contract, deletedAt: null }),
        restore,
      } as unknown as ContractRepository,
      activeTransporter,
      auditService,
      usageWith([]),
    );
    const view = await svc.restore(TENANT, 'actor', 'ct-1');
    expect(restore).toHaveBeenCalledWith(TENANT, 'ct-1', 'actor');
    expect(view?.archivedAt).toBeNull();
    expect(auditService.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'TRANSPORTER_CONTRACT_RESTORED' }),
    );
  });
});

describe('contract delete while a load is running', () => {
  const live = { id: 'ct-1', tenantId: TENANT, transporterId: 'tr-1', deletedAt: null };
  function contractService(activeLoads: unknown[]) {
    const softDelete = vi.fn();
    const svc = new ContractService(
      {
        findById: vi.fn().mockResolvedValue(live),
        softDelete,
      } as unknown as ContractRepository,
      {} as RealTransporterService,
      audit(),
      usageWith(activeLoads),
    );
    return { svc, softDelete };
  }

  it('is blocked while a load priced from it is still running', async () => {
    const { svc, softDelete } = contractService(RUNNING);
    await expect(svc.delete(TENANT, 'actor', 'ct-1')).rejects.toBeInstanceOf(ConflictError);
    await expect(svc.delete(TENANT, 'actor', 'ct-1')).rejects.toThrow(/LOAD-1049/);
    expect(softDelete).not.toHaveBeenCalled();
  });

  it('archives once no running load uses it', async () => {
    const { svc, softDelete } = contractService([]);
    await svc.delete(TENANT, 'actor', 'ct-1');
    expect(softDelete).toHaveBeenCalledWith(TENANT, 'ct-1', 'actor');
  });
});

describe('product make inactive while a load is running', () => {
  const product = { id: 'p-1', status: 'active', approvalStatus: 'approved' };
  function productService(activeLoads: unknown[]) {
    const update = vi.fn().mockResolvedValue({ ...product, status: 'inactive' });
    const svc = new ProductService(
      { findById: vi.fn().mockResolvedValue(product), update } as unknown as ProductRepository,
      audit(),
      usageWith(activeLoads),
    );
    return { svc, update };
  }

  it('blocks the status toggle while a running load carries it', async () => {
    const { svc, update } = productService(RUNNING);
    await expect(svc.setStatus(TENANT, 'actor', 'p-1', 'inactive')).rejects.toThrow(
      /LOAD-1049 is still running, so it cannot be made inactive/,
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('blocks status inactive sent through the edit endpoint too', async () => {
    const { svc, update } = productService(RUNNING);
    await expect(svc.update(TENANT, 'actor', 'p-1', { status: 'inactive' })).rejects.toThrow(
      /LOAD-1049/,
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('makes it inactive once no running load carries it', async () => {
    const { svc, update } = productService([]);
    await svc.setStatus(TENANT, 'actor', 'p-1', 'inactive');
    expect(update).toHaveBeenCalled();
  });
});

describe('product archive / restore', () => {
  it('shows an archived product with the sub-items archived alongside it only', async () => {
    const svc = new ProductService(
      {
        findByIdIncludingArchived: vi.fn().mockResolvedValue({
          id: 'p-1',
          deletedAt: ARCHIVED_AT,
          volumeCbm: null,
          subItems: [
            { id: 's-1', deletedAt: new Date(ARCHIVED_AT) },
            { id: 's-2', deletedAt: new Date('2026-06-01T00:00:00.000Z') },
          ],
        }),
        movedTonnesSince: vi.fn().mockResolvedValue(new Map()),
      } as unknown as ProductRepository,
      audit(),
      {} as MasterUsageRepository,
    );
    const view = await svc.get(TENANT, 'p-1');
    expect(view?.archivedAt).toEqual(ARCHIVED_AT);
    expect(view?.subItems.map((item) => item.id)).toEqual(['s-1']);
  });
});

describe('transporter restore', () => {
  it('is blocked when an active transporter now uses the same phone', async () => {
    const restore = vi.fn();
    const svc = new RealTransporterService(
      {
        findByIdIncludingArchived: vi.fn().mockResolvedValue({
          id: 'tr-1',
          phone: '9876543210',
          gstin: null,
          deletedAt: ARCHIVED_AT,
        }),
        findByPhone: vi.fn().mockResolvedValue({ id: 'tr-2' }),
        restore,
      } as unknown as TransporterRepository,
      audit(),
      {} as CodeSequenceRepository,
      {} as GstVerificationService,
      {} as MasterUsageRepository,
      {} as IdfyClient,
    );
    await expect(
      svc.restore(TENANT, 'actor', { permissions: [] } as never, 'tr-1'),
    ).rejects.toThrow(/phone 9876543210/);
    expect(restore).not.toHaveBeenCalled();
  });
});

describe('customer + unloading point archive / restore', () => {
  function customerService(repo: Partial<CustomerRepository>, activeLoads: unknown[] = []) {
    const geofence = { sync: vi.fn(), remove: vi.fn() };
    const svc = new CustomerService(
      repo as CustomerRepository,
      { transaction: (work: (m: unknown) => unknown) => work({}) } as never,
      audit(),
      {} as never,
      {} as never,
      { activeLoads: vi.fn().mockResolvedValue(activeLoads) } as unknown as MasterUsageRepository,
      undefined,
      geofence as unknown as CustomerDeliveryPointGeofenceSync,
    );
    return { svc, geofence };
  }
  const customer = { id: 'cu-1', name: 'Acme', status: 'active', mobile: null, gstin: null };

  it('blocks archiving an unloading point that a running load uses', async () => {
    const archivePoint = vi.fn();
    const { svc } = customerService(
      {
        findById: vi.fn().mockResolvedValue({ ...customer, deletedAt: null }),
        findPoint: vi.fn().mockResolvedValue({ id: 'dp-1', deletedAt: null }),
        archivePoint,
      },
      [{ code: 'LOAD-1049' }],
    );
    await expect(svc.archiveDeliveryPoint(TENANT, 'actor', 'cu-1', 'dp-1')).rejects.toThrow(
      /LOAD-1049/,
    );
    expect(archivePoint).not.toHaveBeenCalled();
  });

  it('archives an unused unloading point and re-syncs geofences', async () => {
    const archivePoint = vi.fn().mockResolvedValue(true);
    const { svc, geofence } = customerService({
      findById: vi.fn().mockResolvedValue({ ...customer, deletedAt: null }),
      findPoint: vi.fn().mockResolvedValue({ id: 'dp-1', deletedAt: null, location: 'WH' }),
      archivePoint,
    });
    await svc.archiveDeliveryPoint(TENANT, 'actor', 'cu-1', 'dp-1');
    expect(archivePoint).toHaveBeenCalledWith(TENANT, 'cu-1', 'dp-1');
    expect(geofence.sync).toHaveBeenCalled();
  });

  it('will not restore an unloading point while its customer is archived', async () => {
    const { svc } = customerService({
      findByIdIncludingArchived: vi.fn().mockResolvedValue({ ...customer, deletedAt: ARCHIVED_AT }),
    });
    await expect(svc.restoreDeliveryPoint(TENANT, 'actor', 'cu-1', 'dp-1')).rejects.toThrow(
      /Restore the customer/,
    );
  });

  it('blocks a customer restore when an active customer has the same mobile', async () => {
    const restore = vi.fn();
    const { svc } = customerService({
      findByIdIncludingArchived: vi
        .fn()
        .mockResolvedValue({ ...customer, mobile: '9876543210', deletedAt: ARCHIVED_AT }),
      findByMobile: vi.fn().mockResolvedValue({ id: 'cu-2' }),
      restore,
    });
    await expect(svc.restore(TENANT, 'actor', 'cu-1')).rejects.toThrow(ConflictError);
    expect(restore).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown customer on restore', async () => {
    const { svc } = customerService({ findByIdIncludingArchived: vi.fn().mockResolvedValue(null) });
    await expect(svc.restore(TENANT, 'actor', 'nope')).rejects.toThrow(NotFoundError);
  });
});
