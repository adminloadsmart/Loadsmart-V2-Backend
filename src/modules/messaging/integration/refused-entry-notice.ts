import { AppError } from '../../../shared/errors/AppError';
import { NAME_DRIVER_REFUSALS } from '../../loads/memo/load-memo.constants';
import { VAHAN_FAILED_REASON } from '../../loads/verification/verification.constants';
import { OutboundMessageService } from '../outbound/outbound-message.service';
import {
  BID_RETRY_VARIABLE,
  MESSAGING_ACTORS,
  TEMPLATE_VALUE_NOT_GIVEN,
} from '../messaging.constants';
import { RecipientLoadContext } from '../router/reply-router.ports';
import { LoadNoticeStore } from './load-notices.interface';

/** A truck or driver the load refused to take. */
export interface RefusedEntry {
  kind: 'truck' | 'driver';
  issue: string;
  vehicleNumber: string | null;
  driverName: string | null;
}

/** Tells the sender of a refused truck / driver with LS_N_0108 / LS_N_0108B. */
export interface RefusedEntryGateway {
  /** `bidRetry` (BID_RETRY_VARIABLE) when the sender doesn't hold the load yet: Send new truck
   *  then repeats the bid / acceptance instead of replacing the load's truck. False when there is
   *  nobody to send to. */
  send(context: RecipientLoadContext, entry: RefusedEntry, bidRetry?: string): Promise<boolean>;
}

/** The refused truck / driver behind an error; null for any other error. */
export function refusedEntryOf(error: AppError): RefusedEntry | null {
  const details = error.details as
    | { reason?: string; vehicleNumber?: string; driverName?: string; failures?: string[] }
    | null
    | undefined;
  const refused = {
    vehicleNumber: details?.vehicleNumber ?? null,
    driverName: details?.driverName ?? null,
  };
  switch (details?.reason) {
    case NAME_DRIVER_REFUSALS.vehicleInUse:
      return { ...refused, kind: 'truck', issue: 'It is already on another active trip' };
    case VAHAN_FAILED_REASON:
      return {
        ...refused,
        kind: 'truck',
        issue: details.failures?.join('; ') || 'the truck failed its check',
      };
    case NAME_DRIVER_REFUSALS.driverConflict:
      return {
        ...refused,
        kind: 'driver',
        issue: "The licence and mobile number don't match our driver records",
      };
    default:
      return null;
  }
}

export class RefusedEntryNotice implements RefusedEntryGateway {
  constructor(
    private readonly store: Pick<LoadNoticeStore, 'findLoad' | 'findTransporter' | 'findPartner'>,
    private readonly outbound: Pick<OutboundMessageService, 'sendTemplate'>,
  ) {}

  async send(
    context: RecipientLoadContext,
    entry: RefusedEntry,
    bidRetry?: string,
  ): Promise<boolean> {
    const { tenantId, loadId, recipientKind, recipientRefId } = context;
    if (!tenantId || !loadId) return false;
    if (recipientKind !== 'transporter' && recipientKind !== 'partner') return false;
    const notice = await this.store.findLoad(tenantId, loadId);
    const contact =
      recipientKind === 'partner'
        ? await this.store.findPartner(recipientRefId)
        : await this.store.findTransporter(tenantId, recipientRefId);
    if (!notice || !contact) return false;
    await this.outbound.sendTemplate({
      tenantId,
      loadId,
      loadRef: notice.load.code,
      recipient: {
        kind: recipientKind,
        refId: contact.id,
        name: contact.name,
        phone: contact.phone,
      },
      templateKey: entry.kind === 'truck' ? 'LS_N_0108' : 'LS_N_0108B',
      variables: {
        from_area: notice.origin,
        to_area: notice.destination,
        vehicle_no: entry.vehicleNumber || notice.load.vehicleNumber || TEMPLATE_VALUE_NOT_GIVEN,
        ...(entry.kind === 'driver'
          ? { driver_name: entry.driverName || TEMPLATE_VALUE_NOT_GIVEN }
          : {}),
        check_issue: entry.issue,
        ...(bidRetry ? { [BID_RETRY_VARIABLE]: bidRetry } : {}),
      },
      actor: MESSAGING_ACTORS.loadNotices,
    });
    return true;
  }
}
