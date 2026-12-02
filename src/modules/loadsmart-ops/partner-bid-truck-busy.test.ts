import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { LoadActivityService } from '../loads/activity/load-activity.service';
import type { LoadMemoService } from '../loads/memo/load-memo.service';
import type { LoadVerificationService } from '../loads/verification/load-verification.service';
import { ConflictError, ValidationError } from '../../shared/errors';
import { loadsmartValidators } from './loadsmart.validators';
import type { LoadsmartRepository } from './loadsmart.repository';
import { LsSourcingService } from './ls-sourcing.service';

function setup(
  truckBusy: boolean,
  vahan: { status: string; failures?: string[] } = { status: 'passed' },
) {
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
    verifyTruck: vi.fn(async () => ({ failures: [], ...vahan })),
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
});

describe('A partner bid naming a truck VAHAN checks', () => {
  const bid = { partnerId: 'p-1', rate: 50000, vehicleNumber: 'MH12AB1234' };

  it('is refused, with nothing saved, when VAHAN fails the truck', async () => {
    const { service, save } = setup(false, {
      status: 'failed',
      failures: ['Truck not found on VAHAN'],
    });
    const error = await service.recordPartnerBid(actor, 'src-1', bid).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toMatchObject({
      statusCode: 409,
      message: expect.stringContaining(
        'Truck MH12AB1234 failed the VAHAN check (Truck not found on VAHAN)',
      ),
      details: {
        reason: 'vahan_failed',
        vehicleNumber: 'MH12AB1234',
        failures: ['Truck not found on VAHAN'],
      },
    });
    expect(save).not.toHaveBeenCalled();
  });

  it('is saved as verified when VAHAN passes the truck', async () => {
    const { service, save } = setup(false, { status: 'passed' });
    await service.recordPartnerBid(actor, 'src-1', bid);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ truckVerified: true }));
  });

  it('is still saved, unverified, when VAHAN could not be reached', async () => {
    const { service, save } = setup(false, { status: 'unavailable' });
    await service.recordPartnerBid(actor, 'src-1', bid);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ truckVerified: null }));
  });
});

describe('The partner bid truck number format', () => {
  const parse = (vehicleNumber: string) =>
    loadsmartValidators.partnerBid.safeParse({
      params: { sourcingId: '219532ab-4ae6-4837-9d92-575c9e9048b9' },
      body: { partnerId: '219532ab-4ae6-4837-9d92-575c9e9048b9', rate: 50000, vehicleNumber },
    });

  it.each(['ABC', 'MH12@B1234', 'MH12/AB/1234', 'A'.repeat(21)])('refuses %s', (value) => {
    expect(parse(value).success).toBe(false);
  });

  // No plate pattern: any number VAHAN may know goes through to VAHAN.
  it.each([
    ['mh 12 ab 1234', 'MH12AB1234'],
    ['MH-12-AB-1234', 'MH12AB1234'],
    ['22 BH 1234 AA', '22BH1234AA'],
    ['T0623DL1234AB', 'T0623DL1234AB'],
    ['DL1CAB1234', 'DL1CAB1234'],
  ])('accepts %s as %s', (value, expected) => {
    const result = parse(value);
    expect(result.success).toBe(true);
    expect(result.success && result.data.body.vehicleNumber).toBe(expected);
  });
});

describe('The partner bid truck number is required', () => {
  it('on a bid with no response given (a bid is the default), before anything is saved', async () => {
    const { service, save, memo, verification } = setup(false);
    const error = await service
      .recordPartnerBid(actor, 'src-1', { partnerId: 'p-1', rate: 50000 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({
      statusCode: 400,
      message: 'Truck number is mandatory to log a bid',
      details: { reason: 'vehicle_missing', field: 'vehicleNumber' },
    });
    expect(memo.assertTruckFree).not.toHaveBeenCalled();
    expect(verification.verifyTruck).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('on an explicit bid', async () => {
    const { service } = setup(false);
    await expect(
      service.recordPartnerBid(actor, 'src-1', { partnerId: 'p-1', rate: 50000, response: 'bid' }),
    ).rejects.toThrow('Truck number is mandatory to log a bid');
  });

  it.each(['declined', 'no_truck', 'call_back_later'] as const)(
    'but not on a %s response',
    async (response) => {
      const { service, save } = setup(false);
      await service.recordPartnerBid(actor, 'src-1', { partnerId: 'p-1', response });
      expect(save).toHaveBeenCalledTimes(1);
    },
  );
});
