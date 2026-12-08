import {
  LoadBoardNotifier,
  LoadBoardOffer,
  RequirementSendResult,
} from '../../loadsmart-ops/loadsmart.interface';
import { OutboundMessageService } from '../outbound/outbound-message.service';
import {
  formatFullAddress,
  formatOdc,
  formatPackaging,
  formatShipperNote,
  formatReportingTime,
  formatRupees,
  formatTonnes,
  formatTruckType,
} from './offer-formatting';
import { MESSAGING_ACTORS, TEMPLATE_VALUE_NOT_GIVEN } from '../messaging.constants';
import { renderTemplateBody } from '../templates/template-registry';
import type { RequirementMessage } from './partner-board.interface';

/**
 * Sends a Loadsmart load's requirement on WhatsApp to the partners Placement picked
 * (`offer.partners`, "Send requirement"):
 * - the shipper asked for quotes: LS_N_0105, the rate request (load-flow spec §13) — full From
 *   and To addresses, truck type, reporting time and when bidding closes, with a Give rate form
 *   and Reject. No rate is sent.
 * - the shipper set a target price: LS_N_0105_RATE_OFFER with the partner rate (margin already
 *   out) and Accept / Negotiate / Reject — kept by user decision 27 Nov 2026.
 * Never throws.
 */
export class PartnerBoardNotifier implements LoadBoardNotifier {
  constructor(private readonly outbound: Pick<OutboundMessageService, 'sendOffer'>) {}

  async postedToBoard(offer: LoadBoardOffer): Promise<void> {
    await this.sendRequirement(offer);
  }

  /** One offer per partner; never throws — a partner whose send fails is reported `failed`. */
  async sendRequirement(offer: LoadBoardOffer): Promise<RequirementSendResult[]> {
    const partners = offer.partners;
    if (!partners.length) return [];
    const reportingTime = formatReportingTime(offer.pickupAt);
    // Never the shipper's name or price (Loadsmart's margin is already out of the partner rate).
    const { templateKey, variables, sessionBodyText } = offer.partnerRate
      ? rateOfferOf(offer, reportingTime)
      : rateRequestOf(offer, reportingTime);
    const results: RequirementSendResult[] = [];
    for (const partner of partners) {
      try {
        const sent = await this.outbound.sendOffer({
          tenantId: offer.tenantId,
          loadId: offer.loadId,
          loadRef: offer.loadCode,
          recipient: {
            kind: 'partner',
            refId: partner.id,
            name: partner.name,
            phone: partner.phone,
          },
          templateKey,
          variables,
          actor: MESSAGING_ACTORS.loadBoard,
          sessionBodyText,
        });
        results.push({
          partnerId: partner.id,
          status: sent.status === 'queued' ? 'sent' : 'failed',
          messageLogId: sent.messageLogId,
          failReason: sent.status === 'queued' ? null : (sent.suppressedReason ?? 'Not sent'),
        });
      } catch (error) {
        console.error(
          `[messaging] board offer ${offer.loadCode} to partner ${partner.id} failed`,
          error,
        );
        results.push({
          partnerId: partner.id,
          status: 'failed',
          messageLogId: null,
          failReason: 'Could not send the WhatsApp message',
        });
      }
    }
    return results;
  }
}

/** LS_N_0105 v2 — the rate request for an ask-for-quotes load: the details plus goods, ODC, the
 *  delivery time and the shipper's note (v1, the approved one, takes a subset and goes out until
 *  v2 is approved — spec C21). Nothing given shows "Not given". */
function rateRequestOf(offer: LoadBoardOffer, reportingTime: string): RequirementMessage {
  const variables = {
    from_address: formatFullAddress(offer.pickupAddress),
    to_address: formatFullAddress(offer.dropAddress),
    truck_type: formatTruckType(offer.truckPick, offer.truckLabel),
    commodity: offer.goods || TEMPLATE_VALUE_NOT_GIVEN,
    packaging: formatPackaging(offer.packaging),
    odc: formatOdc(offer.isOdc),
    reporting_time: reportingTime,
    delivery_slot: offer.deliverByAt
      ? formatReportingTime(offer.deliverByAt)
      : TEMPLATE_VALUE_NOT_GIVEN,
    close_time: formatReportingTime(offer.biddingClosesAt),
    note: formatShipperNote(offer.note),
  };
  return {
    templateKey: 'LS_N_0105_V2',
    variables,
    sessionBodyText: renderTemplateBody('LS_N_0105_V2', variables),
  };
}

/** LS_N_0105_RATE_OFFER — the partner rate on a load with a target price. */
function rateOfferOf(offer: LoadBoardOffer, reportingTime: string): RequirementMessage {
  const variables = {
    from_area: offer.pickupLabel,
    to_area: offer.dropLabel,
    truck_type: offer.truckLabel,
    weight: formatTonnes(offer.weightTonnes),
    reporting_time: reportingTime,
    rate: formatRupees(offer.partnerRate),
  };
  return {
    templateKey: 'LS_N_0105_RATE_OFFER',
    variables,
    sessionBodyText: `New load from Loadsmart: ${offer.pickupLabel} to ${offer.dropLabel}, ${offer.truckLabel}, ${variables.weight} t, reporting ${reportingTime}. Rate ₹${variables.rate}`,
  };
}
