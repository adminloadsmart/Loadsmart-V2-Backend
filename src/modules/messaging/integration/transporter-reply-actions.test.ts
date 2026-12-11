import { beforeEach, describe, expect, it } from 'vitest';
import { ConflictError } from '../../../shared/errors';
import { WhatsappBidInput } from '../../loads/utils/load-bid.interface';
import { DispatchOffer } from '../../loads/load-posting/load-dispatch-notifier';
import { RecipientReply } from '../../loads/load-posting/utils/load-posting.types';
import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import { InboundResolution } from '../messaging.types';
import { OutboundResult, TemplateSendRequest } from '../outbound/outbound-message.service';
import { RecipientLoadContext } from '../router/reply-router.ports';
import { phoneVariantsOf } from './transporter-load-store';
import { parseDispatchDetails } from '../parsers/reply-value.parsers';
import {
  TransporterBidWriter,
  TransporterDriverWriter,
  TransporterOffer,
  TransporterOfferStore,
  TransporterReplyActions,
  transporterStage,
} from './transporter-reply-actions';
import { offerTemplateFor, WhatsappDispatchNotifier } from './whatsapp-dispatch-notifier';

const NOW = new Date(Date.UTC(2026, 10, 14, 12, 0, 0));
const HOUR_MS = 60 * 60 * 1000;
const inbound = {} as WhatsappInboundEntity;

function marketOffer(overrides: Partial<TransporterOffer> = {}): TransporterOffer {
  return {
    recipientId: 'recipient-A',
    tenantId: 'tenant-1',
    transporterId: 'transporter-A',
    loadId: 'load-1',
    loadCode: 'LOAD-0042',
    postingType: 'market_fleet',
    loadStatus: 'created',
    loadTransporterId: null,
    postedAt: new Date(NOW.getTime() - HOUR_MS),
    reportingAt: new Date(NOW.getTime() + 5 * HOUR_MS),
    bidWindowExtraMinutes: 0,
    priceMode: 'set_target',
    postedRate: '45000',
    laneLabel: 'Gurugram → Ludhiana · 24 ft',
    awarded: false,
    memoAccepted: false,
    acceptedOnBehalf: false,
    ...overrides,
  };
}

/** Bid (or indent) accepted for transporter A — LS_N_0121 has gone out. */
const awardedOffer = (overrides: Partial<TransporterOffer> = {}) =>
  marketOffer({
    loadStatus: 'bids_received',
    loadTransporterId: 'transporter-A',
    awarded: true,
    ...overrides,
  });

const indentOffer = (overrides: Partial<TransporterOffer> = {}) =>
  marketOffer({
    postingType: 'indent',
    loadTransporterId: 'transporter-A',
    priceMode: null,
    ...overrides,
  });

class FakeOffers implements TransporterOfferStore {
  offers: TransporterOffer[] = [];
  answers = new Map<string, InboundResolution>();
  async findOpenOffersForPhone() {
    return this.offers;
  }
  async findOffer(recipientId: string, loadId: string | null, loadRef: string) {
    return (
      this.offers.find(
        (offer) =>
          offer.recipientId === recipientId &&
          (loadId ? offer.loadId === loadId : offer.loadCode === loadRef),
      ) ?? null
    );
  }
  async latestOfferAnswer(loadId: string, recipientId: string) {
    return this.answers.get(`${loadId}|${recipientId}`) ?? null;
  }
  replies: string[] = [];
  async recordReply(recipientId: string, reply: RecipientReply) {
    this.replies.push(`${recipientId} ${reply}`);
  }
}

class FakeBids implements TransporterBidWriter {
  live: { vehicleNumber: string | null } | null = null;
  calls: string[] = [];
  failWith: Error | null = null;
  async recordWhatsappBid(_tenantId: string, loadId: string, input: WhatsappBidInput) {
    if (this.failWith) throw this.failWith;
    this.calls.push(`bid ${loadId} rate=${input.rate ?? '-'} truck=${input.vehicleNumber ?? '-'}`);
    this.live = { vehicleNumber: input.vehicleNumber ?? this.live?.vehicleNumber ?? null };
  }
  async reduceWhatsappBid() {
    return { status: 'no_bid' as const };
  }
  async stopReduceAlerts() {
    return null;
  }
  async recordIndentAcceptance(
    _tenantId: string,
    actorId: null,
    loadId: string,
    transporterId: string,
    truck: string,
    channel: 'whatsapp',
  ) {
    this.calls.push(
      `indent ${loadId} transporter=${transporterId} truck=${truck} actor=${actorId} channel=${channel}`,
    );
  }
  async recordIndentRejection(
    _tenantId: string,
    actorId: null,
    loadId: string,
    transporterId: string,
    reason: string,
  ) {
    this.calls.push(
      `indent-rejected ${loadId} transporter=${transporterId} actor=${actorId} reason=${reason}`,
    );
  }
  async findLiveTransporterBid() {
    return this.live;
  }
  counterWaiting = false;
  async acceptCounter(_tenantId: string, loadId: string, transporterId: string) {
    if (!this.counterWaiting) return null;
    this.calls.push(`accept-counter ${loadId} transporter=${transporterId}`);
    return {};
  }
}

type NameDriverResult = Awaited<ReturnType<TransporterDriverWriter['nameDriver']>>;

class FakeDrivers implements TransporterDriverWriter {
  calls: unknown[][] = [];
  result: NameDriverResult = {
    memo: { id: 'memo-1' },
    checks: {
      clear: true,
      blockers: [],
      truck: { status: 'passed' },
      driver: { status: 'passed' },
    },
  };
  failWith: Error | null = null;
  async nameDriver(...args: Parameters<TransporterDriverWriter['nameDriver']>) {
    if (this.failWith) throw this.failWith;
    this.calls.push(args);
    return this.result;
  }
}

let offers: FakeOffers;
let bids: FakeBids;
let drivers: FakeDrivers;
let actions: TransporterReplyActions;
const context = (offer: TransporterOffer): RecipientLoadContext => ({
  tenantId: offer.tenantId,
  loadId: offer.loadId,
  loadRef: offer.loadCode,
  recipientKind: 'transporter',
  recipientRefId: offer.recipientId,
  messageLogId: null,
});

beforeEach(() => {
  offers = new FakeOffers();
  bids = new FakeBids();
  drivers = new FakeDrivers();
  actions = new TransporterReplyActions(
    offers,
    bids,
    drivers,
    { send: async () => true },
    () => NOW,
  );
});

describe('transporterStage (CTA sheet: Accept → truck number; Negotiate → rate and truck)', () => {
  it('market: offered → awaiting_rate → awaiting_truck with a truckless bid → offered with the truck', () => {
    expect(transporterStage(marketOffer(), null, null, NOW)).toBe('offered');
    expect(transporterStage(marketOffer(), null, 'negotiating', NOW)).toBe('awaiting_rate');
    expect(transporterStage(marketOffer(), { vehicleNumber: null }, 'accepted', NOW)).toBe(
      'awaiting_truck',
    );
    expect(transporterStage(marketOffer(), { vehicleNumber: 'PB10AB1234' }, null, NOW)).toBe(
      'offered',
    );
    expect(transporterStage(marketOffer(), null, 'rejected', NOW)).toBe('closed');
    // Reporting in 30 min: bidding closed 30 min ago (1 h before reporting) …
    const nearReporting = { reportingAt: new Date(NOW.getTime() + HOUR_MS / 2) };
    expect(transporterStage(marketOffer(nearReporting), null, null, NOW)).toBe('closed');
    // … unless the window was extended, as on the web.
    expect(
      transporterStage(
        marketOffer({ ...nearReporting, bidWindowExtraMinutes: 60 }),
        null,
        null,
        NOW,
      ),
    ).toBe('offered');
    expect(transporterStage(marketOffer({ loadStatus: 'truck_assigned' }), null, null, NOW)).toBe(
      'closed',
    );
  });

  it('indent: only the contracted transporter; Accept → awaiting_truck', () => {
    expect(transporterStage(indentOffer(), null, null, NOW)).toBe('offered');
    expect(transporterStage(indentOffer(), null, 'accepted', NOW)).toBe('awaiting_truck');
    expect(
      transporterStage(indentOffer({ loadTransporterId: 'someone-else' }), null, null, NOW),
    ).toBe('closed');
  });

  it('indent: an acceptance the shipper recorded by phone waits for the truck like Accept', () => {
    expect(transporterStage(indentOffer({ acceptedOnBehalf: true }), null, null, NOW)).toBe(
      'awaiting_truck',
    );
    // Once the indent is awarded the stage moves on as usual.
    expect(
      transporterStage(
        indentOffer({ acceptedOnBehalf: true, loadStatus: 'bids_received', awarded: true }),
        null,
        null,
        NOW,
      ),
    ).toBe('awaiting_dispatch');
  });
});

describe('TransporterReplyActions', () => {
  it('lists only open loads, with lane labels and load_recipients ids', async () => {
    offers.offers = [
      marketOffer(),
      marketOffer({ loadId: 'load-2', loadCode: 'LOAD-0043', loadStatus: 'truck_assigned' }),
    ];
    const open = await actions.findOpenLoadsForSender({ phone: '919876543210', userId: null });
    expect(open).toEqual([
      expect.objectContaining({
        loadRef: 'LOAD-0042',
        recipientRefId: 'recipient-A',
        stage: 'offered',
      }),
    ]);
  });

  it('Accept = a bid at the posted price, then "Send the truck number if you have it"; the truck completes it', async () => {
    const offer = marketOffer();
    offers.offers = [offer];
    const outcome = await actions.applyOfferAction(context(offer), 'accept', inbound);
    expect(outcome).toMatchObject({ resolution: 'accepted' });
    expect(outcome.confirmationText).toBe('LOAD-0042: Done. Send the truck number if you have it.');
    expect(await actions.stageOf(context(offer))).toBe('awaiting_truck');
    expect(await actions.applyTruck(context(offer), 'PB10AB1234', inbound)).toMatchObject({
      resolution: 'details_received',
    });
    expect(bids.calls).toEqual([
      'bid load-1 rate=45000 truck=-',
      'bid load-1 rate=- truck=PB10AB1234',
    ]);
  });

  it('Negotiate on a set price opens the price form; a rate and truck make one bid', async () => {
    const offer = marketOffer();
    offers.offers = [offer];
    expect(await actions.applyOfferAction(context(offer), 'negotiate', inbound)).toMatchObject({
      resolution: 'negotiating',
      nextPrompt: 'price_form',
    });
    // The shipper sees "negotiating" on the transporter before any rate is in.
    expect(offers.replies).toEqual(['recipient-A negotiating']);
    const outcome = await actions.applyRate(context(offer), 41000, 'PB10AB1234', inbound);
    expect(outcome).toMatchObject({ resolution: 'bid_recorded' });
    // No free text: BID-T4, sent on the saved bid, confirms.
    expect(outcome.silent).toBe(true);
    expect(outcome.confirmationText).toBeUndefined();
    expect(bids.calls).toEqual(['bid load-1 rate=41000 truck=PB10AB1234']);
  });

  it('Reject replies per the CTA sheet: own transporter "Okay, noted."; indent goes to the market', async () => {
    const market = marketOffer();
    offers.offers = [market];
    expect(
      (await actions.applyOfferAction(context(market), 'reject', inbound)).confirmationText,
    ).toBe('LOAD-0042: Okay, noted.');
    const indent = indentOffer({ loadId: 'load-9', loadCode: 'LOAD-0099' });
    offers.offers = [indent];
    expect(
      (await actions.applyOfferAction(context(indent), 'reject', inbound)).confirmationText,
    ).toBe('LOAD-0099: Noted. The load goes to the open market.');
    expect(bids.calls).toContainEqual(
      expect.stringMatching(/^indent-rejected load-9 transporter=transporter-A actor=null/),
    );
  });

  it('indent: Accept, then the truck number records the acceptance on the whatsapp channel; a rate goes to review', async () => {
    const offer = indentOffer();
    offers.offers = [offer];
    expect(await actions.applyOfferAction(context(offer), 'accept', inbound)).toMatchObject({
      resolution: 'accepted',
    });
    expect(bids.calls).toEqual([]);
    await actions.applyTruck(context(offer), 'PB10AB1234', inbound);
    expect(bids.calls).toEqual([
      'indent load-1 transporter=transporter-A truck=PB10AB1234 actor=null channel=whatsapp',
    ]);
    expect(await actions.applyRate(context(offer), 41000, null, inbound)).toMatchObject({
      resolution: 'needs_review',
    });
  });

  it('a closed load is "late"; a broken business rule goes to review with a reply, not a retry', async () => {
    const closed = marketOffer({ loadStatus: 'truck_assigned' });
    offers.offers = [closed];
    expect(await actions.applyOfferAction(context(closed), 'accept', inbound)).toMatchObject({
      resolution: 'late',
    });

    const open = marketOffer({ loadId: 'load-3', loadCode: 'LOAD-0050' });
    offers.offers = [open];
    bids.failWith = new ConflictError('Vehicle PB10AB1234 is already on an active load elsewhere');
    const outcome = await actions.applyRate(context(open), 41000, 'PB10AB1234', inbound);
    expect(outcome).toMatchObject({
      resolution: 'needs_review',
      note: expect.stringContaining('already on an active load'),
    });
    expect(outcome.confirmationText).toContain('LOAD-0050');
  });

  it('attachments are not taken on WhatsApp yet — review', async () => {
    expect(await actions.applySlip()).toMatchObject({ resolution: 'needs_review' });
  });
});

describe('driver details after LS_N_0121', () => {
  // The reply from 19 Nov that was refused ("can't take this reply now").
  const reply = 'RJ11GC9628\nSHUBHAM\n7973805477\nHR3120210000616\n12 MAY 1990';

  it('an awarded load waits for the driver until the memo is accepted, past the bid window', () => {
    const late = { postedAt: new Date(NOW.getTime() - 6 * HOUR_MS) };
    expect(transporterStage(awardedOffer(late), null, 'bid_recorded', NOW)).toBe(
      'awaiting_dispatch',
    );
    expect(transporterStage(awardedOffer({ postingType: 'indent' }), null, null, NOW)).toBe(
      'awaiting_dispatch',
    );
    expect(transporterStage(awardedOffer({ memoAccepted: true }), null, null, NOW)).toBe('closed');
    // Awarded to another transporter: closed for A.
    expect(
      transporterStage(awardedOffer({ loadTransporterId: 'transporter-B' }), null, null, NOW),
    ).toBe('closed');
  });

  it('names the driver with the DL and date of birth, keeps the truck, and says the memo went', async () => {
    const offer = awardedOffer();
    offers.offers = [offer];
    const outcome = await actions.applyDispatch(
      context(offer),
      parseDispatchDetails(reply),
      inbound,
    );
    expect(drivers.calls).toEqual([
      [
        'tenant-1',
        null,
        'load-1',
        {
          driverName: 'SHUBHAM',
          driverMobile: '7973805477',
          licenceNumber: 'HR3120210000616',
          dateOfBirth: '1990-05-12',
          vehicleNumber: 'RJ11GC9628',
        },
      ],
    ]);
    expect(outcome).toMatchObject({ resolution: 'details_received' });
    expect(outcome.confirmationText).toBe(
      'LOAD-0042: Driver SHUBHAM noted and checked. The load memo has gone to your customer.',
    );
  });

  it('asks only for what is missing', async () => {
    const offer = awardedOffer();
    offers.offers = [offer];
    const outcome = await actions.applyDispatch(
      context(offer),
      parseDispatchDetails('SHUBHAM 7973805477'),
      inbound,
    );
    expect(drivers.calls).toEqual([]);
    expect(outcome.resolution).toBe('validation_failed');
    expect(outcome.confirmationText).toContain('DL number');
    expect(outcome.confirmationText).toContain('date of birth');
  });

  it('tells the transporter when a check fails', async () => {
    const offer = awardedOffer();
    offers.offers = [offer];
    drivers.result = {
      memo: null,
      checks: {
        clear: false,
        blockers: ['Driver licence: licence expired'],
        truck: { status: 'passed' },
        driver: { status: 'failed' },
      },
    };
    const outcome = await actions.applyDispatch(
      context(offer),
      parseDispatchDetails(reply),
      inbound,
    );
    // LS_N_0108B answers it, not a reply.
    expect(outcome).toMatchObject({ silent: true });
    expect(outcome.confirmationText).toBeUndefined();
  });

  it('a rule the write breaks goes to review, with a reply', async () => {
    const offer = awardedOffer();
    offers.offers = [offer];
    drivers.failWith = new ConflictError(
      'Vehicle RJ11GC9628 is already on an active load elsewhere',
    );
    const outcome = await actions.applyDispatch(
      context(offer),
      parseDispatchDetails(reply),
      inbound,
    );
    expect(outcome).toMatchObject({
      resolution: 'needs_review',
      note: expect.stringContaining('already on an active load'),
    });
  });
});

describe('phoneVariantsOf', () => {
  it('matches 10-digit, 91-prefixed and +91 stored numbers', () => {
    expect(phoneVariantsOf('919876543210')).toEqual([
      '919876543210',
      '9876543210',
      '+919876543210',
    ]);
  });
});

describe('WhatsappDispatchNotifier (catalog set price / BID-T1 / 0120)', () => {
  const offer: DispatchOffer = {
    mode: 'market_fleet',
    priceMode: 'set_target',
    rate: '45000.00',
    pickupLabel: 'Gurugram 122001',
    dropLabel: 'Ludhiana',
    truckLabel: '24 ft',
    weightTonnes: '18.00',
    pickupAt: new Date(Date.UTC(2026, 10, 15, 4, 30)),
    deliverByAt: new Date(Date.UTC(2026, 10, 16, 12, 30)),
    goods: 'Steel',
    packaging: 'Coils',
    isOdc: false,
    note: null,
    title: null,
    pickupAddress: {
      label: 'Gurugram plant',
      addressLine1: null,
      areaLocality: null,
      city: 'Gurugram',
      state: 'Haryana',
      pinCode: '122001',
      latitude: null,
      longitude: null,
      source: 'pincode',
    },
    dropAddress: {
      label: 'Ludhiana',
      addressLine1: null,
      areaLocality: null,
      city: 'Ludhiana',
      state: 'Punjab',
      pinCode: null,
      latitude: null,
      longitude: null,
      source: 'pincode',
    },
    truckPick: null,
    loads: [
      { loadId: 'load-1', loadCode: 'LOAD-0042' },
      { loadId: 'load-2', loadCode: 'LOAD-0043' },
    ],
  };

  it('picks the catalog template by posting mode', () => {
    expect(offerTemplateFor(offer)).toEqual({
      templateKey: 'TRANSPORTER_LOAD_REQUEST',
      priceVariable: 'agreed_freight',
    });
    expect(
      offerTemplateFor({ ...offer, priceMode: 'ask_for_quotes', rate: null })?.templateKey,
    ).toBe('BID_T1_V2');
    expect(offerTemplateFor({ ...offer, mode: 'indent' })).toEqual({
      templateKey: 'LS_N_0120_V2',
      priceVariable: 'agreed_freight',
    });
    expect(offerTemplateFor({ ...offer, mode: 'own_fleet' })).toBeNull();
  });

  it('sends one offer per load to each transporter with the shipper name; queued = pending, all suppressed = failed', async () => {
    const sent: TemplateSendRequest[] = [];
    const notifier = new WhatsappDispatchNotifier(
      {
        sendOffer: async (request) => {
          sent.push(request);
          return {
            messageLogId: 'log',
            status: request.recipient.refId === 'recipient-B' ? 'suppressed' : 'queued',
          } as OutboundResult;
        },
      },
      { nameOf: async () => 'Acme Steels' },
    );
    const results = await notifier.send({
      tenantId: 'tenant-1',
      postingId: 'posting-1',
      text: 'legacy text',
      offer,
      recipients: [
        {
          recipientId: 'recipient-A',
          type: 'transporter',
          name: 'Sharma Roadways',
          phone: '9876543210',
        },
        {
          recipientId: 'recipient-B',
          type: 'transporter',
          name: 'Suppressed',
          phone: '9876543211',
        },
        { recipientId: 'recipient-C', type: 'transporter', name: 'No Phone', phone: null },
        { recipientId: 'recipient-LS', type: 'loadsmart', name: 'Loadsmart', phone: null },
      ],
    });
    expect(results).toEqual([
      { recipientId: 'recipient-A', status: 'pending' },
      { recipientId: 'recipient-B', status: 'failed' },
      { recipientId: 'recipient-C', status: 'failed' },
      { recipientId: 'recipient-LS', status: 'pending' },
    ]);
    expect(
      sent.filter((item) => item.recipient.refId === 'recipient-A').map((item) => item.loadRef),
    ).toEqual(['LOAD-0042', 'LOAD-0043']);
    expect(sent[0]).toMatchObject({
      templateKey: 'TRANSPORTER_LOAD_REQUEST',
      variables: {
        shipper_name: 'Acme Steels',
        agreed_freight: '45,000',
      },
    });
  });
});
