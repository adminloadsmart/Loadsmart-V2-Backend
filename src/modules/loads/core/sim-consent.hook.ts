import type { TrackingClient } from '../../../adapters/tracking.client';
import { LoadEntity } from '../entities/load.entity';
import { LoadStatus } from '../utils/loads.types';

/**
 * Stage hook: the shipper accepted the memo (a market, indent or Loadsmart load entered Truck
 * assigned), so the driver's SIM consent is checked with Intugine at once and the request sent
 * when it isn't given. Own-fleet loads have no memo; the tracking service's tick asks those.
 *
 * Runs after createTrackingSourceHook: tracking reads the saved source itself and answers 409 when
 * the load isn't on SIM. Deliberately not awaited: accepting the memo never waits on Intugine. If
 * the call fails, tracking's 5-minute tick asks instead.
 */
export function createSimConsentHook(tracking: Pick<TrackingClient, 'requestSimConsent'>) {
  return async (load: LoadEntity, to: LoadStatus): Promise<void> => {
    const ownFleet = load.route === 'own_fleet' || load.postingType === 'own_fleet';
    if (to !== 'truck_assigned' || ownFleet || !load.driverNumber) return;
    void tracking
      .requestSimConsent(load.tenantId, load.id)
      .then((result) => {
        if (!result.ok && result.status !== 409) {
          console.warn(`[loads] SIM consent not asked for load ${load.id}: ${result.message}`);
        }
      })
      .catch((error: unknown) =>
        console.warn(`[loads] SIM consent request failed for load ${load.id}`, error),
      );
  };
}
