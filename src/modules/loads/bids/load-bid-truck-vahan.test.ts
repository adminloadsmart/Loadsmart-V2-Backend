import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../../audit/audit.service';
import type { TransporterService } from '../../masters/transporter/transporter.service';
import { ConflictError, ValidationError } from '../../../shared/errors';
import type { LoadEntity } from '../entities/load.entity';
import type { LoadActivityService } from '../activity/load-activity.service';
import type { LoadStageService } from '../core/load-stage.service';
import type { LoadRepository } from '../core/load.repository';
import type { LoadVerificationService } from '../verification/load-verification.service';
import type { LoadBidEntity } from './load-bid.entity';
import type { LoadBidRepository } from './load-bid.repository';
import { LoadBidService } from './load-bid.service';

const NOW = new Date('2026-10-27T10:00:00Z');

const marketLoad = {
  id: 'load-1',
  tenantId: 'tenant-1',
  code: 'LOAD-0042',
  status: 'created',
  postingType: 'market_fleet',
  postingId: 'posting-1',
  freightType: 'flat',
  createdAt: new Date('2026-10-27T08:00:00Z'),
} as unknown as LoadEntity;

const liveBid = {
  id: 'bid-1',
  tenantId: 'tenant-1',
  loadId: 'load-1',
  source: 'transporter',
  status: 'received',
  rate: '40000',
  vehicleNumber: null,
  truckVerified: null,
  transporterId: 'transporter-1',
  rateHistory: [],
  expiresAt: new Date('2026-10-27T13:00:00Z'),
  createdAt: new Date('2026-10-27T09:30:00Z'),
} as unknown as LoadBidEntity;

type Vahan = { status: string; failures?: string[] };

function setup(vahan: Vahan, live: LoadBidEntity | null = null) {
  const bidRepository = {
    findPosting: vi.fn(async () => ({
      // Posted 2 h ago, truck reports in 5 h: bidding is open.
      createdAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1000),
      pickupAt: new Date(NOW.getTime() + 5 * 60 * 60 * 1000),
      bidWindowExtraMinutes: 0,
    })),
    findTransporterRecipient: vi.fn(async () => ({ id: 'recipient-1' })),
    findLive: vi.fn(async () => live),
    findById: vi.fn(async () => live),
    create: vi.fn(
      async (data: object) =>
        ({ ...liveBid, ...data, id: 'bid-new', status: 'received' }) as unknown as LoadBidEntity,
    ),
    update: vi.fn(
      async (current: LoadBidEntity, data: object) =>
        ({ ...current, ...data }) as unknown as LoadBidEntity,
    ),
  } as unknown as LoadBidRepository;
  const verification = {
    verifyTruck: vi.fn(async () => ({ id: 'check-1', failures: [], ...vahan })),
  } as unknown as LoadVerificationService;
  const service = new LoadBidService(
    bidRepository,
    {
      findById: vi.fn(async () => marketLoad),
      findActiveByVehicleNumber: vi.fn(async () => null),
    } as unknown as LoadRepository,
    {
      getTransporter: vi.fn(async () => ({ id: 'transporter-1' })),
    } as unknown as TransporterService,
    { transition: vi.fn(async () => marketLoad) } as unknown as LoadStageService,
    { record: vi.fn(async () => undefined) } as unknown as LoadActivityService,
    { log: vi.fn(async () => undefined) } as unknown as AuditService,
    verification,
    {},
    undefined,
    () => NOW,
  );
  return { service, bidRepository, verification };
}

const notFound: Vahan = { status: 'failed', failures: ['Truck not found on VAHAN'] };

async function expectVahanRefusal(promise: Promise<unknown>) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ConflictError);
  expect(error).toMatchObject({
    statusCode: 409,
    message:
      'Truck PB10ZM2977 failed the VAHAN check (Truck not found on VAHAN). Ask the transporter for a different truck.',
    details: {
      reason: 'vahan_failed',
      vehicleNumber: 'PB10ZM2977',
      failures: ['Truck not found on VAHAN'],
      verificationId: 'check-1',
    },
  });
}

describe('A transporter bid (POST /loads/:loadId/bids) with a truck', () => {
  const input = { transporterId: 'transporter-1', rate: 42000, vehicleNumber: 'pb10 zm2977' };

  it('is refused, with nothing saved, when VAHAN fails the truck', async () => {
    const { service, bidRepository } = setup(notFound);
    await expectVahanRefusal(service.recordBid('tenant-1', 'user-1', 'load-1', input));
    expect(bidRepository.create).not.toHaveBeenCalled();
    expect(bidRepository.update).not.toHaveBeenCalled();
  });

  it('does not revise a live bid when the new truck fails VAHAN', async () => {
    const { service, bidRepository } = setup(notFound, liveBid);
    await expectVahanRefusal(service.recordBid('tenant-1', 'user-1', 'load-1', input));
    expect(bidRepository.update).not.toHaveBeenCalled();
  });

  it('is saved verified when VAHAN passes the truck — in one write', async () => {
    const { service, bidRepository } = setup({ status: 'passed' });
    await service.recordBid('tenant-1', 'user-1', 'load-1', input);
    expect(bidRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ vehicleNumber: 'PB10ZM2977', truckVerified: true }),
    );
    expect(bidRepository.update).not.toHaveBeenCalled();
  });

  it('is saved unverified when VAHAN could not be reached', async () => {
    const { service, bidRepository } = setup({ status: 'unavailable' });
    await service.recordBid('tenant-1', 'user-1', 'load-1', input);
    expect(bidRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ truckVerified: null }),
    );
  });

  it('is not checked on VAHAN again when the live bid keeps its passed truck', async () => {
    const { service, verification } = setup(notFound, {
      ...liveBid,
      vehicleNumber: 'PB10ZM2977',
      truckVerified: true,
    } as LoadBidEntity);
    await service.recordBid('tenant-1', 'user-1', 'load-1', { ...input, rate: 41000 });
    expect(verification.verifyTruck).not.toHaveBeenCalled();
  });

  it.each([undefined, '', '   '])(
    'is refused before anything is checked or saved when the truck is %j',
    async (vehicleNumber) => {
      const { service, verification, bidRepository } = setup({ status: 'passed' });
      const error = await service
        .recordBid('tenant-1', 'user-1', 'load-1', {
          transporterId: 'transporter-1',
          rate: 42000,
          vehicleNumber,
        })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({
        statusCode: 400,
        message: 'Truck number is mandatory to log a bid',
        details: { reason: 'vehicle_missing', field: 'vehicleNumber' },
      });
      expect(verification.verifyTruck).not.toHaveBeenCalled();
      expect(bidRepository.create).not.toHaveBeenCalled();
    },
  );
});

describe('Adding the truck to a bid (PATCH /loads/:loadId/bids/:bidId)', () => {
  it('leaves the bid as it was when VAHAN fails the truck', async () => {
    const { service, bidRepository } = setup(notFound, liveBid);
    await expectVahanRefusal(
      service.setBidTruck('tenant-1', 'user-1', 'load-1', 'bid-1', 'PB10ZM2977'),
    );
    expect(bidRepository.update).not.toHaveBeenCalled();
  });

  it('saves the truck with its verdict in one write when VAHAN passes it', async () => {
    const { service, bidRepository } = setup({ status: 'passed' }, liveBid);
    await service.setBidTruck('tenant-1', 'user-1', 'load-1', 'bid-1', 'PB10ZM2977');
    expect(bidRepository.update).toHaveBeenCalledTimes(1);
    expect(bidRepository.update).toHaveBeenCalledWith(liveBid, {
      vehicleNumber: 'PB10ZM2977',
      truckVerified: true,
    });
  });
});

describe("A transporter's WhatsApp bid with a truck", () => {
  it('is refused, with nothing saved, when VAHAN fails the truck', async () => {
    const { service, bidRepository } = setup(notFound);
    await expectVahanRefusal(
      service.recordWhatsappBid('tenant-1', 'load-1', {
        transporterId: 'transporter-1',
        rate: 42000,
        vehicleNumber: 'PB10ZM2977',
      }),
    );
    expect(bidRepository.create).not.toHaveBeenCalled();
  });
});
