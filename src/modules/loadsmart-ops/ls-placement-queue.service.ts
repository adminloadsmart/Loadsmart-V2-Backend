import { Workbook } from 'exceljs';
import { DataSource, In, MoreThan } from 'typeorm';
import { NotFoundError, rethrow } from '../../shared/errors';
import { LS_SETTINGS_MANAGE } from '../../shared/constants/permissions';
import {
  hasPermission,
  PermissionHolder,
} from '../../shared/middleware/require-permission.middleware';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { bidWindowClosesAt } from '../loads/bids/bid-rules';
import { LoadBidEntity } from '../loads/bids/load-bid.entity';
import { LoadEntity } from '../loads/entities/load.entity';
import { LoadRecipientEntity } from '../loads/load-posting/entities/load-recipient.entity';
import { LoadMemoEntity } from '../loads/memo/load-memo.entity';
import { OrganizationEntity } from '../organization/entities/organization.entity';
import { ResolvedSettings, SettingsReader } from '../settings/settings.types';
import { ConsoleRepository } from './console.repository';
import { LsRequirementRecipientEntity } from './entities/ls-requirement-recipient.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { LsServiceBase } from './ls-base';
import { fullAddress, istDayStart, truckBodyOf } from './ls-placement-board.service';
import { LsSourcingService } from './ls-sourcing.service';
import { LoadsmartRepository } from './loadsmart.repository';
import { tripAmount } from './loadsmart-rules';
import { MemoState, memoState } from './placement-board-rules';
import { marginView, maxBuy, MarginSettings, targetBuy } from './placement-pricing';
import { rankBrokerBids } from './placement-ranking';
import {
  ACTION_COUNTS,
  ActionCount,
  ACTIVE_PLACEMENT_STATUSES,
  actionCountsOf,
  biddingLapsed,
  bucketOf,
  compareQueueRows,
  countdownTone,
  effectivePlacementStatus,
  isActivePlacementStatus,
  nextStep,
  PLACEMENT_STEPS,
  PlacementStatus,
  QUEUE_TABS,
  QueueTab,
  QueueView,
  stepStates,
} from './placement-status';
import { LsFloorApprovalEntity } from './entities/ls-floor-approval.entity';
import { LoadCancellationEntity } from '../loads/entities/load-cancellation.entity';
import { LOST_REASONS, reasonLabel } from './placement-bidding';
import type { PostAddress } from '../loads/load-posting/utils/load-posting.types';

/** An address in the parts the console shows (door, area, city, state, pin). */
function addressParts(address: PostAddress | null | undefined) {
  if (!address) return null;
  return {
    door: address.addressLine1 ?? address.label ?? null,
    area: address.areaLocality ?? null,
    city: address.city ?? null,
    state: address.state ?? null,
    pin: address.pinCode ?? null,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Closed loads (accepted, lost, cancelled) stay in the queue's Lost and Memo accepted tabs this
 *  long. */
const CLOSED_KEPT_MS = 30 * DAY_MS;
/** "A broker who has not read the request after 30 minutes moves to the call list." */
const UNREAD_TO_CALL_MS = 30 * 60 * 1000;
/** Most loads read into one queue call. */
const QUEUE_CAP = 2000;

export interface PlacementQueueQuery {
  /** New loads (unclaimed), My loads (mine, with the status tabs) or All loads. Without it the
   *  older chips (`mine`, `unclaimed`) decide. */
  view?: QueueView;
  tab?: QueueTab;
  /** One of the four action counts, as a filter. */
  action?: ActionCount;
  mine?: boolean;
  unclaimed?: boolean;
  reportingToday?: boolean;
  /** The shipper. */
  tenantId?: string;
  fromCity?: string;
  toCity?: string;
  /** Load ID, lane (city) or truck number. */
  q?: string;
  page?: number;
  limit?: number;
}

/** The queue row (ADM-PLC-001 columns). Money is in trip totals. */
export interface PlacementQueueRow {
  sourcingId: string;
  loadId: string;
  loadCode: string;
  tenantId: string;
  shipperName: string | null;
  /** The shipper's own PO / SO reference, when the load came from a requisition. */
  shipperRef: string | null;
  owner: { id: string; name: string | null } | null;
  /** The truck was cancelled after the memo and the load went back to To send. */
  recreated: boolean;
  /** The line under the status pill: memo expiry, the price the shipper asked, the price waiting
   *  with Super Admin. */
  statusDetail: {
    memoExpiresAt: Date | null;
    askedPrice: number | null;
    floorPrice: number | null;
  };
  postedAt: Date | null;
  lane: { from: string | null; to: string | null; distanceKm: number | null };
  truck: {
    type: string | null;
    body: 'open' | 'closed' | null;
    lengthFt: number | null;
    tonnes: number | null;
  };
  /** "Loadsmart only, + N own transporters." */
  ownTransporters: number;
  reportingAt: Date | null;
  reportingTone: ReturnType<typeof countdownTone>;
  biddingClosesAt: Date | null;
  biddingTone: ReturnType<typeof countdownTone>;
  biddingClosed: boolean;
  price: { shipperPrice: number | null; maxBuy: number | null; askForQuotes: boolean };
  bids: {
    count: number;
    best: { rate: number; margin: { marginPercent: number; tone: string } | null } | null;
  };
  whatsapp: { sent: number; read: number; toCall: number };
  status: PlacementStatus;
  bucket: ReturnType<typeof bucketOf>;
  nextStep: ReturnType<typeof nextStep>;
  /** The red marker on the row edge. */
  atRisk: boolean;
  actionCounts: ActionCount[];
  memo: MemoState;
  vehicleNumber: string | null;
}

/** What the queue keeps about each row besides what it returns. */
interface RowContext {
  row: PlacementQueueRow;
  sourcing: LsSourcingEntity;
  /** Bidding closed with no bid (biddingLapsed). */
  lapsed: boolean;
  settings: MarginSettings;
  memoAcceptedAt: Date | null;
}

const money = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const rupees = (amount: number) => `₹${money.format(amount)}`;
const same = (a: string | null | undefined, b: string) =>
  !!a && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Placement console v2 — the work queue (ADM-PLC-001) and the load page header (all tabs). Every
 * active Loadsmart load in the order it will fail, with the one next action for each.
 */
export class LsPlacementQueueService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly dataSource: DataSource,
    private readonly settings: SettingsReader,
    private readonly consoleRepository: ConsoleRepository,
    private readonly sourcingService: LsSourcingService,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  // --- Work queue ----------------------------------------------------------------------------

  /** The four action counts, a count per view and per My-loads tab, and the rows of one view (and
   *  tab). Every count is worked out over the same search as the rows, so each count equals what
   *  its view or tab lists. */
  async queue(actorId: string, query: PlacementQueueQuery) {
    try {
      const { searched, scoped, tabbed } = await this.select(actorId, query);
      // The action cards count what the viewer can act on in this view: New loads → the new
      // loads; My loads → mine plus the unclaimed ones any member may claim; All → every load.
      const counted =
        query.view === 'mine'
          ? searched.filter((item) => !item.row.owner || item.row.owner.id === actorId)
          : scoped;
      const actionCounts = Object.fromEntries(
        ACTION_COUNTS.map((count) => [
          count,
          counted.filter((item) => item.row.actionCounts.includes(count)).length,
        ]),
      ) as Record<ActionCount, number>;
      const mine = searched.filter((item) => item.row.owner?.id === actorId);
      // The status tabs belong to My loads (doc §6.1); without a view they count the chips' rows.
      const tabBase = query.view ? mine : scoped;
      const tabCounts = Object.fromEntries(
        QUEUE_TABS.map((tab) => [tab, tabBase.filter((item) => this.inTab(item, tab)).length]),
      ) as Record<QueueTab, number>;
      const viewCounts = {
        new: searched.filter((item) => this.inView(item, 'new', actorId)).length,
        mine: mine.filter((item) => this.isActive(item)).length,
        // As All loads lists them by default: still being placed.
        all: searched.filter((item) => this.isActive(item)).length,
      };
      const limit = Math.min(query.limit ?? 25, 200);
      const page = Math.max(query.page ?? 1, 1);
      return {
        actionCounts,
        tabCounts,
        viewCounts,
        total: tabbed.length,
        page,
        limit,
        items: tabbed.slice((page - 1) * limit, page * limit).map((item) => item.row),
      };
    } catch (error) {
      rethrow(error, "Failed to read Placement's queue");
    }
  }

  /** "Export to Excel": the rows of the tab, chips and search as shown, unpaged. */
  async exportQueue(actorId: string, query: PlacementQueueQuery): Promise<Buffer> {
    try {
      const { tabbed } = await this.select(actorId, query);
      const workbook = new Workbook();
      const sheet = workbook.addWorksheet('Placement queue');
      const columns: [string, (row: PlacementQueueRow) => string | number | Date | null][] = [
        ['Load', (row) => row.loadCode],
        ['Shipper', (row) => row.shipperName],
        ['Owner', (row) => row.owner?.name ?? 'Unclaimed'],
        ['From', (row) => row.lane.from],
        ['To', (row) => row.lane.to],
        ['Distance (km)', (row) => row.lane.distanceKm],
        ['Truck', (row) => row.truck.type],
        ['Own transporters', (row) => row.ownTransporters],
        ['Reporting', (row) => row.reportingAt],
        ['Bidding closes', (row) => row.biddingClosesAt],
        ['Shipper price', (row) => row.price.shipperPrice],
        ['Max buy', (row) => row.price.maxBuy],
        ['Bids', (row) => row.bids.count],
        ['Best bid', (row) => row.bids.best?.rate ?? null],
        ['Margin %', (row) => row.bids.best?.margin?.marginPercent ?? null],
        ['WhatsApp sent', (row) => row.whatsapp.sent],
        ['WhatsApp read', (row) => row.whatsapp.read],
        ['To call', (row) => row.whatsapp.toCall],
        ['Status', (row) => row.status],
        ['Truck number', (row) => row.vehicleNumber],
      ];
      sheet.addRow(columns.map(([header]) => header)).font = { bold: true };
      for (const { row } of tabbed) sheet.addRow(columns.map(([, cell]) => cell(row) ?? ''));
      sheet.columns.forEach((column) => {
        column.width = 18;
      });
      sheet.views = [{ state: 'frozen', ySplit: 1 }];
      return Buffer.from(await workbook.xlsx.writeBuffer());
    } catch (error) {
      rethrow(error, "Failed to export Placement's queue");
    }
  }

  /** Rows after the search (`searched`), then the view or chips (`scoped`), then the tab and action
   *  filter (`tabbed`), sorted: active first, then newest first (New and All loads) or reporting
   *  time soonest first, ties by bidding close (My loads). */
  private async select(actorId: string, query: PlacementQueueQuery) {
    const now = this.now();
    const todayStart = istDayStart(now);
    const todayEnd = new Date(todayStart.getTime() + DAY_MS);
    const q = query.q?.trim().toLowerCase();
    const items = await this.rows(await this.candidates(query.tenantId));
    const searched = items.filter(({ row }) => {
      if (
        query.reportingToday &&
        !(row.reportingAt && row.reportingAt >= todayStart && row.reportingAt < todayEnd)
      ) {
        return false;
      }
      if (query.fromCity && !same(row.lane.from, query.fromCity)) return false;
      if (query.toCity && !same(row.lane.to, query.toCity)) return false;
      if (q) {
        // "Search by load ID, shipper reference, lane, truck number" (and the shipper's name).
        const haystack = [
          row.loadCode,
          row.shipperRef,
          row.shipperName,
          row.lane.from,
          row.lane.to,
          row.vehicleNumber,
        ];
        if (!haystack.some((value) => value?.toLowerCase().includes(q))) return false;
      }
      return true;
    });
    const scoped = searched.filter((item) => {
      if (query.view) return this.inView(item, query.view, actorId);
      if (query.mine && item.row.owner?.id !== actorId) return false;
      if (query.unclaimed && item.row.owner) return false;
      return true;
    });
    // My loads opens on its active loads; New loads only ever holds active ones; All loads shows
    // everything kept (closed loads stay 30 days) unless a tab narrows it.
    const tab = query.tab ?? (query.view === 'all' ? null : 'all_active');
    // New loads and All loads put the newest load on top, so a load just created is the first
    // row; My loads (`view=mine`, or the older `mine` flag) works by reporting time, soonest first.
    const newestFirst = query.view ? query.view !== 'mine' : !query.mine;
    const createdTime = (item: RowContext) =>
      (item.row.postedAt ?? item.sourcing.createdAt).getTime();
    const tabbed = scoped
      .filter((item) => (tab ? this.inTab(item, tab) : true))
      .filter((item) => !query.action || item.row.actionCounts.includes(query.action))
      .sort(
        (a, b) =>
          Number(this.isActive(b)) - Number(this.isActive(a)) ||
          (newestFirst ? createdTime(b) - createdTime(a) : compareQueueRows(a.row, b.row)),
      );
    return { searched, scoped, tabbed };
  }

  private isActive(item: RowContext): boolean {
    return isActivePlacementStatus(item.row.status) && !item.lapsed;
  }

  private inView(item: RowContext, view: QueueView, actorId: string): boolean {
    if (view === 'new') return !item.row.owner && this.isActive(item);
    if (view === 'mine') return item.row.owner?.id === actorId;
    return true;
  }

  private inTab(item: RowContext, tab: QueueTab): boolean {
    if (tab === 'all_active') return this.isActive(item);
    return item.row.bucket === tab;
  }

  /** Every active Loadsmart load, plus the ones closed in the last 30 days. */
  private candidates(tenantId?: string): Promise<LsSourcingEntity[]> {
    const since = new Date(this.now().getTime() - CLOSED_KEPT_MS);
    const scope = tenantId ? { tenantId } : {};
    return this.repository.sourcings.find({
      where: [
        { ...scope, placementStatus: In([...ACTIVE_PLACEMENT_STATUSES]) },
        {
          ...scope,
          placementStatus: In(['memo_accepted', 'lost', 'cancelled']),
          updatedAt: MoreThan(since),
        },
      ],
      relations: { load: { posting: true, truckType: true, requisition: true } },
      // Newest first, so the cap never drops a load just created.
      order: { createdAt: 'DESC' },
      take: QUEUE_CAP,
    });
  }

  /** One queue row per sourcing, with everything the columns need, read in a handful of
   *  queries. */
  private async rows(sourcings: LsSourcingEntity[]): Promise<RowContext[]> {
    if (!sourcings.length) return [];
    const ids = sourcings.map((sourcing) => sourcing.id);
    const loadIds = sourcings.map((sourcing) => sourcing.loadId);
    const postingIds = [
      ...new Set(sourcings.map((sourcing) => sourcing.load.postingId).filter(Boolean)),
    ] as string[];
    const tenantIds = [...new Set(sourcings.map((sourcing) => sourcing.tenantId))];
    const ownerIds = [
      ...new Set(sourcings.map((sourcing) => sourcing.placementOwnerId).filter(Boolean)),
    ] as string[];
    const [
      orgs,
      owners,
      bids,
      recipients,
      memos,
      ownTransporters,
      settingsByLoad,
      asks,
      floorRequests,
    ] = await Promise.all([
      this.dataSource
        .getRepository(OrganizationEntity)
        .find({ where: { id: In(tenantIds) }, select: { id: true, name: true } }),
      this.repository.staffNames(ownerIds),
      this.repository.partnerBids.findBy({
        sourcingId: In(ids),
        status: In(['received', 'sent', 'won']),
      }),
      this.dataSource.getRepository(LsRequirementRecipientEntity).findBy({ sourcingId: In(ids) }),
      this.dataSource.getRepository(LoadMemoEntity).find({
        where: { loadId: In(loadIds) },
        order: { sentAt: 'DESC' },
      }),
      this.ownTransporterCounts(postingIds),
      this.settingsFor(sourcings.map((sourcing) => sourcing.load)),
      // The shipper's Negotiate price on Loadsmart's live bid.
      this.dataSource.getRepository(LoadBidEntity).find({
        where: {
          loadId: In(loadIds),
          source: 'loadsmart',
          status: 'received',
          counterStatus: 'pending',
        },
      }),
      this.dataSource
        .getRepository(LsFloorApprovalEntity)
        .findBy({ sourcingId: In(ids), status: 'pending' }),
    ]);
    const now = this.now();
    return sourcings.map((sourcing) => {
      const load: LoadEntity = sourcing.load;
      const posting = load.posting;
      const settings = settingsByLoad.get(load.settingsVersionId ?? '')!;
      const margins: MarginSettings = {
        centralMarginPercent: settings.values.centralMarginPercent,
        marginFloorPercent: settings.values.marginFloorPercent,
      };
      const tonnes = Number(load.plannedCapacityTonnes);
      const rate = load.expectedRate ?? load.freightValue;
      const shipperPrice = rate ? tripAmount(Number(rate), load.freightType, tonnes) : null;

      const loadBids = bids
        .filter((bid) => bid.sourcingId === sourcing.id)
        .map((bid) => ({
          id: bid.id,
          rate: this.tripRateOf(bid.rate, load) ?? Number(bid.rate),
          withTruck: Boolean(bid.vehicleNumber) && bid.truckVerified !== false,
          cleared: Boolean(bid.vehicleNumber) && bid.truckVerified === true,
        }));
      const best = rankBrokerBids(loadBids)[0]?.bid ?? null;

      const sends = recipients.filter((recipient) => recipient.sourcingId === sourcing.id);
      const unreadTooLong = (recipient: LsRequirementRecipientEntity) =>
        recipient.status === 'sent' &&
        !recipient.readAt &&
        recipient.createdAt.getTime() + UNREAD_TO_CALL_MS <= now.getTime();
      const toCall = sends.filter(
        (recipient) =>
          recipient.status === 'not_on_whatsapp' ||
          recipient.status === 'failed' ||
          unreadTooLong(recipient),
      ).length;

      const latestMemo = memos.find((memo) => memo.loadId === load.id) ?? null;
      const memo = memoState(load.memoAcceptedAt ?? null, latestMemo, now);
      const status = effectivePlacementStatus(sourcing.placementStatus, memo);
      const reportingAt = posting?.pickupAt ?? null;
      const biddingClosesAt = posting
        ? bidWindowClosesAt({
            sentAt: posting.createdAt,
            reportingAt: posting.pickupAt,
            extraMinutes: posting.bidWindowExtraMinutes,
          })
        : null;
      const facts = {
        status,
        ownerId: sourcing.placementOwnerId,
        reportingAt,
        clearedBidExists: loadBids.some((bid) => bid.cleared),
        memoExpiresAt: latestMemo?.status === 'sent' ? latestMemo.expiresAt : null,
      };
      const lapsed = biddingLapsed(status, biddingClosesAt, loadBids.length, now);
      const actionCounts = lapsed ? [] : actionCountsOf(facts, now);
      const margin = best && shipperPrice ? marginView(shipperPrice, best.rate, margins) : null;
      const row: PlacementQueueRow = {
        sourcingId: sourcing.id,
        loadId: load.id,
        loadCode: load.code,
        tenantId: sourcing.tenantId,
        shipperName: orgs.find((org) => org.id === sourcing.tenantId)?.name ?? null,
        shipperRef: load.requisition?.customerPoNumber || null,
        owner: sourcing.placementOwnerId
          ? { id: sourcing.placementOwnerId, name: owners.get(sourcing.placementOwnerId) ?? null }
          : null,
        recreated: Boolean(sourcing.recreatedAt),
        statusDetail: {
          memoExpiresAt: latestMemo?.status === 'sent' ? latestMemo.expiresAt : null,
          askedPrice: (() => {
            const ask = asks.find((bid) => bid.loadId === load.id && bid.counterRate);
            return ask ? this.tripRateOf(ask.counterRate, load) : null;
          })(),
          floorPrice: (() => {
            const request = floorRequests.find((row) => row.sourcingId === sourcing.id);
            return request ? Number(request.price) : null;
          })(),
        },
        postedAt: sourcing.postedAt ?? posting?.createdAt ?? null,
        lane: {
          from: posting?.pickupAddress?.city ?? null,
          to: posting?.dropAddress?.city ?? null,
          distanceKm: posting?.distanceKm ?? null,
        },
        truck: {
          type: load.truckType?.name ?? load.feetWheels ?? null,
          body: truckBodyOf(load),
          lengthFt: posting?.truckLengthFt ? Number(posting.truckLengthFt) : null,
          tonnes: Number.isFinite(tonnes) ? tonnes : null,
        },
        ownTransporters: (posting && ownTransporters.get(posting.id)) || 0,
        reportingAt,
        reportingTone: countdownTone(reportingAt, now),
        biddingClosesAt,
        biddingTone: countdownTone(biddingClosesAt, now),
        biddingClosed: biddingClosesAt ? now >= biddingClosesAt : false,
        price: {
          shipperPrice,
          maxBuy: shipperPrice !== null ? maxBuy(shipperPrice, margins) : null,
          askForQuotes: shipperPrice === null,
        },
        bids: {
          count: loadBids.length,
          best: best
            ? {
                rate: best.rate,
                margin: margin ? { marginPercent: margin.percent, tone: margin.tone } : null,
              }
            : null,
        },
        whatsapp: {
          sent: sends.filter((recipient) => recipient.status === 'sent').length,
          read: sends.filter((recipient) => recipient.readAt).length,
          toCall,
        },
        status,
        bucket: bucketOf(status),
        nextStep: nextStep(status, {
          clearedBidExists: loadBids.some((bid) => bid.cleared),
          toCall,
          driverEntered: Boolean(load.driverName && load.driverNumber),
        }),
        atRisk: actionCounts.includes('reporting_soon_no_bid'),
        actionCounts,
        memo,
        vehicleNumber: load.vehicleNumber,
      };
      return {
        row,
        sourcing,
        lapsed,
        settings: margins,
        memoAcceptedAt: load.memoAcceptedAt ?? null,
      };
    });
  }

  /** The shipper's own transporters each posting went to — who Loadsmart competes with. */
  private async ownTransporterCounts(postingIds: string[]): Promise<Map<string, number>> {
    if (!postingIds.length) return new Map();
    const rows = await this.dataSource
      .getRepository(LoadRecipientEntity)
      .createQueryBuilder('r')
      .select('r.posting_id', 'postingId')
      .addSelect('COUNT(*)::int', 'count')
      .where('r.posting_id IN (:...postingIds)', { postingIds })
      .andWhere("r.recipient_type = 'transporter'")
      .groupBy('r.posting_id')
      .getRawMany<{ postingId: string; count: number }>();
    return new Map(rows.map((row) => [row.postingId, row.count]));
  }

  /** The settings each load was posted under, read once per version. Keyed by version id ('' for
   *  loads posted before versions existed). */
  private async settingsFor(loads: LoadEntity[]): Promise<Map<string, ResolvedSettings>> {
    const versions = [...new Set(loads.map((load) => load.settingsVersionId ?? ''))];
    const resolved = await Promise.all(
      versions.map((id) => this.settings.forLoad({ settingsVersionId: id || null })),
    );
    return new Map(versions.map((id, index) => [id, resolved[index]]));
  }

  // --- Load page header ----------------------------------------------------------------------

  /** "Every load page carries the same header, so the requirement is never behind a click": the
   *  title row, both clocks, the requirement, the stepper, the pricing strip and the buttons this
   *  user may press. */
  async header(user: PermissionHolder & { id: string }, sourcingId: string) {
    try {
      const sourcing = await this.repository.sourcings.findOne({
        where: { id: sourcingId },
        relations: {
          load: { posting: { customer: true }, truckType: true, requisition: true },
          partner: true,
        },
      });
      if (!sourcing) throw new NotFoundError(`Loadsmart sourcing ${sourcingId} not found`);
      const load = sourcing.load;
      const posting = load.posting;
      const [[item], terms, ownBest, shipper, cancellation, bestBroker, bidVersions, latestMemo] =
        await Promise.all([
          this.rows([sourcing]),
          this.sourcingService.getTerms(sourcing.tenantId),
          this.bestOwnTransporterBid(load),
          this.consoleRepository.shipperDetails(sourcing.tenantId),
          this.dataSource.getRepository(LoadCancellationEntity).findOne({
            where: { loadId: load.id, kind: 'load', status: 'approved' },
            order: { createdAt: 'DESC' },
          }),
          this.bestBrokerName(sourcing),
          this.dataSource
            .getRepository(LoadBidEntity)
            .countBy({ loadId: load.id, source: 'loadsmart' }),
          this.dataSource.getRepository(LoadMemoEntity).findOne({
            where: { loadId: load.id },
            order: { sentAt: 'DESC' },
          }),
        ]);
      const staff = await this.consoleRepository.staffContacts([
        posting?.postedBy ?? null,
        posting?.postedOnBehalfBy ?? null,
        shipper?.salesUserId ?? null,
        cancellation?.cancelledBy ?? null,
        sourcing.lostBy ?? null,
      ]);
      const isSuperAdmin = hasPermission(user, LS_SETTINGS_MANAGE);
      const isOwner = Boolean(sourcing.placementOwnerId) && sourcing.placementOwnerId === user.id;
      // "A member acts on their own claimed loads; Super Admin acts on all" (doc §3.2) — Super
      // Admin on a claimed load, as the prototype does.
      const canAct = isOwner || (isSuperAdmin && Boolean(sourcing.placementOwnerId));
      const { row, settings } = item;
      const now = this.now();
      const status = row.status;
      const shipperPrice = row.price.shipperPrice;
      const brokerRate = this.tripRateOf(sourcing.partnerRate, load);
      const loadsmartBid = this.tripRateOf(sourcing.shipperPrice, load);
      const bidOut = ['with_shipper', 'shipper_negotiating', 'floor_approval_pending'].includes(
        status,
      );
      const pastBid = !['to_send', 'no_broker_matched', 'collecting_bids'].includes(status);
      const states = stepStates(status, stoppedAt(sourcing));
      const bidState: Partial<Record<PlacementStatus, string>> = {
        with_shipper: 'sent',
        shipper_negotiating: 'negotiating',
        floor_approval_pending: 'floor approval',
      };
      const summaries: Record<(typeof PLACEMENT_STEPS)[number], string> = {
        send_requirement: sourcing.requirementSentAt
          ? `${sourcing.requirementSentCount} broker${sourcing.requirementSentCount === 1 ? '' : 's'} · LS_N_0105`
          : status === 'no_broker_matched'
            ? 'No broker matched'
            : 'Not sent',
        collect_bids: row.bids.count
          ? `${row.bids.count} bid${row.bids.count === 1 ? '' : 's'}${
              row.bids.best ? ` · best ${rupees(row.bids.best.rate)}` : ''
            }`
          : 'No bids yet',
        bid_with_shipper:
          loadsmartBid === null
            ? 'Not sent'
            : `${rupees(loadsmartBid)} · ${bidOut ? (bidState[status] ?? 'sent') : pastBid ? 'accepted' : 'sent'}`,
        truck_and_driver: load.driverName
          ? `${load.driverName}${load.driverLicenceNumber ? ' · DL in' : ''}`
          : pastBid && !bidOut
            ? 'Driver pending'
            : 'Not started',
        load_memo: latestMemo
          ? `v${latestMemo.version} · ${row.memo.replace('_', ' ')}`
          : 'Not sent',
        accepted: status === 'memo_accepted' ? 'With Tracking' : 'Tracking handoff',
      };
      const active = isActivePlacementStatus(status);
      const accepted = status === 'memo_accepted';
      const reportingPassed = row.reportingAt ? now >= row.reportingAt : false;
      const contact = (id: string | null | undefined) => (id ? (staff.get(id) ?? null) : null);
      return {
        sourcingId: sourcing.id,
        loadId: load.id,
        loadCode: load.code,
        status,
        bucket: row.bucket,
        nextStep: row.nextStep,
        shipper: {
          tenantId: sourcing.tenantId,
          name: row.shipperName,
          ref: row.shipperRef,
          customer: posting?.customer?.name ?? null,
          // "Shipper contact" and "Shipper sales" (Shipper bid tab, Contacts).
          contact: shipper
            ? { name: shipper.contactName ?? null, phone: shipper.contactPhone ?? null }
            : null,
          sales: contact(shipper?.salesUserId),
        },
        owner: row.owner,
        isOwner,
        recreated: sourcing.recreatedAt
          ? {
              at: sourcing.recreatedAt,
              reason: sourcing.recreatedReason,
              broker: sourcing.recreatedPartnerName,
            }
          : null,
        lost:
          status === 'lost'
            ? {
                reason:
                  (sourcing.lostReasonCode &&
                    (reasonLabel(LOST_REASONS, sourcing.lostReasonCode) ??
                      sourcing.lostReasonCode)) ||
                  null,
                note: sourcing.lostNote ?? null,
                at: sourcing.lostAt ?? null,
                by: contact(sourcing.lostBy)?.name ?? null,
              }
            : null,
        cancelled:
          status === 'cancelled' && cancellation
            ? {
                at: cancellation.decidedAt ?? cancellation.createdAt,
                reason: cancellation.note ?? cancellation.reasonCode.replace(/_/g, ' '),
                by: contact(cancellation.cancelledBy)?.name ?? 'the shipper',
              }
            : null,
        posted: {
          at: row.postedAt,
          by: contact(posting?.postedBy),
          onBehalfBy: contact(posting?.postedOnBehalfBy),
          channel: posting?.onBehalfChannel ?? null,
        },
        clocks: {
          reportingAt: row.reportingAt,
          reportingTone: row.reportingTone,
          biddingClosesAt: row.biddingClosesAt,
          biddingTone: row.biddingTone,
          biddingClosed: row.biddingClosed,
        },
        lane: { from: row.lane.from, to: row.lane.to },
        partner: sourcing.partner
          ? {
              id: sourcing.partner.id,
              name: sourcing.partner.name,
              phone: sourcing.partner.phone,
              truckerSales: sourcing.partner.truckerSalesName
                ? {
                    name: sourcing.partner.truckerSalesName,
                    phone: sourcing.partner.truckerSalesPhone,
                  }
                : null,
            }
          : null,
        driver: load.driverName ? { name: load.driverName, phone: load.driverNumber } : null,
        competing: { loadsmart: true, ownTransporters: row.ownTransporters },
        requirement: {
          pickup: fullAddress(posting?.pickupAddress),
          drop: fullAddress(posting?.dropAddress),
          pickupParts: addressParts(posting?.pickupAddress),
          dropParts: addressParts(posting?.dropAddress),
          odc: posting?.isOdc ?? false,
          note: posting?.note ?? null,
          distanceKm: row.lane.distanceKm,
          truck: row.truck,
          goods: posting?.commodityName ?? null,
          weightTonnes: posting?.weightTonnes ? Number(posting.weightTonnes) : row.truck.tonnes,
          packaging: posting?.packaging ?? null,
          terms: {
            advancePercent:
              terms.shipperAdvancePercent ??
              (posting?.advancePercentage != null ? Number(posting.advancePercentage) : null) ??
              terms.defaultShipperAdvancePercent,
            balancePaidBy: posting?.balancePaidBy ?? terms.balancePayer,
            creditDays: terms.creditDays,
          },
        },
        stepper: PLACEMENT_STEPS.map((step, index) => ({
          step,
          state: states[index],
          summary: summaries[step],
          // "Finished steps have a View link that opens that step's tab."
          viewable: states[index] === 'done',
        })),
        pricing: pastBid
          ? {
              stage: 'with_shipper' as const,
              shipperPrice,
              brokerRate,
              brokerName: sourcing.partner?.name ?? null,
              loadsmartBid,
              bidVersion: bidVersions || null,
              margin:
                loadsmartBid !== null && brokerRate !== null
                  ? toMargin(marginView(loadsmartBid, brokerRate, settings))
                  : null,
              maxBuy: row.price.maxBuy,
            }
          : {
              stage: 'sourcing' as const,
              shipperPrice,
              targetBuy: shipperPrice !== null ? targetBuy(shipperPrice, settings) : null,
              maxBuy: row.price.maxBuy,
              bestBrokerBid: row.bids.best?.rate ?? null,
              bestBrokerName: bestBroker,
              bestOwnTransporterBid: ownBest?.rate ?? null,
              ownTransporterBids: ownBest?.count ?? 0,
            },
        settings: {
          centralMarginPercent: settings.centralMarginPercent,
          marginFloorPercent: settings.marginFloorPercent,
        },
        canAct,
        actions: {
          claim: active && !row.owner,
          // The owner hands the load on or releases it; Super Admin moves it (doc §3.1).
          reassign: active && isOwner && !isSuperAdmin,
          moveLoad: active && isSuperAdmin,
          extendBidding: active && canAct && !reportingPassed,
          contacts: true,
          markLost: active && canAct,
          cancelLoad: active && isSuperAdmin,
          truckCancelled:
            accepted &&
            canAct &&
            ['truck_assigned', 'in_transit_loading', 'reached_loading'].includes(load.status),
        },
      };
    } catch (error) {
      rethrow(error, 'Failed to read the load header');
    }
  }

  /** The lowest live bid from the shipper's own transporters (a trip total), and how many. */
  private async bestOwnTransporterBid(
    load: LoadEntity,
  ): Promise<{ rate: number; count: number } | null> {
    const bids = await this.dataSource.getRepository(LoadBidEntity).findBy({
      loadId: load.id,
      source: 'transporter',
      status: 'received',
    });
    const rates = bids
      .map((bid) => this.tripRateOf(bid.rate, load))
      .filter((rate): rate is number => rate !== null);
    return rates.length ? { rate: Math.min(...rates), count: rates.length } : null;
  }

  /** "Best broker bid … Meridian Freight Partners": who holds P1. */
  private async bestBrokerName(sourcing: LsSourcingEntity): Promise<string | null> {
    const bids = await this.repository.partnerBids.find({
      where: { sourcingId: sourcing.id, status: In(['received', 'sent', 'won']) },
      relations: { partner: true },
    });
    const ranked = rankBrokerBids(
      bids.map((bid) => ({
        id: bid.id,
        rate: this.tripRateOf(bid.rate, sourcing.load) ?? Number(bid.rate),
        withTruck: Boolean(bid.vehicleNumber) && bid.truckVerified !== false,
        name: bid.partner?.name ?? null,
      })),
    );
    return ranked[0]?.bid.name ?? null;
  }
}

/** A margin under the key the margin redaction strips for teams without margin view. */
function toMargin(view: ReturnType<typeof marginView>) {
  return view ? { marginPercent: view.percent, tone: view.tone } : null;
}

/** Where a lost or cancelled load stopped, from what it holds (the status before isn't kept). */
function stoppedAt(sourcing: LsSourcingEntity): PlacementStatus | null {
  if (sourcing.placementStatus !== 'lost' && sourcing.placementStatus !== 'cancelled') return null;
  if (sourcing.partnerId) return 'truck_and_driver';
  if (sourcing.bidSentAt) return 'with_shipper';
  if (sourcing.requirementSentAt) return 'collecting_bids';
  return 'to_send';
}
