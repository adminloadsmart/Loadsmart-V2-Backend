import { ConflictError, ValidationError, rethrow } from '../../shared/errors';
import { TrackingClient } from '../../adapters/tracking.client';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadRepository } from '../loads/core/load.repository';
import { LoadEntity } from '../loads/entities/load.entity';
import { LoadStatus, ManualEtaTarget, ManualLocation } from '../loads/utils/loads.types';
import type { PlacesService } from '../places/places.service';
import { LoadsmartRepository } from './loadsmart.repository';
import { LsServiceBase } from './ls-base';

/** The ETA to the loading point is Tracking's to enter until the truck reaches it. */
const BEFORE_LOADING_POINT: readonly LoadStatus[] = ['truck_assigned', 'in_transit_loading'];
/** The ETA to the drop, until the truck reaches it. */
const BEFORE_DROP: readonly LoadStatus[] = [
  ...BEFORE_LOADING_POINT,
  'reached_loading',
  'loaded',
  'in_transit_unloading',
];
/** The truck's location can be entered from Truck assigned until the drop. */
const LOCATION_STAGES: readonly LoadStatus[] = [...BEFORE_DROP, 'reached_unloading'];

export interface SetEtaInput {
  etaAt: Date;
  target: ManualEtaTarget;
}

export interface UpdateLocationInput {
  /** A Google Places pick from GET /places/search. */
  placeId: string;
  sessionToken?: string;
}

/** "Mumbai Highway Dhaba, Nashik" — the place's name and town, else Google's address. */
export function placeLabel(details: {
  name: string | null;
  city: string | null;
  formattedAddress: string | null;
}): string | null {
  const named = [details.name, details.city].filter(Boolean);
  const unique = [...new Set(named)];
  return unique.length ? unique.join(', ') : details.formattedAddress;
}

export function manualEtaView(
  load: Pick<
    LoadEntity,
    'status' | 'manualEtaAt' | 'manualEtaTarget' | 'manualEtaSetAt' | 'manualEtaSetBy'
  >,
) {
  if (!load.manualEtaAt || !load.manualEtaTarget) return null;
  const applies =
    load.manualEtaTarget === 'loading'
      ? BEFORE_LOADING_POINT.includes(load.status)
      : BEFORE_DROP.includes(load.status);
  if (!applies) return null;
  return {
    etaAt: load.manualEtaAt,
    target: load.manualEtaTarget,
    setAt: load.manualEtaSetAt,
    setBy: load.manualEtaSetBy,
  };
}

/**
 * Tracking's hand entries after a call with the driver (Scope of Work §4–5): the ETA, the truck's
 * location (one Google Places search), and the address of the latest position — looked up only
 * when someone clicks refresh, because every lookup costs money. The ETA and location are kept on
 * the load, where the tracking service reads them for the shipper portal; every entry is a step
 * in the load's activity.
 */
export class LsTrackingLocationService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly loadRepository: Pick<LoadRepository, 'update'>,
    private readonly places: Pick<PlacesService, 'getDetails'>,
    private readonly trackingClient: Pick<TrackingClient, 'getTrip'>,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  async setEta(actorId: string, loadId: string, input: SetEtaInput) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const { status } = sourcing.load;
      const open = input.target === 'loading' ? BEFORE_LOADING_POINT : BEFORE_DROP;
      if (!open.includes(status)) {
        throw new ConflictError(
          input.target === 'loading'
            ? 'The truck has already reached the loading point'
            : 'The truck has already reached the drop',
        );
      }
      const now = this.now();
      if (input.etaAt.getTime() <= now.getTime()) {
        throw new ValidationError('The ETA must be in the future');
      }
      const updated = await this.loadRepository.update(sourcing.tenantId, loadId, {
        manualEtaAt: input.etaAt,
        manualEtaTarget: input.target,
        manualEtaSetBy: actorId,
        manualEtaSetAt: now,
        updatedBy: actorId,
      });
      await this.step(sourcing, actorId, 'tracking_eta_entered', 'LOAD_STATUS_UPDATED', {
        etaAt: input.etaAt.toISOString(),
        target: input.target,
        previous: sourcing.load.manualEtaAt?.toISOString() ?? null,
      });
      return updated ? manualEtaView(updated) : null;
    } catch (error) {
      rethrow(error, 'Failed to save the ETA');
    }
  }

  async updateLocation(actorId: string, loadId: string, input: UpdateLocationInput) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      if (!LOCATION_STAGES.includes(sourcing.load.status)) {
        throw new ConflictError('The location is entered from Truck assigned until the drop');
      }
      const details = await this.places.getDetails(input.placeId, input.sessionToken);
      const label = placeLabel(details);
      if (details.lat === null || details.lng === null || !label) {
        throw new ValidationError('This place has no location; pick another');
      }
      const location: ManualLocation = {
        lat: details.lat,
        lng: details.lng,
        label,
        placeId: details.placeId,
        setBy: actorId,
        setAt: this.now().toISOString(),
      };
      await this.loadRepository.update(sourcing.tenantId, loadId, {
        manualLocation: location,
        updatedBy: actorId,
      });
      await this.step(sourcing, actorId, 'tracking_location_entered', 'LOAD_STATUS_UPDATED', {
        label,
        lat: location.lat,
        lng: location.lng,
        placeId: location.placeId,
      });
      return location;
    } catch (error) {
      rethrow(error, 'Failed to save the location');
    }
  }

  /** "Refresh": the latest position with its address. Tracking's device position when it has one
   *  newer than the hand-entered location (the address is looked up now), else the entered place. */
  async refreshAddress(loadId: string) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const manual = sourcing.load.manualLocation;
      const { position } = await this.trackingClient.getTrip(sourcing.tenantId, loadId, {
        address: true,
      });
      if (position && (!manual || position.recordedAt.getTime() >= Date.parse(manual.setAt))) {
        return {
          source: 'tracking' as const,
          lat: position.lat,
          lng: position.lng,
          recordedAt: position.recordedAt,
          address: position.placeName,
          stale: position.stale,
        };
      }
      if (manual) {
        return {
          source: 'manual' as const,
          lat: manual.lat,
          lng: manual.lng,
          recordedAt: new Date(manual.setAt),
          address: manual.label,
          stale: false,
        };
      }
      return null;
    } catch (error) {
      rethrow(error, 'Failed to fetch the address');
    }
  }
}
