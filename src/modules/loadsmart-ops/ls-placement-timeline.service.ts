import { Workbook } from 'exceljs';
import { DataSource, In } from 'typeorm';
import { rethrow } from '../../shared/errors';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadActivityEntity } from '../loads/entities/load-activity.entity';
import { MessageLogEntity } from '../messaging/entities/message-log.entity';
import { WhatsappInboundEntity } from '../messaging/entities/whatsapp-inbound.entity';
import { SettingsReader } from '../settings/settings.types';
import { LsCallLogEntity } from './entities/ls-call-log.entity';
import { LsPartnerBidResponseEntity } from './entities/ls-partner-bid-response.entity';
import { LsRequirementRecipientEntity } from './entities/ls-requirement-recipient.entity';
import { activityText, callText, messageText, TimelineNames } from './placement-timeline-text';
import { LsServiceBase } from './ls-base';
import { LoadsmartRepository } from './loadsmart.repository';
import { marginView } from './placement-pricing';
import { ranksById } from './placement-ranking';

/** "Filters: All, Calls, WhatsApp, Bids, Shipper, System." */
export const TIMELINE_FILTERS = ['all', 'calls', 'whatsapp', 'bids', 'shipper', 'system'] as const;
export type TimelineFilter = (typeof TIMELINE_FILTERS)[number];
type TimelineCategory = Exclude<TimelineFilter, 'all'>;

export interface TimelineEntry {
  id: string;
  at: Date;
  category: TimelineCategory;
  /** What happened, as a short key (offer.sent, memo_sent, call, whatsapp_out…). */
  kind: string;
  title: string;
  detail: string | null;
  /** "Every entry carries who and when ('Auto' for the system)." */
  by: { id: string; name: string | null } | 'auto';
  data: Record<string, unknown> | null;
}

/** A step's from/to is not always a staff id — a truck change keeps truck numbers there. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ENTRIES = 500;

/** Placement steps that are calls (shown from the call log itself, with what was said). */
const CALL_STEPS = new Set(['call.logged', 'broker_call']);
const BID_STEPS = new Set([
  'partner_bid',
  'partner_response',
  'rank.changed',
  'truck_number.asked',
  'min_cut.set',
  'broker_added',
  'broker_removed',
  // Ask the broker on the shipper's Negotiate price, and a bid truck verified by hand.
  'broker.counter_asked',
  'broker.counter_agreed',
  'broker.counter_declined',
  'truck.verified_by_hand',
]);
const WHATSAPP_STEPS = new Set([
  'requirement_sent',
  'rate_request.unread_30',
  'driver_details.reminded',
  'no_truck.prompted',
]);

/** A step's category on the timeline. */
function categoryOf(action: string, step: string | null): TimelineCategory {
  if (action !== 'LOADSMART_STEP') {
    return action.startsWith('MEMO_') || action.startsWith('BID_') ? 'shipper' : 'system';
  }
  if (!step) return 'system';
  if (BID_STEPS.has(step)) return 'bids';
  if (WHATSAPP_STEPS.has(step)) return 'whatsapp';
  if (
    step.startsWith('offer.') ||
    step.startsWith('shipper_') ||
    step.startsWith('no_truck.answered') ||
    step === 'bid_sent_to_shipper' ||
    step === 'bid_won' ||
    step.startsWith('counter_')
  ) {
    return 'shipper';
  }
  return 'system';
}

/** "offer.sent" → "Offer sent"; "LOAD_MEMO_ACCEPTED" → "Load memo accepted". */

/**
 * Placement console v2 — the Timeline tab (ADM-PLC-015) and Bids after acceptance (ADM-PLC-017).
 * "One list of everything on the load, newest first: calls (with what was said), WhatsApp messages
 * and taps, bids and cuts, shipper actions, system checks and status changes."
 */
export class LsPlacementTimelineService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly dataSource: DataSource,
    private readonly settings: SettingsReader,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  // --- Timeline (ADM-PLC-015) ------------------------------------------------------------------

  async timeline(sourcingId: string, filter: TimelineFilter = 'all') {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      const loadId = sourcing.loadId;
      const [activities, calls, sent, received] = await Promise.all([
        this.dataSource.getRepository(LoadActivityEntity).find({
          where: { loadId },
          order: { createdAt: 'DESC' },
          take: MAX_ENTRIES,
        }),
        this.dataSource.getRepository(LsCallLogEntity).find({
          where: { loadId },
          order: { calledAt: 'DESC' },
          take: MAX_ENTRIES,
        }),
        this.dataSource.getRepository(MessageLogEntity).find({
          where: { loadId, channel: 'whatsapp' },
          order: { createdAt: 'DESC' },
          take: MAX_ENTRIES,
        }),
        this.dataSource.getRepository(WhatsappInboundEntity).find({
          where: { loadId },
          order: { receivedAt: 'DESC' },
          take: MAX_ENTRIES,
        }),
      ]);
      // Brokers named by the calls and by the steps (partnerId, the lowest bidder).
      const partnerIds = [
        ...new Set(
          [
            ...calls.map((call) => call.partnerId),
            ...activities.flatMap((row) => [row.metadata?.partnerId, row.metadata?.lowest]),
          ].filter((id): id is string => typeof id === 'string'),
        ),
      ];
      const [names, partners] = await Promise.all([
        this.repository.staffNames(
          [
            ...new Set([
              ...activities.map((row) => row.actorId),
              ...calls.map((call) => call.calledBy),
              ...activities.flatMap((row) => [row.metadata?.to, row.metadata?.from]),
            ]),
          ].filter((id): id is string => typeof id === 'string' && UUID_PATTERN.test(id)),
        ),
        partnerIds.length
          ? this.repository.partners.findBy({ id: In(partnerIds) })
          : Promise.resolve([]),
      ]);
      const by = (id: string | null): TimelineEntry['by'] =>
        id ? { id, name: names.get(id) ?? null } : 'auto';
      const lookup: TimelineNames = {
        partner: (id) =>
          typeof id === 'string' ? (partners.find((row) => row.id === id)?.name ?? null) : null,
        staff: (id) => (typeof id === 'string' ? (names.get(id) ?? null) : null),
      };

      const entries: TimelineEntry[] = [
        ...activities
          .filter((row) => !(row.action === 'LOADSMART_STEP' && CALL_STEPS.has(row.toValue ?? '')))
          .flatMap((row) => {
            const step = row.action === 'LOADSMART_STEP' ? row.toValue : null;
            // In plain words; null when another entry already says it.
            const said = activityText(
              row.action,
              step,
              row.metadata,
              row.fromValue,
              row.toValue,
              lookup,
            );
            if (!said) return [];
            return [
              {
                id: `activity:${row.id}`,
                at: row.createdAt,
                category: categoryOf(row.action, step),
                kind: step ?? row.action.toLowerCase(),
                title: said.title,
                detail: said.detail,
                by: by(row.actorId),
                data: row.metadata,
              },
            ];
          }),
        ...calls.map((call) => {
          const partner = partners.find((row) => row.id === call.partnerId);
          const who = partner?.name ?? call.contactName ?? call.contact.replace(/_/g, ' ');
          const said = callText(who, call.outcome, call.quotedRate, call.truckNo, call.note);
          return {
            id: `call:${call.id}`,
            at: call.calledAt,
            category: 'calls' as const,
            kind: 'call',
            title: said.title,
            detail: said.detail,
            by: by(call.calledBy),
            data: {
              party: call.contact,
              partnerId: call.partnerId,
              phone: call.phone,
              rate: call.quotedRate === null ? null : Number(call.quotedRate),
              truckNumber: call.truckNo,
              callBackAt: call.callBackAt,
            },
          };
        }),
        ...sent.map((message) => ({
          id: `whatsapp_out:${message.id}`,
          at: message.createdAt,
          category: 'whatsapp' as const,
          kind: 'whatsapp_out',
          ...messageText(
            message.templateKey,
            message.recipientName ?? message.recipientKind.replace(/_/g, ' '),
            message.renderedText,
          ),
          by: 'auto' as const,
          data: {
            // The full message, behind "View message".
            text: message.renderedText,
            templateKey: message.templateKey,
            recipientKind: message.recipientKind,
            status: message.status,
            suppressedReason: message.suppressedReason,
            deliveredAt: message.deliveredAt,
            readAt: message.readAt,
          },
        })),
        ...received.map((reply) => ({
          id: `whatsapp_in:${reply.id}`,
          at: reply.receivedAt,
          category: 'whatsapp' as const,
          kind: 'whatsapp_in',
          title: `Replied on WhatsApp: ${reply.buttonText ?? reply.body ?? reply.type}`,
          detail: null,
          by: 'auto' as const,
          data: { from: reply.fromPhone, type: reply.type, resolution: reply.resolution },
        })),
      ];
      const shown = entries
        .filter((entry) => filter === 'all' || entry.category === filter)
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, MAX_ENTRIES);
      return {
        counts: Object.fromEntries(
          (['calls', 'whatsapp', 'bids', 'shipper', 'system'] as const).map((category) => [
            category,
            entries.filter((entry) => entry.category === category).length,
          ]),
        ),
        entries: shown,
      };
    } catch (error) {
      rethrow(error, 'Failed to read the timeline');
    }
  }

  // --- Bids after acceptance (ADM-PLC-017) -----------------------------------------------------

  /** "Brokers and bids turns read-only: each broker's final rate, rank, truck, margin, last call,
   *  outcome (Won, Closed message sent, Rejected, Call only) and History. A summary shows who it was
   *  placed with, the sold price, the margin and who placed it." */
  async finalBids(sourcingId: string) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      const load = sourcing.load;
      const [bids, recipients, responses, calls, closedMessages, settings] = await Promise.all([
        this.repository.partnerBids.find({
          where: { sourcingId },
          relations: { partner: true },
          order: { updatedAt: 'DESC' },
        }),
        this.dataSource.getRepository(LsRequirementRecipientEntity).findBy({ sourcingId }),
        this.dataSource.getRepository(LsPartnerBidResponseEntity).find({
          where: { sourcingId },
          order: { createdAt: 'DESC' },
        }),
        this.dataSource.getRepository(LsCallLogEntity).find({
          where: { sourcingId, contact: 'broker' },
          order: { calledAt: 'DESC' },
        }),
        this.dataSource.getRepository(MessageLogEntity).find({
          where: { loadId: load.id, templateKey: In(['LS_N_0109']) },
          select: { id: true, recipientRefId: true, createdAt: true },
        }),
        this.settings.forLoad(load),
      ]);
      const margins = {
        centralMarginPercent: settings.values.centralMarginPercent,
        marginFloorPercent: settings.values.marginFloorPercent,
      };
      const soldPrice = this.tripRateOf(sourcing.shipperPrice, load);
      const trip = (rate: string) => this.tripRateOf(rate, load) ?? Number(rate);
      // One row per broker: his latest bid, or just the request he got.
      const latestBid = new Map<string, (typeof bids)[number]>();
      for (const bid of bids) if (!latestBid.has(bid.partnerId)) latestBid.set(bid.partnerId, bid);
      const ranks = ranksById(
        [...latestBid.values()].map((bid) => ({
          id: bid.partnerId,
          rate: trip(bid.rate),
          withTruck: Boolean(bid.vehicleNumber) && bid.truckVerified !== false,
        })),
      );
      const partnerIds = [
        ...new Set([...latestBid.keys(), ...recipients.map((row) => row.partnerId)]),
      ];
      const partners = partnerIds.length
        ? await this.repository.partners.findBy({ id: In(partnerIds) })
        : [];
      const rows = partnerIds.map((partnerId) => {
        const bid = latestBid.get(partnerId) ?? null;
        const recipient = recipients.find((row) => row.partnerId === partnerId) ?? null;
        const lastCall = calls.find((call) => call.partnerId === partnerId) ?? null;
        const declined = responses.find(
          (row) => row.partnerId === partnerId && row.response === 'declined',
        );
        const outcome =
          sourcing.partnerId === partnerId
            ? 'won'
            : closedMessages.some((message) => message.recipientRefId === partnerId)
              ? 'closed_message_sent'
              : declined && !bid
                ? 'rejected'
                : recipient?.status === 'not_on_whatsapp'
                  ? 'call_only'
                  : bid
                    ? 'not_chosen'
                    : 'no_bid';
        const rate = bid ? trip(bid.rate) : null;
        const margin =
          rate !== null && soldPrice !== null ? marginView(soldPrice, rate, margins) : null;
        return {
          partnerId,
          name: partners.find((row) => row.id === partnerId)?.name ?? null,
          rate,
          rank: ranks.get(partnerId) ?? null,
          vehicleNumber: bid?.vehicleNumber ?? null,
          truckVerified: bid?.truckVerified ?? null,
          source: bid?.source ?? null,
          cutsUsed: bid?.cutsUsed ?? null,
          margin: margin ? { marginPercent: margin.percent, tone: margin.tone } : null,
          lastCall: lastCall
            ? { at: lastCall.calledAt, outcome: lastCall.outcome, note: lastCall.note }
            : null,
          outcome,
        };
      });
      rows.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
      const brokerRate = this.tripRateOf(sourcing.partnerRate, load);
      const placedBy = sourcing.bidSentBy ?? sourcing.placementOwnerId;
      const placedByName = placedBy
        ? (await this.repository.staffNames([placedBy])).get(placedBy)
        : null;
      const summaryMargin =
        soldPrice !== null && brokerRate !== null
          ? marginView(soldPrice, brokerRate, margins)
          : null;
      return {
        readOnly: sourcing.placementStatus === 'memo_accepted',
        summary: {
          placedWith: sourcing.partnerId
            ? (partners.find((row) => row.id === sourcing.partnerId)?.name ?? null)
            : null,
          soldPrice,
          brokerRate,
          margin: summaryMargin
            ? { marginPercent: summaryMargin.percent, tone: summaryMargin.tone }
            : null,
          placedBy: placedBy ? { id: placedBy, name: placedByName ?? null } : null,
        },
        rows,
      };
    } catch (error) {
      rethrow(error, 'Failed to read the bids');
    }
  }

  /** "Export bids" — the same rows as an Excel file. */
  async exportFinalBids(sourcingId: string): Promise<Buffer> {
    const { rows, summary } = await this.finalBids(sourcingId);
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('Bids');
    sheet.addRow(['Broker', 'Rate', 'Rank', 'Truck', 'Margin %', 'Last call', 'Outcome']).font = {
      bold: true,
    };
    for (const row of rows) {
      sheet.addRow([
        row.name ?? '',
        row.rate ?? '',
        row.rank ?? '',
        row.vehicleNumber ?? '',
        row.margin?.marginPercent ?? '',
        row.lastCall
          ? `${row.lastCall.outcome}${row.lastCall.note ? `: ${row.lastCall.note}` : ''}`
          : '',
        row.outcome.replace(/_/g, ' '),
      ]);
    }
    sheet.addRow([]);
    sheet.addRow(['Placed with', summary.placedWith ?? '']);
    sheet.addRow(['Sold price', summary.soldPrice ?? '']);
    sheet.addRow(['Broker rate', summary.brokerRate ?? '']);
    sheet.addRow(['Margin %', summary.margin?.marginPercent ?? '']);
    sheet.addRow(['Placed by', summary.placedBy?.name ?? '']);
    sheet.columns.forEach((column) => {
      column.width = 20;
    });
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}
