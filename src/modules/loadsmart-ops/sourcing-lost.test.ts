import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { LoadActivityService } from '../loads/activity/load-activity.service';
import type { LoadEntity } from '../loads/entities/load.entity';
import type { LoadsmartRepository } from './loadsmart.repository';
import { LsSourcingService } from './ls-sourcing.service';
import type { SourcingStatus } from './loadsmart.types';

function setup(status: SourcingStatus) {
  const sourcing = { id: 'src-1', loadId: 'load-1', status };
  const repository = {
    findSourcingByLoad: vi.fn(async () => sourcing),
    updateSourcing: vi.fn(async (_id: string, data: Partial<typeof sourcing>) =>
      Object.assign(sourcing, data),
    ),
  } as unknown as LoadsmartRepository;
  const activity = { record: vi.fn(async () => undefined) } as unknown as LoadActivityService;
  const audit = { log: vi.fn(async () => undefined) } as unknown as AuditService;
  const n = null as never;
  const service = new LsSourcingService(repository, activity, audit, n, n, n, n, n, n, n);
  return { service, sourcing, repository, activity };
}

const load = (route: LoadEntity['route']) =>
  ({ id: 'load-1', tenantId: 't-1', updatedBy: 'u-1', route }) as LoadEntity;

describe('Loadsmart loses the load when its truck is assigned on another route', () => {
  it.each(['pending_approval', 'posted', 'bid_sent', 'won'] as const)(
    'marks a %s sourcing lost',
    async (status) => {
      const { service, sourcing, activity } = setup(status);
      await service.markLostIfAssignedElsewhere(load('own_transporter'));
      expect(sourcing.status).toBe('lost');
      expect(activity.record).toHaveBeenCalled();
    },
  );

  it.each(['lost', 'cancelled'] as const)('leaves a %s sourcing as it is', async (status) => {
    const { service, sourcing, repository } = setup(status);
    await service.markLostIfAssignedElsewhere(load('indent'));
    expect(sourcing.status).toBe(status);
    expect(repository.updateSourcing).not.toHaveBeenCalled();
  });

  it('never marks a Loadsmart-route load lost', async () => {
    const { service, sourcing } = setup('won');
    await service.markLostIfAssignedElsewhere(load('loadsmart'));
    expect(sourcing.status).toBe('won');
  });
});
