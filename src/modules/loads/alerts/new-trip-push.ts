import { LoadEntity } from '../entities/load.entity';
import { LoadRepository } from '../core/load.repository';
import { driverAssignmentMessage } from '../utils/driver-assignment-message';
import { DriverTripNotifier } from '../utils/load-alert.interface';
import { LoadStatus } from '../utils/loads.types';

/**
 * LS_N_0128 "New trip" on the driver app for market, indent and Loadsmart loads: the memo was
 * accepted (the load entered Truck assigned) and the load's driver has an account. Own-fleet loads
 * get theirs when they are posted or planned (LoadPostingService / DispatchPlanningService), so
 * they are skipped here. Drivers not on the app get the WhatsApp template from the messaging
 * module instead. A stage hook: never throws.
 */
export function createNewTripPushHook(
  loadRepository: LoadRepository,
  driverNotifier: DriverTripNotifier,
) {
  return async (load: LoadEntity, to: LoadStatus): Promise<void> => {
    const ownFleet = load.route === 'own_fleet' || load.postingType === 'own_fleet';
    if (to !== 'truck_assigned' || ownFleet || !load.driverId) return;
    try {
      const detailed = (await loadRepository.findDetailById(load.tenantId, load.id)) ?? load;
      // The driver isn't the shipper's employee here: no fleet owner to name.
      const { message, metadata } = driverAssignmentMessage([detailed], null);
      await driverNotifier.notifyLoadUpdate(load.tenantId, load.driverId, message, metadata);
    } catch (error) {
      console.warn(`[loads] LS_N_0128 push failed for load ${load.id}`, error);
    }
  };
}
