import { DataSource, In, IsNull, MoreThan, Or, SelectQueryBuilder } from 'typeorm';
import {
  TrackingAlertEntity,
  TrackingLocationPointEntity,
  TrackingSimConsentEntity,
} from '../tracking/tracking-read.entities';
import { ORG_ADMIN_ROLE } from '../../shared/constants/roles';
import { normalizePhoneNumber } from '../../shared/utils/phone-number';
import { UserEntity } from '../auth/entities/user.entity';
import { LoadBidEntity } from '../loads/bids/load-bid.entity';
import { LoadDocumentEntity } from '../loads/documents/load-document.entity';
import type { StageActorType } from '../loads/core/stage-rules';
import { LoadStageHistoryEntity } from '../loads/entities/load-stage-history.entity';
import { LoadEntity } from '../loads/entities/load.entity';
import type { PostAddress } from '../loads/load-posting/utils/load-posting.types';
import { FreightType, LoadRoute, LoadStatus, TrackingSource } from '../loads/utils/loads.types';
import { OrganizationEntity } from '../organization/entities/organization.entity';
import { LoadClaimEntity } from './entities/load-claim.entity';
import { LsInvoiceEntity } from './entities/ls-invoice.entity';
import { LsOriginalPodEntity } from './entities/ls-original-pod.entity';
import { LsPartnerPaymentEntity } from './entities/ls-partner-payment.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { tripAmount } from './loadsmart-rules';
import { balanceStatusOf } from './payables-rules';
import { ApStatus, InvoiceStatus, PartnerPaymentStatus, SourcingStatus } from './loadsmart.types';

/** A trip amount: per-ton rates times the planned tonnes, flat rates as they are. `rate` is a
 *  QueryBuilder property path (l.freightValue, s.partnerRate) on the `l` (load) alias. */
const trip = (rate: string) =>
  `(CASE WHEN l.freightType = 'per_ton' THEN ${rate} * l.plannedCapacityTonnes ELSE ${rate} END)`;

/** Median hours between two timestamps, over the rows matching the optional filter. */
const medianHours = (start: string, end: string, filter?: string) =>
  `percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (${end} - ${start})) / 3600)` +
  (filter ? ` FILTER (WHERE ${filter})` : '');

/** Median days between two timestamps, over the rows matching the optional filter. */
const medianDays = (start: string, end: string, filter?: string) =>
  `percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (${end} - ${start})) / 86400)` +
  (filter ? ` FILTER (WHERE ${filter})` : '');

const round1 = (value: string | number | null | undefined) =>
  value === null || value === undefined ? null : Math.round(Number(value) * 10) / 10;

export interface AllLoadsRow {
  sourcingId: string;
  sourcingStatus: SourcingStatus;
  tenantId: string;
  shipperName: string | null;
  trackingOwnerId: string | null;
  placementOwnerId: string | null;
  loadId: string;
  code: string;
  status: LoadStatus;
  route: LoadRoute | null;
  vehicleNumber: string | null;
  driverName: string | null;
  driverNumber: string | null;
  fromCity: string | null;
  toCity: string | null;
  pickupAt: Date | null;
  partnerName: string | null;
  shipperTrip: number | null;
  carrierTrip: number | null;
  claimStatus: string | null;
  invoiceStatus: InvoiceStatus | null;
  advanceStatus: PartnerPaymentStatus | null;
  /** The carrier balance as one status — worked out from the AP status (payables-rules.ts). */
  balanceStatus: 'raised' | 'approved' | 'paid' | null;
  lastStageAt: Date | null;
  /** Who moved the load to Cancelled (stage history actor), when it is cancelled. */
  cancelledByActor: StageActorType | null;
  updatedAt: Date;
  /** The LR (signed or e-LR) number; the Tracking list's main reference once it exists. */
  lrNumber: string | null;
  /** The drop as the posting form has it (the Tracking list's Location column). */
  dropLabel: string | null;
  deliverByAt: Date | null;
  appointmentDate: string | null;
  appointmentSlot: string | null;
  trackingSource: TrackingSource | null;
}

/** allLoads' row as read, before the cities, drop label and trip amounts are worked out. */
type AllLoadsRawRow = Omit<
  AllLoadsRow,
  'fromCity' | 'toCity' | 'dropLabel' | 'shipperTrip' | 'carrierTrip' | 'balanceStatus'
> & {
  apStatus: ApStatus | null;
  partnerRate: string | null;
  freightValue: string | null;
  freightType: FreightType | null;
  plannedCapacityTonnes: string;
  pickupAddress: PostAddress | null;
  dropAddress: PostAddress | null;
};

/** What the tracking service knows about one load's trip, read straight from its schema. */
export interface TrackingSignals {
  lastPointAt: Date | null;
  simConsentValid: boolean;
  openAlerts: number;
  delayAlertOpen: boolean;
}

/** Tracking's delay rules (Loadsmart-tracking rules/rule.types.ts). */
const DELAY_RULES: readonly string[] = ['DELAY-GPS', 'DELAY-SIM'];

/** Driver SIM-tracking consent as the tracking service holds it. `consentStatus` is the operator's
 *  answer (pending, allowed, not_registered, denied, unsupported); `state` is the trip's. */
export interface SimConsent {
  state: string;
  consentStatus: string;
  operator: string | null;
  suggestion: string | null;
  requestedAt: Date | null;
  lastCheckedAt: Date | null;
  expiresAt: Date | null;
  endReason: string | null;
}

/** A team member as shown beside a load. */
/** An alert on a Loadsmart load (any shipper), with the load it is on — Super Admin's list. */
export interface LoadAlertRow {
  alert: TrackingAlertEntity;
  load: {
    id: string;
    code: string;
    status: LoadStatus;
    route: LoadRoute | null;
    vehicleNumber: string | null;
    lrNumber: string | null;
    shipperName: string | null;
  };
}

export interface StaffContact {
  id: string;
  name: string | null;
  phone: string;
  employeeId: string | null;
  region: string | null;
  salesType: string | null;
}

export interface AllLoadsFilter {
  status?: LoadStatus[];
  tenantId?: string;
  /** Load code, vehicle number or driver mobile. */
  q?: string;
}

export interface PeriodTiles {
  posted: number;
  placed: number;
  billedCount: number;
  billedAmount: number;
  shipperTrip: number;
  carrierTrip: number;
  medianHoursToPlace: number | null;
  deliveredWithPromise: number;
  deliveredOnTime: number;
}

/**
 * Read-only queries for the console's cross-team views — every Loadsmart load (one with a sourcing)
 * across shippers. Kept apart from LoadsmartRepository, which the services write through.
 */
export class ConsoleRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Loadsmart loads: every sourcing joined to its load (aliases `s` and `l`). */
  private sourcedLoads(): SelectQueryBuilder<LsSourcingEntity> {
    return this.dataSource
      .getRepository(LsSourcingEntity)
      .createQueryBuilder('s')
      .innerJoin('s.load', 'l');
  }

  /** Invoices joined to their load and its sourcing (aliases `i`, `l`, `s`). */
  private invoicedLoads(): SelectQueryBuilder<LsInvoiceEntity> {
    return this.dataSource
      .getRepository(LsInvoiceEntity)
      .createQueryBuilder('i')
      .innerJoin(LoadEntity, 'l', 'l.id = i.loadId')
      .innerJoin(LsSourcingEntity, 's', 's.loadId = l.id');
  }

  /** L01, newest activity first, at most `cap` rows (the team filter runs after). Plain columns
   *  only; the cities, drop label and trip amounts are worked out from them here. */
  async allLoads(filter: AllLoadsFilter, cap = 2000): Promise<AllLoadsRow[]> {
    const query = this.sourcedLoads()
      .leftJoin('l.posting', 'p')
      .leftJoin(OrganizationEntity, 'o', 'o.id = s.tenantId')
      .leftJoin('s.partner', 'pa')
      .leftJoin(LoadClaimEntity, 'c', 'c.loadId = l.id')
      .leftJoin(LsInvoiceEntity, 'i', 'i.loadId = l.id')
      .leftJoin(
        LsPartnerPaymentEntity,
        'adv',
        'adv.sourcingId = s.id AND adv.paymentType = :advanceType',
        { advanceType: 'advance' },
      )
      .select('s.id', 'sourcingId')
      .addSelect('s.status', 'sourcingStatus')
      .addSelect('s.tenantId', 'tenantId')
      .addSelect('s.trackingOwnerId', 'trackingOwnerId')
      .addSelect('s.placementOwnerId', 'placementOwnerId')
      .addSelect('s.partnerRate', 'partnerRate')
      .addSelect('o.name', 'shipperName')
      .addSelect('l.id', 'loadId')
      .addSelect('l.code', 'code')
      .addSelect('l.status', 'status')
      .addSelect('l.route', 'route')
      .addSelect('l.vehicleNumber', 'vehicleNumber')
      .addSelect('l.driverName', 'driverName')
      .addSelect('l.driverNumber', 'driverNumber')
      .addSelect('l.freightValue', 'freightValue')
      .addSelect('l.freightType', 'freightType')
      .addSelect('l.plannedCapacityTonnes', 'plannedCapacityTonnes')
      .addSelect('l.updatedAt', 'updatedAt')
      .addSelect('l.elrNumber', 'lrNumber')
      .addSelect('l.unloadingAppointmentDate', 'appointmentDate')
      .addSelect('l.unloadingAppointmentSlot', 'appointmentSlot')
      .addSelect('l.trackingSource', 'trackingSource')
      .addSelect('p.pickupAddress', 'pickupAddress')
      .addSelect('p.dropAddress', 'dropAddress')
      .addSelect('p.pickupAt', 'pickupAt')
      .addSelect('p.deliverByAt', 'deliverByAt')
      .addSelect('pa.name', 'partnerName')
      .addSelect('c.status', 'claimStatus')
      .addSelect('i.status', 'invoiceStatus')
      .addSelect('adv.status', 'advanceStatus')
      .addSelect('s.apStatus', 'apStatus')
      .addSelect(
        (sub) =>
          sub.select('MAX(h.enteredAt)').from(LoadStageHistoryEntity, 'h').where('h.loadId = l.id'),
        'lastStageAt',
      )
      .addSelect(
        (sub) =>
          sub
            .select('hc.actorType')
            .from(LoadStageHistoryEntity, 'hc')
            .where('hc.loadId = l.id AND hc.stage = :cancelledStage', {
              cancelledStage: 'cancelled',
            })
            .orderBy('hc.enteredAt', 'DESC')
            .limit(1),
        'cancelledByActor',
      )
      .orderBy('l.updatedAt', 'DESC')
      .limit(cap);
    if (filter.status?.length) {
      query.andWhere('l.status IN (:...statuses)', { statuses: filter.status });
    }
    if (filter.tenantId) {
      query.andWhere('s.tenantId = :tenantId', { tenantId: filter.tenantId });
    }
    if (filter.q) {
      query.andWhere('(l.code ILIKE :q OR l.vehicleNumber ILIKE :q OR l.driverNumber ILIKE :q)', {
        q: `%${filter.q.replace(/[%_]/g, '')}%`,
      });
    }
    const rows = await query.getRawMany<AllLoadsRawRow>();
    return rows.map(
      ({
        partnerRate,
        freightValue,
        freightType,
        plannedCapacityTonnes,
        pickupAddress,
        dropAddress,
        apStatus,
        ...row
      }) => {
        const tonnes = Number(plannedCapacityTonnes);
        const trip = (rate: string | null) =>
          rate === null ? null : tripAmount(Number(rate), freightType, tonnes);
        return {
          ...row,
          balanceStatus: balanceStatusOf(apStatus),
          fromCity: pickupAddress?.city ?? null,
          toCity: dropAddress?.city ?? null,
          dropLabel: dropAddress?.label || dropAddress?.city || null,
          shipperTrip: trip(freightValue),
          carrierTrip: trip(partnerRate),
        };
      },
    );
  }

  /** The tracking service's view of these loads' trips (trip id = load id): the latest location
   *  point, whether the driver's SIM consent is valid, and open alerts. Read from the shared
   *  database's `tracking` schema in three grouped queries, never one call per load. */
  async trackingSignals(
    loads: ReadonlyArray<{ loadId: string; driverNumber: string | null }>,
    now: Date,
  ): Promise<Map<string, TrackingSignals>> {
    const signals = new Map<string, TrackingSignals>();
    if (!loads.length) return signals;
    const loadIds = loads.map((load) => load.loadId);
    const phoneOf = (raw: string | null) => (raw ? normalizePhoneNumber(raw).slice(-10) : null);
    const phones = [...new Set(loads.map((load) => phoneOf(load.driverNumber)).filter(Boolean))];

    const [points, consents, alerts] = await Promise.all([
      this.dataSource
        .getRepository(TrackingLocationPointEntity)
        .createQueryBuilder('point')
        .setFindOptions({ where: { tripId: In(loadIds) } })
        .select('point.tripId', 'tripId')
        .addSelect('MAX(point.recordedAt)', 'lastPointAt')
        .groupBy('point.tripId')
        .getRawMany<{ tripId: string; lastPointAt: Date | null }>(),
      phones.length
        ? this.dataSource.getRepository(TrackingSimConsentEntity).find({
            select: { phone: true },
            where: {
              phone: In(phones),
              status: 'allowed',
              withdrawnAt: IsNull(),
              validUntil: Or(IsNull(), MoreThan(now)),
            },
          })
        : Promise.resolve([]),
      this.dataSource.getRepository(TrackingAlertEntity).find({
        select: { tripId: true, ruleId: true },
        where: { tripId: In(loadIds), status: In(['open', 'acknowledged']) },
      }),
    ]);
    const lastPoint = new Map(points.map((row) => [row.tripId, row.lastPointAt]));
    const consented = new Set(consents.map((row) => row.phone));
    const alertsOf = new Map<string, { open: number; delay: boolean }>();
    for (const alert of alerts) {
      if (!alert.tripId) continue;
      const tally = alertsOf.get(alert.tripId) ?? { open: 0, delay: false };
      tally.open += 1;
      tally.delay ||= DELAY_RULES.includes(alert.ruleId);
      alertsOf.set(alert.tripId, tally);
    }
    for (const load of loads) {
      const phone = phoneOf(load.driverNumber);
      const alert = alertsOf.get(load.loadId);
      const at = lastPoint.get(load.loadId);
      signals.set(load.loadId, {
        lastPointAt: at ? new Date(at) : null,
        simConsentValid: !!phone && consented.has(phone),
        openAlerts: Number(alert?.open ?? 0),
        delayAlertOpen: Boolean(alert?.delay),
      });
    }
    return signals;
  }

  /** The shipper organisation as the Tracking screen shows it, with the sales member whose
   *  referral code it signed up with (its shipper-sales contact), if any. */
  async shipperDetails(tenantId: string) {
    const org = await this.dataSource.getRepository(OrganizationEntity).findOne({
      where: { id: tenantId },
      relations: { referralCode: true },
    });
    if (!org) return null;
    // The contact is the org's first admin user (as the Shippers directory shows it); the name
    // typed at sign-up is the fallback.
    const admin = await this.dataSource.getRepository(UserEntity).findOne({
      where: { tenantId, role: { name: ORG_ADMIN_ROLE }, deletedAt: IsNull() },
      relations: { role: true },
      order: { createdAt: 'ASC' },
    });
    return {
      name: org.name,
      legalName: org.companyLegalName,
      contactName: admin?.fullName ?? org.orgAdminName,
      contactPhone: admin?.phoneNumber ?? null,
      city: org.city ?? org.operationalCity,
      state: org.state,
      salesUserId: org.salesUserId ?? org.referralCode?.ownerUserId ?? null,
    };
  }

  /** Team members by id, for naming the people on a load: owners, sales contacts. */
  /** Tracking's alerts on these loads (tracking.alerts, read-only), newest first. */
  trackingAlerts(
    loadIds: string[],
    statuses: string[],
    limit: number,
  ): Promise<TrackingAlertEntity[]> {
    if (!loadIds.length) return Promise.resolve([]);
    return this.dataSource.getRepository(TrackingAlertEntity).find({
      where: { tripId: In(loadIds), status: In(statuses) },
      order: { openedAt: 'DESC' },
      take: limit,
    });
  }

  /** Alerts on every Loadsmart load (trip id = load id), newest first, with the load and its
   *  shipper. */
  async alertsOnLoadsmartLoads(statuses: string[], limit: number): Promise<LoadAlertRow[]> {
    const { entities, raw } = await this.alertsOnLoads(statuses)
      .addSelect('l.code', 'loadCode')
      .addSelect('l.status', 'loadStatus')
      .addSelect('l.route', 'loadRoute')
      .addSelect('l.vehicleNumber', 'loadVehicleNumber')
      .addSelect('l.elrNumber', 'loadLrNumber')
      .addSelect('o.name', 'shipperName')
      .leftJoin(OrganizationEntity, 'o', 'o.id = l.tenantId')
      .orderBy('a.openedAt', 'DESC')
      .limit(limit)
      .getRawAndEntities<{
        loadCode: string;
        loadStatus: LoadStatus;
        loadRoute: LoadRoute | null;
        loadVehicleNumber: string | null;
        loadLrNumber: string | null;
        shipperName: string | null;
      }>();
    return entities.map((alert, index) => ({
      alert,
      load: {
        id: alert.tripId!,
        code: raw[index].loadCode,
        status: raw[index].loadStatus,
        route: raw[index].loadRoute,
        vehicleNumber: raw[index].loadVehicleNumber,
        lrNumber: raw[index].loadLrNumber,
        shipperName: raw[index].shipperName,
      },
    }));
  }

  /** How many alerts in these statuses are on a Loadsmart load. */
  countAlertsOnLoadsmartLoads(statuses: string[]): Promise<number> {
    return this.alertsOnLoads(statuses).getCount();
  }

  private alertsOnLoads(statuses: string[]) {
    return (
      this.dataSource
        .getRepository(TrackingAlertEntity)
        .createQueryBuilder('a')
        .innerJoin(LoadEntity, 'l', 'l.id = a.tripId AND l.route = :route', {
          route: 'loadsmart' satisfies LoadRoute,
        })
        // Sourced through the console (as the desk and the load page need): a load only marked
        // route=loadsmart, with no sourcing, has no page to open.
        .innerJoin(LsSourcingEntity, 's', 's.loadId = l.id')
        .where('a.status IN (:...statuses)', { statuses })
    );
  }

  findTrackingAlert(alertId: string): Promise<TrackingAlertEntity | null> {
    return this.dataSource.getRepository(TrackingAlertEntity).findOneBy({ id: alertId });
  }

  async staffContacts(userIds: (string | null)[]) {
    const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
    if (!ids.length) return new Map<string, StaffContact>();
    const users = await this.dataSource.getRepository(UserEntity).find({
      where: { id: In(ids) },
      select: {
        id: true,
        fullName: true,
        phoneNumber: true,
        employeeId: true,
        region: true,
        salesType: true,
      },
    });
    return new Map(
      users.map((user) => [
        user.id,
        {
          id: user.id,
          name: user.fullName,
          phone: user.phoneNumber,
          employeeId: user.employeeId,
          region: user.region,
          salesType: user.salesType,
        },
      ]),
    );
  }

  /** The driver's SIM-tracking consent for a load, from the tracking service's `sim_trips` table
   *  (same database). Null when SIM tracking was never asked for, or the table isn't there. */
  async simConsentOf(loadId: string): Promise<SimConsent | null> {
    try {
      const row = await this.dataSource
        .createQueryBuilder()
        .select('st.state', 'state')
        .addSelect('st.operator_consent_status', 'consentStatus')
        .addSelect('st.operator', 'operator')
        .addSelect('st.operator_consent_suggestion', 'suggestion')
        .addSelect('st.consent_requested_at', 'requestedAt')
        .addSelect('st.consent_last_checked_at', 'lastCheckedAt')
        .addSelect('st.consent_expires_at', 'expiresAt')
        .addSelect('st.end_reason', 'endReason')
        .from('tracking.sim_trips', 'st')
        .where('st.load_id = :loadId', { loadId })
        .orderBy('st.created_at', 'DESC')
        .limit(1)
        .getRawOne<SimConsent>();
      return row ?? null;
    } catch {
      return null;
    }
  }

  async shipperName(tenantId: string): Promise<string | null> {
    const org = await this.dataSource.getRepository(OrganizationEntity).findOne({
      where: { id: tenantId },
      select: { id: true, name: true },
    });
    return org?.name ?? null;
  }

  // --- Analytics (S02) -------------------------------------------------------------------------

  /** The headline tiles for loads posted in [from, to) — billed by invoice date. */
  async tiles(from: Date, to: Date): Promise<PeriodTiles> {
    const posted = (await this.sourcedLoads()
      .select('COUNT(*)::int', 'posted')
      .addSelect(
        "COUNT(*) FILTER (WHERE s.status = 'won' AND l.memoAcceptedAt IS NOT NULL)::int",
        'placed',
      )
      .addSelect(
        medianHours('l.createdAt', 'l.memoAcceptedAt', 'l.memoAcceptedAt IS NOT NULL'),
        'medianHoursToPlace',
      )
      .where('l.createdAt >= :from AND l.createdAt < :to', { from, to })
      .getRawOne<{ posted: number; placed: number; medianHoursToPlace: number | null }>())!;
    const billed = (await this.invoicedLoads()
      .select('COUNT(*)::int', 'billedCount')
      .addSelect('COALESCE(SUM(i.totalAmount), 0)::float', 'billedAmount')
      .addSelect(`COALESCE(SUM(${trip('l.freightValue')}), 0)::float`, 'shipperTrip')
      .addSelect(`COALESCE(SUM(${trip('s.partnerRate')}), 0)::float`, 'carrierTrip')
      .where('i.createdAt >= :from AND i.createdAt < :to', { from, to })
      .getRawOne<{
        billedCount: number;
        billedAmount: number;
        shipperTrip: number;
        carrierTrip: number;
      }>())!;
    const onTime = (await this.sourcedLoads()
      .innerJoin('l.posting', 'p')
      .select('COUNT(*)::int', 'deliveredWithPromise')
      .addSelect('COUNT(*) FILTER (WHERE l.deliveredAt <= p.deliverByAt)::int', 'deliveredOnTime')
      .where("s.status = 'won'")
      .andWhere('p.deliverByAt IS NOT NULL')
      .andWhere('l.deliveredAt >= :from AND l.deliveredAt < :to', { from, to })
      .getRawOne<{ deliveredWithPromise: number; deliveredOnTime: number }>())!;
    return {
      posted: posted.posted,
      placed: posted.placed,
      medianHoursToPlace:
        posted.medianHoursToPlace === null ? null : Number(posted.medianHoursToPlace),
      ...billed,
      ...onTime,
    };
  }

  /** Loads posted per IST day. */
  postedPerDay(from: Date, to: Date): Promise<{ day: string; posted: number }[]> {
    const day = "to_char(l.createdAt AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')";
    return this.sourcedLoads()
      .select(day, 'day')
      .addSelect('COUNT(*)::int', 'posted')
      .where('l.createdAt >= :from AND l.createdAt < :to', { from, to })
      .groupBy(day)
      .orderBy(day)
      .getRawMany<{ day: string; posted: number }>();
  }

  /** How far the loads posted in the period got. */
  async funnel(from: Date, to: Date): Promise<Record<string, number>> {
    return (await this.sourcedLoads()
      .leftJoin(LsInvoiceEntity, 'i', 'i.loadId = l.id')
      .select('COUNT(*)::int', 'posted')
      .addSelect('COUNT(*) FILTER (WHERE s.bidSentAt IS NOT NULL)::int', 'priceSent')
      .addSelect("COUNT(*) FILTER (WHERE s.status = 'won')::int", 'won')
      .addSelect('COUNT(*) FILTER (WHERE l.memoAcceptedAt IS NOT NULL)::int', 'memoAccepted')
      .addSelect('COUNT(*) FILTER (WHERE l.loadingConfirmedAt IS NOT NULL)::int', 'loaded')
      .addSelect('COUNT(*) FILTER (WHERE l.deliveredAt IS NOT NULL)::int', 'delivered')
      .addSelect('COUNT(i.id)::int', 'invoiced')
      .addSelect("COUNT(*) FILTER (WHERE l.status = 'closed')::int", 'closed')
      .where('l.createdAt >= :from AND l.createdAt < :to', { from, to })
      .getRawOne<Record<string, number>>())!;
  }

  /** Median hours of each team's step, for steps that finished in the period. */
  async stepMedians(from: Date, to: Date): Promise<Record<string, number | null>> {
    const query = this.sourcedLoads();
    // When the load last reached the loading point, and when its first POD image came in.
    const reachedLoadingAt = `(${query
      .subQuery()
      .select('h.enteredAt')
      .from(LoadStageHistoryEntity, 'h')
      .where('h.loadId = l.id')
      .andWhere("h.stage = 'reached_loading'")
      .orderBy('h.enteredAt', 'DESC')
      .limit(1)
      .getQuery()})`;
    const podImageAt = `(${query
      .subQuery()
      .select('d.createdAt')
      .from(LoadDocumentEntity, 'd')
      .where('d.loadId = l.id')
      .andWhere("d.docType = 'pod_front'")
      .orderBy('d.version', 'ASC')
      .limit(1)
      .getQuery()})`;
    const median = (start: string, end: string) =>
      medianHours(start, end, `${start} IS NOT NULL AND ${end} >= :from AND ${end} < :to`);
    const row = (await query
      .leftJoin(LoadBidEntity, 'b', 'b.id = l.awardedBidId')
      .leftJoin(LsInvoiceEntity, 'i', 'i.loadId = l.id')
      .leftJoin(
        LsPartnerPaymentEntity,
        'adv',
        "adv.sourcingId = s.id AND adv.paymentType = 'advance' AND adv.status = 'paid'",
      )
      .leftJoin(LsOriginalPodEntity, 'op', 'op.loadId = l.id')
      .select(median('l.createdAt', 'b.decidedAt'), 'postedToPriceHeld')
      .addSelect(median('b.decidedAt', 'l.memoAcceptedAt'), 'priceHeldToMemoAccepted')
      .addSelect(median(reachedLoadingAt, 'l.lsPapersApprovedAt'), 'papersToApproved')
      .addSelect(median(podImageAt, 'i.createdAt'), 'podImageToInvoice')
      .addSelect(median('l.loadingConfirmedAt', 'adv.paidAt'), 'loadingToAdvancePaid')
      .addSelect(median('l.deliveredAt', 'op.filedAt'), 'deliveryToOriginalPodFiled')
      .where("s.status = 'won'")
      .setParameters({ from, to })
      .getRawOne<Record<string, string | null>>())!;
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, round1(value)]));
  }

  /** Median hours a Loadsmart load spends at each stage (stage-history rows that closed in the
   *  period). */
  async stageMedians(
    from: Date,
    to: Date,
  ): Promise<{ stage: LoadStatus; medianHours: number; loads: number }[]> {
    const rows = await this.dataSource
      .getRepository(LoadStageHistoryEntity)
      .createQueryBuilder('h')
      .select('h.stage', 'stage')
      .addSelect(medianHours('h.enteredAt', 'h.exitedAt'), 'medianHours')
      .addSelect('COUNT(*)::int', 'loads')
      .where("h.route = 'loadsmart'")
      .andWhere('h.exitedAt >= :from AND h.exitedAt < :to', { from, to })
      .groupBy('h.stage')
      .getRawMany<{ stage: LoadStatus; medianHours: string; loads: number }>();
    return rows.map((row) => ({ ...row, medianHours: round1(row.medianHours) ?? 0 }));
  }

  /** Margin by lane for loads billed in the period. */
  marginByLane(from: Date, to: Date) {
    const fromCity = "p.pickupAddress ->> 'city'";
    const toCity = "p.dropAddress ->> 'city'";
    return this.invoicedLoads()
      .leftJoin('l.posting', 'p')
      .select(fromCity, 'fromCity')
      .addSelect(toCity, 'toCity')
      .addSelect('COUNT(*)::int', 'loads')
      .addSelect(`ROUND(SUM(${trip('l.freightValue')}), 2)::float`, 'shipperTrip')
      .addSelect(`ROUND(SUM(${trip('s.partnerRate')}), 2)::float`, 'carrierTrip')
      .where('i.createdAt >= :from AND i.createdAt < :to', { from, to })
      .groupBy(fromCity)
      .addGroupBy(toCity)
      .orderBy('COUNT(*)', 'DESC')
      .limit(50)
      .getRawMany<{
        fromCity: string | null;
        toCity: string | null;
        loads: number;
        shipperTrip: number;
        carrierTrip: number;
      }>();
  }

  /** Open invoices (for the ageing view) and collection speed. */
  async moneyPosition(from: Date, to: Date) {
    const invoices = this.dataSource.getRepository(LsInvoiceEntity);
    const open = await invoices
      .createQueryBuilder('i')
      .select("to_char(i.dueDate, 'YYYY-MM-DD')", 'dueDate')
      .addSelect('COALESCE(i.openAmount, i.balanceDue)::float', 'amount')
      .where('i.status IN (:...statuses)', { statuses: ['issued', 'partly_paid'] })
      .getRawMany<{ dueDate: string | null; amount: number }>();
    const collect = await invoices
      .createQueryBuilder('i')
      .select(medianDays('CAST(i.receivedOn AS timestamptz)', 'i.settledAt'), 'medianDaysToCollect')
      .where('i.settledAt >= :from AND i.settledAt < :to', { from, to })
      .andWhere('i.receivedOn IS NOT NULL')
      .getRawOne<{ medianDaysToCollect: string | null }>();
    const paid = await this.dataSource
      .getRepository(LsPartnerPaymentEntity)
      .createQueryBuilder('pp')
      .select('pp.paymentType', 'paymentType')
      .addSelect('COALESCE(SUM(pp.netAmount), 0)::float', 'amount')
      .where("pp.status = 'paid'")
      .andWhere('pp.paidAt >= :from AND pp.paidAt < :to', { from, to })
      .groupBy('pp.paymentType')
      .getRawMany<{ paymentType: string; amount: number }>();
    return {
      open,
      medianDaysToCollect: round1(collect?.medianDaysToCollect),
      paidToCarriers: Object.fromEntries(paid.map((row) => [row.paymentType, row.amount])),
    };
  }

  /** Top shippers by loads posted in the period. */
  topShippers(from: Date, to: Date) {
    return this.sourcedLoads()
      .leftJoin(OrganizationEntity, 'o', 'o.id = s.tenantId')
      .leftJoin(LsInvoiceEntity, 'i', 'i.loadId = l.id')
      .select('s.tenantId', 'tenantId')
      .addSelect('o.name', 'shipperName')
      .addSelect('COUNT(*)::int', 'posted')
      .addSelect('COUNT(*) FILTER (WHERE l.memoAcceptedAt IS NOT NULL)::int', 'placed')
      .addSelect('COALESCE(SUM(i.totalAmount), 0)::float', 'billed')
      .addSelect(
        `COALESCE(SUM(${trip('l.freightValue')}) FILTER (WHERE i.id IS NOT NULL), 0)::float`,
        'shipperTrip',
      )
      .addSelect(
        `COALESCE(SUM(${trip('s.partnerRate')}) FILTER (WHERE i.id IS NOT NULL), 0)::float`,
        'carrierTrip',
      )
      .addSelect(
        medianDays(
          'CAST(i.receivedOn AS timestamptz)',
          'i.settledAt',
          'i.settledAt IS NOT NULL AND i.receivedOn IS NOT NULL',
        ),
        'medianDaysToPay',
      )
      .where('l.createdAt >= :from AND l.createdAt < :to', { from, to })
      .groupBy('s.tenantId')
      .addGroupBy('o.name')
      .orderBy('COUNT(*)', 'DESC')
      .limit(10)
      .getRawMany<{
        tenantId: string;
        shipperName: string | null;
        posted: number;
        placed: number;
        billed: number;
        shipperTrip: number;
        carrierTrip: number;
        medianDaysToPay: string | null;
      }>();
  }
}
