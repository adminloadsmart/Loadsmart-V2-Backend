import type {
  BoardPartner,
  BrokerBidConfirmation,
  LoadBoardOffer,
  PlacementBrokerMessenger,
  RequirementSendResult,
} from '../../loadsmart-ops/loadsmart.interface';
import { BID_LOCKED_TEXT } from '../../loads/bids/reduction/bid-reduction.constants';
import { MESSAGING_ACTORS } from '../messaging.constants';
import { OutboundMessageService } from '../outbound/outbound-message.service';
import { renderTemplateBody, TemplateKey } from '../templates/template-registry';
import {
  formatChangedFields,
  formatFullAddress,
  formatReportingTime,
  formatTruckType,
} from './offer-formatting';
import type { LoadChange } from '../../loads/load-posting/utils/load-changes';

const rupees = (amount: number) => Math.round(amount).toLocaleString('en-IN');

/**
 * Placement console v2's WhatsApp to brokers (BID-T5, BID-T8-CALL, PLC-01, PLC-03, PLC-04, PLC-05). Each goes
 * against the load and the broker, so a tap or form reply routes back to his bid. While a template
 * has no approved MSG91 name the send is logged as not configured (release is not held — Q12);
 * one with buttons goes as session buttons inside the 24-h window. Never throws.
 */
export class PlacementBrokerNotifier implements PlacementBrokerMessenger {
  constructor(
    private readonly outbound: Pick<
      OutboundMessageService,
      'sendOffer' | 'sendTemplate' | 'sendSession'
    >,
  ) {}

  /** BID-T4: a text inside the 24-h window (his own reply just opened it), else the template —
   *  as the shipper's transporters get it. */
  async bidReceived(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: BrokerBidConfirmation,
  ): Promise<void> {
    const variables = {
      origin: offer.pickupLabel,
      destination: offer.dropLabel,
      bid: rupees(values.bid),
      reductions_left: values.cutsLeft === 0 ? `0. ${BID_LOCKED_TEXT}` : String(values.cutsLeft),
    };
    try {
      await this.outbound.sendSession({
        tenantId: offer.tenantId,
        loadId: offer.loadId,
        loadRef: offer.loadCode,
        recipient: { kind: 'partner', refId: partner.id, name: partner.name, phone: partner.phone },
        kind: 'info',
        content: { type: 'text', text: renderTemplateBody('BID_T4', variables) },
        fallbackTemplate: { templateKey: 'BID_T4', variables },
        actor: MESSAGING_ACTORS.loadBoard,
      });
    } catch (error) {
      console.error(`[messaging] BID-T4 ${offer.loadCode} to partner ${partner.id} failed`, error);
    }
  }

  positionUpdate(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: { bid: number; position: string; minStep: number; cutsLeft: number },
  ): Promise<RequirementSendResult> {
    // The reduce form (BID-T6) takes at most his bid less the minimum step.
    const maxAllowed = Math.floor(values.bid - values.minStep);
    const variables = {
      origin: offer.pickupLabel,
      destination: offer.dropLabel,
      bid: rupees(values.bid),
      position: values.position,
      min_step: rupees(values.minStep),
      cuts_left_text: values.cutsLeft === 1 ? '1 more time' : `${values.cutsLeft} more times`,
    };
    return this.send(
      offer,
      partner,
      'BID_T5',
      true,
      variables,
      maxAllowed > 0 ? { max_allowed: String(maxAllowed) } : undefined,
    );
  }

  callRateLogged(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: { rate: number },
  ): Promise<RequirementSendResult> {
    return this.send(offer, partner, 'BID_T8_CALL', false, {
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

  /** PLC-01 (MSG91 plc_01_truck_no_needed): his rate on the bid; Add truck number opens the
   *  truck form. */
  askTruckNumber(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: { rate: number },
  ): Promise<RequirementSendResult> {
    return this.send(offer, partner, 'PLC_01', true, {
      from_area: offer.pickupLabel,
      to_area: offer.dropLabel,
      reporting_time: formatReportingTime(offer.pickupAt),
      rate: rupees(values.rate),
    });
  }

  /** PLC-03: the new close time beside the old one; Give or update rate opens the rate form. */
  async biddingExtended(
    offer: LoadBoardOffer,
    partners: BoardPartner[],
    values: { previousCloseAt: Date },
  ): Promise<RequirementSendResult[]> {
    const variables = {
      from_area: offer.pickupLabel,
      to_area: offer.dropLabel,
      truck_type: formatTruckType(offer.truckPick, offer.truckLabel),
      reporting_time: formatReportingTime(offer.pickupAt),
      newclosetime: formatReportingTime(offer.biddingClosesAt),
      oldclosetime: formatReportingTime(values.previousCloseAt),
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
    changes: LoadChange[],
  ): Promise<RequirementSendResult[]> {
    const variables = {
      from_address: formatFullAddress(offer.pickupAddress),
      to_address: formatFullAddress(offer.dropAddress),
      truck_type: formatTruckType(offer.truckPick, offer.truckLabel),
      reporting_time: formatReportingTime(offer.pickupAt),
      close_time: formatReportingTime(offer.biddingClosesAt),
      changed_fields: formatChangedFields(changes),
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
    /** Values handed to the template's form when it opens. */
    flowData?: Record<string, string>,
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
        ...(flowData ? { flowData } : {}),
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
