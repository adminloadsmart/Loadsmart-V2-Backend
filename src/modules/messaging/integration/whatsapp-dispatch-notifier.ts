import {
  DispatchMessage,
  DispatchOffer,
  DispatchResult,
  LoadDispatchNotifier,
  NudgeMessage,
} from '../../loads/load-posting/load-dispatch-notifier';
import { bidWindowClosesAt } from '../../loads/bids/bid-rules';
import { MessageStatus } from '../../loads/load-posting/utils/load-posting.types';
import { OutboundMessageService, OutboundResult } from '../outbound/outbound-message.service';
import { TemplateKey, renderTemplateBody } from '../templates/template-registry';
import {
  formatFullAddress,
  formatOdc,
  formatPackaging,
  formatReportingTime,
  formatRupees,
  formatShipperNote,
  formatTruckType,
} from './offer-formatting';
import {
  MESSAGING_ACTORS,
  SHIPPER_NAME_FALLBACK,
  TEMPLATE_VALUE_NOT_GIVEN,
} from '../messaging.constants';

/** Used when the shipper's company has no name on file yet. */

type OfferSender = Pick<OutboundMessageService, 'sendOffer'>;

/** The shipper company's name, shown to its own transporters ("New load from {{shipper_name}}").
 *  Transporters on own routes see it: the shipper is their customer (catalog copy rules). */
export interface ShipperNameLookup {
  nameOf(tenantId: string): Promise<string | null>;
}

/** Which catalog template a posting goes out as (load-flow notifications): a market post with a
 *  price → LS_N_0119 (Accept / Negotiate / Reject); asking for quotes → BID-T1 v2 (Give rate form /
 *  Reject; the approved v1 goes out until v2 is approved, spec C21); an indent → LS_N_0120 v2 (truck needed at the agreed freight; Accept
 *  form / Reject), which goes out as the approved v1 until v2 is approved (spec C21). Own fleet
 *  goes to no transporter. */
export function offerTemplateFor(
  offer: DispatchOffer,
): { templateKey: TemplateKey; priceVariable: 'price' | 'agreed_freight' | null } | null {
  if (offer.mode === 'indent')
    return { templateKey: 'LS_N_0120_V2', priceVariable: 'agreed_freight' };
  if (offer.mode !== 'market_fleet') return null;
  if (offer.priceMode === 'set_target' && offer.rate)
    return { templateKey: 'LS_N_0119', priceVariable: 'price' };
  return { templateKey: 'BID_T1_V2', priceVariable: null };
}

/**
 * Posts a load to the shipper's transporters on WhatsApp: one offer per load (so each reply names
 * one load). Every send is logged in message_log first, then queued — so a recipient is `pending`
 * here, never `sent`; a suppressed send (template not approved, no phone…) is `failed`. Never
 * throws for a delivery problem (LoadDispatchNotifier contract).
 */
export class WhatsappDispatchNotifier implements LoadDispatchNotifier {
  constructor(
    private readonly outbound: OfferSender,
    private readonly shipperNames: ShipperNameLookup,
  ) {}

  async send(message: DispatchMessage): Promise<DispatchResult[]> {
    const offer = message.offer;
    const template = offer ? offerTemplateFor(offer) : null;
    const shipperName =
      offer && template
        ? ((await this.shipperNames.nameOf(message.tenantId).catch(() => null)) ??
          SHIPPER_NAME_FALLBACK)
        : SHIPPER_NAME_FALLBACK;
    return Promise.all(
      message.recipients.map(async (recipient): Promise<DispatchResult> => {
        // Loadsmart is reached through the ops console, not WhatsApp.
        if (recipient.type !== 'transporter')
          return { recipientId: recipient.recipientId, status: 'pending' };
        if (!recipient.phone || !offer || !template)
          return { recipientId: recipient.recipientId, status: 'failed' };
        const statuses: MessageStatus[] = [];
        for (const load of offer.loads) {
          statuses.push(await this.sendOne(message, offer, template, shipperName, recipient, load));
        }
        return {
          recipientId: recipient.recipientId,
          status: statuses.every((status) => status === 'failed') ? 'failed' : 'pending',
        };
      }),
    );
  }

  /** BID-T8 — one reminder per load the transporter has not bid on. A session message when he
   *  wrote to us in the last 24 hours, else the template (OutboundMessageService decides). */
  async nudge(message: NudgeMessage): Promise<boolean> {
    const { recipient, offer } = message;
    if (!recipient.phone) return false;
    const closeTime = formatReportingTime(message.biddingClosesAt);
    let queued = false;
    for (const load of offer.loads) {
      const variables: Record<string, string> = {
        load_ref: load.loadCode,
        origin: offer.pickupLabel,
        destination: offer.dropLabel,
        close_time: closeTime,
      };
      try {
        const result = await this.outbound.sendOffer({
          tenantId: message.tenantId,
          loadId: load.loadId,
          loadRef: load.loadCode,
          recipient: {
            kind: 'transporter',
            refId: recipient.recipientId,
            name: recipient.name,
            phone: recipient.phone,
          },
          templateKey: 'BID_T8',
          variables,
          actor: MESSAGING_ACTORS.loadPosting,
          sessionBodyText: renderTemplateBody('BID_T8', variables),
        });
        if (result.status === 'queued') queued = true;
      } catch (error) {
        console.error(
          `[messaging] nudge ${load.loadCode} to ${recipient.recipientId} failed`,
          error,
        );
      }
    }
    return queued;
  }

  private async sendOne(
    message: DispatchMessage,
    offer: DispatchOffer,
    template: NonNullable<ReturnType<typeof offerTemplateFor>>,
    shipperName: string,
    recipient: DispatchMessage['recipients'][number],
    load: DispatchOffer['loads'][number],
  ): Promise<MessageStatus> {
    const reportingTime = formatReportingTime(offer.pickupAt);
    const variables: Record<string, string> = {
      shipper_name: shipperName,
      origin: offer.pickupLabel,
      destination: offer.dropLabel,
      truck_type: offer.truckLabel,
      reporting_time: reportingTime,
    };
    if (offer.mode === 'market_fleet' && !template.priceVariable)
      Object.assign(variables, rateRequestVariablesOf(offer, load, shipperName));
    if (template.priceVariable && offer.rate)
      variables[template.priceVariable] = formatRupees(offer.rate);
    if (offer.mode === 'indent') Object.assign(variables, truckNeededVariablesOf(offer));
    const priceText = template.priceVariable && offer.rate ? ` · ₹${formatRupees(offer.rate)}` : '';
    try {
      const result: OutboundResult = await this.outbound.sendOffer({
        tenantId: message.tenantId,
        loadId: load.loadId,
        loadRef: load.loadCode,
        recipient: {
          kind: 'transporter',
          refId: recipient.recipientId,
          name: recipient.name,
          phone: recipient.phone!,
        },
        templateKey: template.templateKey,
        variables,
        actor: MESSAGING_ACTORS.loadPosting,
        sessionBodyText:
          offer.mode === 'indent' || !template.priceVariable
            ? renderTemplateBody(template.templateKey, variables)
            : `New load from ${shipperName}: ${offer.pickupLabel} to ${offer.dropLabel}, ${offer.truckLabel}, reporting ${reportingTime}${priceText}`,
      });
      return result.status === 'queued' ? 'pending' : 'failed';
    } catch (error) {
      console.error(
        `[messaging] offer ${load.loadCode} to recipient ${recipient.recipientId} failed`,
        error,
      );
      return 'failed';
    }
  }
}

/** BID-T1 (v1 and v2): the shipper, the load reference, full addresses, the truck pick, goods,
 *  ODC, the times and the shipper's note (v1 uses a subset). Bidding closes 1 h before reporting
 *  (G10). Nothing given shows "Not given" — the template's lines are fixed (user, 8 Dec). */
export function rateRequestVariablesOf(
  offer: DispatchOffer,
  load: { loadCode: string },
  shipperName: string,
  sentAt: Date = new Date(),
): Record<string, string> {
  return {
    shipper_name: shipperName,
    load_ref: load.loadCode,
    from_address: formatFullAddress(offer.pickupAddress),
    to_address: formatFullAddress(offer.dropAddress),
    truck_type: formatTruckType(offer.truckPick, offer.truckLabel),
    commodity: offer.goods || TEMPLATE_VALUE_NOT_GIVEN,
    packaging: formatPackaging(offer.packaging),
    odc: formatOdc(offer.isOdc),
    reporting_time: formatReportingTime(offer.pickupAt),
    delivery_slot: offer.deliverByAt
      ? formatReportingTime(offer.deliverByAt)
      : TEMPLATE_VALUE_NOT_GIVEN,
    close_time: formatReportingTime(bidWindowClosesAt({ sentAt, reportingAt: offer.pickupAt })),
    note: formatShipperNote(offer.note),
  };
}

/** LS_N_0120 (v1 and v2; the word indent is never shown): the shipper's title for the load, else
 *  From → To; full addresses; the truck pick; and for v2 the goods, ODC and the shipper's note.
 *  v1 uses a subset of these, so one set serves both. */
function truckNeededVariablesOf(offer: DispatchOffer): Record<string, string> {
  const fromCity = offer.pickupAddress.city || offer.pickupLabel;
  const toCity = offer.dropAddress.city || offer.dropLabel;
  return {
    load_label: offer.title?.trim() || `${fromCity} → ${toCity}`,
    origin: formatFullAddress(offer.pickupAddress),
    destination: formatFullAddress(offer.dropAddress),
    truck_type: formatTruckType(offer.truckPick, offer.truckLabel),
    commodity: offer.goods || TEMPLATE_VALUE_NOT_GIVEN,
    packaging: formatPackaging(offer.packaging),
    odc: formatOdc(offer.isOdc),
    note: formatShipperNote(offer.note),
  };
}
