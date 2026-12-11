import {
  BrokerRateOffer,
  BrokerTruckRequest,
  LoadBoardNotifier,
  RateDeadlineChange,
  BoardPartner,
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
 * - a load with a set price (it has a partner rate): BROKER_LOAD_REQUEST at that rate, with
 *   Accept (truck form), Negotiate (a call) and Reject.
 * - the shipper asked for quotes: LS_N_0105, the rate request (load-flow spec §13) — full From
 *   and To addresses, truck type, reporting time and when bidding closes, with a Give rate form
 *   and Reject. No rate is sent.
 * Never throws.
 */
export class PartnerBoardNotifier implements LoadBoardNotifier {
  constructor(
    private readonly outbound: Pick<OutboundMessageService, 'sendOffer' | 'sendTemplate'>,
  ) {}

  async postedToBoard(offer: LoadBoardOffer): Promise<void> {
    await this.sendRequirement(offer);
  }

  /** PLC-01: the broker's bid has no truck — Add truck number opens the truck form. */
  async askForTruck(request: BrokerTruckRequest): Promise<RequirementSendResult> {
    return this.sendTemplateTo(request, request.partner, 'PLC_01', {
      from_area: request.fromArea,
      to_area: request.toArea,
      reporting_time: formatReportingTime(request.reportingAt),
      rate: formatRupees(String(request.rate)),
    });
  }

  /** PLC-02: Placement's rate offer — Accept / Negotiate / Reject. */
  async sendRateOffer(request: BrokerRateOffer): Promise<RequirementSendResult> {
    const variables = {
      from_area: request.fromArea,
      to_area: request.toArea,
      truck_type: request.truckLabel,
      bid: formatRupees(String(request.bid)),
      offer: formatRupees(String(request.offer)),
    };
    try {
      const sent = await this.outbound.sendOffer({
        tenantId: request.tenantId,
        loadId: request.loadId,
        loadRef: request.loadCode,
        recipient: this.recipientOf(request.partner),
        templateKey: 'PLC_02',
        variables,
        actor: MESSAGING_ACTORS.loadBoard,
        sessionBodyText: renderTemplateBody('PLC_02', variables),
      });
      return this.resultOf(request.partner, sent);
    } catch (error) {
      return this.failedResult(request.partner, request.loadCode, error);
    }
  }

  /** PLC-03: every broker who got the rate request hears the new close time. */
  async rateDeadlineExtended(change: RateDeadlineChange): Promise<RequirementSendResult[]> {
    const { offer } = change;
    const results: RequirementSendResult[] = [];
    for (const partner of offer.partners) {
      results.push(
        await this.sendTemplateTo(offer, partner, 'PLC_03', {
          from_area: offer.pickupLabel,
          to_area: offer.dropLabel,
          truck_type: formatTruckType(offer.truckPick, offer.truckLabel),
          reporting_time: formatReportingTime(offer.pickupAt),
          newclosetime: formatReportingTime(change.newCloseAt),
          oldclosetime: formatReportingTime(change.oldCloseAt),
        }),
      );
    }
    return results;
  }

  private async sendTemplateTo(
    load: { tenantId: string; loadId: string; loadCode: string },
    partner: BoardPartner,
    templateKey: 'PLC_01' | 'PLC_03',
    variables: Record<string, string>,
  ): Promise<RequirementSendResult> {
    try {
      const sent = await this.outbound.sendTemplate({
        tenantId: load.tenantId,
        loadId: load.loadId,
        loadRef: load.loadCode,
        recipient: this.recipientOf(partner),
        templateKey,
        variables,
        actor: MESSAGING_ACTORS.loadBoard,
      });
      return this.resultOf(partner, sent);
    } catch (error) {
      return this.failedResult(partner, load.loadCode, error);
    }
  }

  private recipientOf(partner: BoardPartner) {
    return {
      kind: 'partner' as const,
      refId: partner.id,
      name: partner.name,
      phone: partner.phone,
    };
  }

  private resultOf(
    partner: BoardPartner,
    sent: { status: string; messageLogId: string; suppressedReason?: string | null },
  ): RequirementSendResult {
    return {
      partnerId: partner.id,
      status: sent.status === 'queued' ? 'sent' : 'failed',
      messageLogId: sent.messageLogId,
      failReason: sent.status === 'queued' ? null : (sent.suppressedReason ?? 'Not sent'),
    };
  }

  private failedResult(partner: BoardPartner, loadCode: string, error: unknown) {
    console.error(`[messaging] board message ${loadCode} to partner ${partner.id} failed`, error);
    return {
      partnerId: partner.id,
      status: 'failed' as const,
      messageLogId: null,
      failReason: 'Could not send the WhatsApp message',
    };
  }

  /** One offer per partner; never throws — a partner whose send fails is reported `failed`. */
  async sendRequirement(offer: LoadBoardOffer): Promise<RequirementSendResult[]> {
    const partners = offer.partners;
    if (!partners.length) return [];
    const reportingTime = formatReportingTime(offer.pickupAt);
    // Never the shipper's name or price: a set-price load shows the partner rate (margin out).
    const { templateKey, variables, sessionBodyText } = offer.partnerRate
      ? setPriceRequestOf(offer, offer.partnerRate, reportingTime)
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

/** BROKER_LOAD_REQUEST — a load with a set price, at the partner rate. */
function setPriceRequestOf(
  offer: LoadBoardOffer,
  partnerRate: string,
  reportingTime: string,
): RequirementMessage {
  const variables = {
    from_address: formatFullAddress(offer.pickupAddress),
    to_address: formatFullAddress(offer.dropAddress),
    truck_type: formatTruckType(offer.truckPick, offer.truckLabel),
    commodity: offer.goods || TEMPLATE_VALUE_NOT_GIVEN,
    packaging: formatPackaging(offer.packaging),
    odc: formatOdc(offer.isOdc),
    reporting_time: reportingTime,
    agreed_rate: formatRupees(partnerRate),
    note: formatShipperNote(offer.note),
  };
  return {
    templateKey: 'BROKER_LOAD_REQUEST',
    variables,
    sessionBodyText: renderTemplateBody('BROKER_LOAD_REQUEST', variables),
  };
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
