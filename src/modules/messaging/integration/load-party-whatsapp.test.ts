import { trackingTokenOf } from './offer-formatting';
import { describe, expect, it, vi } from 'vitest';
import { LoadEntity } from '../../loads/entities/load.entity';
import { LoadBidEntity } from '../../loads/bids/load-bid.entity';
import { LoadMemoEntity } from '../../loads/memo/load-memo.entity';
import { LoadPaymentEntity } from '../../loads/entities/load-payment.entity';
import { LsPartnerPaymentEntity } from '../../loadsmart-ops/entities/ls-partner-payment.entity';
import { SettingsReader } from '../../settings/settings.types';
import { SessionSendRequest, TemplateSendRequest } from '../outbound/outbound-message.service';
import { TemplateKey } from '../templates/template-registry';
import {
  AwaitedOriginalPod,
  LoadNoticeStore,
  NoticeContact,
  NoticeLoad,
  PartnerBidderContact,
  LoadNoticeReminderJob,
} from './load-notices.interface';
import { LoadPartyWhatsapp } from './load-party-whatsapp';

const TENANT = 'tenant-1';
const PARTNER = { id: 'partner-1', name: 'Singh Roadways', phone: '9876500001' };
const TRANSPORTER = { id: 'transporter-1', name: 'Own Carriers', phone: '9876500002' };

function loadOf(overrides: Partial<LoadEntity> = {}): LoadEntity {
  return {
    id: 'load-1',
    tenantId: TENANT,
    code: 'LD-1001',
    postingType: 'market_fleet',
    route: 'market',
    awardedParty: 'transporter',
    awardedBidId: 'bid-1',
    transporterId: TRANSPORTER.id,
    vehicleNumber: 'PB10AB1234',
    driverId: null,
    driverName: 'Ramesh',
    driverNumber: '9876500003',
    freightValue: '45000.00',
    shortageOrDamage: 'none',
    deliveredAt: new Date('2026-11-10T06:00:00Z'),
    createdBy: 'user-1',
    settingsVersionId: null,
    ...overrides,
  } as LoadEntity;
}

class FakeStore implements LoadNoticeStore {
  findPartner = async () => null;
  load = loadOf();
  bids: Record<string, Partial<LoadBidEntity>> = {
    'bid-1': { source: 'transporter', rate: '44000.00' },
  };
  partnerRate: string | null = '41000.00';
  sent: {
    loadId: string;
    key: TemplateKey;
    ref: string;
    at: Date;
    variables: Record<string, string>;
  }[] = [];
  replied = false;
  hasApp = false;
  deliverByAt: Date | null = null;
  etaAt: Date | null = null;
  awaited: AwaitedOriginalPod[] = [];
  users: Record<string, { id: string; name: string; phone: string; tenantId: string | null }> = {
    'user-1': { id: 'user-1', name: 'Asha', phone: '9876500004', tenantId: TENANT },
  };
  partnerPayment: Partial<LsPartnerPaymentEntity> | null = {
    paymentType: 'advance',
    netAmount: '30000.00',
    tdsAmount: '300.00',
    utrReference: 'UTR123',
    proofFileKey: 'proofs/advance.pdf',
  };
  loadPayment: Partial<LoadPaymentEntity> | null = {
    transporterId: TRANSPORTER.id,
    amount: '20000.00',
    utrReference: 'UTR9',
    proofFileKey: 'proofs/advance.png',
  };

  async findLoad(): Promise<NoticeLoad | null> {
    return {
      load: this.load,
      origin: 'Gurugram 122001',
      destination: 'Ludhiana',
      destinationQuery: '30.9,75.85',
      reportingAt: new Date('2026-11-15T04:30:00Z'),
      deliverByAt: this.deliverByAt,
      truckLabel: '32 ft',
    };
  }
  async findTransporter() {
    return TRANSPORTER;
  }
  async findLoadPartner() {
    return { contact: PARTNER, partnerRate: this.partnerRate };
  }
  async findUser(userId: string) {
    return this.users[userId] ?? null;
  }
  async missingDispatchItems() {
    return [];
  }
  async lastSentAt() {
    return null;
  }
  async latestMemoId() {
    return null;
  }
  async listAccountUsersWithPhone(tenantId: string) {
    return Object.values(this.users).filter((user) => user.tenantId === tenantId);
  }
  async shipperName() {
    return 'ABC Steels';
  }
  async findBid(_tenantId: string, bidId: string) {
    return (this.bids[bidId] as LoadBidEntity) ?? null;
  }
  memo = {
    status: 'sent',
    vehicleNumber: 'PB10AB1234',
    driverName: 'Ramesh',
    freightValue: '45000.00',
    expiresAt: new Date('2026-11-14T05:30:00Z'),
  } as LoadMemoEntity;
  async findMemo() {
    return this.memo;
  }
  async findPartnerPayment() {
    return this.partnerPayment as LsPartnerPaymentEntity | null;
  }
  async findLoadPayment() {
    return this.loadPayment as LoadPaymentEntity | null;
  }
  async hasLoadingSlip() {
    return false;
  }
  async findLoadCharge() {
    return null;
  }
  async driverHasApp() {
    return this.hasApp;
  }
  async findNewTrip() {
    return null;
  }
  async hasSent(loadId: string, key: TemplateKey, ref: string, since?: Date) {
    return this.sent.some(
      (row) =>
        row.loadId === loadId && row.key === key && row.ref === ref && (!since || row.at >= since),
    );
  }
  async listAwaitedOriginalPods() {
    return this.awaited;
  }
  async partnerRepliedSince() {
    return this.replied;
  }
  liveBids = { count: 1, bestRate: '42000' as string | null };
  transporterBidders = [TRANSPORTER, { id: 'transporter-2', name: 'Other', phone: '9876500005' }];
  partnerBidders: PartnerBidderContact[] = [
    { ...PARTNER, vehicleNumber: 'PB10AB1234' },
    { id: 'partner-2', name: 'Kaur Logistics', phone: '9876500006', vehicleNumber: null },
  ];
  async liveBidSummary() {
    return this.liveBids;
  }
  async sentVariables(loadId: string, key: TemplateKey, ref: string) {
    return this.sent
      .filter((row) => row.loadId === loadId && row.key === key && row.ref === ref)
      .map((row) => row.variables);
  }
  async lastSent(loadId: string, key: TemplateKey, ref: string) {
    const rows = this.sent.filter(
      (row) => row.loadId === loadId && row.key === key && row.ref === ref,
    );
    const last = rows[rows.length - 1];
    return last ? { createdAt: last.at, variables: last.variables } : null;
  }
  async listTransporterBidders() {
    return this.transporterBidders;
  }
  async listPartnerBidders() {
    return this.partnerBidders;
  }
  async listReceivedBids() {
    return [];
  }
  async listTransporterRequirementRecipients() {
    return this.transporterBidders;
  }
  async listPartnerRequirementRecipients() {
    return this.partnerBidders;
  }
}

const settings: SettingsReader = {
  current: async () =>
    ({ values: { originalPodDueDays: 20, originalPodPenaltyPerDay: 100 } }) as never,
  forLoad: async () =>
    ({ values: { originalPodDueDays: 20, originalPodPenaltyPerDay: 100 } }) as never,
};

function setup(start = new Date('2026-11-18T05:00:00Z')) {
  const clock = { now: start };
  const store = new FakeStore();
  const requests: TemplateSendRequest[] = [];
  const sessions: SessionSendRequest[] = [];
  const rollups: { job: { tenantId: string; loadId: string }; delayMs: number }[] = [];
  const reminders: {
    job: { tenantId: string; loadId: string; memoId: string };
    delayMs: number;
  }[] = [];
  const noticeReminders: { job: LoadNoticeReminderJob; delayMs: number }[] = [];
  const outbound = {
    sendTemplate: async (request: TemplateSendRequest) => {
      requests.push(request);
      store.sent.push({
        loadId: request.loadId!,
        key: request.templateKey,
        ref: request.recipient.refId!,
        at: clock.now,
        variables: request.variables,
      });
      return { messageLogId: `log-${requests.length}`, status: 'queued' as const };
    },
    sendSession: async (request: SessionSendRequest) => {
      sessions.push(request);
      return { messageLogId: `session-${sessions.length}`, status: 'queued' as const };
    },
  };
  const notices = new LoadPartyWhatsapp(
    store,
    outbound,
    settings,
    async (key) => `https://files.example/${key}?signed`,
    async (job, delayMs) => {
      rollups.push({ job, delayMs });
    },
    { error: () => undefined, warn: () => undefined },
    () => clock.now,
    async (job, delayMs) => {
      reminders.push({ job, delayMs });
    },
    undefined,
    undefined,
    async (job, delayMs) => {
      noticeReminders.push({ job, delayMs });
    },
    async () => store.etaAt,
  );
  return { store, requests, sessions, notices, rollups, reminders, noticeReminders, clock };
}

const at = new Date('2026-11-18T05:00:00Z');

describe('LoadPartyWhatsapp — bids and the memo', () => {
  it("LS_N_0107: the shipper accepted Loadsmart's bid → the partner behind it, once", async () => {
    const { store, requests, noticeReminders, notices } = setup();
    store.load = loadOf({ route: null, awardedParty: 'loadsmart', driverName: null });
    store.bids['bid-1'] = { source: 'loadsmart', rate: '47000.00', vehicleNumber: 'PB10AB1234' };
    await notices.onLoadEvent({
      kind: 'assigned',
      tenantId: TENANT,
      loadId: 'load-1',
      at,
      vehicleChecked: false,
      driverChecked: false,
    });
    await notices.onLoadEvent({
      kind: 'assigned',
      tenantId: TENANT,
      loadId: 'load-1',
      at,
      vehicleChecked: false,
      driverChecked: false,
    });
    expect(requests).toHaveLength(1);
    // v2: the truck and "confirm this truck at ₹X" — the broker's rate, never the shipper's.
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0107_V2',
      recipient: { kind: 'partner', refId: PARTNER.id, phone: PARTNER.phone },
      variables: {
        from_area: 'Gurugram 122001',
        to_area: 'Ludhiana',
        vehicle_no: 'PB10AB1234',
        rate: '41,000',
      },
      loadRef: 'LD-1001',
    });
    // The form reminder is queued for 15 minutes on; it sends the message again while no driver
    // is on the load.
    expect(noticeReminders[0]).toMatchObject({
      job: { kind: 'driver_form', loadId: 'load-1' },
      delayMs: 15 * 60 * 1000,
    });
    await notices.runLoadNoticeReminder(noticeReminders[0].job);
    expect(requests).toHaveLength(2);
    store.load = loadOf({ route: null, awardedParty: 'loadsmart', driverName: 'Ramesh' });
    await notices.runLoadNoticeReminder(noticeReminders[0].job);
    expect(requests).toHaveLength(2);
  });

  it("LS_N_0121: a transporter's bid accepted, and an indent accepted at the contract rate", async () => {
    const { store, requests, notices } = setup();
    await notices.onLoadEvent({
      kind: 'assigned',
      tenantId: TENANT,
      loadId: 'load-1',
      at,
      vehicleChecked: false,
      driverChecked: false,
    });
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0121',
      recipient: { kind: 'transporter', refId: TRANSPORTER.id },
      variables: { rate: '44,000', shipper_name: 'ABC Steels', origin: 'Gurugram 122001' },
    });

    store.load = loadOf({ id: 'load-2', postingType: 'indent', route: 'indent' });
    await notices.onLoadEvent({
      kind: 'stage_changed',
      actorType: 'shipper',
      tenantId: TENANT,
      loadId: 'load-2',
      to: 'bids_received',
      at,
    });
    expect(requests[1]).toMatchObject({ templateKey: 'LS_N_0121', variables: { rate: '45,000' } });

    // A market load reaching Bids received (its first bid) is not an acceptance.
    store.load = loadOf({ id: 'load-3' });
    await notices.onLoadEvent({
      kind: 'stage_changed',
      actorType: 'shipper',
      tenantId: TENANT,
      loadId: 'load-3',
      to: 'bids_received',
      at,
    });
    expect(requests).toHaveLength(2);
  });

  it('LS_N_0069: the memo to the shipper user who posted the load, with the View memo link', async () => {
    const { store, requests, notices } = setup();
    await notices.notify({
      kind: 'memo_sent',
      tenantId: TENANT,
      loadId: 'load-1',
      memoId: 'memo-1',
    });
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0069',
      recipient: { kind: 'shipper_user', refId: 'user-1', phone: '9876500004' },
      variables: {
        vehicle_no: 'PB10AB1234',
        driver_name: 'Ramesh',
        price: '45,000',
        expiry_time: '14 Nov, 11:00 am',
        load_uuid: 'load-1',
      },
    });
    // Not to a user of another tenant.
    store.users['user-1'].tenantId = 'other';
    await notices.notify({
      kind: 'memo_sent',
      tenantId: TENANT,
      loadId: 'load-1',
      memoId: 'memo-2',
    });
    expect(requests).toHaveLength(1);
  });

  it('LS_N_0110 (partner, Loadsmart load) and LS_N_0123 (own transporter) once the memo is accepted', async () => {
    const { store, requests, notices } = setup();
    // Only the chosen bidders here (the "not chosen" messages have their own test).
    store.partnerBidders = [{ ...PARTNER, vehicleNumber: 'PB10AB1234' }];
    store.transporterBidders = [TRANSPORTER];
    store.load = loadOf({ route: 'loadsmart', awardedParty: 'loadsmart' });
    await notices.onLoadEvent({
      kind: 'stage_changed',
      actorType: 'shipper',
      tenantId: TENANT,
      loadId: 'load-1',
      to: 'truck_assigned',
      at,
    });
    // v2 carries the agreed rate — his written proof for the loading slip.
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0110_V2',
      recipient: { kind: 'partner' },
      variables: {
        rate: '41,000',
        vehicle_no: 'PB10AB1234',
        driver_name: 'Ramesh',
        reporting_time: '15 Nov, 10:00 am',
        tracking_code: expect.any(String),
      },
    });

    store.load = loadOf({ id: 'load-2' });
    await notices.onLoadEvent({
      kind: 'stage_changed',
      actorType: 'shipper',
      tenantId: TENANT,
      loadId: 'load-2',
      to: 'truck_assigned',
      at,
    });
    expect(requests[1]).toMatchObject({
      templateKey: 'LS_N_0123',
      recipient: { kind: 'transporter' },
      variables: { shipper_name: 'ABC Steels', vehicle_no: 'PB10AB1234', tracking_code: 'pending' },
    });

    store.load = loadOf({ id: 'load-3', postingType: 'own_fleet', route: 'own_fleet' });
    await notices.onLoadEvent({
      kind: 'stage_changed',
      actorType: 'shipper',
      tenantId: TENANT,
      loadId: 'load-3',
      to: 'truck_assigned',
      at,
    });
    // load-2's own-transporter win also told the broker who bid to Loadsmart (LS_N_0109); the
    // own-fleet load-3 sends nothing.
    expect(requests.map((request) => request.templateKey)).toEqual([
      'LS_N_0110_V2',
      'LS_N_0123',
      'LS_N_0109',
    ]);
  });
});

describe('LoadPartyWhatsapp — load cancelled (LS_N_0118)', () => {
  const cancelled = (loadId: string) => ({
    kind: 'stage_changed' as const,
    actorType: 'shipper' as const,
    tenantId: TENANT,
    loadId,
    to: 'cancelled' as const,
    at,
  });

  it('the truck owner and every bidder, once each, with the truck or "Not assigned"', async () => {
    const { store, requests, notices } = setup();
    await notices.onLoadEvent(cancelled('load-1'));
    expect(requests.map((request) => [request.templateKey, request.recipient.refId])).toEqual([
      ['LS_N_0118', 'transporter-1'],
      ['LS_N_0118', 'partner-1'],
      ['LS_N_0118', 'partner-2'],
      ['LS_N_0118', 'transporter-2'],
    ]);
    expect(requests[0]!.variables).toEqual({
      from_area: 'Gurugram 122001',
      to_area: 'Ludhiana',
      vehicle_no: 'PB10AB1234',
    });
    expect(requests[3]!.variables.vehicle_no).toBe('Not assigned');

    store.load = loadOf({ id: 'load-2', route: 'loadsmart', awardedParty: 'loadsmart' });
    await notices.onLoadEvent(cancelled('load-2'));
    expect(requests.slice(4).map((request) => request.recipient.refId)).toEqual([
      'partner-1',
      'partner-2',
      'transporter-1',
      'transporter-2',
    ]);
    expect(requests[5]!.variables.vehicle_no).toBe('Not assigned');

    store.load = loadOf({ id: 'load-3', postingType: 'own_fleet', route: 'own_fleet' });
    await notices.onLoadEvent(cancelled('load-3'));
    expect(requests).toHaveLength(8);
  });
});

describe('LoadPartyWhatsapp — on the way to the drop (LS_N_0080, LS_N_0081, LS_N_0132)', () => {
  const HOUR = 60 * 60 * 1000;

  it('LS_N_0080 to every shipper user, once, with the ETA and the placeholder tracking code', async () => {
    const { store, requests, notices } = setup();
    store.load = loadOf({
      status: 'in_transit_unloading',
      elrNumber: 'LR-77',
      unloadingContactPhone: '9876500009',
    });
    store.etaAt = new Date('2026-11-18T12:30:00Z');
    await notices.onLoadEvent({ kind: 'in_transit', tenantId: TENANT, loadId: 'load-1', at });
    await notices.onLoadEvent({ kind: 'in_transit', tenantId: TENANT, loadId: 'load-1', at });
    const shipperSends = requests.filter((request) => request.templateKey === 'LS_N_0080');
    expect(shipperSends).toHaveLength(1);
    expect(shipperSends[0]).toMatchObject({
      templateKey: 'LS_N_0080',
      recipient: { kind: 'shipper_user', refId: 'user-1' },
      variables: {
        lr_no: 'LR-77',
        vehicle_no: 'PB10AB1234',
        origin: 'Gurugram 122001',
        eta: '18 Nov, 06:00 pm',
        tracking_code: 'pending',
      },
    });
  });

  it('LS_N_0081 when no receiver or appointment; the reminder 4 h before the ETA, else deliver-by', async () => {
    const { store, requests: allRequests, notices, noticeReminders, clock } = setup();
    // LS_N_0113 to the truck owner goes on the same event (it has its own test).
    const shipperRequests = () =>
      allRequests.filter((request) => request.templateKey !== 'LS_N_0113');
    const inTransit = (loadId: string) =>
      notices.onLoadEvent({ kind: 'in_transit', tenantId: TENANT, loadId, at });
    store.load = loadOf({ status: 'in_transit_unloading', elrNumber: 'LR-77' });
    store.etaAt = new Date(clock.now.getTime() + 10 * HOUR);
    await inTransit('load-1');
    expect(shipperRequests().map((request) => request.templateKey)).toEqual([
      'LS_N_0080',
      'LS_N_0081',
    ]);
    expect(shipperRequests()[1]!.variables).toMatchObject({
      lr_no: 'LR-77',
      destination: 'Ludhiana',
    });
    expect(noticeReminders).toEqual([
      { job: { tenantId: TENANT, loadId: 'load-1', kind: 'add_receiver' }, delayMs: 6 * HOUR },
    ]);

    // No ETA: the deliver-by time; already within 4 h → right away.
    store.load = loadOf({ id: 'load-2', status: 'in_transit_unloading' });
    store.etaAt = null;
    store.deliverByAt = new Date(clock.now.getTime() + 2 * HOUR);
    await inTransit('load-2');
    expect(noticeReminders[1]!.delayMs).toBe(0);

    // The reminder goes again while still missing, and not once a receiver is saved.
    const hook = vi.fn(async () => undefined);
    notices.setReceiverReminderHook(hook);
    await notices.runLoadNoticeReminder({
      tenantId: TENANT,
      loadId: 'load-2',
      kind: 'add_receiver',
    });
    expect(shipperRequests().at(-1)!.templateKey).toBe('LS_N_0081');
    expect(hook).toHaveBeenCalledWith(TENANT, 'load-2');
    const sent = shipperRequests().length;
    store.load = loadOf({
      id: 'load-2',
      status: 'in_transit_unloading',
      unloadingAppointmentId: 'APT-1',
    });
    await notices.runLoadNoticeReminder({
      tenantId: TENANT,
      loadId: 'load-2',
      kind: 'add_receiver',
    });
    expect(shipperRequests()).toHaveLength(sent);
  });

  it('LS_N_0132 on arrival and after 3 h while there is no POD; held for a driver on the app', async () => {
    const { store, requests, notices, noticeReminders } = setup();
    store.load = loadOf({ status: 'reached_unloading', elrNumber: 'LR-77', podFileKey: null });
    await notices.onLoadEvent({
      kind: 'reached_delivery_point',
      tenantId: TENANT,
      loadId: 'load-1',
      at,
    });
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0132',
      recipient: { kind: 'driver', phone: '9876500003' },
      variables: { lr_no: 'LR-77', vehicle_no: 'PB10AB1234' },
      driverHasApp: false,
    });
    expect(noticeReminders).toEqual([
      { job: { tenantId: TENANT, loadId: 'load-1', kind: 'send_pod' }, delayMs: 3 * HOUR },
    ]);
    store.hasApp = true;
    await notices.runLoadNoticeReminder({ tenantId: TENANT, loadId: 'load-1', kind: 'send_pod' });
    expect(requests[1]).toMatchObject({ templateKey: 'LS_N_0132', driverHasApp: true });
    store.load = loadOf({ status: 'reached_unloading', podFileKey: 'pods/front.jpg' });
    await notices.runLoadNoticeReminder({ tenantId: TENANT, loadId: 'load-1', kind: 'send_pod' });
    expect(requests).toHaveLength(2);
  });
});

describe('LoadPartyWhatsapp — papers, POD and payments', () => {
  it('LS_N_0130: papers approved on a Loadsmart load → the driver, held when on the app', async () => {
    const { store, requests, notices } = setup();
    store.load = loadOf({ route: 'loadsmart' });
    store.hasApp = true;
    await notices.onLoadEvent({
      kind: 'stage_changed',
      actorType: 'shipper',
      tenantId: TENANT,
      loadId: 'load-1',
      to: 'loaded',
      at,
    });
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0130',
      recipient: { kind: 'driver', phone: '9876500003' },
      variables: {
        vehicle_no: 'PB10AB1234',
        destination: 'Ludhiana',
      },
      driverHasApp: true,
    });
  });

  it('LS_N_0124: the shipper uploaded the POD on an own-transporter load; never by the driver or on a Loadsmart load', async () => {
    const { store, requests, notices } = setup();
    const podUploaded = (loadId: string, byDriver: boolean) =>
      notices.onLoadEvent({ kind: 'pod_uploaded', tenantId: TENANT, loadId, at, byDriver });
    store.load = loadOf({ elrNumber: 'LR-77' });
    await podUploaded('load-1', true);
    expect(requests).toHaveLength(0);
    await podUploaded('load-1', false);
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0124',
      recipient: { kind: 'transporter' },
      variables: {
        lr_no: 'LR-77',
        shipper_name: 'ABC Steels',
        vehicle_no: 'PB10AB1234',
        origin: 'Gurugram 122001',
        destination: 'Ludhiana',
      },
    });
    store.load = loadOf({ id: 'load-2', route: 'loadsmart' });
    await podUploaded('load-2', false);
    expect(requests).toHaveLength(1);
  });

  it('LS_N_0125: the issue settled on an own-transporter load, with "0" when there is no deduction', async () => {
    const { store, requests, notices } = setup();
    const delivered = (loadId: string) =>
      notices.onLoadEvent({
        kind: 'stage_changed',
        actorType: 'shipper',
        tenantId: TENANT,
        loadId,
        to: 'delivered_ok',
        at,
      });
    // A clean POD reaches Delivered OK too: no settlement, no message.
    store.load = loadOf({ route: 'own_transporter' });
    await delivered('load-1');
    expect(requests).toHaveLength(0);
    const settled = {
      route: 'own_transporter',
      shortageOrDamage: 'shortage',
      deliveryIssueSettledAt: at,
      elrNumber: 'LR-77',
    } as const;
    store.load = loadOf({ ...settled, deliveryIssueDeductionAmount: '4500.00' });
    await delivered('load-1');
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0125',
      recipient: { kind: 'transporter' },
      variables: {
        lr_no: 'LR-77',
        shipper_name: 'ABC Steels',
        vehicle_no: 'PB10AB1234',
        issue_type: 'Shortage',
        deduction_amount: '4,500',
      },
    });
    store.load = loadOf({ ...settled, id: 'load-2', deliveryIssueDeductionAmount: null });
    await delivered('load-2');
    expect(requests[1]!.variables.deduction_amount).toBe('0');
    store.load = loadOf({ ...settled, id: 'load-3', route: 'loadsmart' });
    await delivered('load-3');
    expect(requests).toHaveLength(2);
  });

  it('LS_N_0133: the driver from before the cancel, held when on the app', async () => {
    const { store, requests, notices } = setup();
    const trip = {
      driverId: null,
      driverName: 'Ramesh',
      driverPhone: '9876500003',
      vehicleNumber: 'PB10AB1234',
    };
    // A truck cancel clears the load's driver; the notice still names them.
    store.load = loadOf({ driverName: null, driverNumber: null, vehicleNumber: null });
    await notices.notify({ kind: 'trip_cancelled', tenantId: TENANT, loadId: 'load-1', trip });
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0133',
      recipient: { kind: 'driver', refId: '9876500003', phone: '9876500003' },
      variables: { vehicle_no: 'PB10AB1234', origin: 'Gurugram 122001' },
      driverHasApp: false,
    });
    // Once per driver and load.
    await notices.notify({ kind: 'trip_cancelled', tenantId: TENANT, loadId: 'load-1', trip });
    expect(requests).toHaveLength(1);
    store.hasApp = true;
    store.load = loadOf({ id: 'load-2' });
    await notices.notify({ kind: 'trip_cancelled', tenantId: TENANT, loadId: 'load-2', trip });
    expect(requests[1]).toMatchObject({ templateKey: 'LS_N_0133', driverHasApp: true });
  });

  it('POD approved with damage on a Loadsmart load: LS_N_0114 then LS_N_0115 with the due date', async () => {
    const { store, requests, notices } = setup();
    store.load = loadOf({ route: 'loadsmart', shortageOrDamage: 'damage' });
    await notices.onLoadEvent({
      kind: 'pod_reviewed',
      tenantId: TENANT,
      loadId: 'load-1',
      decision: 'accepted',
      at,
    });
    expect(requests.map((request) => request.templateKey)).toEqual(['LS_N_0114', 'LS_N_0115']);
    expect(requests[0].variables).toEqual({
      lr_no: '-',
      vehicle_no: 'PB10AB1234',
      from_area: 'Gurugram 122001',
      to_area: 'Ludhiana',
      issue_type: 'Damage',
    });
    // Delivered 10 Nov (IST) + 20 days.
    expect(requests[1].variables).toEqual({ load_id: 'LD-1001', pod_due_date: '30 Nov' });
  });

  it('LS_N_0112: a partner payment with its proof as the document header; none without a proof', async () => {
    const { store, requests, notices } = setup();
    store.load = loadOf({ route: 'loadsmart' });
    await notices.notify({
      kind: 'partner_paid',
      tenantId: TENANT,
      loadId: 'load-1',
      partnerPaymentId: 'pay-1',
    });
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0112',
      variables: {
        payment_head: 'Advance',
        net_amount: '30,000',
        tds_amount: '300',
        utr: 'UTR123',
      },
      headerDocument: {
        link: 'https://files.example/proofs/advance.pdf?signed',
        filename: 'LD-1001 Advance payment proof.pdf',
      },
    });
    store.partnerPayment = { ...store.partnerPayment, proofFileKey: null };
    await notices.notify({
      kind: 'partner_paid',
      tenantId: TENANT,
      loadId: 'load-1',
      partnerPaymentId: 'pay-2',
    });
    expect(requests).toHaveLength(1);
  });

  it('LS_N_0126 to the own transporter; LS_N_0117 when the original POD is received', async () => {
    const { requests, notices } = setup();
    await notices.notify({
      kind: 'transporter_payment_recorded',
      tenantId: TENANT,
      loadId: 'load-1',
      paymentId: 'p-1',
    });
    // A screenshot proof → the _img version, with the proof as the image header.
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0126_IMG',
      variables: { shipper_name: 'ABC Steels', amount: '20,000', utr: 'UTR9' },
    });
    expect(requests[0].headerImage?.link).toBeTruthy();
    await notices.notify({ kind: 'original_pod_received', tenantId: TENANT, loadId: 'load-1' });
    expect(requests[1]).toMatchObject({
      templateKey: 'LS_N_0117',
      variables: { load_id: 'LD-1001' },
    });
  });

  it('never throws when a lookup fails', async () => {
    const { store, notices } = setup();
    store.findLoad = async () => {
      throw new Error('db down');
    };
    await expect(
      notices.notify({ kind: 'original_pod_received', tenantId: TENANT, loadId: 'load-1' }),
    ).resolves.toBeUndefined();
    await expect(
      notices.onLoadEvent({
        kind: 'pod_uploaded',
        tenantId: TENANT,
        loadId: 'load-1',
        at,
        byDriver: false,
      }),
    ).resolves.toBeUndefined();
  });
});

describe('LoadPartyWhatsapp — daily original POD follow-up (due in 20 days)', () => {
  const runOn = async (isoDay: string, prepare?: (store: FakeStore) => void) => {
    const context = setup(new Date(`${isoDay}T04:30:00Z`));
    context.store.load = loadOf({ route: 'loadsmart' });
    context.store.awaited = [{ tenantId: TENANT, loadId: 'load-1', deliveredOn: '2026-11-01' }];
    prepare?.(context.store);
    const count = await context.notices.runOriginalPodFollowUps();
    return { ...context, count };
  };

  it('LS_N_0115 on days 10, 18 and 20; nothing in between', async () => {
    expect((await runOn('2026-11-11')).requests[0]).toMatchObject({
      templateKey: 'LS_N_0115',
      variables: { pod_due_date: '21 Nov' },
    });
    expect((await runOn('2026-11-19')).count).toBe(1);
    expect((await runOn('2026-11-21')).count).toBe(1);
    expect((await runOn('2026-11-15')).count).toBe(0);
  });

  it('no reminder once the partner has replied, nor twice the same day', async () => {
    expect((await runOn('2026-11-11', (store) => (store.replied = true))).count).toBe(0);
    const { notices, requests } = await runOn('2026-11-11');
    await notices.runOriginalPodFollowUps();
    expect(requests).toHaveLength(1);
  });

  it('LS_N_0116 on day 21 and every 7 days after, with the penalty so far', async () => {
    const day21 = await runOn('2026-11-22');
    expect(day21.requests[0]).toMatchObject({
      templateKey: 'LS_N_0116',
      variables: { load_id: 'LD-1001', penalty_amount: '100' },
    });
    expect((await runOn('2026-11-29')).requests[0].variables.penalty_amount).toBe('800');
    expect((await runOn('2026-11-25')).count).toBe(0);
  });
});

describe('LoadPartyWhatsapp — bids to the shipper and "not chosen"', () => {
  it("LS_N_0067: Loadsmart's bid with the broker's truck, every time it is sent", async () => {
    const { store, requests, notices } = setup();
    store.bids['bid-ls'] = {
      source: 'loadsmart',
      rate: '47500.00',
      vehicleNumber: 'PB10AB1234',
      truckVerified: true,
    };
    const event = {
      kind: 'loadsmart_bid_sent' as const,
      tenantId: TENANT,
      loadId: 'load-1',
      bidId: 'bid-ls',
    };
    await notices.notify(event);
    await notices.notify(event);
    expect(requests).toHaveLength(2);
    // v2: the truck number, Negotiate; the bid it was for rides along (not in the template).
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0067_V2',
      recipient: { kind: 'shipper_user', refId: 'user-1' },
      variables: {
        origin: 'Gurugram 122001',
        destination: 'Ludhiana',
        vehicle_no: 'PB10AB1234',
        truck_type: '32 ft',
        reporting_time: '15 Nov, 10:00 am',
        price: '47,500',
        bid_id: 'bid-ls',
      },
    });
  });

  it("LS_N_0067: nothing goes until the broker's bid has a truck VAHAN has not failed", async () => {
    const { store, requests, notices } = setup();
    const event = {
      kind: 'loadsmart_bid_sent' as const,
      tenantId: TENANT,
      loadId: 'load-1',
      bidId: 'bid-ls',
    };
    store.bids['bid-ls'] = { source: 'loadsmart', rate: '47500.00', vehicleNumber: null };
    await notices.notify(event);
    store.bids['bid-ls'] = {
      source: 'loadsmart',
      rate: '47500.00',
      vehicleNumber: 'PB10AB1234',
      truckVerified: false,
    };
    await notices.notify(event);
    expect(requests).toHaveLength(0);
  });

  it('LS_N_0103: every new bid at once; a revised bid only when it is the new lowest', async () => {
    const { store, requests, notices } = setup();
    store.load = loadOf({ status: 'bids_received', awardedBidId: null });
    store.bids['bid-1'] = { source: 'transporter', rate: '42000.00' };
    store.bids['bid-2'] = { source: 'transporter', rate: '41000.00' };
    const bid = (bidId: string) => ({
      kind: 'bid_received' as const,
      tenantId: TENANT,
      loadId: 'load-1',
      bidId,
    });
    await notices.notify(bid('bid-1'));
    expect(requests[0]).toMatchObject({
      templateKey: 'LS_N_0103',
      variables: { bid_count: '1', best_rate: '42,000' },
    });

    // A second bid, minutes later: no waiting for a roll-up.
    store.liveBids = { count: 2, bestRate: '41000' };
    await notices.notify(bid('bid-2'));
    expect(requests[1]).toMatchObject({ variables: { bid_count: '2', best_rate: '41,000' } });

    // bid-1 is revised upwards: same count, not the lowest → nothing.
    await notices.notify(bid('bid-1'));
    expect(requests).toHaveLength(2);

    // bid-2 is revised lower: the new lowest → sent.
    store.bids['bid-2'] = { source: 'transporter', rate: '40000.00' };
    store.liveBids = { count: 2, bestRate: '40000' };
    await notices.notify(bid('bid-2'));
    expect(requests).toHaveLength(3);
    expect(requests[2]).toMatchObject({ variables: { best_rate: '40,000' } });

    // Not once the load is awarded.
    store.load = loadOf({ status: 'bids_received', awardedBidId: 'bid-1' });
    store.liveBids = { count: 3, bestRate: '39000' };
    await notices.notify(bid('bid-2'));
    expect(requests).toHaveLength(3);
  });

  it('memo accepted: LS_N_0122 to the other transporters who bid, LS_N_0109 to the other brokers', async () => {
    const { store, requests, notices } = setup();
    await notices.onLoadEvent({
      kind: 'stage_changed',
      actorType: 'shipper',
      tenantId: TENANT,
      loadId: 'load-1',
      to: 'truck_assigned',
      at,
    });
    // The own transporter won: the brokers who bid to Loadsmart get LS_N_0109 (Placement console).
    expect(requests.map((request) => [request.templateKey, request.recipient.refId])).toEqual([
      ['LS_N_0122', 'transporter-2'],
      ['LS_N_0123', TRANSPORTER.id],
      ['LS_N_0109', PARTNER.id],
      ['LS_N_0109', 'partner-2'],
    ]);
    expect(requests[0].variables).toEqual({
      shipper_name: 'ABC Steels',
      origin: 'Gurugram 122001',
      destination: 'Ludhiana',
    });

    store.load = loadOf({ id: 'load-2', route: 'loadsmart' });
    await notices.onLoadEvent({
      kind: 'stage_changed',
      actorType: 'shipper',
      tenantId: TENANT,
      loadId: 'load-2',
      to: 'truck_assigned',
      at,
    });
    expect(
      requests.slice(4).map((request) => [request.templateKey, request.recipient.refId]),
    ).toEqual([
      ['LS_N_0110_V2', PARTNER.id],
      ['LS_N_0109', 'partner-2'],
    ]);
    expect(requests[5].variables).toEqual({ from_area: 'Gurugram 122001', to_area: 'Ludhiana' });
  });
});

describe('trackingTokenOf', () => {
  it("takes the token of tracking's share link, and null without one", () => {
    expect(trackingTokenOf('https://loadsmart.in/track/Ab12-_x?utm=1')).toBe('Ab12-_x');
    expect(trackingTokenOf(null)).toBeNull();
  });
});
