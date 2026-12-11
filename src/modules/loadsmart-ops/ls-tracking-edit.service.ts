import type { LoadingArrivalService } from '../loads/arrival/loading-arrival.service';
import { ConflictError, NotFoundError, rethrow } from '../../shared/errors';
import type { TrackingClient } from '../../adapters/tracking.client';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import type { LoadRepository } from '../loads/core/load.repository';
import type { LoadService } from '../loads/core/load.service';
import type {
  DriverAccountMatcher,
  createTrackingSourceResolver,
} from '../loads/core/tracking-source.hook';
import type { LoadPostingService } from '../loads/load-posting/load-posting.service';
import type { EditPostingDetailsInput } from '../loads/load-posting/utils/load-posting.interface';
import type { LoadMemoService } from '../loads/memo/load-memo.service';
import type { LoadEventNotifier } from '../notifications/notifications.interface';
import { LoadStatus } from '../loads/utils/loads.types';
import {
  LoadVerificationService,
  truckVerifiedOf,
  vahanFailedError,
} from '../loads/verification/load-verification.service';
import { LoadsmartRepository } from './loadsmart.repository';
import { LsServiceBase } from './ls-base';
import type { BlacklistChecks } from '../blacklist/blacklist.types';

/** Up to which stage Tracking may change the truck (Scope of Work open question 6, default):
 *  until Loaded. A change after that (an accident on the way) is parked. */
export const TRUCK_CHANGE_STAGES: readonly LoadStatus[] = [
  'truck_assigned',
  'in_transit_loading',
  'reached_loading',
  'loaded',
];

/** The driver's number can change while the truck is on the trip, until the drop. */
export const DRIVER_CHANGE_STAGES: readonly LoadStatus[] = [
  ...TRUCK_CHANGE_STAGES,
  'in_transit_unloading',
  'reached_unloading',
];

export interface PersonInput {
  name: string;
  phone: string;
}

/** Tracking's Edit load (Scope of Work §4, change 23): only the loading point and its contact,
 *  and the unloading point and its contact. Rate, route, dates and truck requirement are not
 *  Tracking's; the truck and the driver's number have their own actions. */
export interface TrackingEditLoadInput {
  pickup?: EditPostingDetailsInput['pickup'];
  pickupArea?: EditPostingDetailsInput['pickupArea'];
  drop?: EditPostingDetailsInput['drop'];
  dropArea?: EditPostingDetailsInput['dropArea'];
  loadingContact?: PersonInput;
  unloadingContact?: PersonInput;
}

export interface ChangeDriverInput {
  phone: string;
  /** When the driver is someone else too; kept as it was when not given. */
  name?: string;
}

type SourceResolver = ReturnType<typeof createTrackingSourceResolver>;

/**
 * Tracking's edits on a running Loadsmart load (Scope of Work §4, changes 23–24):
 * - Edit load: the loading / unloading point and their contacts, through the same rules as the
 *   shipper's edits (the posted city stays; a contact changes until the truck gets there);
 * - Change truck: VAHAN checks the new truck; no new load memo — the shipper is told and sees it;
 * - Change driver's number: the SIM consent request and the driver app link go to the new number.
 * The tracking service follows the load by itself: it re-keys the trip when the truck or driver
 * on the load changes (trip watcher, FASTag window).
 */
export class LsTrackingEditService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly loadRepository: Pick<LoadRepository, 'update'>,
    private readonly loadService: Pick<LoadService, 'setLoadingContact' | 'setUnloadingDetails'>,
    private readonly postingService: Pick<LoadPostingService, 'editDetails'>,
    private readonly memoService: Pick<LoadMemoService, 'assertTruckFree'>,
    private readonly verification: Pick<LoadVerificationService, 'verifyTruck'>,
    private readonly trackingClient: Pick<TrackingClient, 'requestSimConsent'>,
    private readonly matchDriverAccount: DriverAccountMatcher,
    private readonly resolveTrackingSource: SourceResolver,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  private onLoadEvent?: LoadEventNotifier;
  private arrivals?: Pick<LoadingArrivalService, 'decideDispute'>;

  /** LS_N_0074 — Tracking's answer on a disputed arrival. */
  setArrivalService(service: Pick<LoadingArrivalService, 'decideDispute'>): void {
    this.arrivals = service;
  }

  /** Confirm the arrival (the truck is at the loading point) or revert it (it is not: the load goes
   *  back to In transit to loading). Clears the Arrival disputed flag either way. */
  async decideArrivalDispute(actorId: string, loadId: string, decision: 'confirm' | 'revert') {
    const { tenantId } = await this.assertWonLoad(loadId);
    if (!this.arrivals) throw new ConflictError('Arrival disputes are not available');
    return this.arrivals.decideDispute(tenantId, actorId, loadId, decision);
  }

  /** LS_N_0102 — tells the shipper when Tracking replaces the driver. */
  setLoadEventNotifier(notifier: LoadEventNotifier): void {
    this.onLoadEvent = notifier;
  }

  async editLoad(actorId: string, loadId: string, input: TrackingEditLoadInput) {
    const sourcing = await this.assertWonLoad(loadId);
    const { tenantId, load } = sourcing;
    const { loadingContact, unloadingContact, ...points } = input;
    let posting: unknown = null;
    if (Object.values(points).some((value) => value !== undefined)) {
      if (!load.postingId) throw new ConflictError('This load has no posting to edit');
      posting = await this.postingService.editDetails(tenantId, actorId, load.postingId, points);
    }
    let latest = null;
    if (loadingContact) {
      latest = await this.loadService.setLoadingContact(tenantId, actorId, loadId, loadingContact);
    }
    if (unloadingContact) {
      // The receiver changes; an appointment already on the load stays.
      latest = await this.loadService.setUnloadingDetails(
        tenantId,
        actorId,
        loadId,
        {
          receiverName: unloadingContact.name,
          receiverPhone: unloadingContact.phone,
          ...(load.unloadingAppointmentId &&
          load.unloadingAppointmentDate &&
          load.unloadingAppointmentSlot
            ? {
                appointmentId: load.unloadingAppointmentId,
                appointmentDate: load.unloadingAppointmentDate,
                appointmentSlot: load.unloadingAppointmentSlot,
              }
            : {}),
        },
        'ls_team',
      );
    }
    return {
      posting,
      contacts: latest
        ? {
            loading: { name: latest.loadingContactName, phone: latest.loadingContactPhone },
            unloading: { name: latest.unloadingContactName, phone: latest.unloadingContactPhone },
          }
        : null,
    };
  }

  /** Super Admin → Blacklist. The truck check is memoService.assertTruckFree's. */
  private blacklist?: BlacklistChecks;

  setBlacklist(blacklist: BlacklistChecks): void {
    this.blacklist = blacklist;
  }

  /** Change truck: the new truck must be free and pass VAHAN (VAHAN unreachable doesn't stop it —
   *  the check runs again later, as for a bid). No new memo; the shipper is notified. */
  async changeTruck(actorId: string, loadId: string, vehicleNumber: string) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const { tenantId, load } = sourcing;
      if (!TRUCK_CHANGE_STAGES.includes(load.status)) {
        throw new ConflictError('The truck can be changed from Truck assigned until Loaded');
      }
      if (load.vehicleNumber === vehicleNumber) {
        throw new ConflictError(`Truck ${vehicleNumber} is already on this load`);
      }
      await this.memoService.assertTruckFree(load, vehicleNumber);
      const check = await this.verification.verifyTruck(tenantId, loadId, vehicleNumber);
      if (check.status === 'failed') throw vahanFailedError(vehicleNumber, check, 'broker');
      const truckVerified = truckVerifiedOf(check);

      const updated = await this.loadRepository.update(tenantId, loadId, {
        vehicleNumber,
        // A market truck has no vehicle master row; the tracking service keys it by number.
        vehicleId: null,
        updatedBy: actorId,
      });
      if (!updated) throw new NotFoundError(`Load ${loadId} not found`);
      if (sourcing.partnerBidId) {
        await this.repository.setPartnerBidTruck(
          sourcing.partnerBidId,
          vehicleNumber,
          truckVerified,
        );
      }
      await this.step(sourcing, actorId, 'tracking_truck_changed', 'LOAD_TRUCK_CHANGED', {
        from: load.vehicleNumber,
        to: vehicleNumber,
        vahan: check.status,
        verificationId: check.id,
      });
      return {
        vehicleNumber,
        previousVehicleNumber: load.vehicleNumber,
        vahan: { status: check.status, failures: check.failures, verificationId: check.id },
        truckVerified,
      };
    } catch (error) {
      rethrow(error, 'Failed to change the truck');
    }
  }

  /** Change the driver's number: the load is linked to the driver's app account when the number
   *  has one, its tracking source is worked out again, the SIM consent request goes to the new
   *  number (tracking ends the old number's request) and the new number gets the trip with the
   *  driver app link. */
  async changeDriver(actorId: string, loadId: string, input: ChangeDriverInput) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const { tenantId, load } = sourcing;
      if (!DRIVER_CHANGE_STAGES.includes(load.status)) {
        throw new ConflictError("The driver's number can be changed until the truck is unloaded");
      }
      if (load.driverNumber === input.phone && (!input.name || input.name === load.driverName)) {
        throw new ConflictError('This number is already on the load');
      }
      await this.blacklist?.assertClear(
        'driver',
        { phones: [input.phone] },
        {
          step: 'driver',
          note: `Named${input.name ? ` as ${input.name}` : ''} on load ${load.code}`,
          loadId,
          actorId,
        },
      );
      const account = await this.matchDriverAccount(input.phone);
      const next = {
        driverNumber: input.phone,
        driverName: input.name ?? account?.fullName ?? load.driverName,
        driverId: account?.id ?? null,
      };
      const trackingSource = await this.resolveTrackingSource({ ...load, ...next });
      const updated = await this.loadRepository.update(tenantId, loadId, {
        ...next,
        ...(trackingSource !== load.trackingSource ? { trackingSource } : {}),
        updatedBy: actorId,
      });
      if (!updated) throw new NotFoundError(`Load ${loadId} not found`);
      await this.step(sourcing, actorId, 'tracking_driver_changed', 'LOAD_DRIVER_PHONE_CHANGED', {
        from: { name: load.driverName, phone: load.driverNumber },
        to: { name: next.driverName, phone: next.driverNumber },
        driverAccountId: next.driverId,
        trackingSource: updated.trackingSource,
      });
      // LS_N_0102: the shipper is told the driver was replaced (best-effort; the change is done).
      try {
        await this.onLoadEvent?.({
          kind: 'driver_changed',
          tenantId,
          loadId,
          vehicleNumber: load.vehicleNumber,
          oldDriverName: load.driverName,
          newDriverName: next.driverName,
          newDriverPhone: next.driverNumber,
          at: this.now(),
        });
      } catch (error) {
        console.warn('Driver changed notice failed', error);
      }
      // The tracking service answers 409 when the load isn't on SIM (app or GPS tracked): nothing
      // to ask then. Its answer is returned so the page can say what happened.
      const consent = await this.trackingClient.requestSimConsent(tenantId, loadId);
      return {
        driver: { name: next.driverName, phone: next.driverNumber, accountId: next.driverId },
        trackingSource: updated.trackingSource,
        simConsent: consent.ok
          ? { requested: true, consent: consent.consent }
          : { requested: false, reason: consent.message, status: consent.status },
      };
    } catch (error) {
      rethrow(error, "Failed to change the driver's number");
    }
  }
}
