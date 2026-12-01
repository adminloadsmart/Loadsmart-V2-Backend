import { describe, expect, it, vi } from 'vitest';
import { LsShipperService } from './ls-shipper.service';

const LOAD_ID = '00000000-0000-4000-8000-000000000001';
const TENANT = '00000000-0000-4000-8000-0000000000aa';

function setup(charge: Record<string, unknown>) {
  const repository = {
    charges: {
      findOneBy: vi.fn().mockResolvedValue(charge),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
    },
  };
  const load = { id: LOAD_ID, code: 'LD-1', route: 'loadsmart', awardedParty: 'loadsmart' };
  const notifier = { notifyPermission: vi.fn(), notifyUsers: vi.fn() };
  const service = new LsShipperService(
    repository as never,
    { record: vi.fn() } as never,
    { log: vi.fn() } as never,
    { findById: vi.fn().mockResolvedValue(load) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    notifier as never,
  );
  const hook = vi.fn().mockResolvedValue(undefined);
  service.setLoadingChargeApprovedHook(hook);
  return { service, repository, notifier, hook };
}

const loading = {
  id: 'c-1',
  loadId: LOAD_ID,
  tenantId: TENANT,
  chargeType: 'loading',
  amount: '500',
  status: 'raised',
  raisedBy: 'tracking-1',
};

describe('Loadsmart charges: the shipper’s approval is final', () => {
  it('approving a charge Tracking raised makes it approved — no Super Admin step', async () => {
    const { service, repository, notifier } = setup(loading);
    await service.decideCharge(TENANT, 'shipper-1', LOAD_ID, 'c-1', { decision: 'approved' });
    expect(repository.charges.update).toHaveBeenCalledWith(
      { id: 'c-1', status: 'raised' },
      expect.objectContaining({ status: 'approved', decidedBy: 'shipper-1' }),
    );
    expect(notifier.notifyPermission).not.toHaveBeenCalled();
    expect(notifier.notifyUsers).toHaveBeenCalledWith(
      ['tracking-1'],
      expect.objectContaining({ type: 'charge.approved' }),
    );
  });

  it('an approved loading charge goes to the carrier advance; an unloading one does not', async () => {
    const approvedLoading = setup(loading);
    await approvedLoading.service.decideCharge(TENANT, 'shipper-1', LOAD_ID, 'c-1', {
      decision: 'approved',
    });
    expect(approvedLoading.hook).toHaveBeenCalledWith(LOAD_ID, 'c-1');

    const approvedUnloading = setup({ ...loading, chargeType: 'unloading' });
    await approvedUnloading.service.decideCharge(TENANT, 'shipper-1', LOAD_ID, 'c-1', {
      decision: 'approved',
    });
    expect(approvedUnloading.hook).not.toHaveBeenCalled();
  });

  it('a failure to reach the carrier advance does not undo the approval', async () => {
    const { service, hook, repository } = setup(loading);
    hook.mockRejectedValueOnce(new Error('advance changed'));
    await expect(
      service.decideCharge(TENANT, 'shipper-1', LOAD_ID, 'c-1', { decision: 'approved' }),
    ).resolves.toBeDefined();
    expect(repository.charges.update).toHaveBeenCalled();
  });
});
