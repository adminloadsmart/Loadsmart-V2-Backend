import { DataSource, EntityManager } from 'typeorm';
import { ConflictError, NotFoundError, rethrow, ValidationError } from '../../../shared/errors';
import { MASTERS_APPROVE } from '../../../shared/constants/permissions';
import {
  hasPermission,
  PermissionHolder,
} from '../../../shared/middleware/require-permission.middleware';
import { AuditService } from '../../audit/audit.service';
import { CustomerService } from '../../customers/customer.service';
import { CustomerEntity } from '../../customers/entities/customer.entity';
import { CustomerDeliveryPointEntity } from '../../customers/entities/customer-delivery-point.entity';
import { LoadingPointEntity } from '../../masters/loading-point/entities/loading-point.entity';
import { ProductEntity } from '../../masters/product/entities/product.entity';
import { TransporterEntity } from '../../masters/transporter/entities/transporter.entity';
import { TruckTypeService } from '../../masters/truck-type/truck-type.service';
import { TruckTypeEntity } from '../../masters/truck-type/entities/truck-type.entity';
import { VehicleService, resolveDocumentStatus } from '../../masters/vehicle/vehicle.service';
import { VEHICLE_DOCUMENT_TYPES_WITH_EXPIRY } from '../../masters/vehicle/vehicle.type';
import { DriverTripNotifier } from '../utils/load-alert.interface';
import { CodeSequenceRepository } from '../code-sequence/code-sequence.repository';
import { LoadRepository, CreateLoadData } from '../core/load.repository';
import { LoadActivityService } from '../activity/load-activity.service';
import { LoadEntity } from '../entities/load.entity';
import { formatLoadCode, LOAD_CODE_SEQUENCE_SCOPE } from '../utils/code.util';
import { driverAssignmentMessage, FleetOwnerLookup } from '../utils/driver-assignment-message';
import { LoadStageHook } from '../utils/load.interface';
import { assertOwnFleetAllowed, OwnsFleetLookup } from '../utils/own-fleet-guard';
import { contractsForTruck, sameTruckType } from '../../masters/contract/contract.types';
import { CreatePostingData, LoadPostingRepository } from './load-posting.repository';
import { LoadCargoItemEntity } from '../entities/load-cargo-item.entity';
import { LoadStatus } from '../utils/loads.types';
import { LOAD_CANCELLABLE_STAGES } from '../money/money-rules';
import { LoadPostingEntity } from './entities/load-posting.entity';
import { LoadRecipientEntity } from './entities/load-recipient.entity';
import { DispatchOffer, LoadDispatchNotifier } from './load-dispatch-notifier';
import { loadChanges } from './utils/load-changes';
import {
  DropInput,
  NewAddressInput,
  PickupInput,
  TruckPickInput,
  PostLoadInput,
  LoadPostingHooks,
  OwnFleetAssignment,
  AddressAreaInput,
  EditPostingDetailsInput,
} from './utils/load-posting.interface';
import {
  DEFAULT_ADVANCE_PERCENTAGE,
  NUDGE_MAX_COUNT,
  NUDGE_MIN_GAP_MS,
  PostAddress,
} from './utils/load-posting.types';
import { bidWindowClosesAt, effectiveBidStatus } from '../bids/bid-rules';
import { earliestReporting, reportingLeadError } from './utils/reporting-lead';
import { SettingsReader } from '../../settings/settings.types';
import { toIstDateString } from '../../../shared/utils/ist-time';
import { buildPostMessage } from './utils/post-message';
import { driverUnavailableReason } from './utils/driver-availability';
import { LoadEventNotifier } from '../../notifications/notifications.interface';
import { describeMatch, routeOf } from '../../lane-matching/lane-match-rules';
import type { LaneMatchService } from '../../lane-matching/lane-match.service';
import {
  AssignmentComplianceService,
  assignmentBlockedError,
  vehicleDocumentWarning,
  assignmentBlockedEvent,
} from '../compliance/assignment-compliance.service';
import { DriverTenantRelationEntity } from '../../driver/entities/driver-tenant-relation.entity';
import { MasterPointGeofences } from '../../geofences/master-point-geofences';
import { AddressPinLookup, pinForAddress } from '../../places/address-pin';
import {
  istDateOf,
  licenceClassVerdict,
  licenceExpiryFailure,
} from '../verification/verification-rules';
import { cityLockedMessage, sameCity } from '../utils/same-city';
import type { BlacklistChecks } from '../../blacklist/blacklist.types';

interface ResolvedPlace {
  address: PostAddress;
  masterId: string | null;
  newAddress: NewAddressInput | null;
}

/** Loadsmart's desk edits with no shipper permissions (a new pickup address is saved pending). */
const NO_PERMISSIONS = { role: 'viewer', permissions: [] } as unknown as PermissionHolder;

/** Once bids are in, a load's pickup / drop stays in the city and state it was posted with (its
 *  bids, rates and contracts were given for that lane); only the address moves. */
function assertSameCity(place: ResolvedPlace, posted: PostAddress, side: string): void {
  if (!sameCity(place.address, posted)) throw new ValidationError(cityLockedMessage(posted, side));
}

/** An edited load's reporting time must still be ahead. */
function assertReportingAhead(pickupAt: Date): void {
  if (pickupAt <= new Date()) {
    throw new ValidationError('The reporting date and time has passed — pick a new one');
  }
}

export interface AssignedDriver {
  id: string | null;
  name: string | null;
  phone: string | null;
}

export interface PostLoadResult {
  posting: LoadPostingEntity;
  loads: { id: string; code: string }[];
  recipients: LoadRecipientEntity[];
  /** Own fleet only — the truck and driver the trip was assigned to (PL-25). */
  assignedTruck: { vehicleNumber: string | null; driver: AssignedDriver } | null;
  /** Own fleet only — expired papers on the chosen vehicle; the post went through anyway. */
  complianceWarnings: string[];
  /** True when an earlier request with the same idempotency key already posted this load. */
  duplicate: boolean;
  /** Market fleet: the transporters the load went to (only those the shipper picked), and why
   *  ("Runs Pune → Delhi", or "Picked by you" off the lane). Empty when it went to Loadsmart only. */
  laneMatches?: { transporterId: string; name: string; reason: string }[];
}

/** The shipper's transporters on a load's lane (LaneMatchService.matchTransporters). */
export type TransporterMatcher = Pick<LaneMatchService, 'matchTransporters'>;

/**
 * Shipper "Post a load": one posting, one Load per truck, in a single transaction. Handles the
 * three modes — Market fleet (Loadsmart always + ticked transporters), Indent (one contracted
 * transporter at the contract rate) and Own fleet (one of the shipper's own trucks, straight to
 * the driver app). New masters typed on the form (customer-less pickup/drop addresses, unloading
 * points, commodities) are saved only here, so an abandoned or failed post saves nothing.
 *
 * Sending the message to transporters is behind LoadDispatchNotifier and happens after commit.
 */

/** A posting's warehouse appointment as the load's unloading details; nothing without one. */
function appointmentFields(appointment: PostLoadInput['unloadingAppointment'], actorId: string) {
  if (!appointment) return {};
  return {
    unloadingAppointmentId: appointment.appointmentId,
    unloadingAppointmentDate: appointment.date,
    unloadingAppointmentSlot: appointment.slot,
    unloadingDetailsAddedBy: actorId,
    unloadingDetailsAddedAt: new Date(),
  };
}

export class LoadPostingService {
  private transporterMatcher?: TransporterMatcher;

  /** Lane matching: a market load goes only to the shipper's transporters on its lane. */
  setTransporterMatcher(matcher: TransporterMatcher): void {
    this.transporterMatcher = matcher;
  }

  /** Super Admin → Blacklist: nothing is posted for a matching shipper, whoever posts. */
  private blacklist?: BlacklistChecks;

  setBlacklist(blacklist: BlacklistChecks): void {
    this.blacklist = blacklist;
  }

  async assertShipperNotBlacklisted(tenantId: string, actorId: string): Promise<void> {
    await this.blacklist?.assertClear('shipper', await this.blacklist.shipperLookup(tenantId), {
      step: 'post_load',
      note: 'A load could not be posted for them',
      actorId,
    });
  }

  /** Which of these shippers match the blacklist — left out of pickers, not logged. */
  async blacklistedShippers(tenantIds: string[]): Promise<Set<string>> {
    return new Set((await this.blacklist?.shipperMatches(tenantIds))?.keys());
  }

  constructor(
    private readonly dataSource: DataSource,
    private readonly repository: LoadPostingRepository,
    private readonly loadRepository: LoadRepository,
    private readonly codeSequenceRepository: CodeSequenceRepository,
    private readonly customerService: CustomerService,
    private readonly vehicleService: VehicleService,
    private readonly loadActivityService: LoadActivityService,
    private readonly auditService: AuditService,
    private readonly notifier: LoadDispatchNotifier,
    // "New load assigned" to the driver app — in-app card + push (DriverPushNotifier).
    private readonly driverNotifier: DriverTripNotifier,
    private readonly truckTypeService: TruckTypeService,
    // LS_N_0017 — refuses a truck or driver with an expired document.
    private readonly assignmentComplianceService: AssignmentComplianceService,
    /** Super Admin → Settings: the minimum reporting lead, and the version each load is stamped
     *  with so its timers keep the values it was posted under. */
    private readonly settings: SettingsReader,
    // LS_N_0016/0017 — optional; only queues a notification and never throws (see
    // notifications/load-alerts.ts).
    private readonly onLoadEvent?: LoadEventNotifier,
    /** Queues the no-tracking alerts for own-fleet loads, which are born at Truck assigned. */
    private readonly onStageEntered?: LoadStageHook,
    /** Set by the Loadsmart ops module once built: every market posting goes to Loadsmart too
     *  ("Loadsmart is always ticked") and opens a sourcing for its Approval team. */
    private readonly hooks: LoadPostingHooks = {},
    /** The fleet owner's name and phone, added to the driver's "load assigned" push. */
    private readonly fleetOwnerLookup?: FleetOwnerLookup,
    /** Gives the load's pickup and drop points their pin + arrival geofence after the post. */
    private readonly pointGeofences?: MasterPointGeofences,
    /** Pins an address typed on the form (no Google pick), so its new master point is fenced. */
    private readonly pinLookup?: AddressPinLookup,
    /** "Market trucks only" organizations can't post own-fleet loads. */
    private readonly ownsFleetLookup?: OwnsFleetLookup,
  ) {}

  /** The form's timing rules from the latest settings: the earliest truck reporting time to
   *  offer, and how long the load memo will run for a load posted now. */
  async postingRules(now: Date = new Date()) {
    try {
      const { version, values } = await this.settings.current();
      return {
        settingsVersion: version,
        minReportingLeadMinutes: values.minReportingLeadMinutes,
        earliestReportingAt: earliestReporting(now).toISOString(),
        marketEarliestReportingAt: earliestReporting(now, 'market_fleet').toISOString(),
        memoExpiryMinutes: values.memoExpiryMinutes,
      };
    } catch (error) {
      rethrow(error, 'Failed to read the posting rules');
    }
  }

  async post(
    tenantId: string,
    actorId: string,
    actor: PermissionHolder,
    input: PostLoadInput,
    idempotencyKey?: string,
  ): Promise<PostLoadResult> {
    try {
      // A double tap or client retry with the same key returns the first result, never a second load.
      if (idempotencyKey) {
        const existing = await this.repository.findPostingByIdempotencyKey(
          tenantId,
          idempotencyKey,
        );
        if (existing) return this.describeExisting(tenantId, existing);
      }

      await this.assertShipperNotBlacklisted(tenantId, actorId);

      // PL-13 — checked again here, not just in the picker. pickupAt is the truck reporting time.
      const settings = await this.settings.current();
      const pickupAt = new Date(input.pickupAt);
      const leadError = reportingLeadError(pickupAt, new Date(), input.mode);
      if (leadError) throw new ValidationError(leadError);

      const customer = input.customerId
        ? await this.assertCustomerUsable(tenantId, input.customerId)
        : null;
      const pickup = await this.resolvePickup(tenantId, input.pickup);
      const drop = await this.resolveDrop(tenantId, customer, input.drop);
      this.assertPlacesDiffer(pickup, drop);

      const cargoPerTruck =
        input.weightTonnes === undefined ? null : input.weightTonnes / input.truckCount;

      let transporters: TransporterEntity[] = [];
      let contractRate: string | null = null;
      let contractId: string | null = null;
      let vehicleLoadDefaults: Partial<CreateLoadData> = {};
      let assignedDriverName: string | null = null;
      let complianceWarnings: string[] = [];

      let laneMatches: { transporterId: string; name: string; reason: string }[] = [];
      if (input.mode === 'market_fleet') {
        // Only the transporters the shipper ticked get the load. With none ticked it goes to
        // Loadsmart alone — we never add transporters on our own.
        transporters = input.transporterIds?.length
          ? await this.repository.findActiveTransporters(tenantId, [
              ...new Set(input.transporterIds),
            ])
          : [];
        // `laneMatches` in the response lists who actually got it (the post toast counts them);
        // a ticked transporter on the lane keeps its lane reason.
        const onLane =
          transporters.length && this.transporterMatcher
            ? await this.transporterMatcher.matchTransporters(
                tenantId,
                routeOf(pickup.address, drop.address),
              )
            : [];
        laneMatches = transporters.map((transporter) => {
          const match = onLane.find((item) => item.transporterId === transporter.id);
          return {
            transporterId: transporter.id,
            name: transporter.name,
            reason: match ? describeMatch(match.match) : 'Picked by you',
          };
        });
      } else if (input.mode === 'indent') {
        const contract = await this.assertIndentContract(tenantId, pickup, drop, input);
        transporters = [contract.transporter];
        contractRate = contract.rate;
        contractId = contract.id;
      } else {
        await assertOwnFleetAllowed(this.ownsFleetLookup, tenantId);
        const own = await this.assertOwnFleetVehicle(tenantId, input.vehicleId!, input.driverId);
        vehicleLoadDefaults = own.defaults;
        assignedDriverName = own.driverName;

        // PL-22 / LS_N_0017 — an expired driver licence blocks the post (nothing is saved, so the
        // alert carries the cities and pickup time); expired vehicle papers only warn.
        const compliance = await this.assignmentComplianceService.check(tenantId, {
          vehicleId: input.vehicleId,
          driverId: own.defaults.driverId,
        });
        if (compliance.failure) {
          const vehicleNumber = own.defaults.vehicleNumber ?? '';
          await this.onLoadEvent?.(
            assignmentBlockedEvent(tenantId, vehicleNumber, compliance, compliance.failure, {
              originCity: pickup.address.city ?? null,
              destinationCity: drop.address.city ?? null,
              pickupAt,
            }),
          );
          throw assignmentBlockedError(vehicleNumber, compliance.failure, compliance.driverName);
        }
        // After the compliance check, so an expired licence raises LS_N_0017 first; this one still
        // catches the licence class (and the India-date expiry edge).
        this.assertDriverLicenceCoversTruck(own.driverRelation, own.grossVehicleWeightKg);
        complianceWarnings = compliance.warnings.map((warning) =>
          vehicleDocumentWarning(own.defaults.vehicleNumber ?? '', warning),
        );
      }

      const result = await this.dataSource.transaction(async (manager) => {
        const pickupMasterId = await this.savePickup(tenantId, actorId, actor, pickup, manager);
        const drop2 = await this.saveDrop(tenantId, actorId, customer, drop, manager);
        const commodity = await this.resolveCommodity(tenantId, actorId, input, manager);
        // Picked from the fixed picker table; matched to (or added to) the Truck master here so a
        // failed post leaves nothing behind.
        const trucks = await this.resolveTrucks(tenantId, actorId, input, manager);

        const loadCodes: string[] = [];
        for (let i = 0; i < input.truckCount; i += 1) {
          loadCodes.push(
            formatLoadCode(
              await this.codeSequenceRepository.next('load', LOAD_CODE_SEQUENCE_SCOPE, manager),
            ),
          );
        }

        const rate =
          contractRate ?? (input.price?.rate !== undefined ? String(input.price.rate) : null);
        const freightTotal = this.freightTotal(input, rate);
        const advance =
          input.mode === 'own_fleet'
            ? null
            : String(input.advancePercentage ?? DEFAULT_ADVANCE_PERCENTAGE);
        const balance = advance === null ? null : String(100 - Number(advance));

        const messageText =
          input.mode === 'own_fleet'
            ? null
            : buildPostMessage({
                mode: input.mode,
                loadCodes,
                pickup: pickup.address,
                drop: drop.address,
                pickupAt,
                deliverByAt: input.deliverByAt ? new Date(input.deliverByAt) : null,
                unloadingAppointment: input.unloadingAppointment ?? null,
                commodityName: commodity.name,
                packaging: input.packaging,
                weightTonnes: input.weightTonnes === undefined ? null : String(input.weightTonnes),
                truckCount: input.truckCount,
                truckLabels: trucks.labels,
                advancePercentage: advance,
                note: input.note ?? null,
                title: input.title || null,
              });

        const posting = await this.repository.createPosting(
          {
            tenantId,
            mode: input.mode,
            customerId: customer?.id ?? null,
            pickupLoadingPointId: pickupMasterId,
            pickupAddress: pickup.address,
            dropCustomerDeliveryPointId: drop2.customerDeliveryPointId,
            dropLoadingPointId: drop2.loadingPointId,
            dropAddress: drop.address,
            pickupAt,
            deliverByAt: input.deliverByAt ? new Date(input.deliverByAt) : null,
            commodityId: commodity.id,
            commodityName: commodity.name,
            packaging: input.packaging,
            weightTonnes: input.weightTonnes === undefined ? null : String(input.weightTonnes),
            cargoValuePerTonne:
              input.cargoValuePerTonne === undefined ? null : String(input.cargoValuePerTonne),
            truckCount: input.truckCount,
            truckTypeId: trucks.main?.id ?? null,
            truckLengthFt: input.truck?.bodyLengthFt ?? null,
            truckPick: input.truck ?? null,
            acceptedTruckPicks: input.acceptedTrucks ?? [],
            acceptedTruckTypeIds: trucks.acceptedIds,
            vehicleId: input.vehicleId ?? null,
            priceMode: input.mode === 'market_fleet' ? input.price!.mode : null,
            priceBasis: input.mode === 'market_fleet' ? (input.price!.basis ?? null) : null,
            rate,
            freightTotal,
            contractId,
            advancePercentage: advance,
            balancePaidBy: input.mode === 'own_fleet' ? null : (input.balancePaidBy ?? 'shipper'),
            note: input.note ?? null,
            isOdc: input.odc ?? false,
            title: input.title || null,
            messageText,
            idempotencyKey: idempotencyKey ?? null,
            postedBy: actorId,
          },
          manager,
        );

        const plannedCapacity = String(
          cargoPerTruck ??
            Number(trucks.main?.capacityTons ?? vehicleLoadDefaults.plannedCapacityTonnes ?? 0),
        );
        const rows: CreateLoadData[] = loadCodes.map((code) => ({
          tenantId,
          code,
          postingId: posting.id,
          settingsVersionId: settings.id,
          title: input.title || null,
          postingType: input.mode,
          route: input.mode === 'own_fleet' ? 'own_fleet' : null,
          status: input.mode === 'own_fleet' ? 'truck_assigned' : 'created',
          truckAssignedAt: input.mode === 'own_fleet' ? new Date() : null,
          truckTypeId: trucks.main?.id ?? null,
          feetWheels: input.truck?.bodyLengthFt ?? null,
          freightType:
            input.mode === 'own_fleet'
              ? null
              : input.price?.basis === 'per_tonne'
                ? 'per_ton'
                : 'flat',
          freightMode:
            input.mode === 'market_fleet'
              ? input.price!.mode === 'ask_for_quotes'
                ? 'ask_for_quotes'
                : 'set_expected_price'
              : input.mode === 'indent'
                ? 'set_expected_price'
                : null,
          expectedRate: input.mode === 'own_fleet' ? null : rate,
          // Indent is already agreed: the contract rate is the freight and the transporter is known.
          freightValue: input.mode === 'indent' ? rate : null,
          transporterId: input.mode === 'indent' ? transporters[0].id : null,
          advancePercentage: advance,
          balancePercentage: balance,
          createdBy: actorId,
          ...(input.mode === 'own_fleet' ? vehicleLoadDefaults : {}),
          ...appointmentFields(input.unloadingAppointment, actorId),
          // The entered cargo wins over the truck's capacity (the truck's is only the fallback).
          plannedCapacityTonnes: plannedCapacity,
        }));
        const loads = await this.loadRepository.createMany(rows, manager);

        if (commodity.id) {
          await this.loadRepository.createCargoItems(
            loads.map((load) => ({
              tenantId,
              loadId: load.id,
              productId: commodity.id!,
              tonnesPerTruck: plannedCapacity,
            })),
            manager,
          );
        }

        if (input.mode === 'own_fleet') {
          await this.vehicleService.setOperationalStatus(
            tenantId,
            actorId,
            input.vehicleId!,
            { operationalStatus: 'on_trip', reason: `Assigned to load ${loads[0].code}` },
            manager,
          );
        }

        const recipients =
          input.mode === 'own_fleet'
            ? []
            : await this.repository.createRecipients(
                [
                  ...(input.mode === 'market_fleet'
                    ? [
                        {
                          tenantId,
                          postingId: posting.id,
                          recipientType: 'loadsmart' as const,
                          transporterId: null,
                        },
                      ]
                    : []),
                  ...transporters.map((transporter) => ({
                    tenantId,
                    postingId: posting.id,
                    recipientType: 'transporter' as const,
                    transporterId: transporter.id,
                  })),
                ],
                manager,
              );

        for (const load of loads) {
          await this.loadActivityService.record(
            tenantId,
            load.id,
            actorId,
            'LOAD_CREATED',
            null,
            load.status,
            { postingId: posting.id, mode: input.mode },
            manager,
          );
        }

        await this.auditService.log({
          tenantId,
          userId: actorId,
          action: 'LOAD_POSTED',
          resourceType: 'load',
          newData: { postingId: posting.id, mode: input.mode, loadCodes },
        });

        return { posting, loads, recipients };
      });

      await this.fencePoints(tenantId, result.posting, actorId);
      // After commit — a delivery problem must never undo or fail a posted load.
      const recipients = await this.dispatch(
        tenantId,
        result.posting,
        result.recipients,
        transporters,
        result.loads,
      );
      if (input.mode === 'market_fleet') {
        try {
          await this.hooks.onMarketLoadsPosted?.(result.loads, actorId);
        } catch (error) {
          // After commit — the load is posted either way; the console can be caught up by hand.
          console.warn(
            `[load-posting] Loadsmart sourcing for posting ${result.posting.id} failed`,
            error,
          );
        }
      }
      if (input.mode === 'market_fleet' || input.mode === 'indent') {
        // LS_N_0066 — "Load posted" to the shipper account, once per load. Staff posting for a
        // shipper (ls-approval) comes through here too. Own-fleet loads go straight to Truck
        // assigned and are outside the spec's routes.
        for (const load of result.loads) {
          await this.onLoadEvent?.({
            kind: 'load_posted',
            tenantId,
            loadId: load.id,
            at: new Date(),
          });
        }
      }
      if (input.mode === 'own_fleet') {
        await this.notifyDriver(tenantId, result.loads);
        for (const load of result.loads) {
          await this.onStageEntered?.(load, 'truck_assigned');
          // LS_N_0016 — the truck and driver passed the compliance check above.
          await this.onLoadEvent?.({
            kind: 'assigned',
            tenantId,
            loadId: load.id,
            at: new Date(),
            vehicleChecked: true,
            driverChecked: true,
          });
        }
      }

      return {
        posting: result.posting,
        loads: result.loads.map((load) => ({ id: load.id, code: load.code })),
        recipients,
        assignedTruck:
          input.mode === 'own_fleet'
            ? {
                vehicleNumber: vehicleLoadDefaults.vehicleNumber ?? null,
                driver: {
                  id: vehicleLoadDefaults.driverId ?? null,
                  name: assignedDriverName,
                  phone: vehicleLoadDefaults.driverNumber ?? null,
                },
              }
            : null,
        complianceWarnings,
        duplicate: false,
        ...(input.mode === 'market_fleet'
          ? {
              laneMatches,
            }
          : {}),
      };
    } catch (error) {
      rethrow(error, "Couldn't post the load. Check your connection and try again.");
    }
  }

  // --- Validation helpers ---

  private async assertCustomerUsable(
    tenantId: string,
    customerId: string,
  ): Promise<CustomerEntity> {
    const [customer] = await this.repository.findCustomers(tenantId, [customerId]);
    if (!customer) throw new NotFoundError(`Customer ${customerId} not found`);
    if (customer.status !== 'active' && customer.status !== 'pending') {
      throw new ConflictError(`Customer ${customerId} is not active`);
    }
    return customer;
  }

  private toAddress(
    label: string,
    fields: {
      addressLine1?: string | null;
      areaLocality?: string | null;
      city?: string | null;
      state?: string | null;
      pinCode?: string | null;
      latitude?: string | number | null;
      longitude?: string | number | null;
    },
    source: PostAddress['source'],
  ): PostAddress {
    return {
      label,
      addressLine1: fields.addressLine1 ?? null,
      areaLocality: fields.areaLocality ?? null,
      city: fields.city ?? null,
      state: fields.state ?? null,
      pinCode: fields.pinCode ?? null,
      latitude: fields.latitude == null ? null : Number(fields.latitude),
      longitude: fields.longitude == null ? null : Number(fields.longitude),
      source,
    };
  }

  /** A typed address (no Google pick) is pinned here, before the post's transaction, so the
   *  master point saved from it has a pin and gets its geofence. Unmatched, it stays unpinned. */
  private async pinned(address: NewAddressInput): Promise<NewAddressInput> {
    if (address.latitude != null && address.longitude != null) return address;
    const pin = await pinForAddress(this.pinLookup, { ...address, title: address.label });
    return pin ? { ...address, ...pin } : address;
  }

  private async resolvePickup(tenantId: string, pickup: PickupInput): Promise<ResolvedPlace> {
    if (pickup.newAddress) {
      const newAddress = await this.pinned(pickup.newAddress);
      return {
        address: this.toAddress(newAddress.label, newAddress, newAddress.source),
        masterId: null,
        newAddress,
      };
    }
    const point = await this.repository.findLoadingPoint(tenantId, pickup.loadingPointId!);
    if (!point) throw new NotFoundError(`Loading point ${pickup.loadingPointId} not found`);
    return {
      address: this.toAddress(point.title, point, 'master'),
      masterId: point.id,
      newAddress: null,
    };
  }

  private async resolveDrop(
    tenantId: string,
    customer: CustomerEntity | null,
    drop: DropInput,
  ): Promise<ResolvedPlace> {
    if (drop.newAddress) {
      const newAddress = await this.pinned(drop.newAddress);
      return {
        address: this.toAddress(newAddress.label, newAddress, newAddress.source),
        masterId: null,
        newAddress,
      };
    }
    if (drop.customerDeliveryPointId) {
      if (!customer) throw new ValidationError('An unloading point needs a customer');
      const point = await this.repository.findUnloadingPoint(
        tenantId,
        customer.id,
        drop.customerDeliveryPointId,
      );
      if (!point)
        throw new NotFoundError(`Unloading point ${drop.customerDeliveryPointId} not found`);
      return {
        address: this.toAddress(point.location, point, 'master'),
        masterId: point.id,
        newAddress: null,
      };
    }
    if (customer) throw new ValidationError("Pick one of this customer's unloading points");
    const loadingPoint = await this.repository.findLoadingPoint(tenantId, drop.loadingPointId!);
    if (!loadingPoint) throw new NotFoundError(`Location ${drop.loadingPointId} not found`);
    return {
      address: this.toAddress(loadingPoint.title, loadingPoint, 'master'),
      masterId: loadingPoint.id,
      newAddress: null,
    };
  }

  /** PL-10 — "Pickup and drop can't be the same place." Same master row, or same pincode, street
   *  and city for typed addresses. */
  private assertPlacesDiffer(pickup: ResolvedPlace, drop: ResolvedPlace): void {
    const norm = (value: string | null) => (value ?? '').trim().toLowerCase();
    const same =
      (pickup.masterId !== null && pickup.masterId === drop.masterId) ||
      (norm(pickup.address.pinCode) !== '' &&
        norm(pickup.address.pinCode) === norm(drop.address.pinCode) &&
        norm(pickup.address.city) === norm(drop.address.city) &&
        norm(pickup.address.addressLine1 ?? pickup.address.label) ===
          norm(drop.address.addressLine1 ?? drop.address.label));
    if (same) throw new ValidationError("Pickup and drop can't be the same place");
  }

  private async resolveTrucks(
    tenantId: string,
    actorId: string,
    input: PostLoadInput,
    manager: EntityManager,
  ): Promise<{ main: TruckTypeEntity | null; acceptedIds: string[]; labels: string[] }> {
    if (!input.truck) {
      // Own fleet only (the validator requires a truck for the other modes): the vehicle supplies it.
      return { main: null, acceptedIds: [], labels: ['Own truck'] };
    }
    // A pick has no tyre count, so it can stand for more than one truck type (Open 35 T 30 ft is
    // 16 or 18 tyre): the first is the load's truck type, the rest are accepted too.
    const resolve = (pick: TruckPickInput) =>
      this.truckTypeService.findOrCreateFromBodyPick(tenantId, actorId, pick, manager);

    const [main, ...alsoMain] = await resolve(input.truck);
    const accepted: TruckTypeEntity[] = [];
    const accept = (type: TruckTypeEntity) => {
      if (type.id !== main.id && !accepted.some((item) => item.id === type.id)) accepted.push(type);
    };
    alsoMain.forEach(accept);
    for (const pick of input.acceptedTrucks ?? []) (await resolve(pick)).forEach(accept);
    return {
      main,
      acceptedIds: accepted.map((type) => type.id),
      labels: [main.name, ...accepted.map((type) => type.name)],
    };
  }

  /** PL-21 — only a transporter with a Settings → Masters → Contracts contract valid today on this
   *  lane corridor (pickup city + state → drop city + state) for the load's truck type can be
   *  indented. Same match as the picker (CustomerContractService.list); an edit keeps the posting's
   *  own contract (`keepId`) while it still fits. The returned `rate` is per truck: a per-ton contract's
   *  agreed rate times the cargo on each truck. */
  private async assertIndentContract(
    tenantId: string,
    pickup: ResolvedPlace,
    drop: ResolvedPlace,
    input: Pick<PostLoadInput, 'transporterId' | 'weightTonnes' | 'truckCount' | 'truck'>,
    keepId?: string | null,
  ): Promise<{ id: string; transporter: TransporterEntity; rate: string }> {
    const contracts = await this.repository.findMasterContractsOnLane(tenantId, {
      sourceCity: pickup.address.city ?? '',
      sourceState: pickup.address.state ?? '',
      destinationCity: drop.address.city ?? '',
      destinationState: drop.address.state ?? '',
    });
    const today = toIstDateString(new Date());
    // The validator requires a truck for an indent.
    const truck = {
      bodyType: input.truck!.body,
      capacityTons: input.truck!.capacityTons,
      lengthFt: input.truck!.bodyLengthFt,
    };
    const valid = contracts.filter(
      (contract) =>
        contract.transporterId === input.transporterId &&
        contract.validFrom <= today &&
        contract.validTo >= today,
    );
    const match =
      valid.find(
        (contract) =>
          contract.id === keepId &&
          (!contract.truckType || sameTruckType(contract.truckType, truck)),
      ) ?? contractsForTruck(valid, truck, today)[0];
    if (!match) {
      throw new ValidationError(
        'This transporter has no valid contract on this lane for this truck type',
      );
    }
    if (match.transporter.status !== 'active') {
      throw new ConflictError('This transporter is not active');
    }
    let rate = Number(match.agreedRate);
    if (match.billingUnit === 'per_ton') {
      if (!input.weightTonnes) {
        throw new ValidationError('Weight is needed for a per-ton contract');
      }
      rate = rate * (input.weightTonnes / input.truckCount);
    }
    return { id: match.id, transporter: match.transporter, rate: rate.toFixed(2) };
  }

  /** PL-22 — a truck in the workshop, inactive or already on a live load cannot be picked;
   *  expiring papers never block. Expired papers (and an expired driver licence) are checked by
   *  post() afterwards, so the block also raises LS_N_0017. */
  private async assertOwnFleetVehicle(
    tenantId: string,
    vehicleId: string,
    pickedDriverId?: string,
  ): Promise<OwnFleetAssignment> {
    const vehicle = await this.vehicleService.getVehicle(tenantId, vehicleId);
    if (vehicle.status === 'under_maintenance') {
      throw new ConflictError('This truck is in the workshop and cannot be assigned');
    }
    if (vehicle.status !== 'active') throw new ConflictError('This truck is not active');
    if ((await this.repository.listVehicleIdsInWorkshop(tenantId, [vehicleId])).size > 0) {
      throw new ConflictError('This truck is in the workshop and cannot be assigned');
    }
    const operational = vehicle.operationalStatus?.operationalStatus;
    if (operational === 'on_trip' || operational === 'inactive') {
      throw new ConflictError(
        `This truck is ${operational === 'on_trip' ? 'on a trip' : 'inactive'} and cannot be assigned`,
      );
    }
    const active = await this.loadRepository.findActiveByVehicles(tenantId, [vehicleId]);
    if (active.length > 0) {
      throw new ConflictError(`This truck is already on an active load (${active[0].code})`);
    }
    const primaryLink = (vehicle.driverLinks ?? []).find(
      (link) => link.isPrimary && link.status === 'active',
    );

    // The truck's linked driver goes first; a picked driver replaces them. Either way the driver
    // must be idle, and an own-fleet trip always needs one — it is delivered through the driver app.
    const driverId = pickedDriverId ?? primaryLink?.driverId;
    if (!driverId) {
      throw new ValidationError('This truck has no driver linked. Choose an idle driver.');
    }
    const [relation] = await this.repository.listDriverRelationsByDriverIds(tenantId, [driverId]);
    const [busy, withApp] = await Promise.all([
      this.repository.listDriverIdsOnActiveLoads(tenantId, [driverId]),
      this.repository.listDriverIdsWithApp([driverId]),
    ]);
    const reason = driverUnavailableReason(relation, busy.has(driverId), withApp.has(driverId));
    if (reason) {
      throw new ConflictError(
        `${relation?.driver?.fullName ?? 'This driver'} is not available (${reason.replaceAll('_', ' ')}). Choose an idle driver.`,
        { driverId, reason },
      );
    }
    // The licence itself (expiry and class) is checked by post() after the compliance check.
    return {
      defaults: {
        vehicleId: vehicle.id,
        vehicleNumber: vehicle.registrationNumber,
        driverId,
        driverNumber: relation.driver.phoneNumber,
        plannedCapacityTonnes: vehicle.capacityTons ?? '0',
      },
      driverName: relation.driver.fullName,
      driverRelation: relation,
      grossVehicleWeightKg: vehicle.grossVehicleWeightKg,
    };
  }

  /** Own fleet is checked at posting: the driver's licence must be in date and its class must
   *  cover the truck — above 7.5 t GVW a transport licence, up to 7.5 t an LMV licence. Uses the
   *  driver's latest Sarathi check; a truck or licence class that isn't on record isn't held
   *  against the trip. */
  private assertDriverLicenceCoversTruck(
    relation: DriverTenantRelationEntity,
    grossVehicleWeightKg: number | null,
  ): void {
    const driver = relation.driver;
    const name = driver?.fullName ?? 'This driver';
    const expiry = licenceExpiryFailure(driver?.licenseExpiry, istDateOf(new Date()));
    if (expiry) {
      throw new ConflictError(`${name} can't drive this trip: ${expiry}. Choose another driver.`);
    }
    const latest = (driver?.verifications ?? [])
      .filter((verification) => verification.licenseClass)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    const verdict = licenceClassVerdict(grossVehicleWeightKg, latest?.licenseClass, null);
    if (verdict.ok === false) {
      throw new ConflictError(`${name} can't drive this truck: ${verdict.reason}.`, {
        driverId: relation.driverId,
        reason: 'licence_class',
      });
    }
  }

  /** Compliance papers of a truck: `expired` ones make it ineligible for a load, `expiringSoon`
   *  ones (inside the 30-day window) only warn. Undated documents count as valid. */
  paperStatus(documents: { documentType: string; expiryDate: string | null }[]): {
    expired: string[];
    expiringSoon: string[];
  } {
    const withExpiry: readonly string[] = VEHICLE_DOCUMENT_TYPES_WITH_EXPIRY;
    const dated = documents
      .filter((document) => withExpiry.includes(document.documentType))
      .map((document) => ({
        type: document.documentType,
        status: resolveDocumentStatus(document.expiryDate),
      }));
    return {
      expired: dated.filter((d) => d.status === 'expired').map((d) => d.type),
      expiringSoon: dated.filter((d) => d.status === 'expiring_soon').map((d) => d.type),
    };
  }

  // --- Writes ---

  private freightTotal(input: PostLoadInput, rate: string | null): string | null {
    if (rate === null) return null;
    if (input.mode === 'indent') return String(Number(rate) * input.truckCount);
    if (input.price?.basis === 'per_tonne') return String(Number(rate) * (input.weightTonnes ?? 0));
    return String(Number(rate) * input.truckCount);
  }

  private newLoadingPoint(
    tenantId: string,
    actorId: string,
    autoApproved: boolean,
    address: NewAddressInput,
  ): Partial<LoadingPointEntity> {
    return {
      tenantId,
      title: address.label.slice(0, 150),
      addressLine1: (address.addressLine1 ?? address.areaLocality ?? address.label).slice(0, 255),
      areaLocality: address.areaLocality ?? null,
      city: address.city,
      state: address.state,
      pinCode: address.pinCode,
      latitude: address.latitude === undefined ? null : String(address.latitude),
      longitude: address.longitude === undefined ? null : String(address.longitude),
      status: autoApproved ? 'active' : 'pending',
      approvedBy: autoApproved ? actorId : null,
      approvedAt: autoApproved ? new Date() : null,
      createdBy: actorId,
    };
  }

  private async savePickup(
    tenantId: string,
    actorId: string,
    actor: PermissionHolder,
    pickup: ResolvedPlace,
    manager: EntityManager,
  ): Promise<string | null> {
    if (!pickup.newAddress) return pickup.masterId;
    const repo = manager.getRepository(LoadingPointEntity);
    const saved = await repo.save(
      repo.create({
        ...this.newLoadingPoint(
          tenantId,
          actorId,
          // A new pickup follows the Loading Point master's rule: whoever could approve it
          // themselves skips the approval queue.
          hasPermission(actor, MASTERS_APPROVE),
          pickup.newAddress,
        ),
        deletedAt: null,
      }),
    );
    return saved.id;
  }

  /** PL-11 note 2 — a new drop becomes this customer's unloading point; with no customer it is
   *  one of the shipper's own saved locations (loading point master). */
  private async saveDrop(
    tenantId: string,
    actorId: string,
    customer: CustomerEntity | null,
    drop: ResolvedPlace,
    manager: EntityManager,
  ): Promise<{ customerDeliveryPointId: string | null; loadingPointId: string | null }> {
    if (!drop.newAddress) {
      return customer
        ? { customerDeliveryPointId: drop.masterId, loadingPointId: null }
        : { customerDeliveryPointId: null, loadingPointId: drop.masterId };
    }
    if (customer) {
      const repo = manager.getRepository(CustomerDeliveryPointEntity);
      const saved = await repo.save(
        repo.create({
          customerId: customer.id,
          tenantId,
          location: drop.newAddress.label.slice(0, 255),
          addressLine1: drop.newAddress.addressLine1 ?? null,
          areaLocality: drop.newAddress.areaLocality ?? null,
          city: drop.newAddress.city,
          state: drop.newAddress.state,
          pinCode: drop.newAddress.pinCode,
          // The pin, so the new unloading point gets its geofence (it used to be dropped here).
          latitude: drop.newAddress.latitude == null ? null : String(drop.newAddress.latitude),
          longitude: drop.newAddress.longitude == null ? null : String(drop.newAddress.longitude),
          deletedAt: null,
        }),
      );
      return { customerDeliveryPointId: saved.id, loadingPointId: null };
    }
    const repo = manager.getRepository(LoadingPointEntity);
    const saved = await repo.save(
      repo.create({
        ...this.newLoadingPoint(
          tenantId,
          actorId,
          // Deliberately always approved, whoever posts: a drop typed on Post a load must be
          // usable straight away so posting a load is never blocked on a pending address.
          true,
          drop.newAddress,
        ),
        deletedAt: null,
      }),
    );
    return { customerDeliveryPointId: null, loadingPointId: saved.id };
  }

  /** PL-15 — masters first; an unknown name is added to the commodity master on post. */
  private async resolveCommodity(
    tenantId: string,
    actorId: string,
    input: PostLoadInput,
    manager: EntityManager,
  ): Promise<{ id: string | null; name: string }> {
    if (input.commodity.productId) {
      const product = await this.repository.findCommodity(
        tenantId,
        input.commodity.productId,
        manager,
      );
      if (!product) throw new NotFoundError(`Commodity ${input.commodity.productId} not found`);
      return { id: product.id, name: product.productDetails };
    }
    const name = input.commodity.name!.trim();
    const existing = await this.repository.findCommodityByExactName(tenantId, name, manager);
    if (existing) return { id: existing.id, name: existing.productDetails };
    // A commodity typed on Post a load is a new product, usable at once (products have no
    // approval step), so it shows up in the next search.
    const repo = manager.getRepository(ProductEntity);
    const saved = await repo.save(
      repo.create({
        tenantId,
        productDetails: name,
        packaging: input.packaging,
        status: 'active',
        createdBy: actorId,
        deletedAt: null,
      }),
    );
    return { id: saved.id, name: saved.productDetails };
  }

  /**
   * BID-T8 — the shipper's Nudge on a transporter who has not answered a rate request: a factual
   * "rate request still open" reminder on the loads he has no bid on. Only on a market load that
   * asked for quotes, only until bidding closes, up to NUDGE_MAX_COUNT times and at least
   * NUDGE_MIN_GAP_MS apart. Not counted when nothing could be sent.
   */
  async nudgeRecipient(tenantId: string, postingId: string, recipientId: string) {
    try {
      const [posting, recipient] = await Promise.all([
        this.repository.findPostingById(tenantId, postingId),
        this.repository.findRecipient(tenantId, postingId, recipientId),
      ]);
      if (!posting || !recipient)
        throw new NotFoundError('That transporter is not on this posting');
      if (
        recipient.recipientType !== 'transporter' ||
        posting.mode !== 'market_fleet' ||
        posting.priceMode !== 'ask_for_quotes' ||
        !recipient.transporter?.phone
      ) {
        throw new ConflictError('Only a transporter asked for a rate can be nudged');
      }
      if (recipient.replyStatus === 'rejected') {
        throw new ConflictError('This transporter turned the load down');
      }
      const now = new Date();
      const closesAt = bidWindowClosesAt({
        sentAt: posting.createdAt,
        reportingAt: posting.pickupAt,
        extraMinutes: posting.bidWindowExtraMinutes,
      });
      if (now >= closesAt)
        throw new ConflictError('Bidding has closed — there is nothing to nudge');
      if (recipient.nudgeCount >= NUDGE_MAX_COUNT) {
        throw new ConflictError(`Already nudged ${NUDGE_MAX_COUNT} times`);
      }
      if (recipient.lastNudgedAt) {
        const waitMs = recipient.lastNudgedAt.getTime() + NUDGE_MIN_GAP_MS - now.getTime();
        if (waitMs > 0) {
          throw new ConflictError(
            `Nudged just now — try again in ${Math.ceil(waitMs / 60_000)} min`,
          );
        }
      }
      // The loads he has not bid on; a bid on every one means he has answered.
      const loads = await this.repository.listLoadsByPosting(tenantId, postingId);
      const unanswered: LoadEntity[] = [];
      for (const load of loads) {
        const bids = await this.repository.listBidsForLoad(tenantId, load.id);
        const answered = bids.some(
          (bid) =>
            bid.source === 'transporter' &&
            bid.transporterId === recipient.transporterId &&
            effectiveBidStatus(bid, now) !== 'expired',
        );
        if (!answered) unanswered.push(load);
      }
      if (!unanswered.length) throw new ConflictError('This transporter has already given a rate');
      if (!this.notifier.nudge) throw new ConflictError('Nudges are not available right now');
      const queued = await this.notifier.nudge({
        tenantId,
        postingId,
        recipient: {
          recipientId: recipient.id,
          type: 'transporter',
          name: recipient.transporter.name,
          phone: recipient.transporter.phone,
        },
        offer: dispatchOfferOf(posting, unanswered),
        biddingClosesAt: closesAt,
      });
      if (!queued) throw new ConflictError("The nudge couldn't be sent on WhatsApp");
      if (!(await this.repository.recordNudge(tenantId, recipient.id, recipient.nudgeCount, now))) {
        throw new ConflictError('Nudged just now — reload and try again');
      }
      return { nudgeCount: recipient.nudgeCount + 1, lastNudgedAt: now.toISOString() };
    } catch (error) {
      rethrow(error, 'Failed to nudge the transporter');
    }
  }

  // --- After commit ---

  /**
   * PLC-04 — the reporting time, pickup, drop or truck type of a market load changed while bidding
   * is open: bids stay, and everyone asked for a rate who has not turned the load down is told what
   * changed (own transporters here, brokers through the Loadsmart hook). The edit is committed, so
   * a failure is only logged.
   */
  private async tellLoadChanged(
    before: LoadPostingEntity,
    after: LoadPostingEntity,
    loads: LoadEntity[],
  ): Promise<void> {
    if (after.mode !== 'market_fleet') return;
    try {
      const changes = loadChanges(before, after);
      const open = loads.filter(
        (load) => load.status === 'created' || load.status === 'bids_received',
      );
      if (!changes.length || !open.length) return;
      // Never throws for the brokers' side: the transporters are still told.
      await this.hooks
        .onMarketLoadsChanged?.(open, changes)
        .catch((error) =>
          console.warn(`[load-posting] brokers not told about posting ${after.id}`, error),
        );
      const closesAt = bidWindowClosesAt({
        sentAt: after.createdAt,
        reportingAt: after.pickupAt,
        extraMinutes: after.bidWindowExtraMinutes,
      });
      if (new Date() >= closesAt) return;
      const recipients = (await this.repository.listRecipients(after.tenantId, after.id)).flatMap(
        (row) =>
          row.recipientType === 'transporter' &&
          row.replyStatus !== 'rejected' &&
          row.messageStatus !== 'failed' &&
          row.transporter?.phone
            ? [
                {
                  recipientId: row.id,
                  type: 'transporter' as const,
                  name: row.transporter.name,
                  phone: row.transporter.phone,
                },
              ]
            : [],
      );
      if (!recipients.length) return;
      await this.notifier.loadUpdated({
        tenantId: after.tenantId,
        postingId: after.id,
        recipients,
        offer: dispatchOfferOf(after, open),
        changes,
        biddingClosesAt: closesAt,
      });
    } catch (error) {
      console.error(`[load-posting] PLC-04 for posting ${after.id} failed`, error);
    }
  }

  /**
   * Every pickup / drop master point of a posting gets its pin and arrival geofence: one saved
   * from this form (written directly in the post's transaction, so the masters' syncs never ran)
   * and one picked from a master that has none yet. Runs after commit and doesn't fail the post:
   * the load is already posted, so a failure is logged and the point is fenced on its next save
   * or post.
   */
  private async fencePoints(
    tenantId: string,
    posting: Pick<
      LoadPostingEntity,
      'id' | 'pickupLoadingPointId' | 'dropLoadingPointId' | 'dropCustomerDeliveryPointId'
    >,
    actorId: string,
  ): Promise<void> {
    try {
      await this.pointGeofences?.ensure(
        tenantId,
        {
          loadingPointIds: [posting.pickupLoadingPointId, posting.dropLoadingPointId],
          deliveryPointIds: [posting.dropCustomerDeliveryPointId],
        },
        actorId,
      );
    } catch (error) {
      // Deliberately not rethrown: the posting is committed (same rule as dispatch below).
      console.error(`[load-posting] geofences for posting ${posting.id} failed`, error);
    }
  }

  private async dispatch(
    tenantId: string,
    posting: LoadPostingEntity,
    recipients: LoadRecipientEntity[],
    transporters: TransporterEntity[],
    loads: LoadEntity[],
  ): Promise<LoadRecipientEntity[]> {
    if (!recipients.length || !posting.messageText) return recipients;
    try {
      const results = await this.notifier.send({
        tenantId,
        postingId: posting.id,
        text: posting.messageText,
        offer: dispatchOfferOf(posting, loads),
        recipients: recipients.map((recipient) => {
          const transporter = transporters.find((item) => item.id === recipient.transporterId);
          return {
            recipientId: recipient.id,
            type: recipient.recipientType,
            name: transporter?.name ?? 'Loadsmart',
            phone: transporter?.phone ?? null,
          };
        }),
      });
      for (const result of results) {
        const sentAt = result.status === 'sent' ? new Date() : null;
        await this.repository.setRecipientStatus(
          tenantId,
          result.recipientId,
          result.status,
          sentAt,
        );
        const recipient = recipients.find((item) => item.id === result.recipientId);
        if (recipient) {
          recipient.messageStatus = result.status;
          recipient.sentAt = sentAt;
        }
      }
    } catch (error) {
      console.error(`Failed to dispatch posting ${posting.id}`, error);
    }
    return recipients;
  }

  /** "New load assigned" to the driver — same as DispatchPlanningService.notifyAssignedDrivers:
   *  one in-app card always, plus a push to each signed-in device. */
  private async notifyDriver(tenantId: string, loads: LoadEntity[]): Promise<void> {
    const load = loads[0];
    if (!load?.driverId) return;
    try {
      // Re-read with the route relations — the freshly created load carries none.
      const detailed = (await this.loadRepository.findDetailById(tenantId, load.id)) ?? load;
      const owner = await this.fleetOwnerLookup?.(tenantId).catch(() => null);
      const { message, metadata } = driverAssignmentMessage([detailed], owner ?? null);
      await this.driverNotifier.notifyLoadUpdate(tenantId, load.driverId, message, metadata);
    } catch (error) {
      console.error(`Failed to notify driver ${load.driverId} of load ${load.code}`, error);
    }
  }

  private async describeAssignedTruck(
    tenantId: string,
    posting: LoadPostingEntity,
    load: LoadEntity | undefined,
  ): Promise<PostLoadResult['assignedTruck']> {
    if (posting.mode !== 'own_fleet' || !load) return null;
    const [relation] = load.driverId
      ? await this.repository.listDriverRelationsByDriverIds(tenantId, [load.driverId])
      : [];
    return {
      vehicleNumber: load.vehicleNumber,
      driver: {
        id: load.driverId,
        name: relation?.driver?.fullName ?? null,
        phone: load.driverNumber,
      },
    };
  }

  /**
   * Edit everything on a posted load — the same form as posting it — until it receives bids
   * ("bids were given against the original source, destination and price"). The load type and the
   * number of trucks stay; an indent keeps its contract (the lane must still match it); an
   * own-fleet load keeps its truck and driver and can be edited until the trip starts. Every load
   * of the posting changes together. Transporters already sent the load keep it.
   */
  async editPosting(
    tenantId: string,
    actorId: string,
    actor: PermissionHolder,
    postingId: string,
    input: PostLoadInput,
  ): Promise<PostLoadResult> {
    try {
      const posting = await this.repository.findPostingById(tenantId, postingId);
      if (!posting) throw new NotFoundError(`Posting ${postingId} not found`);
      const previous = { ...posting };
      if (input.mode !== posting.mode) {
        throw new ValidationError("The load type can't change — cancel the load and post again");
      }
      if (input.truckCount !== posting.truckCount) {
        throw new ValidationError("The number of trucks can't change — cancel and post again");
      }
      const loads = await this.repository.listLoadsByPosting(tenantId, postingId);
      const stillOpen = (load: LoadEntity) =>
        posting.mode === 'own_fleet'
          ? load.status === 'truck_assigned'
          : load.status === 'created' && !load.awardedBidId;
      if (!loads.every(stillOpen)) {
        throw new ConflictError(
          posting.mode === 'own_fleet'
            ? 'The trip has started — only the area, reporting time and contacts can change now'
            : 'A truck is already awarded — only the area, reporting time and contacts can change now',
        );
      }
      if (
        await this.repository.countBids(
          tenantId,
          loads.map((load) => load.id),
        )
      ) {
        throw new ConflictError(
          'Bids have come in — only the area, reporting time and contacts can change now',
        );
      }
      if (posting.mode === 'own_fleet') {
        if (input.vehicleId && input.vehicleId !== posting.vehicleId) {
          throw new ValidationError("The truck can't change — cancel the load and post again");
        }
        if (input.driverId && input.driverId !== loads[0]?.driverId) {
          throw new ValidationError("The driver can't change here — cancel and post again");
        }
      }

      // No minimum lead here: that is for posting. An edit needs a reporting time still to come and
      // a deliver-by after it (postLoadBody).
      const pickupAt = new Date(input.pickupAt);
      assertReportingAhead(pickupAt);
      const customer = input.customerId
        ? await this.assertCustomerUsable(tenantId, input.customerId)
        : null;
      const pickup = await this.resolvePickup(tenantId, input.pickup);
      const drop = await this.resolveDrop(tenantId, customer, input.drop);
      this.assertPlacesDiffer(pickup, drop);
      let contractRate: string | null = null;
      if (posting.mode === 'indent') {
        const contract = await this.assertIndentContract(
          tenantId,
          pickup,
          drop,
          input,
          posting.contractId,
        );
        if (contract.id !== posting.contractId) {
          throw new ValidationError(
            'This lane and truck type are on a different contract — cancel the indent and post it again',
          );
        }
        contractRate = contract.rate;
      }
      const cargoPerTruck =
        input.weightTonnes === undefined ? null : input.weightTonnes / input.truckCount;

      const updatedLoads = await this.dataSource.transaction(async (manager) => {
        const pickupMasterId = await this.savePickup(tenantId, actorId, actor, pickup, manager);
        const drop2 = await this.saveDrop(tenantId, actorId, customer, drop, manager);
        const commodity = await this.resolveCommodity(tenantId, actorId, input, manager);
        const trucks =
          posting.mode === 'own_fleet'
            ? { main: null, acceptedIds: [], labels: [] }
            : await this.resolveTrucks(tenantId, actorId, input, manager);
        const rate =
          contractRate ?? (input.price?.rate !== undefined ? String(input.price.rate) : null);
        const advance =
          posting.mode === 'own_fleet'
            ? null
            : String(input.advancePercentage ?? DEFAULT_ADVANCE_PERCENTAGE);
        const deliverByAt = input.deliverByAt ? new Date(input.deliverByAt) : null;
        const messageText =
          posting.mode === 'own_fleet'
            ? null
            : buildPostMessage({
                mode: posting.mode,
                loadCodes: loads.map((load) => load.code),
                pickup: pickup.address,
                drop: drop.address,
                pickupAt,
                deliverByAt,
                unloadingAppointment: input.unloadingAppointment ?? null,
                commodityName: commodity.name,
                packaging: input.packaging,
                weightTonnes: input.weightTonnes === undefined ? null : String(input.weightTonnes),
                truckCount: input.truckCount,
                truckLabels: trucks.labels,
                advancePercentage: advance,
                note: input.note ?? null,
                title: input.title || null,
              });
        await this.repository.updatePosting(
          tenantId,
          postingId,
          {
            customerId: customer?.id ?? null,
            pickupLoadingPointId: pickupMasterId,
            pickupAddress: pickup.address,
            dropCustomerDeliveryPointId: drop2.customerDeliveryPointId,
            dropLoadingPointId: drop2.loadingPointId,
            dropAddress: drop.address,
            pickupAt,
            deliverByAt,
            commodityId: commodity.id,
            commodityName: commodity.name,
            packaging: input.packaging,
            weightTonnes: input.weightTonnes === undefined ? null : String(input.weightTonnes),
            cargoValuePerTonne:
              input.cargoValuePerTonne === undefined ? null : String(input.cargoValuePerTonne),
            ...(posting.mode === 'own_fleet'
              ? {}
              : {
                  truckTypeId: trucks.main?.id ?? null,
                  truckLengthFt: input.truck?.bodyLengthFt ?? null,
                  truckPick: input.truck ?? null,
                  acceptedTruckPicks: input.acceptedTrucks ?? [],
                  acceptedTruckTypeIds: trucks.acceptedIds,
                  priceMode: posting.mode === 'market_fleet' ? input.price!.mode : null,
                  priceBasis: posting.mode === 'market_fleet' ? (input.price!.basis ?? null) : null,
                  rate,
                  freightTotal: this.freightTotal(input, rate),
                  advancePercentage: advance,
                  balancePaidBy: input.balancePaidBy ?? posting.balancePaidBy ?? 'shipper',
                }),
            note: input.note ?? null,
            // An edit that leaves ODC out keeps what the posting has.
            isOdc: input.odc ?? posting.isOdc,
            title: input.title || null,
            messageText,
          },
          manager,
        );
        const plannedCapacity = String(
          cargoPerTruck ??
            Number(trucks.main?.capacityTons ?? loads[0]?.plannedCapacityTonnes ?? 0),
        );
        // A new pickup replaces any loading point (and its contact) changed on a load by itself.
        const pickupMoved = pickupMasterId !== posting.pickupLoadingPointId;
        const result: LoadEntity[] = [];
        for (const load of loads) {
          const updated = await this.loadRepository.update(
            tenantId,
            load.id,
            {
              title: input.title || null,
              plannedCapacityTonnes: plannedCapacity,
              ...(pickupMoved
                ? { loadingPointId: null, loadingContactName: null, loadingContactPhone: null }
                : {}),
              // A newly given appointment replaces the load's; without one, what's there stays.
              ...appointmentFields(input.unloadingAppointment, actorId),
              ...(posting.mode === 'own_fleet'
                ? {}
                : {
                    truckTypeId: trucks.main?.id ?? null,
                    feetWheels: input.truck?.bodyLengthFt ?? null,
                    freightType: input.price?.basis === 'per_tonne' ? 'per_ton' : 'flat',
                    expectedRate: rate,
                    ...(posting.mode === 'indent' ? { freightValue: rate } : {}),
                    advancePercentage: advance,
                    balancePercentage: advance === null ? null : String(100 - Number(advance)),
                  }),
              updatedBy: actorId,
            },
            manager,
          );
          if (commodity.id) {
            await manager.getRepository(LoadCargoItemEntity).delete({ tenantId, loadId: load.id });
            await this.loadRepository.createCargoItems(
              [
                {
                  tenantId,
                  loadId: load.id,
                  productId: commodity.id,
                  tonnesPerTruck: plannedCapacity,
                },
              ],
              manager,
            );
          }
          await this.loadActivityService.record(
            tenantId,
            load.id,
            actorId,
            'LOAD_EDITED',
            null,
            null,
            { postingId, full: true },
            manager,
          );
          if (updated) result.push(updated);
        }
        return result;
      });
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_EDITED',
        resourceType: 'load',
        newData: { postingId, full: true, loadCodes: loads.map((load) => load.code) },
      });
      if (posting.mode === 'market_fleet') {
        try {
          await this.hooks.onMarketLoadsEdited?.(updatedLoads, actorId);
        } catch (error) {
          console.warn(`[load-posting] Loadsmart refresh for posting ${postingId} failed`, error);
        }
      }
      const fresh = (await this.repository.findPostingById(tenantId, postingId))!;
      await this.fencePoints(tenantId, fresh, actorId);
      await this.tellLoadChanged(previous, fresh, updatedLoads);
      return { ...(await this.describeExisting(tenantId, fresh)), duplicate: false };
    } catch (error) {
      rethrow(error, 'Failed to edit the load');
    }
  }

  /**
   * What can change once bids are in: the pickup and drop "at an area level (not city level)" and
   * the truck's reporting time. Contacts have their own endpoints (loading contact, unloading
   * details). Every live truck of the posting shares the address and reporting time, so the
   * change applies to all of them — the reporting time until any truck reaches the loading
   * point, the pickup area until any is Loaded, the drop area until any is delivered.
   */
  async editDetails(
    tenantId: string,
    actorId: string,
    postingId: string,
    input: EditPostingDetailsInput,
    /** Who edits — a new pickup address skips the masters' approval queue when they could approve
     *  it (as on Post a load). None (Loadsmart's desk): it is saved pending. */
    actor: PermissionHolder | null = null,
  ): Promise<PostLoadResult> {
    try {
      const posting = await this.repository.findPostingById(tenantId, postingId);
      if (!posting) throw new NotFoundError(`Posting ${postingId} not found`);
      const previous = { ...posting };
      if (Object.values(input).every((value) => value === undefined)) {
        throw new ValidationError('Nothing to change');
      }
      const loads = (await this.repository.listLoadsByPosting(tenantId, postingId)).filter(
        (load) => load.status !== 'cancelled' && load.status !== 'closed',
      );
      if (!loads.length) throw new ConflictError('No live load left on this posting');
      const before = (stages: LoadStatus[], what: string) => {
        const late = loads.find((load) => !stages.includes(load.status));
        if (late)
          throw new ConflictError(
            `${what} can't change once ${late.code} is ${late.status.replace(/_/g, ' ')}`,
          );
      };
      const data: Partial<CreatePostingData> = {};
      if (input.pickupAt) {
        before(
          ['created', 'bids_received', 'truck_assigned', 'in_transit_loading'],
          'The reporting time',
        );
        const pickupAt = new Date(input.pickupAt);
        assertReportingAhead(pickupAt);
        data.pickupAt = pickupAt;
      }
      if (input.deliverByAt) {
        before(
          ['created', 'bids_received', 'truck_assigned', 'in_transit_loading'],
          'The deliver-by time',
        );
        // Bids were given for the posted deliver-by: it changes only when it can't hold any more.
        const reportingAt = data.pickupAt ?? posting.pickupAt;
        const posted = posting.deliverByAt;
        if (!posted || (posted > new Date() && posted > reportingAt)) {
          throw new ValidationError(
            'The deliver-by time changes only when it has passed or the reporting time is after it',
          );
        }
        data.deliverByAt = new Date(input.deliverByAt);
        if (data.deliverByAt <= new Date()) {
          throw new ValidationError('The deliver-by date and time has passed — pick a new one');
        }
      }
      const deliverByAt = data.deliverByAt ?? posting.deliverByAt;
      if (
        (data.pickupAt || data.deliverByAt) &&
        deliverByAt &&
        deliverByAt <= (data.pickupAt ?? posting.pickupAt)
      ) {
        throw new ValidationError('Deliver by must be after the reporting date and time');
      }
      if (input.pickupArea) {
        before([...LOAD_CANCELLABLE_STAGES], 'The pickup address');
        data.pickupAddress = this.areaEdit(posting.pickupAddress, input.pickupArea);
      }
      if (input.dropArea) {
        before(
          [...LOAD_CANCELLABLE_STAGES, 'loaded', 'in_transit_unloading', 'reached_unloading'],
          'The drop address',
        );
        data.dropAddress = this.areaEdit(posting.dropAddress, input.dropArea);
      }
      const points =
        input.pickup || input.drop
          ? await this.editedPoints(tenantId, posting, input, before)
          : null;
      await this.dataSource.transaction(async (manager) => {
        // A new address becomes a master point, as on Post a load, so the load always has an id
        // (and pin) for its pickup and drop — what the load page, driver app and tracking read.
        if (points?.pickup) {
          data.pickupLoadingPointId = await this.savePickup(
            tenantId,
            actorId,
            actor ?? NO_PERMISSIONS,
            points.pickup,
            manager,
          );
          data.pickupAddress = points.pickup.address;
        }
        if (points?.drop) {
          const saved = await this.saveDrop(
            tenantId,
            actorId,
            points.customer,
            points.drop,
            manager,
          );
          data.dropCustomerDeliveryPointId = saved.customerDeliveryPointId;
          data.dropLoadingPointId = saved.loadingPointId;
          data.dropAddress = points.drop.address;
        }
        await this.repository.updatePosting(tenantId, postingId, data, manager);
        // A new pickup replaces any loading point (and its contact) changed on a load by itself, so
        // the posting's point is the one in force everywhere — load page, driver app and tracking.
        const pickupMoved = data.pickupLoadingPointId !== undefined;
        for (const load of loads) {
          await this.loadRepository.update(
            tenantId,
            load.id,
            {
              updatedBy: actorId,
              ...(pickupMoved
                ? { loadingPointId: null, loadingContactName: null, loadingContactPhone: null }
                : {}),
            },
            manager,
          );
          await this.loadActivityService.record(
            tenantId,
            load.id,
            actorId,
            'LOAD_EDITED',
            null,
            null,
            { postingId, fields: Object.keys(data) },
            manager,
          );
        }
      });
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_EDITED',
        resourceType: 'load',
        oldData: {
          postingId,
          pickupAt: posting.pickupAt,
          deliverByAt: posting.deliverByAt,
          pickupLoadingPointId: posting.pickupLoadingPointId,
          pickupAddress: posting.pickupAddress,
          dropCustomerDeliveryPointId: posting.dropCustomerDeliveryPointId,
          dropLoadingPointId: posting.dropLoadingPointId,
          dropAddress: posting.dropAddress,
        },
        newData: { postingId, ...data },
      });
      const fresh = (await this.repository.findPostingById(tenantId, postingId))!;
      // A new point gets its pin and arrival geofence (tracking's arrival at the new place).
      if (points) await this.fencePoints(tenantId, fresh, actorId);
      await this.tellLoadChanged(previous, fresh, loads);
      return { ...(await this.describeExisting(tenantId, fresh)), duplicate: false };
    } catch (error) {
      rethrow(error, 'Failed to edit the load');
    }
  }

  /**
   * Another pickup and/or drop for Edit Load — a saved point or a new address, as on Post a load
   * (saved as a master point by the caller, in its transaction). The city and state never change:
   * the load's lane (bids, rates, contracts) was set for them. Same stage limits as the area edits.
   */
  private async editedPoints(
    tenantId: string,
    posting: LoadPostingEntity,
    input: EditPostingDetailsInput,
    before: (stages: LoadStatus[], what: string) => void,
  ): Promise<{
    pickup: ResolvedPlace | null;
    drop: ResolvedPlace | null;
    customer: CustomerEntity | null;
  }> {
    const assertUsable = (point: { status?: string } | null) => {
      if (point?.status && !['active', 'pending'].includes(point.status)) {
        throw new ConflictError('Only an active loading point can be used');
      }
    };
    const posted = (address: PostAddress, masterId: string | null): ResolvedPlace => ({
      address,
      masterId,
      newAddress: null,
    });
    let pickup: ResolvedPlace | null = null;
    let drop: ResolvedPlace | null = null;
    let customer: CustomerEntity | null = null;

    if (input.pickup) {
      before([...LOAD_CANCELLABLE_STAGES], 'The pickup point');
      if (input.pickup.loadingPointId) {
        assertUsable(await this.repository.findLoadingPoint(tenantId, input.pickup.loadingPointId));
      }
      pickup = await this.resolvePickup(tenantId, input.pickup);
      assertSameCity(pickup, posting.pickupAddress, 'a loading point');
    }
    if (input.drop) {
      before([...LOAD_CANCELLABLE_STAGES, 'loaded', 'in_transit_unloading'], 'The unloading point');
      if (posting.customerId) {
        [customer] = await this.repository.findCustomers(tenantId, [posting.customerId]);
        if (!customer) throw new NotFoundError(`Customer ${posting.customerId} not found`);
      }
      if (input.drop.loadingPointId) {
        assertUsable(await this.repository.findLoadingPoint(tenantId, input.drop.loadingPointId));
      }
      drop = await this.resolveDrop(tenantId, customer, input.drop);
      assertSameCity(drop, posting.dropAddress, 'an unloading point');
    }
    this.assertPlacesDiffer(
      pickup ?? posted(posting.pickupAddress, posting.pickupLoadingPointId),
      drop ??
        posted(
          posting.dropAddress,
          posting.dropCustomerDeliveryPointId ?? posting.dropLoadingPointId,
        ),
    );
    return { pickup, drop, customer };
  }

  /**
   * An area edit on a posted address. Edit Load has one box for the place's text — it shows the
   * first of areaLocality, addressLine1 and label that has a value — and sends the edit as
   * `areaLocality` alone. That text replaces the field the box showed, so the address never reads
   * the old and the new text side by side ("Savitry Greens 2, Savitry Greens 10"). A request that
   * names `addressLine1` too is merged field by field.
   */
  private areaEdit(posted: PostAddress, input: AddressAreaInput): PostAddress {
    const merged: PostAddress = { ...posted, ...this.area(input) };
    if (input.areaLocality === undefined || input.addressLine1 !== undefined) return merged;
    const has = (value: string | null | undefined) => Boolean(value?.trim());
    if (has(posted.areaLocality)) return merged;
    if (has(posted.addressLine1)) {
      return { ...merged, addressLine1: input.areaLocality, areaLocality: null };
    }
    return { ...merged, label: input.areaLocality, areaLocality: null };
  }

  /** Only the area-level parts of an address; blank strings clear nothing. */
  private area(input: AddressAreaInput): Partial<PostAddress> {
    return {
      ...(input.addressLine1 !== undefined ? { addressLine1: input.addressLine1 } : {}),
      ...(input.areaLocality !== undefined ? { areaLocality: input.areaLocality } : {}),
      ...(input.pinCode !== undefined ? { pinCode: input.pinCode } : {}),
      ...(input.latitude !== undefined ? { latitude: input.latitude } : {}),
      ...(input.longitude !== undefined ? { longitude: input.longitude } : {}),
    };
  }

  private async describeExisting(
    tenantId: string,
    posting: LoadPostingEntity,
  ): Promise<PostLoadResult> {
    const loads = await this.repository.listLoadsByPosting(tenantId, posting.id);
    const recipients = await this.repository.listRecipients(tenantId, posting.id);
    return {
      posting,
      loads: loads.map((load) => ({ id: load.id, code: load.code })),
      recipients,
      assignedTruck: await this.describeAssignedTruck(tenantId, posting, loads[0]),
      complianceWarnings: [],
      duplicate: true,
    };
  }
}

/** Short place text for an offer: area or city, with the PIN code when known. */
function placeLabel(address: PostAddress): string {
  const place = address.areaLocality || address.city || address.label;
  return address.pinCode ? `${place} ${address.pinCode}` : place;
}

/** The posting as the structured offer a WhatsApp template needs — no shipper or customer name. */
function dispatchOfferOf(posting: LoadPostingEntity, loads: LoadEntity[]): DispatchOffer {
  return {
    mode: posting.mode,
    priceMode: posting.priceMode,
    rate: posting.rate,
    pickupLabel: placeLabel(posting.pickupAddress),
    dropLabel: posting.dropAddress.city || placeLabel(posting.dropAddress),
    truckLabel: posting.truckLengthFt ? `${posting.truckLengthFt} ft` : 'Truck',
    weightTonnes: posting.weightTonnes,
    pickupAt: posting.pickupAt,
    deliverByAt: posting.deliverByAt,
    goods: posting.commodityName,
    packaging: posting.packaging,
    isOdc: posting.isOdc,
    note: posting.note,
    title: posting.title,
    pickupAddress: posting.pickupAddress,
    dropAddress: posting.dropAddress,
    truckPick: posting.truckPick,
    loads: loads.map((load) => ({ loadId: load.id, loadCode: load.code })),
  };
}
