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

describe('Loadsmart charges: Tracking raises → Super Admin approves → the shipper approves', () => {
  it('raises a charge with no proof file, waiting for Super Admin first', async () => {
    const { service, saved, notifier } = setup();
    await service.raiseCharge(actor, LOAD_ID, { head: 'loading', amount: 500 });
    expect(saved[0]).toMatchObject({
      status: 'pending_admin',
      proofFileKey: null,
      preapproved: false,
    });
    expect(notifier.notifyPermission).toHaveBeenCalledWith(
      ['loadsmart.money.approve'],
      expect.objectContaining({ type: 'charge.pending_admin' }),
      'tracking-1',
    );
  });

  it('a pre-approved head is only marked — it still goes to Super Admin, then the shipper', async () => {
    const { service, saved } = setup({ preapproved: true });
    await service.raiseCharge(actor, LOAD_ID, { head: 'loading', amount: 500 });
    expect(saved[0]).toMatchObject({ status: 'pending_admin', preapproved: true });
    expect(saved[0]).not.toHaveProperty('decidedAt');
  });

  it('a charge platform admin raises is admin-approved on creation and goes to the shipper', async () => {
    const { service, saved, notifier } = setup();
    await service.raiseCharge({ id: 'admin-1', role: 'platform_admin' }, LOAD_ID, {
      head: 'loading',
      amount: 500,
    });
    expect(saved[0]).toMatchObject({
      status: 'raised',
      raisedBy: 'admin-1',
      adminDecidedBy: 'admin-1',
    });
    expect(saved[0].adminDecidedAt).toBeInstanceOf(Date);
    expect(notifier.notifyPermission).not.toHaveBeenCalled();
  });

  const waiting = {
    id: 'c-1',
    status: 'pending_admin',
    chargeType: 'loading',
    amount: '500',
    raisedBy: 'tracking-1',
  };

  it('Super Admin approving sends it to the shipper — it does not count yet', async () => {
    const { service, repository, notifier } = setup({
      charge: waiting,
      carrierAdvance: { id: 'pp-1', status: 'raised', raisedBy: 'tracking-2' },
    });
    const raise = vi.spyOn(service, 'raisePartnerAdvance');
    await service.decideChargeAsAdmin('admin-1', LOAD_ID, 'c-1', { decision: 'approved' });
    expect(repository.charges.update).toHaveBeenCalledWith(
      { id: 'c-1', status: 'pending_admin' },
      expect.objectContaining({ status: 'raised', adminDecidedBy: 'admin-1' }),
    );
    expect(notifier.notifyUsers).toHaveBeenCalledWith(
      ['tracking-1'],
      expect.objectContaining({ type: 'charge.admin_approved' }),
    );
    expect(raise).not.toHaveBeenCalled();
  });

  it('Super Admin rejecting needs a reason, and the shipper never sees it', async () => {
    const noReason = setup({ charge: waiting });
    await expect(
      noReason.service.decideChargeAsAdmin('admin-1', LOAD_ID, 'c-1', { decision: 'rejected' }),
    ).rejects.toThrow(/reason/);

    const { service, repository } = setup({ charge: waiting });
    await service.decideChargeAsAdmin('admin-1', LOAD_ID, 'c-1', {
      decision: 'rejected',
      reason: 'No proof',
    });
    expect(repository.charges.update).toHaveBeenCalledWith(
      { id: 'c-1', status: 'pending_admin' },
      expect.objectContaining({ status: 'rejected', rejectionReason: 'No proof' }),
    );
  });

  it('refuses a charge already with the shipper', async () => {
    const { service } = setup({ charge: { ...waiting, status: 'raised' } });
    await expect(
      service.decideChargeAsAdmin('admin-1', LOAD_ID, 'c-1', { decision: 'approved' }),
    ).rejects.toThrow(/already with the shipper/);
  });
});

describe('Loadsmart charges: a loading charge the shipper approved, and the carrier advance', () => {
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
