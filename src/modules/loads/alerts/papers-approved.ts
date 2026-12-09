import { LoadRepository } from '../core/load.repository';
import { LoadEntity } from '../entities/load.entity';
import { DriverTripNotifier } from '../utils/load-alert.interface';
import { LoadPartyNotifier } from '../utils/load-party-notifier.interface';
import { LoadStatus } from '../utils/loads.types';
import { deliveryPointDetailsOf } from '../utils/delivery-point-details';
import { isLoadsmartLoad } from '../utils/load-stages';

/**
 * LS_N_0130 "Papers approved" — Tracking approved the loading papers on a Loadsmart load (it
 * entered Loaded), so the driver may leave. The driver's app gets a push (Get directions opens the
 * unloading location); a driver not on the app gets the WhatsApp template (messaging decides, from
 * the party notice). Once per load: the stage is entered once. Never throws: the stage move is
 * already done.
 */
export class PapersApprovedNotifier {
  private notifyParties?: LoadPartyNotifier;

  constructor(
    private readonly loadRepository: LoadRepository,
    private readonly driverNotifier: DriverTripNotifier,
  ) {}

  /** The WhatsApp side (messaging's load notices) — set once the messaging module exists. */
  setPartyNotifier(notifier: LoadPartyNotifier): void {
    this.notifyParties = notifier;
  }

  /** A loads stage hook. */
  readonly onStageEntered = async (load: LoadEntity, to: LoadStatus): Promise<void> => {
    if (to !== 'loaded') return;
    try {
      const detailed = await this.loadRepository.findDetailById(load.tenantId, load.id);
      if (!detailed || !isLoadsmartLoad(detailed) || !detailed.driverNumber) return;
      const details = deliveryPointDetailsOf(detailed);
      if (detailed.driverId) {
        await this.driverNotifier.notifyLoadUpdate(
          detailed.tenantId,
          detailed.driverId,
          {
            type: 'driver.trip.papers_approved',
            params: {
              loadId: detailed.id,
              loadCode: detailed.code,
              destination: details.unloadingPoint,
            },
          },
          // The app's Get directions button.
          { loadIds: [detailed.id], directionsUrl: details.directionsUrl },
        );
      }
      await this.notifyParties?.({
        kind: 'papers_approved',
        tenantId: detailed.tenantId,
        loadId: detailed.id,
        details,
      });
    } catch (error) {
      console.warn(`[loads] LS_N_0130 for load ${load.id} failed`, error);
    }
  };
}
