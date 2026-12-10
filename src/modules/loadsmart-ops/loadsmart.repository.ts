import { BrokerEntity } from '../brokers/broker.entity';
import { OrganizationEntity } from '../organization/entities/organization.entity';
import {
  Brackets,
  DataSource,
  EntityManager,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThan,
  Not,
  Repository,
} from 'typeorm';
import { UserEntity } from '../auth/entities/user.entity';
import { LoadCallEntity } from '../loads/calls/load-call.entity';
import { LoadActivityEntity } from '../loads/entities/load-activity.entity';
import { LoadMemoEntity } from '../loads/memo/load-memo.entity';
import { TruckTypeEntity } from '../masters/truck-type/entities/truck-type.entity';
import { OrganizationDocumentEntity } from '../organization/entities/organization-document.entity';
import { LsPartnerLaneEntity } from './entities/ls-partner-lane.entity';
import { LsPartnerTruckTypeEntity } from './entities/ls-partner-truck-type.entity';
import { LsCreditNoteEntity } from './entities/ls-credit-note.entity';
import { LsReceiptEntity } from './entities/ls-receipt.entity';
import { LsUnclaimedPaymentEntity } from './entities/ls-unclaimed-payment.entity';
import { LsOriginalPodEntity } from './entities/ls-original-pod.entity';
import { LsArTicketEntity } from './entities/ls-ar-ticket.entity';
import { LsArInvoiceEntity } from './entities/ls-ar-invoice.entity';
import { LsArPaymentEntity } from './entities/ls-ar-payment.entity';
import {
  LsArFollowUpEntity,
  LsArPodDispatchEntity,
  LsArReminderEntity,
  LsCombinedInvoiceEntity,
  LsConsigneeContactEntity,
} from './entities/ls-ar-notes.entities';
import { LsDeductionEntity } from './entities/ls-deduction.entity';
import { LsBalanceRequestEntity } from './entities/ls-balance-request.entity';
import { LsBalancePaymentEntity } from './entities/ls-balance-payment.entity';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { LoadPostingEntity } from '../loads/load-posting/entities/load-posting.entity';
import { LoadStatus } from '../loads/utils/loads.types';
import { LoadChargeEntity } from '../loads/money/load-charge.entity';
import { LoadClaimEntity } from './entities/load-claim.entity';
import { LoadRatingEntity } from './entities/load-rating.entity';
import { LsCommercialTermsEntity } from './entities/ls-commercial-terms.entity';
import { LsInvoiceEntity } from './entities/ls-invoice.entity';
import { LsPartnerBidEntity } from './entities/ls-partner-bid.entity';
import { LsPartnerPaymentEntity } from './entities/ls-partner-payment.entity';
import { LoadPaymentEntity } from '../loads/entities/load-payment.entity';
import { LoadDocumentEntity } from '../loads/documents/load-document.entity';
import { LsPartnerBidResponseEntity } from './entities/ls-partner-bid-response.entity';
import { LsSourcingBrokerEntity } from './entities/ls-sourcing-broker.entity';
import { LsRequirementRecipientEntity } from './entities/ls-requirement-recipient.entity';
import { LsCallLogEntity } from './entities/ls-call-log.entity';
import { LsStaffNotificationEntity } from './entities/ls-staff-notification.entity';
import { UserPermissionEntity } from '../roles/entities/user-permission.entity';
import { PLATFORM_ADMIN_ROLE } from '../../shared/constants/roles';
import { LsPartnerEntity } from './entities/ls-partner.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { ApStatus, PartnerPaymentType, SourcingStatus } from './loadsmart.types';

/** The same test as the load page's `hasIssues`: delivered with issues, a note of one, or a
 *  claim. `l` is the load, `claim` its claim (joined by the caller). */
const HAS_DELIVERY_ISSUE =
  "(l.status = 'delivered_with_issues' OR l.deliveryIssueDetails IS NOT NULL OR claim.id IS NOT NULL)";

/** Every table of the Loadsmart ops module. Sourcings are looked up across tenants — the ops
 *  console is platform-wide — and carry the shipper's tenant for everything downstream. */
export interface PayablesQueueFilter {
  view: 'new' | 'mine' | 'all';
  ownerId?: string;
  status?: ApStatus[];
  search?: string;
  page: number;
  limit: number;
  /** Super Admin's member filter on view=all. */
  memberId?: string;
}

export class LoadsmartRepository {
  readonly partners: Repository<LsPartnerEntity>;
  readonly terms: Repository<LsCommercialTermsEntity>;
  readonly sourcings: Repository<LsSourcingEntity>;
  readonly partnerBids: Repository<LsPartnerBidEntity>;
  readonly charges: Repository<LoadChargeEntity>;
  readonly partnerPayments: Repository<LsPartnerPaymentEntity>;
  readonly claims: Repository<LoadClaimEntity>;
  readonly ratings: Repository<LoadRatingEntity>;
  readonly invoices: Repository<LsInvoiceEntity>;
  readonly lanes: Repository<LsPartnerLaneEntity>;
  readonly partnerTruckTypes: Repository<LsPartnerTruckTypeEntity>;
  readonly creditNotes: Repository<LsCreditNoteEntity>;
  readonly receipts: Repository<LsReceiptEntity>;
  readonly unclaimed: Repository<LsUnclaimedPaymentEntity>;
  readonly originalPods: Repository<LsOriginalPodEntity>;
  readonly deductions: Repository<LsDeductionEntity>;
  readonly arTickets: Repository<LsArTicketEntity>;
  readonly arInvoices: Repository<LsArInvoiceEntity>;
  readonly arPayments: Repository<LsArPaymentEntity>;
  readonly arFollowUps: Repository<LsArFollowUpEntity>;
  readonly arReminders: Repository<LsArReminderEntity>;
  readonly consigneeContacts: Repository<LsConsigneeContactEntity>;
  readonly arPodDispatches: Repository<LsArPodDispatchEntity>;
  readonly combinedInvoices: Repository<LsCombinedInvoiceEntity>;
  readonly balanceRequests: Repository<LsBalanceRequestEntity>;
  readonly balancePayments: Repository<LsBalancePaymentEntity>;
  readonly staffNotifications: Repository<LsStaffNotificationEntity>;
  readonly callLogs: Repository<LsCallLogEntity>;
  readonly partnerBidResponses: Repository<LsPartnerBidResponseEntity>;
  readonly sourcingBrokers: Repository<LsSourcingBrokerEntity>;
  readonly requirementRecipients: Repository<LsRequirementRecipientEntity>;
  /** The broker master (brokers.brokers) behind the partners. */
  readonly brokerMaster: Repository<BrokerEntity>;
  readonly loadDocuments: Repository<LoadDocumentEntity>;
  private readonly postings: Repository<LoadPostingEntity>;

  constructor(private readonly dataSource: DataSource) {
    this.partners = dataSource.getRepository(LsPartnerEntity);
    this.terms = dataSource.getRepository(LsCommercialTermsEntity);
    this.sourcings = dataSource.getRepository(LsSourcingEntity);
    this.partnerBids = dataSource.getRepository(LsPartnerBidEntity);
    this.charges = dataSource.getRepository(LoadChargeEntity);
    this.partnerPayments = dataSource.getRepository(LsPartnerPaymentEntity);
    this.claims = dataSource.getRepository(LoadClaimEntity);
    this.ratings = dataSource.getRepository(LoadRatingEntity);
    this.invoices = dataSource.getRepository(LsInvoiceEntity);
    this.postings = dataSource.getRepository(LoadPostingEntity);
    this.lanes = dataSource.getRepository(LsPartnerLaneEntity);
    this.partnerTruckTypes = dataSource.getRepository(LsPartnerTruckTypeEntity);
    this.creditNotes = dataSource.getRepository(LsCreditNoteEntity);
    this.receipts = dataSource.getRepository(LsReceiptEntity);
    this.unclaimed = dataSource.getRepository(LsUnclaimedPaymentEntity);
    this.originalPods = dataSource.getRepository(LsOriginalPodEntity);
    this.deductions = dataSource.getRepository(LsDeductionEntity);
    this.arTickets = dataSource.getRepository(LsArTicketEntity);
    this.arInvoices = dataSource.getRepository(LsArInvoiceEntity);
    this.arPayments = dataSource.getRepository(LsArPaymentEntity);
    this.arFollowUps = dataSource.getRepository(LsArFollowUpEntity);
    this.arReminders = dataSource.getRepository(LsArReminderEntity);
    this.consigneeContacts = dataSource.getRepository(LsConsigneeContactEntity);
    this.arPodDispatches = dataSource.getRepository(LsArPodDispatchEntity);
    this.combinedInvoices = dataSource.getRepository(LsCombinedInvoiceEntity);
    this.balanceRequests = dataSource.getRepository(LsBalanceRequestEntity);
    this.balancePayments = dataSource.getRepository(LsBalancePaymentEntity);
    this.staffNotifications = dataSource.getRepository(LsStaffNotificationEntity);
    this.callLogs = dataSource.getRepository(LsCallLogEntity);
    this.partnerBidResponses = dataSource.getRepository(LsPartnerBidResponseEntity);
    this.sourcingBrokers = dataSource.getRepository(LsSourcingBrokerEntity);
    this.requirementRecipients = dataSource.getRepository(LsRequirementRecipientEntity);
    this.brokerMaster = dataSource.getRepository(BrokerEntity);
    this.loadDocuments = dataSource.getRepository(LoadDocumentEntity);
  }

  /** Active platform staff (no tenant) who hold any of `permissionKeys` — through their team's
   *  bundle or a direct grant — plus the owner account, whose bypass passes every key. Backs
   *  notifications addressed to "whoever can do X" for the ops console. */
  async listStaffWithPermission(permissionKeys: string[]): Promise<UserEntity[]> {
    const users = this.dataSource.getRepository(UserEntity);
    const staff = { tenantId: IsNull(), deletedAt: IsNull() };
    const grants = await this.dataSource
      .getRepository(UserPermissionEntity)
      .find({ where: { permission: { key: In(permissionKeys) } }, select: { userId: true } });
    return users.find({
      where: [
        { ...staff, role: { name: PLATFORM_ADMIN_ROLE } },
        { ...staff, role: { permissions: { key: In(permissionKeys) } } },
        ...(grants.length ? [{ ...staff, id: In(grants.map((grant) => grant.userId)) }] : []),
      ],
      relations: { role: true },
    });
  }

  /** Documents of Loadsmart loads across shippers, newest first — the console's documents page.
   *  `q` matches the load code or the LR / e-LR / invoice number; `series` an e-LR prefix. */
  async searchDocuments(filter: {
    q?: string;
    series?: string;
    docType?: string;
    from?: Date;
    to?: Date;
    includeHistory?: boolean;
    page: number;
    limit: number;
  }) {
    const query = this.loadDocuments
      .createQueryBuilder('d')
      .innerJoinAndSelect('d.load', 'l')
      .innerJoin(LsSourcingEntity, 's', 's.loadId = d.loadId')
      .orderBy('d.createdAt', 'DESC')
      .skip((filter.page - 1) * filter.limit)
      .take(filter.limit);
    if (!filter.includeHistory) query.andWhere('d.supersededAt IS NULL');
    if (filter.docType) query.andWhere('d.docType = :docType', { docType: filter.docType });
    if (filter.q) {
      query.andWhere(
        '(l.code ILIKE :q OR l.elrNumber ILIKE :q OR l.invoiceNumber ILIKE :q OR l.ewayBillNumber ILIKE :q)',
        { q: `%${filter.q.replace(/[%_]/g, '')}%` },
      );
    }
    if (filter.series) {
      query.andWhere('l.elrNumber ILIKE :series', {
        series: `${filter.series.replace(/[%_]/g, '')}%`,
      });
    }
    if (filter.from) query.andWhere('d.createdAt >= :from', { from: filter.from });
    if (filter.to) query.andWhere('d.createdAt < :to', { to: filter.to });
    return query.getManyAndCount();
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  // --- Placement ---------------------------------------------------------------------------

  /** Loads each partner won on this lane (by the posting's pickup and drop city). */
  async loadsOnLane(fromCity: string, toCity: string): Promise<Map<string, number>> {
    const rows = await this.sourcings
      .createQueryBuilder('s')
      .innerJoin('s.load', 'l')
      .innerJoin('l.posting', 'p')
      .select('s.partnerId', 'partnerId')
      .addSelect('COUNT(*)::int', 'count')
      .where("s.status = 'won'")
      .andWhere('s.partnerId IS NOT NULL')
      .andWhere("lower(p.pickupAddress ->> 'city') = lower(:fromCity)", { fromCity })
      .andWhere("lower(p.dropAddress ->> 'city') = lower(:toCity)", { toCity })
      .groupBy('s.partnerId')
      .getRawMany<{ partnerId: string; count: number }>();
    return new Map(rows.map((row) => [row.partnerId, row.count]));
  }

  async partnerRatings(): Promise<Map<string, number>> {
    const rows = await this.ratings
      .createQueryBuilder('r')
      .select('r.partnerId', 'partnerId')
      .addSelect('ROUND(AVG(r.score)::numeric, 1)::float', 'rating')
      .where("r.subject = 'partner'")
      .andWhere('r.partnerId IS NOT NULL')
      .groupBy('r.partnerId')
      .getRawMany<{ partnerId: string; rating: number }>();
    return new Map(rows.map((row) => [row.partnerId, row.rating]));
  }

  /** The load's truck type — body type and capacity — from the shipper's truck type master. */
  async loadTruckType(
    tenantId: string,
    truckTypeId: string,
  ): Promise<{ bodyType: string | null; capacityTons: string | null } | null> {
    const truckType = await this.dataSource.getRepository(TruckTypeEntity).findOne({
      where: { id: truckTypeId, tenantId },
      select: { id: true, bodyType: true, capacityTons: true },
    });
    return truckType
      ? { bodyType: truckType.bodyType, capacityTons: truckType.capacityTons }
      : null;
  }

  /** Staff users with their role name — to check a Placement roster member. */
  async findStaffRoles(userIds: string[]): Promise<Map<string, string>> {
    if (!userIds.length) return new Map();
    const users = await this.dataSource.getRepository(UserEntity).find({
      where: { id: In(userIds) },
      relations: { role: true },
      select: { id: true, role: { id: true, name: true } },
    });
    return new Map(users.filter((user) => user.role).map((user) => [user.id, user.role.name]));
  }

  /** Staff users' full names, by id. */
  async staffNames(userIds: string[]): Promise<Map<string, string>> {
    if (!userIds.length) return new Map();
    const users = await this.dataSource.getRepository(UserEntity).find({
      where: { id: In(userIds) },
      select: { id: true, fullName: true },
    });
    return new Map(
      users.filter((user) => user.fullName).map((user) => [user.id, user.fullName as string]),
    );
  }

  /** Every team's calls on a load (loads.load_calls — the universal log), newest first. */
  loadCalls(loadId: string, limit: number): Promise<LoadCallEntity[]> {
    return this.dataSource.getRepository(LoadCallEntity).find({
      where: { loadId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /** Tracking's older call log (ls_call_logs), newest first — read beside load_calls. */
  legacyCallLogs(loadId: string, limit: number): Promise<LsCallLogEntity[]> {
    return this.callLogs.find({ where: { loadId }, order: { calledAt: 'DESC' }, take: limit });
  }

  /** A page of the load's activity (loads.load_activities), newest first, with the total. */
  loadActivityPage(
    tenantId: string,
    loadId: string,
    page: number,
    limit: number,
  ): Promise<[LoadActivityEntity[], number]> {
    return this.dataSource.getRepository(LoadActivityEntity).findAndCount({
      where: { tenantId, loadId },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  /** A user's name (or phone) for a notice or an email; null when unknown. */
  async userName(userId: string | null): Promise<string | null> {
    if (!userId) return null;
    const user = await this.dataSource.getRepository(UserEntity).findOne({
      where: { id: userId },
      select: { id: true, fullName: true, phoneNumber: true },
    });
    return user?.fullName ?? user?.phoneNumber ?? null;
  }

  /** Does this staff user's role carry the permission key? */
  async userHasPermission(userId: string, key: string): Promise<boolean> {
    return this.dataSource
      .getRepository(UserEntity)
      .createQueryBuilder('u')
      .innerJoin('u.role', 'r')
      .innerJoin('r.permissions', 'p')
      .where('u.id = :userId', { userId })
      .andWhere('p.key = :key', { key })
      .getExists();
  }

  /** Loadsmart loads still with Placement: not yet past Bids received, not lost or cancelled. */
  listPlacementLoads(): Promise<LsSourcingEntity[]> {
    return this.sourcings.find({
      where: {
        status: In(['pending_approval', 'posted', 'bid_sent', 'won']),
        load: { status: In(['created', 'bids_received']) },
      },
      relations: { load: { posting: true }, partner: true },
    });
  }

  /** Loads among `loadIds` with a memo still open (sent and not expired). */
  async loadsWithOpenMemo(loadIds: string[], now: Date): Promise<Set<string>> {
    if (!loadIds.length) return new Set();
    const memos = await this.dataSource.getRepository(LoadMemoEntity).find({
      where: { loadId: In(loadIds), status: 'sent', expiresAt: MoreThan(now) },
      select: { id: true, loadId: true },
    });
    return new Set(memos.map((memo) => memo.loadId));
  }

  findPosting(tenantId: string, postingId: string): Promise<LoadPostingEntity | null> {
    return this.postings.findOneBy({ tenantId, id: postingId });
  }

  findSourcing(id: string): Promise<LsSourcingEntity | null> {
    return this.sourcings.findOne({ where: { id }, relations: { load: true, partner: true } });
  }

  findSourcingByLoad(loadId: string): Promise<LsSourcingEntity | null> {
    return this.sourcings.findOne({ where: { loadId }, relations: { load: true, partner: true } });
  }

  /** A load's current register rows, oldest first — what the shipper's documents bundle lists. */
  currentLoadDocuments(tenantId: string, loadId: string): Promise<LoadDocumentEntity[]> {
    return this.loadDocuments.find({
      where: { tenantId, loadId, supersededAt: IsNull() },
      select: {
        docType: true,
        fileKey: true,
        source: true,
        reviewStatus: true,
        extracted: true,
      },
      order: { createdAt: 'ASC' },
    });
  }

  /** A shipper's commercial terms (advance, credit, pre-approved charges…); null when none. */
  findTerms(tenantId: string): Promise<LsCommercialTermsEntity | null> {
    return this.terms.findOneBy({ tenantId });
  }

  /** Moves Tracking's ownership of a sourcing from `fromOwnerId` to `toOwnerId` (null: back to
   *  New loads). Only while `fromOwnerId` still holds it — false when someone moved it first. */
  async moveTrackingOwner(
    sourcingId: string,
    fromOwnerId: string,
    toOwnerId: string | null,
    at: Date,
  ): Promise<boolean> {
    const result = await this.sourcings.update(
      { id: sourcingId, trackingOwnerId: fromOwnerId },
      { trackingOwnerId: toOwnerId, trackingClaimedAt: toOwnerId ? at : null },
    );
    return !!result.affected;
  }

  /** Moves Payables' ownership of a sourcing from `fromOwnerId` to `toOwnerId` (null: back to
   *  New loads). Only while `fromOwnerId` still holds it — false when someone moved it first. */
  async movePayablesOwner(
    sourcingId: string,
    fromOwnerId: string,
    toOwnerId: string | null,
    at: Date,
  ): Promise<boolean> {
    const result = await this.sourcings.update(
      { id: sourcingId, payablesOwnerId: fromOwnerId },
      { payablesOwnerId: toOwnerId, payablesClaimedAt: toOwnerId ? at : null },
    );
    return !!result.affected;
  }

  /** The truck on the broker's won bid, after Tracking changed it on the load. */
  async setPartnerBidTruck(
    partnerBidId: string,
    vehicleNumber: string,
    truckVerified: boolean | null,
  ): Promise<void> {
    await this.partnerBids.update({ id: partnerBidId }, { vehicleNumber, truckVerified });
  }

  /** A console queue: sourcings in these states, optionally only those whose load is at one of
   *  these stages, oldest first. */
  listSourcings(
    statuses: SourcingStatus[],
    loadStatuses?: LoadStatus[],
  ): Promise<LsSourcingEntity[]> {
    return this.sourcings.find({
      where: {
        status: In(statuses),
        ...(loadStatuses ? { load: { status: In(loadStatuses) } } : {}),
      },
      relations: { load: true, partner: true },
      order: { createdAt: 'ASC' },
      take: 200,
    });
  }

  async updateSourcing(id: string, data: QueryDeepPartialEntity<LsSourcingEntity>) {
    await this.sourcings.update({ id }, data);
    return (await this.findSourcing(id))!;
  }

  listPartnerBids(sourcingId: string): Promise<LsPartnerBidEntity[]> {
    return this.partnerBids.find({
      where: { sourcingId },
      relations: { partner: true },
      order: { createdAt: 'ASC' },
    });
  }

  async markOtherPartnerBidsLost(sourcingId: string, wonId: string): Promise<void> {
    await this.partnerBids.update({ sourcingId, id: Not(wonId) }, { status: 'lost' });
  }

  listCharges(tenantId: string, loadId: string): Promise<LoadChargeEntity[]> {
    return this.charges.find({ where: { tenantId, loadId }, order: { createdAt: 'ASC' } });
  }

  /** Approved charges the carrier's balance carries: all but those paid on their own (`now`).
   *  Those that went with the advance are in its gross, which the balance takes off. */
  async approvedChargesTotal(tenantId: string, loadId: string): Promise<number> {
    const charges = await this.charges.find({
      where: [
        { tenantId, loadId, status: 'approved', paidWith: IsNull() },
        { tenantId, loadId, status: 'approved', paidWith: In(['advance', 'balance']) },
      ],
      select: { id: true, amount: true },
    });
    return charges.reduce((sum, charge) => sum + Number(charge.amount), 0);
  }

  /** A charge on a load (Loadsmart loads), or null. */
  findCharge(tenantId: string, loadId: string, chargeId: string): Promise<LoadChargeEntity | null> {
    return this.charges.findOneBy({ id: chargeId, tenantId, loadId });
  }

  /** Updates a charge only while it is still in `status` — false when it moved first. */
  async updateChargeIf(
    chargeId: string,
    status: LoadChargeEntity['status'],
    data: QueryDeepPartialEntity<LoadChargeEntity>,
  ): Promise<boolean> {
    const result = await this.charges.update({ id: chargeId, status }, data);
    return !!result.affected;
  }

  /** Approved charges the carrier advance can carry: those Tracking marked "with the advance", and
   *  (raised before that choice existed) loading-side heads with no choice — not yet sent with an
   *  advance, or sent with this one. */
  advanceChargeCandidates(
    tenantId: string,
    loadId: string,
    loadingSideHeads: readonly string[],
    advanceId: string | null,
  ): Promise<LoadChargeEntity[]> {
    const attached = advanceId ? [IsNull(), advanceId] : [IsNull()];
    return this.charges.find({
      where: attached.flatMap((partnerPaymentId) => [
        {
          tenantId,
          loadId,
          status: 'approved' as const,
          paidWith: 'advance' as const,
          partnerPaymentId,
        },
        {
          tenantId,
          loadId,
          status: 'approved' as const,
          paidWith: IsNull(),
          chargeType: In([...loadingSideHeads]) as never,
          partnerPaymentId,
        },
      ]),
      order: { createdAt: 'ASC' },
    });
  }

  /** The partner with its broker's PAN facts — what the TDS rate is worked out from. */
  findPartnerWithBroker(partnerId: string): Promise<LsPartnerEntity | null> {
    return this.partners.findOne({ where: { id: partnerId }, relations: { broker: true } });
  }

  /** Payables' queue (handover §8.1): loads on the original POD tracker. `new` is the ones nobody
   *  has claimed, `mine` the member's own, `all` every load (Super Admin). Newest delivery last, so
   *  the oldest wait first. */
  async payablesQueue(filter: PayablesQueueFilter) {
    const query = this.sourcings
      .createQueryBuilder('s')
      .innerJoinAndSelect('s.load', 'l')
      .leftJoinAndSelect('s.partner', 'pa')
      .innerJoinAndMapOne('s.tracker', LsOriginalPodEntity, 'pod', 'pod.loadId = l.id')
      .leftJoin(OrganizationEntity, 'o', 'o.id = s.tenantId')
      .leftJoin(LoadClaimEntity, 'claim', 'claim.loadId = s.loadId')
      .addSelect('o.name', 'shipper_name');
    if (filter.view === 'new') query.andWhere('s.payablesOwnerId IS NULL');
    if (filter.view === 'mine')
      query.andWhere('s.payablesOwnerId = :ownerId', { ownerId: filter.ownerId });
    if (filter.view === 'all' && filter.memberId)
      query.andWhere('s.payablesOwnerId = :memberId', { memberId: filter.memberId });
    if (filter.status?.length) {
      // An unclaimed load's status is `new`; it still counts as delivered with or without issues.
      const unclaimed = filter.status.flatMap((status) =>
        status === 'delivered_with_issues'
          ? [`(s.apStatus = 'new' AND ${HAS_DELIVERY_ISSUE})`]
          : status === 'delivered_without_issues'
            ? [`(s.apStatus = 'new' AND NOT ${HAS_DELIVERY_ISSUE})`]
            : [],
      );
      query.andWhere(`(${['s.apStatus IN (:...status)', ...unclaimed].join(' OR ')})`, {
        status: filter.status,
      });
    }
    if (filter.search) {
      query.andWhere(
        new Brackets((where) =>
          where
            .where('l.code ILIKE :q')
            .orWhere('l.elrNumber ILIKE :q')
            .orWhere('o.name ILIKE :q')
            .orWhere('pa.name ILIKE :q')
            .orWhere('pod.docketNumber ILIKE :q'),
        ),
        { q: `%${filter.search}%` },
      );
    }
    const total = await query.getCount();
    const { entities, raw } = await query
      .orderBy('pod.deliveredOn', 'ASC')
      .skip((filter.page - 1) * filter.limit)
      .take(filter.limit)
      .getRawAndEntities();
    return {
      total,
      rows: entities.map((sourcing, index) => ({
        sourcing: sourcing as LsSourcingEntity & { tracker: LsOriginalPodEntity },
        shipperName: (raw[index]?.shipper_name as string | null) ?? null,
      })),
    };
  }

  /** Loads on the original POD tracker: unclaimed, claimed by the member (or by anyone), and
   *  all of them, for the queue's tabs. */
  async payablesTabCounts(
    ownerId?: string,
  ): Promise<{ new: number; claimed: number; all: number }> {
    const base = () =>
      this.sourcings
        .createQueryBuilder('s')
        .innerJoin(LsOriginalPodEntity, 'pod', 'pod.loadId = s.loadId');
    const claimed = base();
    if (ownerId) claimed.where('s.payablesOwnerId = :ownerId', { ownerId });
    else claimed.where('s.payablesOwnerId IS NOT NULL');
    const [fresh, mine, all] = await Promise.all([
      base().where('s.payablesOwnerId IS NULL').getCount(),
      claimed.getCount(),
      base().getCount(),
    ]);
    return { new: fresh, claimed: mine, all };
  }

  /** Unclaimed loads split by whether the delivery had an issue. */
  async payablesUnclaimedByIssue(): Promise<{ withIssues: number; withoutIssues: number }> {
    const base = () =>
      this.sourcings
        .createQueryBuilder('s')
        .innerJoin('s.load', 'l')
        .innerJoin(LsOriginalPodEntity, 'pod', 'pod.loadId = s.loadId')
        .leftJoin(LoadClaimEntity, 'claim', 'claim.loadId = s.loadId')
        .where('s.payablesOwnerId IS NULL');
    const [withIssues, all] = await Promise.all([
      base().andWhere(HAS_DELIVERY_ISSUE).getCount(),
      base().getCount(),
    ]);
    return { withIssues, withoutIssues: all - withIssues };
  }

  countPendingBalanceRequests(): Promise<number> {
    return this.balanceRequests.countBy({ status: 'pending' });
  }

  /** The load's current papers with who put them there, oldest first. */
  loadDocumentRows(tenantId: string, loadId: string): Promise<LoadDocumentEntity[]> {
    return this.loadDocuments.find({
      where: { tenantId, loadId, supersededAt: IsNull() },
      order: { createdAt: 'ASC' },
    });
  }

  /** How many loads sit in each AP status, for the filter chips (the member's own, or all). */
  async payablesStatusCounts(ownerId?: string): Promise<Record<string, number>> {
    const query = this.sourcings
      .createQueryBuilder('s')
      .innerJoin(LsOriginalPodEntity, 'pod', 'pod.loadId = s.loadId')
      .select('s.apStatus', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('s.apStatus IS NOT NULL')
      .groupBy('s.apStatus');
    if (ownerId) query.andWhere('s.payablesOwnerId = :ownerId', { ownerId });
    const rows = await query.getRawMany<{ status: string; count: string }>();
    return Object.fromEntries(rows.map((row) => [row.status, Number(row.count)]));
  }

  /** Shipper organisation names by id. */
  organizationNames(ids: string[]): Promise<Pick<OrganizationEntity, 'id' | 'name'>[]> {
    if (!ids.length) return Promise.resolve([]);
    return this.dataSource
      .getRepository(OrganizationEntity)
      .find({ where: { id: In(ids) }, select: { id: true, name: true } });
  }

  /** Sourcings with their load (and posting, requisition and partner), for a batch of tickets. */
  findSourcingsByIds(ids: string[]): Promise<LsSourcingEntity[]> {
    if (!ids.length) return Promise.resolve([]);
    return this.sourcings.find({
      where: { id: In(ids) },
      relations: { load: { posting: true, requisition: true }, partner: true },
    });
  }

  /** Won loads that have been loaded or delivered but lack a ticket they should have. */
  async sourcingsMissingArTickets(limit: number): Promise<LsSourcingEntity[]> {
    const rows = await this.sourcings
      .createQueryBuilder('s')
      .innerJoin('s.load', 'l')
      .leftJoin(LsArTicketEntity, 't', 't.loadId = s.loadId')
      .where("s.status = 'won'")
      .andWhere('(l.loadingConfirmedAt IS NOT NULL OR l.podFileKey IS NOT NULL)')
      .select('s.id', 'id')
      .groupBy('s.id')
      .addGroupBy('l.podFileKey')
      .having('COUNT(t.id) < (CASE WHEN l.podFileKey IS NOT NULL THEN 2 ELSE 1 END)')
      .limit(limit)
      .getRawMany<{ id: string }>();
    return this.findSourcingsByIds(rows.map((row) => row.id));
  }

  /** Loads whose invoice or verified advance was recorded outside their tickets. */
  async sourcingsToAdopt(limit: number): Promise<LsSourcingEntity[]> {
    const invoiced = await this.sourcings
      .createQueryBuilder('s')
      .innerJoin(LsArTicketEntity, 't', "t.loadId = s.loadId AND t.kind = 'balance'")
      .innerJoin(LsInvoiceEntity, 'i', 'i.loadId = s.loadId')
      .leftJoin(LsArInvoiceEntity, 'a', 'a.ticketId = t.id')
      .where('a.id IS NULL')
      .select('s.id', 'id')
      .limit(limit)
      .getRawMany<{ id: string }>();
    const advanced = await this.sourcings
      .createQueryBuilder('s')
      .innerJoin(LsArTicketEntity, 't', "t.loadId = s.loadId AND t.kind = 'advance'")
      .innerJoin(LoadPaymentEntity, 'p', "p.loadId = s.loadId AND p.paymentType = 'advance'")
      .where('p.arTicketId IS NULL')
      .andWhere("(p.verificationStatus IS NULL OR p.verificationStatus = 'verified')")
      .select('s.id', 'id')
      .limit(limit)
      .getRawMany<{ id: string }>();
    return this.findSourcingsByIds([...new Set([...invoiced, ...advanced].map((row) => row.id))]);
  }

  /** Every balance request on a load, oldest first. */
  listBalanceRequests(sourcingId: string): Promise<LsBalanceRequestEntity[]> {
    return this.balanceRequests.find({ where: { sourcingId }, order: { createdAt: 'ASC' } });
  }

  listBalancePayments(requestIds: string[]): Promise<LsBalancePaymentEntity[]> {
    if (!requestIds.length) return Promise.resolve([]);
    return this.balancePayments.find({
      where: { requestId: In(requestIds) },
      order: { paidOn: 'ASC', recordedAt: 'ASC' },
    });
  }

  listDeductions(sourcingId: string): Promise<LsDeductionEntity[]> {
    return this.deductions.find({ where: { sourcingId }, order: { createdAt: 'ASC' } });
  }

  findPartnerPayment(sourcingId: string, paymentType: PartnerPaymentType) {
    return this.partnerPayments.findOneBy({ sourcingId, paymentType });
  }

  findClaim(loadId: string): Promise<LoadClaimEntity | null> {
    return this.claims.findOneBy({ loadId });
  }

  findInvoice(tenantId: string, loadId: string): Promise<LsInvoiceEntity | null> {
    return this.invoices.findOneBy({ tenantId, loadId });
  }

  /** The shipper's GSTIN state (first two digits of its active GST certificate) — the invoice's
   *  place of supply. */
  async shipperGstStateCode(tenantId: string): Promise<string | null> {
    const doc = await this.dataSource.getRepository(OrganizationDocumentEntity).findOne({
      where: {
        organizationId: tenantId,
        documentType: 'gst_certificate',
        deletedAt: IsNull(),
        documentNumber: Not(IsNull()),
      },
      select: { id: true, documentNumber: true },
      order: { createdAt: 'DESC' },
    });
    const gstin = doc?.documentNumber?.trim();
    return gstin && /^\d{2}/.test(gstin) ? gstin.slice(0, 2) : null;
  }

  creditNotesTotal(loadId: string): Promise<number> {
    return this.creditNotes
      .findBy({ loadId })
      .then((notes) => notes.reduce((sum, note) => sum + Number(note.amount), 0));
  }

  listLoadsAt(statuses: LoadStatus[]): Promise<LsSourcingEntity[]> {
    return this.sourcings.find({
      where: { status: 'won', load: { status: In(statuses) } },
      relations: { load: true, partner: true },
      order: { updatedAt: 'ASC' },
      take: 200,
    });
  }

  /** Placement's call list (LS_N_0105; user, 27 Nov 2026): partners whose rate request failed
   *  (e.g. 131049), or was sent at or before `sentBefore` and is still unread — and who haven't
   *  bid or answered on this load. */
  async partnersToCall(sourcingId: string, sentBefore: Date): Promise<LsPartnerEntity[]> {
    const [failed, unread, bids, responses] = await Promise.all([
      this.requirementRecipients.findBy({ sourcingId, status: 'failed' }),
      this.requirementRecipients.findBy({
        sourcingId,
        status: 'sent',
        readAt: IsNull(),
        createdAt: LessThanOrEqual(sentBefore),
      }),
      this.partnerBids.findBy({ sourcingId }),
      this.partnerBidResponses.findBy({ sourcingId }),
    ]);
    const answered = new Set([...bids, ...responses].map((row) => row.partnerId));
    const partnerIds = [...new Set([...failed, ...unread].map((row) => row.partnerId))].filter(
      (partnerId) => !answered.has(partnerId),
    );
    if (!partnerIds.length) return [];
    return this.partners.find({ where: { id: In(partnerIds) }, order: { name: 'ASC' } });
  }
}
