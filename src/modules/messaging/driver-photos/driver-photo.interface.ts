import type {
  WhatsappResubmission,
  WhatsappResubmissionResult,
} from '../../loads/documents/load-document.types';

/** The loads side of a driver's photo reply (WhatsappResubmissionService). */
export interface DriverDocumentGateway {
  /** The load still waits for the driver to resend a rejected document (LS_N_0129). */
  isWaiting(tenantId: string, loadId: string): Promise<boolean>;
  /** Saves the photo as the rejected document's next version. */
  resubmit(input: WhatsappResubmission): Promise<WhatsappResubmissionResult>;
}

/** A load whose driver has this phone number. */
export interface DriverPhoneLoad {
  tenantId: string;
  loadId: string;
  loadCode: string;
  /** The recipient id LS_N_0129 was logged under: the driver's account, else the number. */
  recipientRefId: string;
  /** "Ludhiana to Bhiwandi" for the load picker; the code when unknown. */
  laneLabel: string;
}

/** The reads behind a driver's photo reply. */
export interface DriverPhotoStore {
  /** The driver's loads still on the road (papers or POD can be asked for), by phone number. */
  findLoadsForPhone(phone: string): Promise<DriverPhoneLoad[]>;
  /** The variables a message of ours was sent with (LS_N_0129's document_id). */
  findMessageVariables(messageLogId: string): Promise<Record<string, unknown> | null>;
}
