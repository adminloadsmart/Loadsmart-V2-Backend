import { LoadRepository } from '../core/load.repository';
import { LoadEntity } from '../entities/load.entity';
import { DriverTripNotifier } from '../utils/load-alert.interface';
import { LoadStatus } from '../utils/loads.types';
import { LoadPartyNotifier } from '../utils/load-party-notifier.interface';
import { deliveryPointDetailsOf } from '../utils/delivery-point-details';

/**
 * LS_N_0131 "Delivery point" — the driver is told where to unload, who receives and the slot: on
 * entering In-transit for unloading when a receiver or appointment is already on the load, and on
 * every save of them after that (user, 3 Dec). The driver's app gets a push (Get directions); a
 * driver not on the app gets the WhatsApp template (messaging decides, from the party notice).
 * Never throws: the save or the stage move is already done.
 */
export class DeliveryPointNotifier {
  private notifyParties?: LoadPartyNotifier;

  constructor(
    private readonly loadRepository: LoadRepository,
    private readonly driverNotifier: DriverTripNotifier,
  ) {}

  /** The WhatsApp side (messaging's load notices) — set once the messaging module exists. */
  setPartyNotifier(notifier: LoadPartyNotifier): void {
    this.notifyParties = notifier;
  }

  /** A loads stage hook: the load entered In-transit for unloading. */
  readonly onStageEntered = async (load: LoadEntity, to: LoadStatus): Promise<void> => {
    if (to === 'in_transit_unloading') await this.notify(load.tenantId, load.id);
  };

  /** The receiver or appointment was saved (LoadService.setUnloadingDetails). */
  readonly onDetailsSaved = (tenantId: string, loadId: string): Promise<void> =>
    this.notify(tenantId, loadId);

  private async notify(tenantId: string, loadId: string): Promise<void> {
    try {
      const load = await this.loadRepository.findDetailById(tenantId, loadId);
      if (!load || load.status !== 'in_transit_unloading' || !load.driverNumber) return;
      if (!load.unloadingContactPhone && !load.unloadingAppointmentId) return;
      const details = deliveryPointDetailsOf(load);
      if (load.driverId) {
        await this.driverNotifier.notifyLoadUpdate(
          tenantId,
          load.driverId,
          {
            type: 'driver.trip.delivery_point',
            params: {
              loadId: load.id,
              loadCode: load.code,
              unloadingPoint: details.unloadingPoint,
              receiverName: details.receiverName,
              receiverPhone: details.receiverPhone,
              slot: details.slot,
            },
          },
          // The app's Get directions button.
          { loadIds: [load.id], directionsUrl: details.directionsUrl },
        );
      }
      await this.notifyParties?.({ kind: 'delivery_point', tenantId, loadId, details });
    } catch (error) {
      console.warn(`[loads] LS_N_0131 for load ${loadId} failed`, error);
    }
  }
}
