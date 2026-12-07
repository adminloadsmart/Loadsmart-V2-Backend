import { describe, expect, it, vi } from 'vitest';
import { LoadService } from '../core/load.service';
import { LoadPostingService } from './load-posting.service';

// Edit Load: another loading / unloading point — a saved one or a new address, as on Post a load.
// Any city before bids (PUT /loads/post/:id); the posted city after (PATCH …/details and the load
// page's "Change loading point").

const PUNE = {
  id: 'lp-pune',
  title: 'Chakan Plant',
  city: 'Pune',
  state: 'Maharashtra',
  status: 'active',
};
const PUNE_2 = { ...PUNE, id: 'lp-pune-2', title: 'Talegaon DC' };
const MUMBAI = { ...PUNE, id: 'lp-mum', title: 'Bhiwandi', city: 'Mumbai' };
const INACTIVE = { ...PUNE_2, id: 'lp-off', status: 'inactive' };
const DROP_DELHI = { id: 'dp-del', location: 'Okhla DC', city: 'Delhi', state: 'Delhi' };
const DROP_DELHI_2 = { ...DROP_DELHI, id: 'dp-del-2', location: 'Narela DC' };
const DROP_JAIPUR = { id: 'dp-jai', location: 'Jaipur DC', city: 'Jaipur', state: 'Rajasthan' };

const posting = {
  id: 'p-1',
  mode: 'market_fleet',
  customerId: 'c-1',
  pickupLoadingPointId: PUNE.id,
  pickupAddress: { label: PUNE.title, city: 'Pune', state: 'Maharashtra' },
  dropCustomerDeliveryPointId: DROP_DELHI.id,
  dropLoadingPointId: null,
  dropAddress: { label: DROP_DELHI.location, city: 'Delhi', state: 'Delhi' },
};

const newAddress = (label: string, city: string, state: string) => ({
  label,
  areaLocality: 'Sector 5',
  city,
  state,
  pinCode: '411001',
  latitude: 18.5,
  longitude: 73.8,
  source: 'google' as const,
});

function fixture(loads: Record<string, unknown>[], posted: object = posting) {
  const service = Object.create(LoadPostingService.prototype) as LoadPostingService;
  const points = [PUNE, PUNE_2, MUMBAI, INACTIVE];
  const drops = [DROP_DELHI, DROP_DELHI_2, DROP_JAIPUR];
  const updatePosting = vi.fn();
  const updateLoad = vi.fn();
  const fencePoints = vi.fn();
  const saved: Array<Record<string, unknown>> = [];
  const manager = {
    getRepository: () => ({
      create: (row: Record<string, unknown>) => row,
      save: async (row: Record<string, unknown>) => {
        saved.push(row);
        return { ...row, id: `new-${saved.length}` };
      },
    }),
  };
  Object.assign(service, {
    repository: {
      findPostingById: async () => posted,
      listLoadsByPosting: async () => loads,
      findLoadingPoint: async (_t: string, id: string) => points.find((p) => p.id === id) ?? null,
      findUnloadingPoint: async (_t: string, customerId: string, id: string) =>
        customerId === 'c-1' ? (drops.find((d) => d.id === id) ?? null) : null,
      findCustomers: async (_t: string, ids: string[]) =>
        ids.includes('c-1') ? [{ id: 'c-1', name: 'ACME' }] : [],
      updatePosting,
    },
    loadRepository: { update: updateLoad },
    loadActivityService: { record: vi.fn() },
    auditService: { log: vi.fn() },
    dataSource: { transaction: (fn: (m: unknown) => unknown) => fn(manager) },
    describeExisting: async () => ({}),
    fencePoints,
  });
  return { service, updatePosting, updateLoad, fencePoints, saved, manager };
}

const open = [{ id: 'l-1', code: 'LOAD-1', status: 'created', awardedBidId: null }];
const awarded = [{ id: 'l-1', code: 'LOAD-1', status: 'truck_assigned', awardedBidId: 'b-1' }];

describe('LoadPostingService.editDetails — pickup / drop points', () => {
  it('takes another saved point in the posted city, clears the per-load override, fences it', async () => {
    const { service, updatePosting, updateLoad, fencePoints, manager } = fixture(awarded);
    await service.editDetails('t-1', 'u-1', 'p-1', {
      pickup: { loadingPointId: PUNE_2.id },
      drop: { customerDeliveryPointId: DROP_DELHI_2.id },
    });
    expect(updatePosting).toHaveBeenCalledWith(
      't-1',
      'p-1',
      expect.objectContaining({
        pickupLoadingPointId: PUNE_2.id,
        pickupAddress: expect.objectContaining({ label: 'Talegaon DC', city: 'Pune' }),
        dropCustomerDeliveryPointId: DROP_DELHI_2.id,
        dropLoadingPointId: null,
      }),
      manager,
    );
    expect(updateLoad).toHaveBeenCalledWith(
      't-1',
      'l-1',
      expect.objectContaining({ loadingPointId: null, loadingContactName: null }),
      manager,
    );
    expect(fencePoints).toHaveBeenCalledOnce();
  });

  it('never moves to another city — before or after bids, saved point or new address', async () => {
    for (const loads of [open, awarded]) {
      const { service, updatePosting } = fixture(loads);
      await expect(
        service.editDetails('t-1', 'u-1', 'p-1', { pickup: { loadingPointId: MUMBAI.id } }),
      ).rejects.toThrow(/city can't change — pick a loading point in Pune, Maharashtra/);
      await expect(
        service.editDetails('t-1', 'u-1', 'p-1', {
          pickup: { newAddress: newAddress('Bhiwandi', 'Mumbai', 'Maharashtra') },
        }),
      ).rejects.toThrow(/city can't change/);
      await expect(
        service.editDetails('t-1', 'u-1', 'p-1', {
          drop: { customerDeliveryPointId: DROP_JAIPUR.id },
        }),
      ).rejects.toThrow(/pick an unloading point in Delhi/);
      expect(updatePosting).not.toHaveBeenCalled();
    }
  });

  it('saves a new address as a master point, as Post a load does', async () => {
    const { service, updatePosting, saved, fencePoints } = fixture(awarded);
    await service.editDetails('t-1', 'u-1', 'p-1', {
      pickup: { newAddress: newAddress('Gate 2', 'Pune', 'Maharashtra') },
      drop: { newAddress: newAddress('Dock 4', 'Delhi', 'Delhi') },
    });
    // A new Loading Point master for the pickup, the customer's new unloading point for the drop.
    expect(saved).toEqual([
      expect.objectContaining({ title: 'Gate 2', city: 'Pune' }),
      expect.objectContaining({ customerId: 'c-1', location: 'Dock 4', city: 'Delhi' }),
    ]);
    expect(updatePosting).toHaveBeenCalledWith(
      't-1',
      'p-1',
      expect.objectContaining({
        pickupLoadingPointId: 'new-1',
        dropCustomerDeliveryPointId: 'new-2',
        dropLoadingPointId: null,
      }),
      expect.anything(),
    );
    expect(fencePoints).toHaveBeenCalledOnce();
  });

  it("refuses an inactive point, another customer's drop, and past-stage changes", async () => {
    await expect(
      fixture(open).service.editDetails('t-1', 'u-1', 'p-1', {
        pickup: { loadingPointId: INACTIVE.id },
      }),
    ).rejects.toThrow(/Only an active loading point/);
    await expect(
      fixture(open).service.editDetails('t-1', 'u-1', 'p-1', {
        drop: { loadingPointId: PUNE_2.id },
      }),
    ).rejects.toThrow(/customer's unloading points/);
    await expect(
      fixture([{ id: 'l-1', code: 'LOAD-1', status: 'loaded' }]).service.editDetails(
        't-1',
        'u-1',
        'p-1',
        { pickup: { loadingPointId: PUNE_2.id } },
      ),
    ).rejects.toThrow(/pickup point can't change once LOAD-1 is loaded/);
    await expect(
      fixture([{ id: 'l-1', code: 'LOAD-1', status: 'reached_unloading' }]).service.editDetails(
        't-1',
        'u-1',
        'p-1',
        { drop: { customerDeliveryPointId: DROP_DELHI_2.id } },
      ),
    ).rejects.toThrow(/unloading point can't change/);
  });

  it("refuses a drop at the pickup's own place (no customer: drop at a loading point)", async () => {
    const own = {
      ...posting,
      customerId: null,
      dropCustomerDeliveryPointId: null,
      dropLoadingPointId: PUNE_2.id,
      dropAddress: { label: PUNE_2.title, city: 'Pune', state: 'Maharashtra' },
    };
    await expect(
      fixture(open, own).service.editDetails('t-1', 'u-1', 'p-1', {
        drop: { loadingPointId: PUNE.id },
      }),
    ).rejects.toThrow(/can't be the same place/);
  });

  it('an area edit replaces the text Edit Load showed, never adding to it', async () => {
    const edit = async (address: object, input: object, side: 'pickup' | 'drop' = 'pickup') => {
      const key = side === 'pickup' ? 'pickupAddress' : 'dropAddress';
      const { service, updatePosting } = fixture(awarded, { ...posting, [key]: address });
      await service.editDetails('t-1', 'u-1', 'p-1', { [`${side}Area`]: input });
      return updatePosting.mock.calls[0][2][key];
    };
    const base = { city: 'Zirakpur', state: 'Punjab', pinCode: '140603' };
    // Only a label (a Google pick): the label was in the box.
    expect(
      await edit(
        { ...base, label: 'Savitry Greens 2', addressLine1: null, areaLocality: null },
        { areaLocality: 'Savitry Greens 10' },
      ),
    ).toMatchObject({ label: 'Savitry Greens 10', addressLine1: null, areaLocality: null });
    // A street line (a master point): the street was in the box.
    expect(
      await edit(
        { ...base, label: 'Demo Plant Mohali', addressLine1: 'Phase-8, Industrial Area' },
        { areaLocality: 'Phase-1' },
      ),
    ).toMatchObject({ label: 'Demo Plant Mohali', addressLine1: 'Phase-1', areaLocality: null });
    // An area already: it is replaced, the rest stays.
    expect(
      await edit(
        { ...base, label: 'Plant', addressLine1: 'Plot 4', areaLocality: 'Sector 5' },
        { areaLocality: 'Sector 9' },
      ),
    ).toMatchObject({ label: 'Plant', addressLine1: 'Plot 4', areaLocality: 'Sector 9' });
    // Both parts named: merged field by field, as before.
    expect(
      await edit(
        { ...base, label: 'Plant', addressLine1: 'Plot 4', areaLocality: null },
        { addressLine1: 'Plot 7', areaLocality: 'Sector 2' },
      ),
    ).toMatchObject({ label: 'Plant', addressLine1: 'Plot 7', areaLocality: 'Sector 2' });
    // The drop too.
    expect(
      await edit(
        { ...base, label: 'Okhla DC', addressLine1: null, areaLocality: null },
        { areaLocality: 'Okhla Phase 2' },
        'drop',
      ),
    ).toMatchObject({ label: 'Okhla Phase 2', areaLocality: null });
  });
});

describe('LoadPostingService.editDetails — reporting and deliver-by times', () => {
  const day = 86_400_000;
  const at = (days: number) => new Date(Date.now() + days * day);
  const timed = (pickup: number, deliver: number) =>
    fixture(awarded.slice(), { ...posting, pickupAt: at(pickup), deliverByAt: at(deliver) });
  const edit = (f: ReturnType<typeof fixture>, input: object) =>
    f.service.editDetails('t-1', 'u-1', 'p-1', input);

  it('takes both again when both have passed', async () => {
    const f = timed(-2, -1);
    const pickupAt = at(1).toISOString();
    const deliverByAt = at(2).toISOString();
    await edit(f, { pickupAt, deliverByAt });
    expect(f.updatePosting.mock.calls[0][2]).toMatchObject({
      pickupAt: new Date(pickupAt),
      deliverByAt: new Date(deliverByAt),
    });
  });

  it('keeps the deliver-by after the reporting time', async () => {
    await expect(edit(timed(-2, -1), { pickupAt: at(1).toISOString() })).rejects.toThrow(
      /Deliver by must be after/,
    );
    await expect(
      edit(timed(-2, -1), { pickupAt: at(3).toISOString(), deliverByAt: at(2).toISOString() }),
    ).rejects.toThrow(/Deliver by must be after/);
  });

  it('refuses a past reporting time, and a deliver-by that still fits', async () => {
    await expect(edit(timed(1, 2), { pickupAt: at(-1).toISOString() })).rejects.toThrow(/passed/);
    await expect(edit(timed(1, 2), { deliverByAt: at(4).toISOString() })).rejects.toThrow(
      /changes only when/,
    );
  });
});

describe('LoadPostingService.editPosting — before bids', () => {
  const full = (bids: number, pickupId: string, pickupInMs = 5 * 60_000) => {
    const own = { ...posting, mode: 'own_fleet', truckCount: 1, vehicleId: 'v-1' };
    const f = fixture([{ id: 'l-1', code: 'LOAD-1', status: 'truck_assigned' }], own);
    const repository = (f.service as unknown as { repository: object }).repository;
    Object.assign(repository, { countBids: async () => bids });
    Object.assign(f.service, {
      assertCustomerUsable: async () => ({ id: 'c-1', name: 'ACME' }),
      resolveCommodity: async () => ({ id: null, name: 'Steel' }),
      hooks: {},
    });
    const run = () =>
      f.service.editPosting('t-1', 'u-1', {} as never, 'p-1', {
        mode: 'own_fleet',
        truckCount: 1,
        customerId: 'c-1',
        // Soon: the minimum lead is only for posting, never for an edit.
        pickupAt: new Date(Date.now() + pickupInMs).toISOString(),
        pickup: { loadingPointId: pickupId },
        drop: { customerDeliveryPointId: DROP_JAIPUR.id },
      } as never);
    return { ...f, run };
  };

  it('takes points in another city and clears the per-load override', async () => {
    const { run, updatePosting, updateLoad } = full(0, MUMBAI.id);
    await run();
    expect(updatePosting.mock.calls[0][2]).toMatchObject({
      pickupLoadingPointId: MUMBAI.id,
      pickupAddress: { city: 'Mumbai' },
      dropCustomerDeliveryPointId: DROP_JAIPUR.id,
      dropAddress: { city: 'Jaipur' },
    });
    expect(updateLoad.mock.calls[0][2]).toMatchObject({
      loadingPointId: null,
      loadingContactName: null,
      loadingContactPhone: null,
    });
  });

  it('refuses a reporting time that has passed', async () => {
    const { run, updatePosting } = full(0, PUNE.id, -60_000);
    await expect(run()).rejects.toThrow(/reporting date and time has passed/);
    expect(updatePosting).not.toHaveBeenCalled();
  });

  it('keeps the override when the pickup stays', async () => {
    const { run, updateLoad } = full(0, PUNE.id);
    await run();
    expect(updateLoad.mock.calls[0][2]).not.toHaveProperty('loadingPointId');
  });

  it('is refused once bids are in', async () => {
    const { run, updatePosting } = full(1, MUMBAI.id);
    await expect(run()).rejects.toThrow(/Bids have come in/);
    expect(updatePosting).not.toHaveBeenCalled();
  });
});

describe('LoadService.setLoadingPoint — city', () => {
  const change = (locked: boolean, point: { id: string }) => {
    const service = Object.create(LoadService.prototype) as LoadService;
    const load = { id: 'l-1', code: 'LOAD-1', status: 'truck_assigned' };
    const update = vi.fn(async () => load);
    Object.assign(service, {
      repository: {
        findLoadingPoint: async () => point,
        isCityLocked: async () => locked,
        postedPickupCity: async () => ({ city: 'pune ', state: 'Maharashtra' }),
        update,
        findById: async () => load,
      },
      assertExists: async () => load,
      loadActivityService: { record: vi.fn() },
      auditService: { log: vi.fn() },
      notifyDriver: vi.fn(),
    });
    const run = () => service.setLoadingPoint('t-1', 'u-1', 'l-1', { loadingPointId: point.id });
    return { run, update };
  };

  it('moves only inside the posted city once locked, anywhere before', async () => {
    const refused = change(true, MUMBAI);
    await expect(refused.run()).rejects.toThrow(/city can't change — pick a loading point in/);
    expect(refused.update).not.toHaveBeenCalled();
    for (const allowed of [change(true, PUNE_2), change(false, MUMBAI)]) {
      await allowed.run();
      expect(allowed.update).toHaveBeenCalledOnce();
    }
  });
});
