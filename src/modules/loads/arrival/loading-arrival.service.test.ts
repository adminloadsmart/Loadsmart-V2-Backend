import { describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../../../shared/errors';
import { LoadingArrivalService } from './loading-arrival.service';

const file = { bytes: new Uint8Array([1]), mimeType: 'application/pdf', fileName: 'a.pdf' };

function setup(load: Record<string, unknown> = {}) {
  const row = {
    id: 'l1',
    code: 'LD-1',
    route: 'loadsmart',
    awardedParty: 'loadsmart',
    status: 'reached_loading',
    invoiceFileKey: null,
    ewayBillFileKey: null,
    elrFileKey: null,
    elrRequestedAt: null,
    elrGeneratedAt: null,
    arrivalDisputedAt: null,
    ...load,
  };
  const loadRepository = {
    findById: vi.fn().mockResolvedValue(row),
    update: vi.fn().mockImplementation(async (_t, _l, fields) => ({ ...row, ...fields })),
  };
  const documents = {
    save: vi.fn().mockImplementation(async (_t, l, fields) => ({ ...l, ...fields })),
  };
  const storage = { uploadTenantFile: vi.fn().mockResolvedValue({ key: 'k1' }) };
  const activity = { record: vi.fn().mockResolvedValue({}) };
  const staff = {
    arrivalDisputed: vi.fn().mockResolvedValue(undefined),
    papersToReview: vi.fn().mockResolvedValue(undefined),
    elrRequested: vi.fn().mockResolvedValue(undefined),
  };
  const service = new LoadingArrivalService(
    loadRepository as never,
    documents as never,
    storage as never,
    activity as never,
  );
  service.setStaffNotifier(staff);
  return { service, loadRepository, documents, storage, activity, staff };
}

describe('LS_N_0074 — Not reached', () => {
  it('flags the arrival Disputed and opens a ticket for Tracking, once', async () => {
    const { service, loadRepository, staff } = setup();
    expect(await service.disputeArrival('t', 'u', 'l1', 'whatsapp')).toEqual({ already: false });
    expect(loadRepository.update).toHaveBeenCalledWith(
      't',
      'l1',
      expect.objectContaining({ arrivalDisputedBy: 'u', arrivalDisputedAt: expect.any(Date) }),
    );
    expect(staff.arrivalDisputed).toHaveBeenCalledTimes(1);

    const again = setup({ arrivalDisputedAt: new Date() });
    expect(await again.service.disputeArrival('t', 'u', 'l1')).toEqual({ already: true });
    expect(again.staff.arrivalDisputed).not.toHaveBeenCalled();
  });

  it('is refused once the load has moved past the loading point', async () => {
    const { service } = setup({ status: 'loaded' });
    await expect(service.disputeArrival('t', 'u', 'l1')).rejects.toBeInstanceOf(ConflictError);
  });

  it('Tracking confirms (flag cleared, stage kept) or reverts (back to In transit to loading)', async () => {
    const confirm = setup({ arrivalDisputedAt: new Date() });
    await confirm.service.decideDispute('t', 'ops', 'l1', 'confirm');
    const confirmed = confirm.loadRepository.update.mock.calls[0][2];
    expect(confirmed).toMatchObject({ arrivalDisputedAt: null });
    expect(confirmed.status).toBeUndefined();

    const revert = setup({ arrivalDisputedAt: new Date() });
    await revert.service.decideDispute('t', 'ops', 'l1', 'revert');
    expect(revert.loadRepository.update.mock.calls[0][2]).toMatchObject({
      arrivalDisputedAt: null,
      status: 'in_transit_loading',
      atPlantAt: null,
    });
    await expect(setup().service.decideDispute('t', 'ops', 'l1', 'confirm')).rejects.toBeInstanceOf(
      ConflictError,
    );
  });
});

describe('LS_N_0074 — Upload papers', () => {
  it('saves the three papers pending review and tells Tracking', async () => {
    const { service, documents, staff } = setup();
    const result = await service.submitPapers({
      tenantId: 't',
      loadId: 'l1',
      userId: 'u',
      files: { invoice: file, ewayBill: file, lr: file },
      requestElr: false,
      via: 'whatsapp',
    });
    expect(result).toMatchObject({ status: 'saved', elrRequested: false });
    expect(documents.save.mock.calls[0][2]).toMatchObject({
      invoiceFileKey: 'k1',
      ewayBillFileKey: 'k1',
      elrFileKey: 'k1',
    });
    expect(staff.papersToReview).toHaveBeenCalledWith(expect.anything(), [
      'goods invoice',
      'e-way bill',
      'LR',
    ]);
    expect(staff.elrRequested).not.toHaveBeenCalled();
  });

  it('needs the LR unless Issue an e-LR for me is ticked, and then asks Tracking to issue it', async () => {
    const files = { invoice: file, ewayBill: file };
    const input = { tenantId: 't', loadId: 'l1', userId: 'u', files, via: 'whatsapp' as const };
    const missing = setup();
    expect(await missing.service.submitPapers({ ...input, requestElr: false })).toEqual({
      status: 'missing',
      missing: ['LR'],
    });
    expect(missing.documents.save).not.toHaveBeenCalled();

    const ticked = setup();
    expect(await ticked.service.submitPapers({ ...input, requestElr: true })).toMatchObject({
      status: 'saved',
      elrRequested: true,
    });
    expect(ticked.documents.save.mock.calls[0][2]).toMatchObject({ elrRequestedBy: 'u' });
    expect(ticked.staff.elrRequested).toHaveBeenCalledTimes(1);
  });

  it('counts a paper already on the load, and refuses a load that left the loading point', async () => {
    const { service } = setup({ invoiceFileKey: 'old', ewayBillFileKey: 'old2' });
    expect(
      await service.submitPapers({
        tenantId: 't',
        loadId: 'l1',
        userId: 'u',
        files: { lr: file },
        requestElr: false,
        via: 'web',
      }),
    ).toMatchObject({ status: 'saved' });
    const gone = setup({ status: 'in_transit_unloading' });
    expect(
      await gone.service.submitPapers({
        tenantId: 't',
        loadId: 'l1',
        userId: 'u',
        files: {},
        requestElr: true,
        via: 'web',
      }),
    ).toEqual({ status: 'not_open' });
  });

  it('Request e-LR is a no-op the second time', async () => {
    const first = setup();
    expect(await first.service.requestElr('t', 'u', 'l1')).toEqual({ already: false });
    const second = setup({ elrRequestedAt: new Date() });
    expect(await second.service.requestElr('t', 'u', 'l1')).toEqual({ already: true });
  });
});
