import type {
  BoardPartner,
  LoadBoardOffer,
  PlacementBrokerMessenger,
  RequirementSendResult,
} from '../../loadsmart-ops/loadsmart.interface';
import { MESSAGING_ACTORS } from '../messaging.constants';
import { OutboundMessageService } from '../outbound/outbound-message.service';
import { renderTemplateBody, TemplateKey } from '../templates/template-registry';
import { formatFullAddress, formatReportingTime, formatTruckType } from './offer-formatting';

const rupees = (amount: number) => Math.round(amount).toLocaleString('en-IN');

/**
 * Placement console v2's WhatsApp to brokers (BID-T5, BID-T8, PLC-01, PLC-03, PLC-04, PLC-05). Each goes
 * against the load and the broker, so a tap or form reply routes back to his bid. While a template
 * has no approved MSG91 name the send is logged as not configured (release is not held — Q12);
 * one with buttons goes as session buttons inside the 24-h window. Never throws.
 */
export class PlacementBrokerNotifier implements PlacementBrokerMessenger {
  constructor(
    private readonly outbound: Pick<OutboundMessageService, 'sendOffer' | 'sendTemplate'>,
  ) {}

  positionUpdate(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: { bid: number; position: string; minStep: number; cutsLeft: number },
  ): Promise<RequirementSendResult> {
    return this.send(offer, partner, 'BID_T5', true, {
      origin: offer.pickupLabel,
      destination: offer.dropLabel,
      bid: rupees(values.bid),
      position: values.position,
      min_step: rupees(values.minStep),
      cuts_left_text: values.cutsLeft === 1 ? '1 more time' : `${values.cutsLeft} more times`,
    });
  }

  callRateLogged(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: { rate: number },
  ): Promise<RequirementSendResult> {
    return this.send(offer, partner, 'BID_T8', false, {
      origin: offer.pickupLabel,
      destination: offer.dropLabel,
      rate: rupees(values.rate),
    });
  }

  counterToBroker(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: { rate: number; currentRate: number },
  ): Promise<RequirementSendResult> {
    return this.send(offer, partner, 'PLC_05', true, {
      origin: offer.pickupLabel,
      destination: offer.dropLabel,
      reporting_time: formatReportingTime(offer.pickupAt),
      current_rate: rupees(values.currentRate),
      rate: rupees(values.rate),
    });
  }

  askTruckNumber(offer: LoadBoardOffer, partner: BoardPartner): Promise<RequirementSendResult> {
    return this.send(offer, partner, 'PLC_01', true, {
      origin: offer.pickupLabel,
      destination: offer.dropLabel,
      reporting_time: formatReportingTime(offer.pickupAt),
    });
  }

  async biddingExtended(
    offer: LoadBoardOffer,
    partners: BoardPartner[],
  ): Promise<RequirementSendResult[]> {
    const variables = {
      origin: offer.pickupLabel,
      destination: offer.dropLabel,
      reporting_time: formatReportingTime(offer.pickupAt),
      close_time: formatReportingTime(offer.biddingClosesAt),
    };
    const results: RequirementSendResult[] = [];
    for (const partner of partners) {
      results.push(await this.send(offer, partner, 'PLC_03', true, variables));
    }
    return results;
  }

  async loadUpdated(
    offer: LoadBoardOffer,
    partners: BoardPartner[],
  ): Promise<RequirementSendResult[]> {
    const variables = {
      from_address: formatFullAddress(offer.pickupAddress),
      to_address: formatFullAddress(offer.dropAddress),
      truck_type: formatTruckType(offer.truckPick, offer.truckLabel),
      reporting_time: formatReportingTime(offer.pickupAt),
      close_time: formatReportingTime(offer.biddingClosesAt),
    };
    const results: RequirementSendResult[] = [];
    for (const partner of partners) {
      results.push(await this.send(offer, partner, 'PLC_04', true, variables));
    }
    return results;
  }

  private async send(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    templateKey: TemplateKey,
    hasButtons: boolean,
    variables: Record<string, string>,
  ): Promise<RequirementSendResult> {
    try {
      const request = {
        tenantId: offer.tenantId,
        loadId: offer.loadId,
        loadRef: offer.loadCode,
        recipient: {
          kind: 'partner' as const,
          refId: partner.id,
          name: partner.name,
          phone: partner.phone,
        },
        templateKey,
        variables,
        actor: MESSAGING_ACTORS.loadBoard,
      };
      const sent = hasButtons
        ? await this.outbound.sendOffer({
            ...request,
            sessionBodyText: renderTemplateBody(templateKey, variables),
          })
        : await this.outbound.sendTemplate(request);
      return {
        partnerId: partner.id,
        status: sent.status === 'queued' ? 'sent' : 'failed',
        messageLogId: sent.messageLogId,
        failReason: sent.status === 'queued' ? null : (sent.suppressedReason ?? 'Not sent'),
      };
    } catch (error) {
      console.error(`[messaging] ${templateKey} ${offer.loadCode} to ${partner.id} failed`, error);
      return {
        partnerId: partner.id,
        status: 'failed',
        messageLogId: null,
        failReason: 'Could not send the WhatsApp message',
      };
    }
  }
}
