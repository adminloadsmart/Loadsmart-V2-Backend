import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { LoadActivityService } from '../loads/activity/load-activity.service';
import type { LoadMemoService } from '../loads/memo/load-memo.service';
import type { LoadVerificationService } from '../loads/verification/load-verification.service';
import { ConflictError } from '../../shared/errors';
import type { LoadsmartRepository } from './loadsmart.repository';
import { LsSourcingService } from './ls-sourcing.service';

function setup(truckBusy: boolean) {
  const load = {
    id: 'load-1',
    tenantId: 't-1',
    freightType: 'flat',
    plannedCapacityTonnes: '20',
  };
  const sourcing = { id: 'src-1', loadId: 'load-1', tenantId: 't-1', status: 'posted', load };
  const partner = { id: 'p-1', name: 'Partner', partnerType: 'broker', status: 'active' };
  const save = vi.fn(async (row: object) => ({
    id: 'row-1',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...row,
  }));
  const repository = {
    findSourcing: vi.fn(async () => sourcing),
    partners: { findOneBy: vi.fn(async () => partner) },
    partnerBidResponses: { save, create: (row: object) => row },
    partnerBids: {
      findOneBy: vi.fn(async () => null),
      save,
      create: (row: object) => ({ status: 'received', ...row }),
    },
  } as unknown as LoadsmartRepository;
  const activity = { record: vi.fn(async () => undefined) } as unknown as LoadActivityService;
  const audit = { log: vi.fn(async () => undefined) } as unknown as AuditService;
  const memo = {
    assertTruckFree: vi.fn(async () => {
      if (truckBusy) throw new ConflictError('Truck MH12AB1234 is already on load LOAD-9');
    }),
  } as unknown as LoadMemoService;
  const verification = {
    verifyTruck: vi.fn(async () => ({ status: 'verified' })),
  } as unknown as LoadVerificationService;
  const n = null as never;
  const service = new LsSourcingService(
    repository,
    activity,
    audit,
    n,
    n,
    n,
    memo,
    verification,
    n,
    n,
  );
  return { service, save, memo, verification };
}

const actor = { id: 'u-1', role: 'placement' } as never;

describe('A partner bid naming a truck already on a live trip', () => {
  it('is refused before anything is saved or checked on VAHAN', async () => {
    const { service, save, verification } = setup(true);
    await expect(
      service.recordPartnerBid(actor, 'src-1', {
        partnerId: 'p-1',
        rate: 50000,
        vehicleNumber: 'MH12AB1234',
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(save).not.toHaveBeenCalled();
    expect(verification.verifyTruck).not.toHaveBeenCalled();
  });

  it('goes through when the truck is free', async () => {
    const { service, save, memo, verification } = setup(false);
    await service.recordPartnerBid(actor, 'src-1', {
      partnerId: 'p-1',
      rate: 50000,
      vehicleNumber: 'MH12AB1234',
    });
    expect(memo.assertTruckFree).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'load-1' }),
      'MH12AB1234',
    );
    expect(verification.verifyTruck).toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('is not checked when the bid has no truck', async () => {
    const { service, memo } = setup(true);
    await service.recordPartnerBid(actor, 'src-1', { partnerId: 'p-1', rate: 50000 });
    expect(memo.assertTruckFree).not.toHaveBeenCalled();
  });
});
