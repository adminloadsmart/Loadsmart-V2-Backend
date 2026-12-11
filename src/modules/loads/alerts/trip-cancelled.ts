import { LoadRepository } from '../core/load.repository';
import { LoadEntity } from '../entities/load.entity';
import { DriverTripNotifier } from '../utils/load-alert.interface';
import { LoadPartyNotifier } from '../utils/load-party-notifier.interface';
import { ON_ROAD_LOAD_STATUSES } from '../utils/loads.types';
import { newTripDetailsOf } from '../utils/new-trip-details';

/**
 * LS_N_0133 "Trip cancelled" — the shipper cancelled the load, or the truck was cancelled, while a
 * driver was on it, from Truck assigned onwards. The driver's app gets a push; a driver not on the app gets the WhatsApp
 * template (messaging decides, from the party notice). Called with the load as it was BEFORE the
 * cancel, since a truck cancel clears the driver. Never throws: the cancel is already saved.
 */
export class TripCancelledNotifier {
  private notifyParties?: LoadPartyNotifier;

  constructor(
    private readonly loadRepository: LoadRepository,
    private readonly driverNotifier: DriverTripNotifier,
  ) {}

  /** The WhatsApp side (messaging's load notices) — set once the messaging module exists. */
  setPartyNotifier(notifier: LoadPartyNotifier): void {
    this.notifyParties = notifier;
  }

  readonly onTripCancelled = async (load: LoadEntity): Promise<void> => {
    try {
      // Stages 3–6 only: before the memo is accepted the driver was never told of a trip
      // (LS_N_0128 "New trip" follows the memo), so there is nothing to call off.
      if (!load.driverNumber || !ON_ROAD_LOAD_STATUSES.includes(load.status)) return;
      if (load.driverId) {
        // The loading point comes from the load's origin relations, which the cancel keeps.
        const detailed = await this.loadRepository.findDetailById(load.tenantId, load.id);
        await this.driverNotifier.notifyTripReminder(
          load.tenantId,
          load.driverId,
          {
            type: 'driver.trip.cancelled',
            params: {
              loadId: load.id,
              loadCode: load.code,
              vehicleNumber: load.vehicleNumber,
              loadingPoint: detailed ? newTripDetailsOf(detailed).loadingPoint : null,
            },
          },
          { loadId: load.id },
        );
      }
      await this.notifyParties?.({
        kind: 'trip_cancelled',
        tenantId: load.tenantId,
        loadId: load.id,
        trip: {
          driverId: load.driverId,
          driverName: load.driverName,
          driverPhone: load.driverNumber,
          vehicleNumber: load.vehicleNumber,
        },
      });
    } catch (error) {
      console.warn(`[loads] LS_N_0133 for load ${load.id} failed`, error);
    }
  };
}
