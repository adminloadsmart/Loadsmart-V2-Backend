import {
  Between,
  DataSource,
  EntityManager,
  FindManyOptions,
  FindOptionsWhere,
  ILike,
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  MoreThanOrEqual,
  Not,
  Repository,
} from 'typeorm';
import { LoadStageHistoryEntity } from '../entities/load-stage-history.entity';
import { LoadEntity } from '../entities/load.entity';
import { LoadChargeEntity } from '../money/load-charge.entity';
import { LoadCargoItemEntity } from '../entities/load-cargo-item.entity';
import { LoadingPointEntity } from '../../masters/loading-point/entities/loading-point.entity';
import { DriverDocumentEntity } from '../../driver/entities/driver-document.entity';
import { LoadBidEntity } from '../bids/load-bid.entity';
import { LoadPostingEntity } from '../load-posting/entities/load-posting.entity';
import { RequisitionEntity } from '../entities/requisition.entity';
import { OrganizationEntity } from '../../organization/entities/organization.entity';
import { ListLoadsInput } from '../utils/load.interface';
import {
  ARRIVED_AT_DELIVERY_STATUSES,
  DETENTION_FLAGGABLE_STATUSES,
  ACTIVE_TAB_LOAD_STATUSES,
  COMPLETED_LOAD_STATUSES,
  FreightMode,
  FreightType,
  LOAD_STATUS_GROUP_FILTERS,
  LoadPostingType,
  LoadRoute,
  LoadStatus,
  ON_ROAD_LOAD_STATUSES,
  OPEN_LOAD_STATUSES,
} from '../utils/loads.types';
import { LiveLoadsCursor } from '../utils/live-loads-cursor';
import type {
  PodCardLoad,
  PodCardLoadRef,
  TripCardLoad,
  TripCardRef,
} from '../../driver/portal/driver-portal.types';

/** Tab counts plus one count per stage (the Stages sidebar). */
export interface LoadListCounts {
  active: number;
  completed: number;
  open: number;
  cancelled: number;
  byStatus: Partial<Record<LoadStatus, number>>;
}
import { AwardOutcome, LoadAwardOutcomeEntity } from '../entities/load-award-outcome.entity';

// A single tenant for staff, several for a driver linked to more than one fleet.
const scopeToTenants = (tenantId: string | string[]) =>
  Array.isArray(tenantId) ? In(tenantId) : tenantId;

/** Between Assignment and Delivered — a vehicle on a load in one of these statuses is "on a live
 *  trip elsewhere" (C-02). Excludes the sourcing stages (no truck yet) and the delivered/closed
 *  stages (no longer "live"). */
const ACTIVE_VEHICLE_STATUSES: LoadStatus[] = [...ON_ROAD_LOAD_STATUSES];

/** Customer and route of a load posted without a requisition live on its posting. */
const ORIGIN_POSTING_RELATIONS = {
  customer: true,
  pickupLoadingPoint: true,
  dropCustomerDeliveryPoint: true,
  dropLoadingPoint: true,
} as const;

/** Everything toTripListRow reads. driverLinks is loaded so it can fall back to the vehicle's
 *  current driver when this load's own driverId snapshot is null (e.g. planned before any driver
 *  was linked to the vehicle) — see load.service.ts. truckType is loaded on both `vehicle`
 *  (own-fleet) and the load itself (market — see load.entity.ts's own doc comment) so
 *  toTripListRow can resolve a truck-type name regardless of sourcing strategy. */
const TRIP_LIST_RELATIONS = {
  vehicle: { driverLinks: { driver: true }, truckType: true },
  truckType: true,
  driver: true,
  loadingPoint: true,
  transporter: true,
  requisition: { customer: true, loadingPoint: true, customerDeliveryPoint: true },
  posting: ORIGIN_POSTING_RELATIONS,
  cargoItems: { product: true },
} as const;

export interface CreateLoadData {
  tenantId: string;
  /** Assigned by DispatchPlanningService.planDispatch right before createMany — every row built
   *  by buildRowsForLine still needs one before it reaches the DB (the column is NOT NULL). */
  code?: string;
  requisitionId?: string | null;
  postingId?: string | null;
  settingsVersionId?: string | null;
  title?: string | null;
  postingType: LoadPostingType;
  /** 'own_fleet' for own-fleet loads (born routed, at Truck assigned); null otherwise — the
   *  route is set later by the trigger table (LoadStageService). */
  route: LoadRoute | null;
  status?: LoadStatus; // own-fleet lands 'truck_assigned' directly (R-35); market defaults to 'created'
  truckAssignedAt?: Date | null;
  plannedCapacityTonnes: string;
  truckTypeId?: string | null;
  feetWheels?: string | null;
  vehicleId?: string | null;
  vehicleNumber?: string | null;
  driverId?: string | null;
  driverNumber?: string | null;
  transporterId?: string | null;
  freightType?: FreightType | null;
  freightMode?: FreightMode | null;
  expectedRate?: string | null;
  freightValue?: string | null;
  advancePercentage?: string | null;
  balancePercentage?: string | null;
  coversVehicleId?: string | null;
  /** Warehouse appointment given when the load was posted (unloading details). */
  unloadingAppointmentId?: string | null;
  unloadingAppointmentDate?: string | null;
  unloadingAppointmentSlot?: string | null;
  unloadingDetailsAddedBy?: string | null;
  unloadingDetailsAddedAt?: Date | null;
  createdBy: string | null;
}

/** Every LoadEntity column a service may patch after creation — relations, id/tenantId/
 *  requisitionId/createdBy/createdAt/updatedAt are fixed at creation and excluded. */
export type UpdateLoadData = Partial<
  Omit<
    LoadEntity,
    | 'id'
    | 'tenantId'
    | 'requisitionId'
    | 'requisition'
    | 'posting'
    | 'truckType'
    | 'vehicle'
    | 'coversVehicle'
    | 'driver'
    | 'loadingPoint'
    | 'transporter'
    | 'cargoItems'
    | 'createdAt'
    | 'updatedAt'
    | 'createdBy'
  >
>;

export type ListLoadsFilters = ListLoadsInput;

export interface ProductTonnage {
  productId: string;
  totalTonnes: string;
}

export class LoadRepository {
  private readonly loads: Repository<LoadEntity>;
  private readonly cargoItems: Repository<LoadCargoItemEntity>;
  private readonly loadingPoints: Repository<LoadingPointEntity>;
  private readonly driverDocuments: Repository<DriverDocumentEntity>;
  private readonly awardOutcomes: Repository<LoadAwardOutcomeEntity>;

  constructor(dataSource: DataSource) {
    this.loads = dataSource.getRepository(LoadEntity);
    this.cargoItems = dataSource.getRepository(LoadCargoItemEntity);
    this.loadingPoints = dataSource.getRepository(LoadingPointEntity);
    this.driverDocuments = dataSource.getRepository(DriverDocumentEntity);
    this.awardOutcomes = dataSource.getRepository(LoadAwardOutcomeEntity);
  }

  /** Appends award events for a transporter on a load (Shipper Analytics' award record). */
  async recordAwardOutcomes(
    tenantId: string,
    loadId: string,
    transporterId: string,
    outcomes: readonly AwardOutcome[],
    actorId: string | null,
  ): Promise<void> {
    await this.awardOutcomes.insert(
      outcomes.map((outcome) => ({ tenantId, loadId, transporterId, outcome, createdBy: actorId })),
    );
  }

  /** Storage keys of the driver's latest driving licence front/back photos (null when missing). */
  async findDriverLicenceKeys(
    driverId: string,
  ): Promise<{ dlFrontKey: string | null; dlBackKey: string | null }> {
    const documents = await this.driverDocuments.find({
      where: {
        driverId,
        documentType: In(['driving_license_front', 'driving_license_back']),
        deletedAt: IsNull(),
      },
      order: { createdAt: 'DESC' },
    });
    const latest = (type: string) =>
      documents.find((d) => d.documentType === type)?.fileUrl ?? null;
    return {
      dlFrontKey: latest('driving_license_front'),
      dlBackKey: latest('driving_license_back'),
    };
  }

  findLoadingPoint(tenantId: string, id: string): Promise<LoadingPointEntity | null> {
    return this.loadingPoints.findOne({ where: { id, tenantId } });
  }

  /** The loading point master the load loads at: its own override, else its posting's pickup
   *  point, else its requisition's. Null for a posting picked up at a typed address. */
  async loadingPointIdOf(load: LoadEntity): Promise<string | null> {
    if (load.loadingPointId) return load.loadingPointId;
    const row = await this.loads
      .createQueryBuilder('l')
      .leftJoin('l.posting', 'p')
      .leftJoin('l.requisition', 'r')
      .select('COALESCE(p.pickupLoadingPointId, r.loadingPointId)', 'pointId')
      .where('l.id = :id AND l.tenantId = :tenantId', { id: load.id, tenantId: load.tenantId })
      .getRawOne<{ pointId: string | null }>();
    return row?.pointId ?? null;
  }

  /** The load's city is fixed: bids are in or a truck is awarded; own fleet, once the trip starts. */
  async isCityLocked(load: LoadEntity): Promise<boolean> {
    if (load.postingType === 'own_fleet') {
      return load.status !== 'created' && load.status !== 'truck_assigned';
    }
    if (load.status !== 'created' || load.awardedBidId) return true;
    return this.loads.manager
      .getRepository(LoadBidEntity)
      .existsBy({ tenantId: load.tenantId, loadId: load.id });
  }

  /** The city and state the load was posted to load in — its posting's, else its requisition's. */
  async postedPickupCity(
    load: LoadEntity,
  ): Promise<{ city: string | null; state: string | null } | null> {
    const row = await this.loads.findOne({
      where: { id: load.id, tenantId: load.tenantId },
      relations: { posting: true, requisition: { loadingPoint: true } },
    });
    const place = row?.posting?.pickupAddress ?? row?.requisition?.loadingPoint;
    return place ? { city: place.city, state: place.state } : null;
  }

  async setLoadingPointContact(
    tenantId: string,
    pointId: string,
    contact: { name: string; phone: string },
    updatedBy: string,
  ): Promise<void> {
    await this.loadingPoints.update(
      { id: pointId, tenantId },
      { contactPersonName: contact.name, contactPersonNumber: contact.phone, updatedBy },
    );
  }

  /** The loads behind the driver's E-POD reminder cards — by id, or (older cards) by tenant + code.
   *  Only the POD fields the card's flag needs (driver/portal/pod-card.ts). */
  findPodCardLoads(refs: PodCardLoadRef[]): Promise<PodCardLoad[]> {
    if (!refs.length) return Promise.resolve([]);
    const where: FindOptionsWhere<LoadEntity>[] = refs.map((ref) =>
      ref.loadId
        ? { id: ref.loadId, tenantId: ref.tenantId }
        : { code: ref.loadCode!, tenantId: ref.tenantId },
    );
    return this.loads.find({
      where,
      select: {
        id: true,
        tenantId: true,
        code: true,
        driverId: true,
        status: true,
        podStatus: true,
        podFileKey: true,
      },
    });
  }

  /** The loads behind the driver's load cards (driver/portal/trip-card.ts) — only the fields the
   *  card's flag needs, plus the loading point's title. */
  findTripCardLoads(refs: TripCardRef[]): Promise<TripCardLoad[]> {
    const where: FindOptionsWhere<LoadEntity>[] = refs.flatMap((ref) =>
      ref.loadIds.map((id) => ({ id, tenantId: ref.tenantId })),
    );
    if (!where.length) return Promise.resolve([]);
    return this.loads.find({
      where,
      relations: { loadingPoint: true },
      select: {
        id: true,
        tenantId: true,
        driverId: true,
        status: true,
        loadingContactName: true,
        loadingContactPhone: true,
        loadingPointId: true,
        loadingPoint: { id: true, title: true },
      },
    });
  }

  /** The shipper's (tenant's) name, for papers like the load memo. */
  async findShipperName(tenantId: string): Promise<string | null> {
    const org = await this.loads.manager
      .getRepository(OrganizationEntity)
      .findOne({ where: { id: tenantId }, select: { id: true, name: true } });
    return org?.name ?? null;
  }

  findById(tenantId: string, id: string, manager?: EntityManager): Promise<LoadEntity | null> {
    const repo = manager?.getRepository(LoadEntity) ?? this.loads;
    return repo.findOne({
      where: { id, tenantId },
      relations: { cargoItems: { product: true }, loadingPoint: true },
    });
  }

  /** Read-only, wide-relation counterpart to findById — the Trip Detail screen's source. Kept
   *  separate rather than widening findById itself: findById backs assertExists, which gates
   *  every write path (assign/confirmLoading/updateStatus/uploadPod/closeLoad) as well as get(),
   *  so widening it would add these joins to every status mutation, not just the read path. */
  findDetailById(
    tenantId: string,
    id: string,
    manager?: EntityManager,
  ): Promise<LoadEntity | null> {
    const repo = manager?.getRepository(LoadEntity) ?? this.loads;
    return repo.findOne({
      where: { id, tenantId },
      relations: {
        cargoItems: { product: true },
        vehicle: { truckType: true },
        driver: true,
        loadingPoint: true,
        transporter: true,
        truckType: true,
        requisition: { customer: true, loadingPoint: true, customerDeliveryPoint: true },
        posting: ORIGIN_POSTING_RELATIONS,
      },
    });
  }

  findByRequisitionId(tenantId: string, requisitionId: string): Promise<LoadEntity[]> {
    return this.loads.find({
      where: { tenantId, requisitionId },
      relations: { cargoItems: true },
      order: { createdAt: 'ASC' },
    });
  }

  /** C-01 — same own-fleet vehicle already used by an existing load under this requisition
   *  (any status), across earlier dispatch-planning rounds. */
  findByRequisitionAndVehicles(
    tenantId: string,
    requisitionId: string,
    vehicleIds: string[],
    manager?: EntityManager,
  ): Promise<LoadEntity[]> {
    const repo = manager?.getRepository(LoadEntity) ?? this.loads;
    return repo.find({ where: { tenantId, requisitionId, vehicleId: In(vehicleIds) } });
  }

  /** The load's approved charges — what its Loadsmart advance carries (money/charge-paid-with.ts). */
  listApprovedCharges(tenantId: string, loadId: string): Promise<LoadChargeEntity[]> {
    return this.loads.manager
      .getRepository(LoadChargeEntity)
      .findBy({ tenantId, loadId, status: 'approved' });
  }

  /** C-02 — the vehicle is on a live trip elsewhere in the tenant (any requisition). */
  findActiveByVehicles(
    tenantId: string,
    vehicleIds: string[],
    manager?: EntityManager,
  ): Promise<LoadEntity[]> {
    const repo = manager?.getRepository(LoadEntity) ?? this.loads;
    return repo.find({
      where: { tenantId, vehicleId: In(vehicleIds), status: In(ACTIVE_VEHICLE_STATUSES) },
    });
  }

  /** C-03 — the vehicle appears on an earlier closed load in the tenant (amber, overridable). */
  findClosedByVehicles(
    tenantId: string,
    vehicleIds: string[],
    manager?: EntityManager,
  ): Promise<LoadEntity[]> {
    const repo = manager?.getRepository(LoadEntity) ?? this.loads;
    return repo.find({ where: { tenantId, vehicleId: In(vehicleIds), status: 'closed' } });
  }

  /** C-04 — the e-LR number is statutory and can never repeat, checked across every load in the
   *  tenant regardless of status. Called before the current load's own `elrNumber` is set, so no
   *  self-exclusion is needed. */
  findByElrNumber(tenantId: string, elrNumber: string): Promise<LoadEntity | null> {
    return this.loads.findOneBy({ tenantId, elrNumber });
  }

  /** C-07 — the vehicle number (a market load's free-text plate, entered at Assignment) is
   *  already on another active/live load in the tenant. Own-fleet duplicate use is already
   *  caught by vehicleId-based C-01/C-02; this is the same guarantee for market loads, whose
   *  vehicle is a plain string rather than a VehicleEntity FK. `excludeLoadId` lets re-assigning
   *  the same load to the same plate (a retry) pass without tripping on itself. */
  findActiveByVehicleNumber(
    tenantId: string,
    vehicleNumber: string,
    excludeLoadId?: string,
  ): Promise<LoadEntity | null> {
    return this.loads.findOneBy({
      tenantId,
      vehicleNumber,
      status: In(ACTIVE_VEHICLE_STATUSES),
      ...(excludeLoadId ? { id: Not(excludeLoadId) } : {}),
    });
  }

  /** A truck is physically in one place: the live load (Assignment → Reached unloading) carrying
   *  this plate in ANY tenant — a market truck serves many shippers. Used by the load memo. */
  findOnRoadByVehicleNumberAnyTenant(
    vehicleNumber: string,
    excludeLoadId: string,
  ): Promise<LoadEntity | null> {
    return this.loads.findOneBy({
      vehicleNumber,
      status: In(ACTIVE_VEHICLE_STATUSES),
      id: Not(excludeLoadId),
    });
  }

  /** Same for the driver, in ANY tenant: a live load naming this licence or this mobile number. */
  findOnRoadByDriverAnyTenant(
    driver: { licenceNumber?: string; mobile?: string },
    excludeLoadId: string,
  ): Promise<LoadEntity | null> {
    const live = { status: In(ACTIVE_VEHICLE_STATUSES), id: Not(excludeLoadId) };
    // Only what was given: an undefined field would match every live load.
    const where = [
      ...(driver.licenceNumber ? [{ ...live, driverLicenceNumber: driver.licenceNumber }] : []),
      ...(driver.mobile ? [{ ...live, driverNumber: driver.mobile }] : []),
    ];
    return where.length ? this.loads.findOne({ where }) : Promise.resolve(null);
  }

  findByCode(tenantId: string, code: string): Promise<LoadEntity | null> {
    return this.loads.findOneBy({ tenantId, code });
  }

  async list(
    tenantId: string | string[],
    filters: ListLoadsFilters,
  ): Promise<[LoadEntity[], number]> {
    const {
      page,
      limit,
      requisitionId,
      status,
      group,
      postingType,
      route,
      transporterId,
      vehicleId,
      driverId,
      podStatus,
      fromDate,
      toDate,
      search,
    } = filters;

    const base: FindOptionsWhere<LoadEntity> = { tenantId: scopeToTenants(tenantId) };
    if (requisitionId) base.requisitionId = requisitionId;
    if (status) base.status = status;
    // Mutually exclusive with `status` — enforced by the validator's .refine(), see
    // load.validators.ts. The Trips Home-page tab filter (Active/Completed) plus the driver
    // app's Open Trips filter — see LOAD_STATUS_GROUP_FILTERS' own doc comment.
    if (group) {
      base.status = In(LOAD_STATUS_GROUP_FILTERS[group]);
    }
    if (postingType) base.postingType = postingType;
    if (route) base.route = route;
    if (transporterId) base.transporterId = transporterId;
    if (vehicleId) base.vehicleId = vehicleId;
    // The driver app's lists rely on this one — without it a driver sees every load in the fleet.
    if (driverId) base.driverId = driverId;
    if (podStatus) base.podStatus = podStatus;
    const dateColumn = group === 'completed' ? 'deliveredAt' : 'createdAt';
    if (fromDate || toDate) {
      const from = new Date(`${fromDate ?? toDate}T00:00:00.000Z`);
      const to = new Date(`${toDate ?? fromDate}T23:59:59.999Z`);
      base[dateColumn] =
        fromDate && toDate
          ? Between(from, to)
          : fromDate
            ? MoreThanOrEqual(from)
            : LessThanOrEqual(to);
    }
    // Upcoming means the pickup is still ahead — a created/assigned load whose requisition
    // pickupDate has already passed isn't "upcoming" anymore. Today counts as upcoming. The date
    // is the server's UTC day, matching how fromDate/toDate are read below.
    // Matches the load's own LOAD-nnnn code, its title or its requisition's customer name — a dispatcher
    // searches by whichever one they have in hand (see requisition.repository.ts's SEARCH_FIELDS
    // for the same convention on the requisition side).
    // Upcoming means the pickup is still ahead — requisition loads carry a pickup date, posted
    // loads a pickup timestamp on their posting, so a load matches if either source is ahead.
    // Today counts as upcoming. The date is the server's UTC day, matching fromDate/toDate above.
    const today = new Date().toISOString().slice(0, 10);
    const requisitionWhere: FindOptionsWhere<RequisitionEntity> =
      group === 'upcoming' ? { pickupDate: MoreThanOrEqual(today) } : {};
    const postingWhere: FindOptionsWhere<LoadPostingEntity> =
      group === 'upcoming' ? { pickupAt: MoreThanOrEqual(new Date(`${today}T00:00:00.000Z`)) } : {};
    const sources: FindOptionsWhere<LoadEntity>[] =
      group === 'upcoming' ? [{ requisition: requisitionWhere }, { posting: postingWhere }] : [{}];
    const like = search ? ILike(`%${search}%`) : null;
    const where: FindOptionsWhere<LoadEntity>[] = sources.flatMap((source) => {
      const scoped = { ...base, ...source };
      if (!like) return [scoped];
      return [
        { ...scoped, code: like },
        { ...scoped, title: like },
        // The LR number and the truck — the list shows the LR first when there is one.
        { ...scoped, elrNumber: like },
        { ...scoped, vehicleNumber: like },
        ...(group === 'upcoming' && !source.posting
          ? [{ ...base, requisition: { ...requisitionWhere, customer: { name: like } } }]
          : []),
        ...(group === 'upcoming' && !source.requisition
          ? [{ ...base, posting: { ...postingWhere, customer: { name: like } } }]
          : []),
        ...(group !== 'upcoming'
          ? [
              { ...base, requisition: { customer: { name: like } } },
              { ...base, posting: { customer: { name: like } } },
            ]
          : []),
      ];
    });

    return this.loads.findAndCount({
      where,
      relations: TRIP_LIST_RELATIONS,
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  /** Home Live Loads — every non-closed load, newest first, keyset-paginated on (createdAt, id)
   *  past `after`. Takes `limit + 1` so the caller can tell whether another page exists. */
  listLive(
    tenantId: string | string[],
    { limit, after }: { limit: number; after?: LiveLoadsCursor | null },
  ): Promise<LoadEntity[]> {
    const base: FindOptionsWhere<LoadEntity> = {
      tenantId: scopeToTenants(tenantId),
      status: In(OPEN_LOAD_STATUSES),
    };
    const where: FindOptionsWhere<LoadEntity>[] = after
      ? [
          { ...base, createdAt: LessThan(after.createdAt) },
          { ...base, createdAt: after.createdAt, id: LessThan(after.id) },
        ]
      : [base];
    return this.loads.find({
      where,
      relations: TRIP_LIST_RELATIONS,
      order: { createdAt: 'DESC', id: 'DESC' },
      take: limit + 1,
    });
  }

  /** One GROUP BY query bucketed into {active, completed} — backs the Trips Home-page tab
   *  counts. Runs alongside the paginated list() call (see LoadService.list) so the whole
   *  endpoint costs 2 queries, not N+1. */
  async countByGroup(
    tenantId: string | string[],
    filters: Pick<
      ListLoadsFilters,
      | 'requisitionId'
      | 'postingType'
      | 'route'
      | 'transporterId'
      | 'vehicleId'
      | 'driverId'
      | 'search'
    >,
  ): Promise<LoadListCounts> {
    const base: FindOptionsWhere<LoadEntity> = { tenantId: scopeToTenants(tenantId) };
    if (filters.requisitionId) base.requisitionId = filters.requisitionId;
    if (filters.postingType) base.postingType = filters.postingType;
    if (filters.route) base.route = filters.route;
    if (filters.transporterId) base.transporterId = filters.transporterId;
    if (filters.vehicleId) base.vehicleId = filters.vehicleId;
    if (filters.driverId) base.driverId = filters.driverId;

    const where: FindOptionsWhere<LoadEntity> | FindOptionsWhere<LoadEntity>[] = filters.search
      ? [
          { ...base, code: ILike(`%${filters.search}%`) },
          { ...base, title: ILike(`%${filters.search}%`) },
          { ...base, elrNumber: ILike(`%${filters.search}%`) },
          { ...base, vehicleNumber: ILike(`%${filters.search}%`) },
          { ...base, requisition: { customer: { name: ILike(`%${filters.search}%`) } } },
          { ...base, posting: { customer: { name: ILike(`%${filters.search}%`) } } },
        ]
      : base;

    const findOptions: FindManyOptions<LoadEntity> = { where };
    // Only needed to join in the customer for the search filter above — every other filter
    // here targets a plain column on `load` itself.
    if (filters.search)
      findOptions.relations = { requisition: { customer: true }, posting: { customer: true } };

    const rows = await this.loads
      .createQueryBuilder('load')
      .setFindOptions(findOptions)
      .select('load.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .groupBy('load.status')
      .getRawMany<{ status: LoadStatus; count: string }>();
    const completedStatuses: readonly string[] = COMPLETED_LOAD_STATUSES;
    const activeStatuses: readonly string[] = ACTIVE_TAB_LOAD_STATUSES;
    return rows.reduce<LoadListCounts>(
      (acc, row) => {
        const count = Number(row.count);
        // The Stages sidebar: one count per stage, Cancelled included.
        acc.byStatus[row.status] = (acc.byStatus[row.status] ?? 0) + count;
        if (row.status === 'cancelled') acc.cancelled += count;
        else if (completedStatuses.includes(row.status)) acc.completed += count;
        else {
          acc.open += count;
          if (activeStatuses.includes(row.status)) acc.active += count;
        }
        return acc;
      },
      { active: 0, completed: 0, open: 0, cancelled: 0, byStatus: {} },
    );
  }

  /** Backs the driver-app "Trips Done" screen's header stats — see
   *  driver-portal.controller.ts's getMyTripsDone. podVerifiedCount is currently always equal to
   *  totalCompleted (uploadPod, the only path to 'delivered'/'closed', always sets podFileKey),
   *  but this is a real query rather than an assumed 100% so the two can genuinely diverge if
   *  that invariant ever changes. */
  async getCompletedStatsForDriver(
    tenantId: string | string[],
    driverId: string,
  ): Promise<{ totalCompleted: number; podVerifiedCount: number }> {
    const tenantScope = scopeToTenants(tenantId);
    const [totalCompleted, podVerifiedCount] = await Promise.all([
      this.loads.count({
        where: { tenantId: tenantScope, driverId, status: In(COMPLETED_LOAD_STATUSES) },
      }),
      this.loads.count({
        where: {
          tenantId: tenantScope,
          driverId,
          status: In(COMPLETED_LOAD_STATUSES),
          podFileKey: Not(IsNull()),
        },
      }),
    ]);
    return { totalCompleted, podVerifiedCount };
  }

  /** Which of the driver's tenants a load belongs to — null when it isn't this driver's load in
   *  any of them. Backs the driver portal's per-load routes, where the tenant comes from the load
   *  rather than from the token. */
  async findTenantIdForDriverLoad(
    loadId: string,
    driverId: string,
    tenantIds: string[],
  ): Promise<string | null> {
    if (tenantIds.length === 0) return null;
    const load = await this.loads.findOne({
      select: { id: true, tenantId: true },
      where: { id: loadId, driverId, tenantId: In(tenantIds) },
    });
    return load?.tenantId ?? null;
  }

  /** Creates the loads and opens each one's first stage in load_stage_history — posted from Post
   *  a load ('posted'), or planned from a requisition ('planned'). */
  async createMany(rows: CreateLoadData[], manager: EntityManager): Promise<LoadEntity[]> {
    const repo = manager.getRepository(LoadEntity);
    const saved = await repo.save(repo.create(rows));
    await manager.getRepository(LoadStageHistoryEntity).insert(
      saved.map((load) => ({
        tenantId: load.tenantId,
        loadId: load.id,
        stage: load.status,
        route: load.route,
        trigger: load.requisitionId ? 'planned' : 'posted',
        actorType: 'shipper' as const,
        actorId: load.createdBy,
        channel: 'web' as const,
        enteredAt: load.createdAt,
        metadata: null,
      })),
    );
    return saved;
  }

  /** Same cargo mix written once per load spawned from a truck line (Plan Dispatch v2.0 R-08). */
  async createCargoItems(
    rows: { tenantId: string; loadId: string; productId: string; tonnesPerTruck: string }[],
    manager: EntityManager,
  ): Promise<LoadCargoItemEntity[]> {
    const repo = manager.getRepository(LoadCargoItemEntity);
    return repo.save(repo.create(rows));
  }

  /** Cumulative planned tonnage per product across every load ever created for this requisition
   *  — backs the "Allocation by product" panel (Plan Dispatch v2.0 §5.4). */
  async sumCargoByProductForRequisition(
    tenantId: string,
    requisitionId: string,
    manager?: EntityManager,
  ): Promise<ProductTonnage[]> {
    const repo = manager?.getRepository(LoadCargoItemEntity) ?? this.cargoItems;
    const rows = await repo
      .createQueryBuilder('cargoItem')
      .innerJoin('cargoItem.load', 'load')
      .select('cargoItem.productId', 'productId')
      .addSelect('SUM(cargoItem.tonnesPerTruck)', 'totalTonnes')
      .where('cargoItem.tenantId = :tenantId', { tenantId })
      .andWhere('load.requisitionId = :requisitionId', { requisitionId })
      .groupBy('cargoItem.productId')
      .getRawMany<{ productId: string; totalTonnes: string }>();
    return rows;
  }

  async update(
    tenantId: string,
    id: string,
    data: UpdateLoadData,
    manager?: EntityManager,
  ): Promise<LoadEntity | null> {
    const repo = manager?.getRepository(LoadEntity) ?? this.loads;
    await repo.update({ id, tenantId }, data);
    return this.findById(tenantId, id, manager);
  }

  /** Conditional `WHERE status IN (fromStatuses)` update — doubles as both the business-rule
   *  guard (can't confirm/assign/advance a load that isn't in the expected prior state) and a
   *  race guard against a concurrent duplicate call advancing the same load twice. Returns null
   *  if no row matched (caller turns that into a ConflictError). */
  async updateStatus(
    tenantId: string,
    id: string,
    fromStatuses: LoadStatus[],
    toStatus: LoadStatus,
    extra: UpdateLoadData,
    manager?: EntityManager,
  ): Promise<LoadEntity | null> {
    const repo = manager?.getRepository(LoadEntity) ?? this.loads;
    const result = await repo
      .createQueryBuilder()
      .update(LoadEntity)
      .set({ ...extra, status: toStatus })
      .where('id = :id AND tenant_id = :tenantId AND status IN (:...fromStatuses)', {
        id,
        tenantId,
        fromStatuses,
      })
      .execute();
    return result.affected === 1 ? this.findById(tenantId, id, manager) : null;
  }

  /** Stamps `departedDropAt` once — only while the vehicle is at or past the delivery point and
   *  no departure was recorded yet (a replayed event changes nothing). Returns the load if it
   *  was stamped, else null. */
  async markDepartedDrop(tenantId: string, id: string, at: Date): Promise<LoadEntity | null> {
    const result = await this.loads
      .createQueryBuilder()
      .update(LoadEntity)
      .set({ departedDropAt: at })
      .where(
        'id = :id AND tenant_id = :tenantId AND departed_drop_at IS NULL AND status IN (:...statuses)',
        { id, tenantId, statuses: [...ARRIVED_AT_DELIVERY_STATUSES] },
      )
      .execute();
    return result.affected === 1 ? this.findById(tenantId, id) : null;
  }

  /** Flags the load "Detention detected" once — a replayed or second event changes nothing — and
   *  only while the truck is on the trip (before the delivery stages). Returns the load if it was
   *  flagged, else null. */
  async markDetentionDetected(
    tenantId: string,
    id: string,
    point: 'loading' | 'unloading',
    at: Date,
  ): Promise<LoadEntity | null> {
    const result = await this.loads
      .createQueryBuilder()
      .update(LoadEntity)
      .set({ detentionDetectedAt: at, detentionPoint: point })
      .where(
        'id = :id AND tenant_id = :tenantId AND detention_detected_at IS NULL AND status IN (:...statuses)',
        { id, tenantId, statuses: [...DETENTION_FLAGGABLE_STATUSES] },
      )
      .execute();
    return result.affected === 1 ? this.findById(tenantId, id) : null;
  }
}
