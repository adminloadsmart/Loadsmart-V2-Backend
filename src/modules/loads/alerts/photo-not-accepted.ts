import { LoadRepository } from '../core/load.repository';
import { LoadDocumentEntity } from '../documents/load-document.entity';
import { DRIVER_DOCUMENT_SOURCES, POD_DOCUMENT_TYPES } from '../documents/load-document.types';
import { DriverTripNotifier } from '../utils/load-alert.interface';
import { LoadPartyNotifier } from '../utils/load-party-notifier.interface';

/**
 * LS_N_0129 "Photo not accepted" — Tracking (or the shipper) rejected a paper the driver sent
 * (driver app or WhatsApp) or the POD. The driver's app gets a push ("Send the {doc} again"); a
 * driver not on the app gets the WhatsApp template (messaging decides, from the party notice).
 * One per rejection. A paper the shipper uploaded from the web doesn't message the driver
 * (user, 2 Dec). Never throws: the rejection itself is already saved.
 */
export class PhotoRejectionNotifier {
  private notifyParties?: LoadPartyNotifier;

  constructor(
    private readonly loadRepository: LoadRepository,
    private readonly driverNotifier: DriverTripNotifier,
  ) {}

  /** The WhatsApp side (messaging's load notices) — set once the messaging module exists. */
  setPartyNotifier(notifier: LoadPartyNotifier): void {
    this.notifyParties = notifier;
  }

  readonly onRejected = async (
    tenantId: string,
    document: LoadDocumentEntity,
    reason: string,
  ): Promise<void> => {
    try {
      const pod = POD_DOCUMENT_TYPES.includes(document.docType);
      if (!pod && !DRIVER_DOCUMENT_SOURCES.includes(document.source)) return;
      const load = await this.loadRepository.findById(tenantId, document.loadId);
      if (!load) return;
      if (load.driverId) {
        await this.driverNotifier.notifyTripReminder(
          tenantId,
          load.driverId,
          {
            type: 'driver.trip.document_rejected',
            params: {
              loadId: load.id,
              loadCode: load.code,
              docType: document.docType,
              rejectReason: reason,
            },
          },
          { loadId: load.id },
        );
      }
      await this.notifyParties?.({
        kind: 'document_rejected',
        tenantId,
        loadId: load.id,
        documentId: document.id,
        docType: document.docType,
        reason,
      });
    } catch (error) {
      console.warn(`[loads] LS_N_0129 for document ${document.id} failed`, error);
    }
  };
}
