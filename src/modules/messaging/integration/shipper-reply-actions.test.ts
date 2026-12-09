import { describe, expect, it } from 'vitest';
import { ConflictError, NotFoundError } from '../../../shared/errors';
import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import { InboundResolution } from '../messaging.types';
import { RecipientLoadContext } from '../router/reply-router.ports';
import { ShipperReplyActions } from './shipper-reply-actions';
import { storedPhoneVariantsOf } from './phone-variants';
import {
  CallRateGateway,
  LiveLoadsmartBid,
  TappedBid,
  MemoGateway,
  ShipperBidGateway,
  ShipperLoad,
  ShipperLoadStore,
  ShipperUser,
} from './load-notices.interface';

const USER: ShipperUser = { id: 'user-1', tenantId: 'tenant-1' };
const LOAD: ShipperLoad = {
  tenantId: 'tenant-1',
  loadId: 'load-1',
  loadCode: 'LD-1001',
  vehicleNumber: 'PB10AB1234',
  driverName: 'Ramesh',
};
const CONTEXT: RecipientLoadContext = {
  tenantId: 'tenant-1',
  loadId: 'load-1',
  loadRef: 'LD-1001',
  recipientKind: 'shipper_user',
  recipientRefId: 'user-1',
  messageLogId: 'log-1',
};
const inbound = {} as WhatsappInboundEntity;

interface SetupOptions {
  memoStatus?: string | null;
  bid?: LiveLoadsmartBid | null;
  latestAnswer?: InboundResolution | null;
  failWith?: Error;
  tappedBid?: TappedBid | null;
  dispute?: Awaited<ReturnType<CallRateGateway['disputeCallRate']>>;
}

function setup({
  memoStatus = 'sent',
  bid = null,
  latestAnswer = null,
  failWith,
  tappedBid = null,
  dispute = 'disputed',
}: SetupOptions = {}) {
  const calls: unknown[][] = [];
  const store: ShipperLoadStore = {
    findUser: async (id) => (id === USER.id ? USER : null),
    findUsersByPhone: async (phones) => (phones.includes('9876500004') ? [USER] : []),
    findLoadsAwaitingMemo: async () => (bid ? [] : [LOAD]),
    findLoadsWithLoadsmartBid: async () => (bid ? [LOAD] : []),
    findLoad: async () => LOAD,
    findLiveLoadsmartBid: async () => bid,
    listLiveBids: async () =>
      bid ? [{ ...bid, vehicleNumber: null, source: 'loadsmart', bidderName: null }] : [],
    latestAnswer: async () => latestAnswer,
    memoOfMessage: async () => null,
    templateKeyOfMessage: async () => (tappedBid ? 'LS_N_0067' : null),
    bidOfMessage: async () => tappedBid,
    chargeOfMessage: async () => null,
    chargeBeingQueried: async () => null,
  };
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      if (failWith) throw failWith;
      calls.push([name, ...args]);
      return {};
    };
  const memos: MemoGateway = {
    getCurrent: async () => {
      if (memoStatus === null) throw new NotFoundError('no memo');
      return { id: 'memo-1', status: memoStatus, vehicleNumber: 'PB10AB1234' };
    },
    accept: record('acceptMemo'),
    reject: record('rejectMemo'),
    requestNewMemo: async () => 'requested' as const,
  };
  const bids: ShipperBidGateway = {
    acceptBid: record('acceptBid'),
    counterBid: record('counterBid'),
    rejectBid: record('rejectBid'),
  };
  const callRates: CallRateGateway = {
    disputeCallRate: async (...args) => {
      calls.push(['disputeCallRate', ...args]);
      return dispute;
    },
  };
  return { actions: new ShipperReplyActions(store, memos, bids, callRates), calls };
}

const LS_BID: LiveLoadsmartBid = { id: 'bid-ls', rate: '47500.00' };

describe("ShipperReplyActions — Loadsmart's bid (LS_N_0067)", () => {
  it('Accept accepts the bid as the user who posted the load', async () => {
    const { actions, calls } = setup({ bid: LS_BID });
    const outcome = await actions.applyOfferAction(CONTEXT, 'accept', inbound);
    expect(calls).toEqual([['acceptBid', 'tenant-1', 'user-1', 'load-1', 'bid-ls']]);
    expect(outcome).toMatchObject({
      resolution: 'accepted',
      confirmationText:
        "LD-1001: Done. We'll send you the load memo with the driver details shortly. Check it and accept it, and we'll send the truck to the loading point.",
    });
  });

  it('Negotiate asks for the price; the typed price is noted and Placement will call', async () => {
    const { actions, calls } = setup({ bid: LS_BID, latestAnswer: 'negotiating' });
    expect(await actions.applyOfferAction(CONTEXT, 'negotiate', inbound)).toEqual({
      resolution: 'negotiating',
      nextPrompt: 'price_request',
    });
    expect(await actions.stageOf(CONTEXT)).toBe('awaiting_rate');
    const outcome = await actions.applyRate(CONTEXT, 45000, null, inbound);
    expect(calls).toEqual([
      ['counterBid', 'tenant-1', 'user-1', 'load-1', 'bid-ls', { rate: 45000 }],
    ]);
    expect(outcome).toMatchObject({
      resolution: 'bid_recorded',
      confirmationText: 'LD-1001: Thanks. Our representative will call you shortly.',
    });
  });

  it('Reject rejects the bid and sends the shipper no reply', async () => {
    const { actions, calls } = setup({ bid: LS_BID });
    const outcome = await actions.applyOfferAction(CONTEXT, 'reject', inbound);
    expect(calls).toEqual([['rejectBid', 'tenant-1', 'user-1', 'load-1', 'bid-ls']]);
    expect(outcome.confirmationText).toBeUndefined();
  });

  it('a tap on an older bid after a revised one: "This bid has been updated"', async () => {
    const { actions, calls } = setup({
      bid: LS_BID,
      tappedBid: { bidId: 'bid-old', status: 'rejected', rejectionReason: 'replaced' },
    });
    const outcome = await actions.applyOfferAction(CONTEXT, 'accept', inbound);
    expect(calls).toEqual([]);
    expect(outcome).toMatchObject({
      resolution: 'late',
      confirmationText: 'This bid has been updated. Check the latest one.',
    });
  });

  it('a tap on a bid already accepted says so and changes nothing', async () => {
    const { actions, calls } = setup({
      tappedBid: { bidId: 'bid-ls', status: 'accepted', rejectionReason: null },
    });
    const outcome = await actions.applyOfferAction(CONTEXT, 'reject', inbound);
    expect(calls).toEqual([]);
    expect(outcome.confirmationText).toBe('This bid is already accepted.');
  });

  it('Not confirmed by me (LS_N_0137) disputes the call rate until the memo is accepted', async () => {
    const disputed = setup();
    expect(
      await disputed.actions.applyOfferAction(CONTEXT, 'not_confirmed', inbound),
    ).toMatchObject({ confirmationText: 'Noted. Our team will call you.' });
    expect(disputed.calls).toEqual([['disputeCallRate', 'tenant-1', 'load-1', 'user-1']]);
    const late = setup({ dispute: 'confirmed_by_memo' });
    expect(await late.actions.applyOfferAction(CONTEXT, 'not_confirmed', inbound)).toMatchObject({
      resolution: 'late',
    });
  });

  it("the bid service's refusal comes back as late, not an error", async () => {
    const { actions } = setup({
      bid: LS_BID,
      failWith: new ConflictError('Bidding on this load has closed'),
    });
    expect(await actions.applyOfferAction(CONTEXT, 'accept', inbound)).toMatchObject({
      resolution: 'late',
      note: 'Bidding on this load has closed',
    });
  });

  it('the load is open to the sender while the bid is live', async () => {
    const { actions } = setup({ bid: LS_BID });
    expect(await actions.findOpenLoadsForSender({ phone: '919876500004', userId: null })).toEqual([
      expect.objectContaining({
        loadRef: 'LD-1001',
        recipientKind: 'shipper_user',
        stage: 'offered',
      }),
    ]);
  });
});

describe('ShipperReplyActions — the load memo (LS_N_0069)', () => {
  it('matches the sender to the user by their 10-digit number', () => {
    expect(storedPhoneVariantsOf('919876500004')).toEqual(['9876500004', '919876500004']);
  });

  it('Accept memo accepts the memo as the user who posted the load', async () => {
    const { actions, calls } = setup();
    const outcome = await actions.applyOfferAction(CONTEXT, 'accept', inbound);
    expect(calls).toEqual([['acceptMemo', 'tenant-1', 'user-1', 'load-1', {}]]);
    expect(outcome).toMatchObject({
      resolution: 'accepted',
      confirmationText: 'LD-1001: Confirmed. Truck PB10AB1234 is on its way.',
    });
  });

  it('an expired memo is not accepted: "This memo has expired"', async () => {
    const { actions, calls } = setup({ memoStatus: 'expired' });
    const outcome = await actions.applyOfferAction(CONTEXT, 'accept', inbound);
    expect(calls).toHaveLength(0);
    expect(outcome).toMatchObject({
      resolution: 'late',
      confirmationText: "LD-1001: This memo has expired. We'll send a new one.",
    });
  });

  it('no memo → closed; a price with no live bid, or Reject on a memo, goes to review', async () => {
    expect(await setup({ memoStatus: null }).actions.stageOf(CONTEXT)).toBe('closed');
    const { actions } = setup();
    expect((await actions.applyRate(CONTEXT, 45000, null, inbound)).resolution).toBe(
      'needs_review',
    );
    expect((await actions.applyOfferAction(CONTEXT, 'reject', inbound)).resolution).toBe(
      'needs_review',
    );
  });
});
