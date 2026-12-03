import { describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../../../shared/errors';
import { LoadPaymentService } from './load-payment.service';

/** U102: the balance is what's left after the advance, so the two can't be recorded out of order
 *  (a balance before the advance comes out as the whole freight, and the advance pays it twice). */
function serviceFor(load: Record<string, unknown>) {
  const loads = { findById: vi.fn().mockResolvedValue(load) };
  const service = new LoadPaymentService(
    {} as never,
    loads as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return service;
}

const ownTransporterLoad = {
  id: 'load-1',
  tenantId: 'tenant-1',
  postingType: 'market_fleet',
  route: 'own_transporter',
  status: 'invoice_generated',
  deliveredAt: new Date('2026-11-27T10:00:00Z'),
  loadingConfirmedAt: new Date('2026-11-25T10:00:00Z'),
  advancePercentage: '70',
  advancePaidAt: null,
  balancePaidAt: null,
};
const balance = { utrReference: 'UTR123', paymentDate: '2026-11-28' };
const advance = {
  utrReference: 'UTR122',
  account: 'HDFC 1234',
  paymentMode: 'neft',
  paymentDate: '2026-11-26',
};

describe('advance and balance are recorded in order', () => {
  it('asks for the advance before the balance when one was agreed', async () => {
    const service = serviceFor(ownTransporterLoad);
    await expect(
      service.recordBalance('tenant-1', 'user-1', 'shipper', 'load-1', balance as never),
    ).rejects.toThrow(
      new ConflictError(
        "Record the advance first — the balance is what's left of the freight after it",
      ),
    );
  });

  it('refuses an advance once the balance has settled the load', async () => {
    const service = serviceFor({
      ...ownTransporterLoad,
      status: 'payment',
      advancePercentage: '0',
      balancePaidAt: new Date('2026-11-28T10:00:00Z'),
    });
    await expect(
      service.recordAdvance('tenant-1', 'user-1', 'shipper', 'load-1', advance as never),
    ).rejects.toThrow(/balance is already recorded/);
  });
});
