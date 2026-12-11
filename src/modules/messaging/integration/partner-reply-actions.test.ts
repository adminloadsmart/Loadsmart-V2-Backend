import type { PartnerReductionLimit } from '../../loadsmart-ops/loadsmart.interface';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError, ValidationError } from '../../../shared/errors';
import { LoadBoardOffer } from '../../loadsmart-ops/loadsmart.interface';
import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import { InboundResolution, PartnerDriverChecks } from '../messaging.types';
import { parseDispatchDetails } from '../parsers/reply-value.parsers';
import { PartnerLoadStatus } from '../../loadsmart-ops/loadsmart.types';
import { NAME_DRIVER_REFUSALS } from '../../loads/memo/load-memo.constants';
import { OutboundResult } from '../outbound/outbound-message.service';
import { RecipientLoadContext, ReplyActions } from '../router/reply-router.ports';
import { CompositeReplyActions } from './composite-reply-actions';
import { PartnerBoardNotifier } from './partner-board-notifier';
import { PartnerBoardGateway, PartnerReplyActions, partnerStage } from './partner-reply-actions';
import { orderTemplateVariables } from '../templates/template-registry';

const inbound = {} as WhatsappInboundEntity;
const boardLoad = (overrides: Partial<LoadBoardOffer> = {}): LoadBoardOffer => ({
  sourcingId: 'sourcing-1',
  tenantId: 'tenant-1',
  loadId: 'load-1',
  loadCode: 'LOAD-0042',
  partnerRate: '42000.00',
  pickupLabel: 'Gurugram',
  dropLabel: 'Ludhiana',
  truckLabel: '24 ft',
  weightTonnes: '18.00',
  pickupAt: new Date(Date.UTC(2026, 10, 15, 4, 30)),
  pickupAddress: {
    label: 'Sohna plant',
    addressLine1: 'Plot 12',
    areaLocality: 'Sector 34',
    city: 'Gurugram',
    state: 'Haryana',
    pinCode: '122004',
    latitude: null,
    longitude: null,
    source: 'google',
  },
  dropAddress: {
    label: 'Ludhiana DC',
    addressLine1: null,
    areaLocality: 'Focal Point',
    city: 'Ludhiana',
    state: 'Punjab',
    pinCode: '141010',
    latitude: null,
    longitude: null,
    source: 'pincode',
  },
  truckPick: { body: 'open', wheel: 10, capacityTons: 18, bodyLengthFt: '24' },
  // 1 h before the 10:00 IST reporting time.
  biddingClosesAt: new Date(Date.UTC(2026, 10, 15, 3, 30)),
  goods: 'Steel coils',
  packaging: 'cartons',
  isOdc: false,
  deliverByAt: null,
  note: null,
  partners: [
    { id: 'partner-A', name: 'A', phone: '9876543210' },
    { id: 'partner-B', name: 'B', phone: '9876543211' },
  ],
  ...overrides,
});

class FakeBoard implements PartnerBoardGateway {
  partners = [{ id: 'partner-A' }];
  loads: LoadBoardOffer[] = [boardLoad()];
  live = new Map<string, { vehicleNumber: string | null; brokerCounterRate?: string | null }>();
  calls: string[] = [];
  failWith: Error | null = null;
  async findActivePartnersByPhones(phones: string[]) {
    return phones.includes('9876543210') ? this.partners : [];
  }
  async openBoardLoads() {
    return this.loads;
  }
  async answerBrokerCounterFromWhatsapp() {
    return null;
  }
  async findLivePartnerBid(sourcingId: string, partnerId: string) {
    return this.live.get(`${sourcingId}|${partnerId}`) ?? null;
  }
  async recordPartnerBidFromWhatsapp(
    sourcingId: string,
    input: { partnerId: string; rate?: number; vehicleNumber?: string },
  ) {
    if (this.failWith) throw this.failWith;
    this.calls.push(
      `${sourcingId} ${input.partnerId} rate=${input.rate ?? '-'} truck=${input.vehicleNumber ?? '-'}`,
    );
    const key = `${sourcingId}|${input.partnerId}`;
    this.live.set(key, {
      vehicleNumber: input.vehicleNumber ?? this.live.get(key)?.vehicleNumber ?? null,
    });
    return this.cutsLeft === null ? undefined : { cutsLeft: this.cutsLeft };
  }
  /** What the board says is left after a bid (Placement console v2); null: not said. */
  cutsLeft: number | null = null;
  kept: string[] = [];
  reductionLimit: PartnerReductionLimit | null = null;
  async reductionLimitFor() {
    return this.reductionLimit;
  }
  async keepPartnerBid(sourcingId: string, partnerId: string) {
    const live = this.live.has(`${sourcingId}|${partnerId}`);
    if (live) this.kept.push(`${sourcingId}|${partnerId}`);
    return live;
  }
  status: PartnerLoadStatus | null = null;
  async partnerLoadStatus() {
    return this.status;
  }
  driverFailWith: Error | null = null;
  won: LoadBoardOffer[] = [];
  async wonLoadsAwaitingDriver(partnerIds: string[]) {
    return partnerIds.includes('partner-A') ? this.won : [];
  }
  async wonLoadsAwaitingSlip(_partnerIds: string[]) {
    return [] as LoadBoardOffer[];
  }
  driverCalls: string[] = [];
  driverChecks: PartnerDriverChecks = {
    clear: false,
    blockers: ['Licence not found on Sarathi — check the licence number and date of birth'],
    truck: { status: 'passed' },
    driver: { status: 'failed' },
    truckManualAllowed: false,
    driverManualAllowed: true,
  };
  async nameDriverFromWhatsapp(
    loadId: string,
    partnerId: string,
    driver: { driverName: string; licenceNumber: string; vehicleNumber?: string },
  ) {
    this.driverCalls.push(
      `${loadId} ${partnerId} ${driver.driverName} ${driver.licenceNumber} ${driver.vehicleNumber ?? '-'}`,
    );
    if (this.driverFailWith) throw this.driverFailWith;
    return { checks: this.driverChecks };
  }
  replies: string[] = [];
  replyFailWith: Error | null = null;
  async recordPartnerReplyFromWhatsapp(
    sourcingId: string,
    input: { partnerId: string; response: 'declined' | 'negotiating' },
  ) {
    if (this.replyFailWith) throw this.replyFailWith;
    this.replies.push(`${sourcingId} ${input.partnerId} ${input.response}`);
  }
}

let board: FakeBoard;
let answers: Map<string, InboundResolution>;
let actions: PartnerReplyActions;
const refusals = { send: vi.fn(async () => true) };
const context: RecipientLoadContext = {
  tenantId: 'tenant-1',
  loadId: 'load-1',
  loadRef: 'LOAD-0042',
  recipientKind: 'partner',
  recipientRefId: 'partner-A',
  messageLogId: null,
};

beforeEach(() => {
  board = new FakeBoard();
  answers = new Map();
  refusals.send.mockClear();
  actions = new PartnerReplyActions(
    board,
    {
      latestOfferAnswer: async (loadId, partnerId) => answers.get(`${loadId}|${partnerId}`) ?? null,
    },
    refusals,
  );
});

describe('partnerStage', () => {
  it('follows bids and the last answer', () => {
    expect(partnerStage(null, null)).toBe('offered');
    expect(partnerStage(null, 'negotiating')).toBe('awaiting_rate');
    expect(partnerStage(null, 'rejected')).toBe('closed');
    expect(partnerStage({ vehicleNumber: null }, 'accepted')).toBe('awaiting_truck');
    expect(partnerStage({ vehicleNumber: 'PB10AB1234' }, null)).toBe('offered');
  });
});

describe('PartnerReplyActions', () => {
  it('lists board loads for a partner phone (91-prefixed sender)', async () => {
    const open = await actions.findOpenLoadsForSender({ phone: '919876543210', userId: null });
    expect(open).toEqual([
      expect.objectContaining({
        recipientKind: 'partner',
        recipientRefId: 'partner-A',
        loadRef: 'LOAD-0042',
        stage: 'offered',
        laneLabel: 'Gurugram → Ludhiana · 24 ft',
      }),
    ]);
    expect(await actions.findOpenLoadsForSender({ phone: '919000000000', userId: null })).toEqual(
      [],
    );
  });

  it('Accept = partner bid at the board rate, then "Send the truck number"; the truck keeps that rate', async () => {
    const outcome = await actions.applyOfferAction(context, 'accept', inbound);
    expect(outcome).toMatchObject({
      resolution: 'accepted',
      confirmationText: 'LOAD-0042: Done. Send the truck number if you have it.',
    });
    expect(await actions.stageOf(context)).toBe('awaiting_truck');
    await actions.applyTruck(context, 'PB10AB1234', inbound);
    expect(board.calls).toEqual([
      'sourcing-1 partner-A rate=42000 truck=-',
      'sourcing-1 partner-A rate=- truck=PB10AB1234',
    ]);
    // Driver details only count once the partner has won the load; a bid alone isn't enough.
    const details = parseDispatchDetails('Ramesh 9876543210 HR0619850034761 12 May 1990');
    expect(await actions.applyDispatch(context, details, inbound)).toMatchObject({
      resolution: 'late',
    });
    expect(board.driverCalls).toEqual([]);
  });

  it('Reject: "Okay. We\'ll send you the next load."', async () => {
    expect((await actions.applyOfferAction(context, 'reject', inbound)).confirmationText).toBe(
      "LOAD-0042: Okay. We'll send you the next load.",
    );
  });

  it('a rate becomes a partner bid; a broken rule goes to review', async () => {
    expect(await actions.applyRate(context, 39000, 'HR26AB4321', inbound)).toMatchObject({
      resolution: 'bid_recorded',
    });
    expect(board.calls).toEqual(['sourcing-1 partner-A rate=39000 truck=HR26AB4321']);
    board.failWith = new ConflictError('This load is not on the load board');
    expect(await actions.applyRate(context, 38000, null, inbound)).toMatchObject({
      resolution: 'needs_review',
      note: 'This load is not on the load board',
    });
  });

  it('the rate form has no reply of its own: BID-T4 confirms', async () => {
    board.cutsLeft = 2;
    // Before the fixture's bidding close (15 Nov, 09:00 IST).
    const beforeClose = new PartnerReplyActions(
      board,
      { latestOfferAnswer: async () => null },
      refusals,
      () => new Date(Date.UTC(2026, 10, 15, 2, 0)),
    );
    expect(
      await beforeClose.applyRateForm(context, { rate: 39_000, truckNumber: null }, inbound),
    ).toMatchObject({
      resolution: 'bid_recorded',
      silent: true,
    });
  });

  it('the 4th change to a bid is refused: locked, Loadsmart will call', async () => {
    board.failWith = new ConflictError('locked', { reason: 'bid_locked' });
    expect(await actions.applyRate(context, 37_000, null, inbound)).toMatchObject({
      resolution: 'validation_failed',
      confirmationText: expect.stringContaining('locked'),
    });
  });

  it('No, keep my bid (BID-T5) keeps the bid and stops position messages', async () => {
    board.live.set('sourcing-1|partner-A', { vehicleNumber: null });
    expect(await actions.applyOfferAction(context, 'keep_bid', inbound)).toMatchObject({
      resolution: 'accepted',
      confirmationText: expect.stringContaining('keep your bid'),
    });
    expect(board.kept).toEqual(['sourcing-1|partner-A']);
    // Never mistaken for an Accept at the board rate.
    expect(board.calls).toEqual([]);
  });

  it('a load off the board is late; a load code shared by two shippers is not guessed', async () => {
    board.loads = [];
    expect(await actions.applyOfferAction(context, 'accept', inbound)).toMatchObject({
      resolution: 'late',
    });
    board.loads = [
      boardLoad(),
      boardLoad({ sourcingId: 'sourcing-2', tenantId: 'tenant-2', loadId: 'load-9' }),
    ];
    expect(await actions.stageOf({ ...context, loadId: null })).toBe('closed');
  });
});

describe('CompositeReplyActions', () => {
  it('unions open loads across kinds and routes by recipient kind', async () => {
    const transporter = {
      findOpenLoadsForSender: async () => [
        {
          ...context,
          recipientKind: 'transporter',
          recipientRefId: 'recipient-1',
          loadRef: 'LOAD-0001',
          stage: 'offered',
          laneLabel: 'x',
        },
      ],
      stageOf: async () => 'awaiting_rate',
    } as unknown as ReplyActions;
    const composite = new CompositeReplyActions({ transporter, partner: actions });
    const open = await composite.findOpenLoadsForSender({ phone: '919876543210', userId: null });
    expect(open.map((load) => `${load.recipientKind}:${load.loadRef}`)).toEqual([
      'transporter:LOAD-0001',
      'partner:LOAD-0042',
    ]);
    expect(await composite.stageOf({ ...context, recipientKind: 'transporter' })).toBe(
      'awaiting_rate',
    );
    expect(await composite.stageOf({ ...context, recipientKind: 'driver' })).toBe('closed');
  });
});

describe('PartnerBoardNotifier', () => {
  it('sends every board load as the LS_N_0105 rate request — never a rate', async () => {
    const sent: { templateKey: string; refId: string | null; variables: Record<string, string> }[] =
      [];
    const notifier = new PartnerBoardNotifier({
      sendOffer: async (request) => {
        sent.push({
          templateKey: request.templateKey,
          refId: request.recipient.refId,
          variables: request.variables,
        });
        return { messageLogId: 'log', status: 'queued' } as OutboundResult;
      },
      sendTemplate: async () => ({ messageLogId: 'log', status: 'queued' }) as OutboundResult,
    });
    // A target price (Placement console v2, 30 Nov): still the rate request — no rate is ever
    // sent to a broker.
    await notifier.postedToBoard(boardLoad());
    expect(sent.map((item) => `${item.templateKey}:${item.refId}`)).toEqual([
      'LS_N_0105_V2:partner-A',
      'LS_N_0105_V2:partner-B',
    ]);
    expect(Object.values(sent[0].variables).join(' ')).not.toMatch(/42,000/);
    // Asked for quotes: the LS_N_0105 v2 rate request — full addresses (never the point's label),
    // the truck type, goods, ODC, the times and the shipper's note; no rate.
    await notifier.postedToBoard(boardLoad({ partnerRate: null }));
    expect(sent[2].templateKey).toBe('LS_N_0105_V2');
    expect(orderTemplateVariables('LS_N_0105_V2', sent[2].variables)).toEqual([
      'Plot 12, Sector 34, Gurugram, Haryana 122004',
      'Focal Point, Ludhiana, Punjab 141010',
      '24 ft open body, 18 t',
      'Steel coils',
      'Cartons',
      'No',
      expect.stringMatching(/15 Nov.*10:00/),
      '-',
      expect.stringMatching(/15 Nov.*9:00/),
      'None',
    ]);
    expect(Object.values(sent[2].variables).join(' ')).not.toMatch(/Sohna plant|42,000/);
    // No partner on the lane: nothing goes out.
    await notifier.postedToBoard(boardLoad({ partners: [] }));
    expect(sent).toHaveLength(4);
  });
});
