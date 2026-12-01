import { describe, expect, it, vi } from 'vitest';
import { LsTrackingService } from './ls-tracking.service';

const LOAD_ID = '00000000-0000-4000-8000-000000000001';
const TENANT = '00000000-0000-4000-8000-0000000000aa';

type Charge = Record<string, unknown>;

function setup(options: { preapproved?: boolean; charge?: Charge; carrierAdvance?: Charge } = {}) {
  const sourcing = {
    id: 's-1',
    tenantId: TENANT,
    loadId: LOAD_ID,
    status: 'won',
    load: {
      id: LOAD_ID,
      code: 'LD-1',
      route: 'loadsmart',
      awardedParty: 'loadsmart',
      status: 'reached_loading',
    },
  };
  const saved: Charge[] = [];
  const repository = {
    findSourcingByLoad: vi.fn().mockResolvedValue(sourcing),
    findPartnerPayment: vi.fn().mockResolvedValue(options.carrierAdvance ?? null),
    terms: {
      findOneBy: vi.fn().mockResolvedValue({
        preapprovedCharges: options.preapproved ? [{ head: 'loading', maxAmount: null }] : [],
      }),
    },
    charges: {
      create: (row: Charge) => row,
      save: vi.fn(async (row: Charge) => {
        saved.push(row);
        return { id: 'c-1', loadId: LOAD_ID, ...row };
      }),
      findOneBy: vi.fn().mockResolvedValue(options.charge ?? null),
      find: vi.fn().mockResolvedValue([{ id: 'c-0' }]),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
    },
  };
  const notifier = { notifyPermission: vi.fn(), notifyUsers: vi.fn() };
  const service = new LsTrackingService(
    repository as never,
    { record: vi.fn() } as never,
    { log: vi.fn() } as never,
    { attachStaffUpload: vi.fn() } as never,
    { save: vi.fn() } as never,
    {} as never,
    notifier as never,
    {} as never,
  );
  return { service, repository, notifier, saved };
}

const actor = { id: 'tracking-1', role: 'ls_tracking' };

describe('Loadsmart charges: raising is Loadsmart’s approval, the shipper’s is final', () => {
  it('raises a charge with no proof file, waiting for the shipper', async () => {
    const { service, saved, notifier } = setup();
    await service.raiseCharge(actor, LOAD_ID, { head: 'loading', amount: 500 });
    expect(saved[0]).toMatchObject({ status: 'raised', proofFileKey: null, preapproved: false });
    expect(notifier.notifyPermission).not.toHaveBeenCalled();
  });

  it('a pre-approved head is approved on raising — no Super Admin step', async () => {
    const { service, saved, notifier } = setup({ preapproved: true });
    await service.raiseCharge(actor, LOAD_ID, { head: 'loading', amount: 500 });
    expect(saved[0]).toMatchObject({ status: 'approved', preapproved: true });
    expect(notifier.notifyPermission).not.toHaveBeenCalled();
  });

  it('a pre-approved loading charge joins a carrier advance still waiting', async () => {
    const { service } = setup({
      preapproved: true,
      carrierAdvance: { id: 'pp-1', status: 'raised', raisedBy: 'tracking-2' },
    });
    const raise = vi.spyOn(service, 'raisePartnerAdvance').mockResolvedValue({} as never);
    await service.raiseCharge(actor, LOAD_ID, { head: 'loading', amount: 500 });
    expect(raise).toHaveBeenCalledWith('tracking-2', LOAD_ID, { chargeIds: ['c-0', 'c-1'] });
  });
});

describe('Loadsmart charges: an approved loading charge and the carrier advance', () => {
  it('re-raises a waiting advance with the charge on it, as the member who raised it', async () => {
    for (const status of ['raised', 'on_hold']) {
      const { service } = setup({
        carrierAdvance: { id: 'pp-1', status, raisedBy: 'tracking-2' },
      });
      const raise = vi.spyOn(service, 'raisePartnerAdvance').mockResolvedValue({} as never);
      await service.attachChargeToWaitingAdvance(LOAD_ID, 'c-1');
      expect(raise).toHaveBeenCalledWith('tracking-2', LOAD_ID, { chargeIds: ['c-0', 'c-1'] });
    }
  });

  it('leaves an approved or paid carrier advance alone — the charge goes with the balance', async () => {
    for (const status of ['approved', 'paid']) {
      const { service } = setup({ carrierAdvance: { id: 'pp-1', status, raisedBy: 'tracking-2' } });
      const raise = vi.spyOn(service, 'raisePartnerAdvance');
      await service.attachChargeToWaitingAdvance(LOAD_ID, 'c-1');
      expect(raise).not.toHaveBeenCalled();
    }
  });

  it('does nothing when the charge already travels with the advance', async () => {
    const { service } = setup({
      carrierAdvance: { id: 'pp-1', status: 'raised', raisedBy: 'tracking-2' },
    });
    const raise = vi.spyOn(service, 'raisePartnerAdvance');
    await service.attachChargeToWaitingAdvance(LOAD_ID, 'c-0');
    expect(raise).not.toHaveBeenCalled();
  });
});

describe('Loadsmart charges: answering the shipper’s question', () => {
  const queried = {
    id: 'c-1',
    loadId: LOAD_ID,
    tenantId: TENANT,
    chargeType: 'unloading',
    amount: '800.00',
    status: 'queried',
    queryReason: 'Was this pre-authorized?',
    queriedBy: 'shipper-user-1',
  };

  it('puts the charge back with the shipper, records the tag and proof, and notifies the asker', async () => {
    const { service, repository } = setup({ charge: queried });
    const triggers = { enqueue: vi.fn().mockResolvedValue(undefined) };
    service.setNotificationTriggers(triggers as never);
    await service.replyToChargeQuery('tracking-1', LOAD_ID, 'c-1', {
      reply: 'Supervisor signed the slip — attached.',
      tag: 'proof_shared',
      attachmentFileKey: 'loads/charge-proof/slip.jpg',
    });
    expect(repository.charges.update).toHaveBeenCalledWith(
      { id: 'c-1', status: 'queried' },
      expect.objectContaining({
        status: 'raised',
        queryReply: 'Supervisor signed the slip — attached.',
        repliedBy: 'tracking-1',
        replyTag: 'proof_shared',
        replyFileKey: 'loads/charge-proof/slip.jpg',
      }),
    );
    expect(triggers.enqueue).toHaveBeenCalledWith(
      'load.charge_query_answered',
      TENANT,
      expect.objectContaining({
        chargeId: 'c-1',
        queriedBy: 'shipper-user-1',
        chargeLabel: 'Unloading',
        amount: '₹800',
      }),
    );
  });

  it('refuses to answer a charge the shipper has not queried', async () => {
    const { service } = setup({ charge: { ...queried, status: 'raised' } });
    await expect(
      service.replyToChargeQuery('tracking-1', LOAD_ID, 'c-1', { reply: 'Hi' }),
    ).rejects.toThrow('The shipper has not queried this charge');
  });
});
