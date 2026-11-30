import { describe, expect, it, vi } from 'vitest';
import { LoadStageService } from './load-stage.service';

/** The vehicle release LoadStageService.transition does once a load is delivered, closed or
 *  cancelled — so the truck (and, via the loads table, its driver) is free for the next trip. */
function stageFixture(load: Record<string, unknown>, otherActive: Record<string, unknown>[] = []) {
  const repository = {
    findById: vi.fn(async () => load),
    updateStatus: vi.fn(
      async (_t: string, _id: string, _from: unknown, to: string, fields: object) => ({
        ...load,
        ...fields,
        status: to,
      }),
    ),
    findActiveByVehicles: vi.fn(async () => otherActive),
    recordAwardOutcomes: vi.fn(),
  };
  const history = {
    transaction: async (work: (manager: unknown) => unknown) => work({}),
    recordMove: vi.fn(),
  };
  const vehicleService = { setOperationalStatus: vi.fn(async () => ({})) };
  const service = new LoadStageService(
    repository as never,
    { record: vi.fn() } as never,
    { log: vi.fn() } as never,
    vehicleService as never,
    history as never,
  );
  return { service, repository, vehicleService };
}

const ownFleetLoad = {
  id: 'load-1',
  code: 'LD-1',
  tenantId: 't-1',
  route: 'own_fleet',
  status: 'truck_assigned',
  vehicleId: 'v-1',
  driverId: 'd-1',
  createdBy: 'creator',
  updatedBy: 'editor',
};

const closableLoad = {
  ...ownFleetLoad,
  status: 'delivered_ok',
  elrFileKey: 'lr.pdf',
  podFileKey: 'pod.pdf',
  podStatus: 'accepted',
};

const cancel = (service: LoadStageService, actorId: string | null = 'u-1') =>
  service.transition({
    tenantId: 't-1',
    loadId: 'load-1',
    trigger: 'load_cancelled',
    actorType: 'shipper',
    actorId,
    fields: { cancelledAt: new Date() },
  });

describe('freeing the truck after a load ends', () => {
  it('sets an own-fleet truck idle when its load is cancelled', async () => {
    const { service, vehicleService } = stageFixture(ownFleetLoad);
    const updated = await cancel(service);
    expect(updated.status).toBe('cancelled');
    expect(vehicleService.setOperationalStatus).toHaveBeenCalledWith('t-1', 'u-1', 'v-1', {
      operationalStatus: 'idle',
      reason: 'Load LD-1 cancelled',
    });
  });

  it('sets the truck idle when its load closes', async () => {
    const { service, vehicleService } = stageFixture(closableLoad);
    const updated = await service.transition({
      tenantId: 't-1',
      loadId: 'load-1',
      trigger: 'settled',
      actorId: 'u-1',
    });
    expect(updated.status).toBe('closed');
    expect(vehicleService.setOperationalStatus).toHaveBeenCalledWith(
      't-1',
      'u-1',
      'v-1',
      expect.objectContaining({ operationalStatus: 'idle' }),
    );
  });

  it('leaves the truck alone when it is already on its next load', async () => {
    const { service, vehicleService } = stageFixture(closableLoad, [{ id: 'load-2' }]);
    await service.transition({
      tenantId: 't-1',
      loadId: 'load-1',
      trigger: 'settled',
      actorId: 'u-1',
    });
    expect(vehicleService.setOperationalStatus).not.toHaveBeenCalled();
  });

  it('still frees the truck on a system move, as the load’s last editor', async () => {
    const { service, vehicleService } = stageFixture(closableLoad);
    await service.transition({
      tenantId: 't-1',
      loadId: 'load-1',
      trigger: 'settled',
      actorId: null,
    });
    expect(vehicleService.setOperationalStatus).toHaveBeenCalledWith(
      't-1',
      'editor',
      'v-1',
      expect.objectContaining({ operationalStatus: 'idle' }),
    );
  });

  it('keeps the cancellation when the release fails', async () => {
    const { service, vehicleService } = stageFixture(ownFleetLoad);
    vehicleService.setOperationalStatus.mockRejectedValueOnce(new Error('db down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const updated = await cancel(service);
    expect(updated.status).toBe('cancelled');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
