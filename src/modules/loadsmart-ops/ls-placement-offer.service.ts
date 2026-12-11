import { DataSource, In } from 'typeorm';
import type { ApprovalReminderScheduler } from './approvals/approval-notice.interface';
import { approvalNotice } from './approvals/approval-notice';
import { ConflictError, NotFoundError, rethrow, ValidationError } from '../../shared/errors';
import { LS_PLACEMENT, LS_SETTINGS_MANAGE } from '../../shared/constants/permissions';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadBidEntity } from '../loads/bids/load-bid.entity';
import type { LoadBidService } from '../loads/bids/load-bid.service';
import { LoadEntity } from '../loads/entities/load.entity';
import { OrganizationEntity } from '../organization/entities/organization.entity';
import { SettingsReader } from '../settings/settings.types';
import { LsFloorApprovalEntity } from './entities/ls-floor-approval.entity';
import { LsPartnerBidEntity } from './entities/ls-partner-bid.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { LsServiceBase } from './ls-base';
import { LsPlacementBiddingService } from './ls-placement-bidding.service';
import { LsSourcingService } from './ls-sourcing.service';
import type { LsStaffNotifier, StaffNotice } from './ls-staff-notifier';
import { LoadsmartRepository } from './loadsmart.repository';
import { effectiveMarginPercent, tripToLoadRate } from './loadsmart-rules';
import { PlacementCallOutcome } from './placement-bidding';
import {
  disputeOutcome,
  FloorApprovalKind,
  FloorApprovalStatus,
  floorCheck,
  NotLowestReason,
  notLowestReasonError,
} from './placement-offer';
import { lowestPriceAllowed, marginPercent, marginView, MarginSettings } from './placement-pricing';

/** "Ask the broker": the rate offered him by default — the shipper's price less the central
 *  margin, rounded down to ₹100 (₹39,000 at 5% → ₹37,050 → ₹37,000), so the margin holds. */
export function brokerAskDefault(shipperPrice: number, settings: MarginSettings): number {
  return Math.floor((shipperPrice * (1 - settings.centralMarginPercent / 100)) / 100) * 100;
}

/** Statuses where Loadsmart's bid may be sent (a broker has bid; nothing accepted yet). */
const OFFER_STATUSES = [
  'collecting_bids',
  'with_shipper',
  'shipper_negotiating',
  'floor_approval_pending',
] as const;

/** The rejection reason when Placement turns down the shipper's Negotiate price. */
const PLACEMENT_DECLINED = 'placement_declined_price';

export interface SendOfferInput {
  partnerBidId: string;
  /** Price to the shipper, a trip total. */
  price: number;
  notLowestReason?: NotLowestReason;
  reasonText?: string;
  note?: string;
}

export interface FloorRequestInput {
  kind: FloorApprovalKind;
  /** Required for send_bid: the broker bid the price is built on. */
  partnerBidId?: string;
  price: number;
  note: string;
}

export interface ShipperCallInput {
  outcome: Extract<
    PlacementCallOutcome,
    'revised_rate' | 'accepted_our_bid' | 'rejected_our_bid' | 'no_change' | 'no_answer'
  >;
  /** Revised rate only — a trip total. */
  rate?: number;
  notes?: string;
  contactName?: string;
  phone?: string;
  callBackMinutes?: number;
}

/** LS_N_0137 in app, via the notifications module. */
export type CallRateNotifier = (event: {
  tenantId: string;
  loadId: string;
  price: string;
}) => Promise<void>;

/**
 * Placement console v2 — everything between a broker's rate and the shipper's acceptance (spec
 * steps 6–7, ADM-PLC-011 send bar, 012, 023, 028): sending Loadsmart's bid (one at a time, a
 * Vahan-cleared truck, a reason when not P1, the margin floor), Super Admin's floor approvals,
 * Ask the broker on the shipper's Negotiate price, Log shipper call (a revised rate is his acceptance and
 * sends LS_N_0137), his dispute of it, and the bid thread.
 */
export class LsPlacementOfferService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly dataSource: DataSource,
    private readonly settings: SettingsReader,
    private readonly sourcingService: LsSourcingService,
    private readonly bids: Pick<
      LoadBidService,
      | 'replaceLiveLoadsmartBids'
      | 'setLoadsmartBidRateFromCall'
      | 'acceptBid'
      | 'rejectBid'
      | 'answerCounter'
      | 'listLiveLoadsmartBids'
      | 'setAwardedRateFromCall'
      | 'releaseAwardAfterMemoRejected'
    >,
    private readonly bidding: LsPlacementBiddingService,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  private approvalReminders?: ApprovalReminderScheduler;

  /** The 30-minute reminder for what waits for Super Admin (set once, at module wiring). */
  setApprovalReminders(reminders: ApprovalReminderScheduler): void {
    this.approvalReminders = reminders;
  }

  private staffNotifier?: Pick<LsStaffNotifier, 'notifyUsers' | 'notifyPermission'>;
  private callRateInApp?: CallRateNotifier;
  /** Loads Placement is accepting on the shipper's behalf right now — not a "shipper accepted". */
  private readonly acceptingForShipper = new Set<string>();

  setStaffNotifier(notifier: Pick<LsStaffNotifier, 'notifyUsers' | 'notifyPermission'>): void {
    this.staffNotifier = notifier;
  }

  setCallRateNotifier(notifier: CallRateNotifier): void {
    this.callRateInApp = notifier;
  }

  // --- Send Loadsmart's bid (ADM-PLC-011 send bar, 023) --------------------------------------

  /** "Send to shipper": the bid must carry a truck number that cleared Vahan; a broker who isn't
   *  P1 needs a reason; a price below the floor needs Super Admin's approval first. The new bid
   *  replaces any Loadsmart bid already with the shipper (his old card shows Replaced). */
  async sendOffer(actorId: string, sourcingId: string, input: SendOfferInput) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      if (!(OFFER_STATUSES as readonly string[]).includes(sourcing.placementStatus)) {
        throw new ConflictError("Loadsmart's bid can't be sent at this stage of the load");
      }
      const bid = await this.partnerBidOn(sourcingId, input.partnerBidId);
      if (!bid.vehicleNumber || bid.truckVerified !== true) {
        throw new ConflictError(
          `${bid.partner.name}'s bid needs a truck number that has cleared Vahan — ask for it first`,
          { reason: 'truck_not_cleared' },
        );
      }
      const rank =
        (await this.bidding.positions(sourcingId)).find((row) => row.partnerId === bid.partnerId)
          ?.rank ?? 1;
      const reasonError = notLowestReasonError(rank, input.notLowestReason, input.reasonText);
      if (reasonError) throw new ValidationError(reasonError, { reason: 'not_lowest' });

      const brokerRate = this.tripOf(bid.rate, sourcing.load);
      const check = await this.checkFloor(sourcing, input.price, brokerRate, {
        kind: 'send_bid',
        partnerBidId: bid.id,
      });

      // One Loadsmart bid with the shipper at a time: the others are Replaced and their broker
      // bids can be picked again.
      const replaced = await this.bids.replaceLiveLoadsmartBids(
        sourcing.tenantId,
        sourcing.loadId,
        actorId,
        bid.id,
      );
      const freed = replaced.map((row) => row.lsPartnerBidId).filter(Boolean) as string[];
      if (freed.length) {
        await this.repository.partnerBids.update(
          { id: In(freed), status: 'sent' },
          { status: 'received' },
        );
      }
      const loadBid = await this.sourcingService.sendBid(
        actorId,
        sourcingId,
        {
          partnerBidId: bid.id,
          shipperPrice: input.price,
          ...(input.note?.trim() ? { negotiationNote: input.note.trim() } : {}),
        },
        { floorChecked: true },
      );
      if (check.approvalId) await this.useApproval(check.approvalId);
      // The broker's answer to Ask the broker is spent on this version.
      if (bid.brokerCounterSentAt) {
        await this.repository.partnerBids.update(
          { id: bid.id },
          LsSourcingService.NO_BROKER_COUNTER,
        );
      }
      // A new bid starts a new conversation: an earlier call rate no longer stands.
      await this.repository.updateSourcing(sourcingId, {
        callRate: null,
        callRateAt: null,
        callRateDisputedAt: null,
      });
      const margin = marginPercent(input.price, brokerRate);
      await this.step(sourcing, actorId, 'offer.sent', 'LS_BID_SENT', {
        bidId: loadBid.id,
        partnerId: bid.partnerId,
        partnerName: bid.partner.name,
        rank,
        brokerRate,
        price: input.price,
        marginPercent: margin,
        notLowestReason: rank > 1 ? (input.notLowestReason ?? null) : null,
        reasonText: rank > 1 ? (input.reasonText?.trim() ?? null) : null,
        floorApprovalId: check.approvalId ?? null,
        replaced: replaced.map((row) => row.id),
      });
      return { bidId: loadBid.id, price: input.price, brokerRate, marginPercent: margin, rank };
    } catch (error) {
      rethrow(error, "Failed to send Loadsmart's bid");
    }
  }

  // --- Floor approvals (ADM-PLC-028, the Approvals queue) --------------------------------------

  /** "Send to Super Admin": a price below the floor waits for Super Admin; the load shows Floor
   *  approval pending until the decision. */
  async requestFloorApproval(actorId: string, sourcingId: string, input: FloorRequestInput) {
    try {
      if (!input.note.trim()) throw new ValidationError('Add a note for Super Admin');
      const sourcing = await this.assertSourcing(sourcingId);
      const partnerBid =
        input.kind === 'send_bid'
          ? await this.partnerBidOn(sourcingId, input.partnerBidId ?? '')
          : await this.partnerBidWithShipper(sourcing);
      const brokerRate = this.tripOf(partnerBid.rate, sourcing.load);
      const margins = await this.marginsOf(sourcing.load);
      const check = floorCheck(
        input.price,
        brokerRate,
        margins,
        {
          kind: input.kind,
          partnerBidId: partnerBid.id,
        },
        [],
      );
      if (check.ok) {
        throw new ConflictError('This price is not below the floor — no approval is needed');
      }
      const repo = this.dataSource.getRepository(LsFloorApprovalEntity);
      const waiting = await repo.findOneBy({
        sourcingId,
        kind: input.kind,
        partnerBidId: partnerBid.id,
        price: String(input.price),
        status: 'pending',
      });
      if (waiting) return this.approvalView(waiting, margins);
      const prior =
        sourcing.placementStatus === 'floor_approval_pending'
          ? ((
              await repo.findOne({
                where: { sourcingId, status: 'pending' },
                order: { createdAt: 'ASC' },
              })
            )?.priorPlacementStatus ?? 'collecting_bids')
          : sourcing.placementStatus;
      const saved = await repo.save(
        repo.create({
          tenantId: sourcing.tenantId,
          sourcingId,
          loadId: sourcing.loadId,
          kind: input.kind,
          partnerBidId: partnerBid.id,
          price: String(input.price),
          brokerRate: String(brokerRate),
          marginPercent: check.marginPercent === null ? null : String(check.marginPercent),
          note: input.note.trim(),
          status: 'pending',
          priorPlacementStatus: prior,
          requestedBy: actorId,
        }),
      );
      await this.repository.updateSourcing(sourcingId, {
        placementStatus: 'floor_approval_pending',
      });
      await this.step(sourcing, actorId, 'floor.requested', 'LS_BID_SENT', {
        approvalId: saved.id,
        kind: input.kind,
        price: input.price,
        brokerRate,
        marginPercent: check.marginPercent,
        lowestAllowed: check.lowestAllowed,
        note: saved.note,
      });
      await this.staffNotifier?.notifyPermission(
        [LS_SETTINGS_MANAGE],
        approvalNotice({
          kind: 'low_margin',
          type: 'placement.floor_approval_requested',
          loadId: sourcing.loadId,
          loadCode: sourcing.load.code,
          amount: input.price,
          raisedByName: (await this.repository.staffNames([actorId])).get(actorId) ?? null,
          detail: `It leaves ${check.marginPercent ?? '—'}% margin.`,
          refs: { sourcingId, approvalId: saved.id },
        }),
      );
      await this.approvalReminders?.schedule('low_margin', saved.id);
      return this.approvalView(saved, margins);
    } catch (error) {
      rethrow(error, 'Failed to send the price to Super Admin');
    }
  }

  /** Super Admin approves or rejects (Approvals queue). Placement is told either way; the load
   *  goes back to where it was. Approved: the price can be sent, accepted or recorded once. */
  async decideFloorApproval(
    actorId: string,
    approvalId: string,
    input: { approved: boolean; note?: string },
  ) {
    try {
      const repo = this.dataSource.getRepository(LsFloorApprovalEntity);
      const approval = await repo.findOneBy({ id: approvalId });
      if (!approval) throw new NotFoundError('Approval not found');
      if (approval.status !== 'pending') {
        throw new ConflictError(`This request is already ${approval.status}`);
      }
      const status: FloorApprovalStatus = input.approved ? 'approved' : 'rejected';
      const decided = await repo.save({
        ...approval,
        status,
        decidedBy: actorId,
        decidedAt: this.now(),
        decisionNote: input.note?.trim() || null,
      });
      const sourcing = await this.assertSourcing(approval.sourcingId);
      const stillWaiting = await repo.countBy({
        sourcingId: approval.sourcingId,
        status: 'pending',
      });
      if (sourcing.placementStatus === 'floor_approval_pending' && !stillWaiting) {
        await this.repository.updateSourcing(sourcing.id, {
          placementStatus: approval.priorPlacementStatus,
        });
      }
      await this.step(sourcing, actorId, 'floor.decided', 'LS_BID_SENT', {
        approvalId,
        approved: input.approved,
        price: Number(approval.price),
        note: decided.decisionNote,
      });
      // Whoever sent the price for approval is told, with the reason; the load's owner too.
      await this.notifyDecided(sourcing, approval.requestedBy, {
        type: 'placement.floor_decided',
        title: `${sourcing.load.code}: below-floor price ${input.approved ? 'approved' : 'rejected'}`,
        body: input.approved
          ? `₹${Number(approval.price).toLocaleString('en-IN')} can now be sent, accepted or recorded.`
          : `Go back to the shipper or the broker for a better price.${
              decided.decisionNote ? ` Reason: ${decided.decisionNote}` : ''
            }`,
        loadId: sourcing.loadId,
        metadata: { sourcingId: sourcing.id, approvalId, tab: 'shipper_bid' },
      });
      return this.approvalView(decided, await this.marginsOf(sourcing.load));
    } catch (error) {
      rethrow(error, 'Failed to decide the approval');
    }
  }

  /** The Approvals queue's below-floor items, newest first. */
  async listFloorApprovals(status: FloorApprovalStatus | undefined) {
    const rows = await this.dataSource.getRepository(LsFloorApprovalEntity).find({
      where: status ? { status } : {},
      order: { createdAt: 'DESC' },
      take: 200,
    });
    if (!rows.length) return [];
    const [loads, orgs, names] = await Promise.all([
      this.dataSource.getRepository(LoadEntity).find({
        where: { id: In(rows.map((row) => row.loadId)) },
        select: { id: true, code: true, settingsVersionId: true },
      }),
      this.dataSource.getRepository(OrganizationEntity).find({
        where: { id: In([...new Set(rows.map((row) => row.tenantId))]) },
        select: { id: true, name: true },
      }),
      this.repository.staffNames([
        ...new Set(rows.flatMap((row) => [row.requestedBy, row.decidedBy]).filter(Boolean)),
      ] as string[]),
    ]);
    return Promise.all(
      rows.map(async (row) => {
        const load = loads.find((item) => item.id === row.loadId);
        const margins = load
          ? await this.marginsOf(load)
          : { centralMarginPercent: 5, marginFloorPercent: -5 };
        return {
          ...(await this.approvalView(row, margins)),
          loadCode: load?.code ?? null,
          shipperName: orgs.find((org) => org.id === row.tenantId)?.name ?? null,
          requestedByName: names.get(row.requestedBy) ?? null,
          decidedByName: row.decidedBy ? (names.get(row.decidedBy) ?? null) : null,
        };
      }),
    );
  }

  // --- The shipper's Negotiate price (ADM-PLC-012) ---------------------------------------------

  /** "Ask the broker" (the shipper's Negotiate price): Placement doesn't accept the shipper's
   *  price for him — only his own Accept moves the load on. Instead Placement offers the broker
   *  behind Loadsmart's bid a lower rate (by default the shipper's price less the margin) on
   *  WhatsApp (PLC-05). His answer comes back on his bid; then Placement sends the revised bid
   *  at the shipper's price and the shipper accepts it in his app. */
  async askBroker(actorId: string, sourcingId: string, input: { rate?: number }) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      const live = await this.liveLoadsmartBid(sourcing);
      if (live.counterStatus !== 'pending' || !live.counterRate) {
        throw new ConflictError("The shipper hasn't asked for a price on Loadsmart's bid");
      }
      const partnerBid = await this.partnerBidOn(sourcingId, live.lsPartnerBidId ?? '');
      const asked = this.tripOf(live.counterRate, sourcing.load);
      const currentRate = this.tripOf(partnerBid.rate, sourcing.load);
      const margins = await this.marginsOf(sourcing.load);
      const rate = input.rate ?? brokerAskDefault(asked, margins);
      if (!(rate > 0)) throw new ValidationError('Enter the rate to offer the broker');
      if (rate >= currentRate) {
        throw new ConflictError(
          `${partnerBid.partner.name} is already at ₹${currentRate.toLocaleString('en-IN')} — offer him less than that`,
        );
      }
      const now = this.now();
      await this.repository.partnerBids.update(
        { id: partnerBid.id },
        {
          brokerCounterRate: String(rate),
          brokerCounterSentAt: now,
          brokerCounterSentBy: actorId,
          brokerCounterAnswer: null,
          brokerCounterAnsweredAt: null,
        },
      );
      const whatsapp = await this.bidding.sendBrokerCounter(sourcingId, partnerBid, {
        rate,
        currentRate,
      });
      await this.step(sourcing, actorId, 'broker.counter_asked', 'LS_BID_SENT', {
        partnerId: partnerBid.partnerId,
        partnerName: partnerBid.partner.name,
        shipperPrice: asked,
        currentRate,
        rate,
        marginPercent: marginPercent(asked, rate),
        whatsapp: whatsapp.status,
      });
      return { rate, currentRate, shipperPrice: asked, sentAt: now, whatsapp };
    } catch (error) {
      rethrow(error, 'Failed to ask the broker');
    }
  }

  /** The broker's answer to "Ask the broker", recorded by Placement after a call (his WhatsApp
   *  tap records it by itself). Agreed moves his bid to the offered rate. */
  async recordBrokerAnswer(actorId: string, sourcingId: string, input: { agreed: boolean }) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      const live = await this.liveLoadsmartBid(sourcing);
      const partnerBid = await this.partnerBidOn(sourcingId, live.lsPartnerBidId ?? '');
      const answered = await this.sourcingService.answerBrokerCounter(
        sourcingId,
        partnerBid.partnerId,
        input.agreed,
        actorId,
        'phone',
      );
      if (!answered) {
        throw new ConflictError(
          partnerBid.brokerCounterAnswer
            ? 'The broker has already answered'
            : "Ask the broker first — there's no offer waiting on him",
        );
      }
      return answered;
    } catch (error) {
      rethrow(error, "Failed to record the broker's answer");
    }
  }

  /** "Reject" on the shipper's Negotiate price: Placement won't go to his price. His ask is
   *  answered no and Loadsmart's bid is closed; the load goes back to Collecting bids to pick
   *  another bid (or send a revised price). */
  async rejectShipperPrice(actorId: string, sourcingId: string) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      const live = await this.liveLoadsmartBid(sourcing);
      if (live.counterStatus !== 'pending' || !live.counterRate) {
        throw new ConflictError("The shipper hasn't asked for a price on Loadsmart's bid");
      }
      const asked = this.tripOf(live.counterRate, sourcing.load);
      await this.bids.answerCounter(
        sourcing.tenantId,
        actorId,
        sourcing.loadId,
        live.id,
        { accepted: false },
        true,
      );
      await this.bids.rejectBid(
        sourcing.tenantId,
        actorId,
        sourcing.loadId,
        live.id,
        PLACEMENT_DECLINED,
      );
      await this.step(sourcing, actorId, 'offer.price_declined', 'LS_BID_SENT', { asked });
      return { asked, rejected: true };
    } catch (error) {
      rethrow(error, "Failed to reject the shipper's price");
    }
  }

  // --- Log shipper call (ADM-PLC-021, shipper) -----------------------------------------------

  /** After a call with the shipper. A revised rate counts as his acceptance straight away: the
   *  load moves to Truck and driver, the broker gets LS_N_0107, and the shipper gets LS_N_0137
   *  with Not confirmed by me. Below the floor it needs Super Admin's approval first. */
  async logShipperCall(actorId: string, sourcingId: string, input: ShipperCallInput) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      if (input.outcome === 'revised_rate' && input.rate === undefined) {
        throw new ValidationError('Give the rate agreed on the call');
      }
      const acts = ['revised_rate', 'accepted_our_bid', 'rejected_our_bid'].includes(input.outcome);
      // Once his acceptance is in, no bid is live: the outcome acts on the award and the memo.
      const agreed = sourcing.status === 'won';
      const changesAward = input.outcome === 'revised_rate' || input.outcome === 'rejected_our_bid';
      if (agreed && changesAward && sourcing.load.status !== 'bids_received') {
        throw new ConflictError('The shipper has already accepted the load memo');
      }
      if (agreed && input.outcome === 'revised_rate') {
        await this.assertMemoCanBeReissued(sourcing);
      }
      const live = acts && !agreed ? await this.liveLoadsmartBid(sourcing) : null;
      let approvalId: string | undefined;
      if (input.outcome === 'revised_rate' && input.rate !== undefined) {
        const partnerBid = await this.partnerBidWithShipper(sourcing);
        const check = await this.checkFloor(
          sourcing,
          input.rate,
          this.tripOf(partnerBid.rate, sourcing.load),
          { kind: 'call_rate', partnerBidId: partnerBid.id },
        );
        approvalId = check.approvalId;
      }
      const { call } = await this.bidding.logCall(actorId, sourcingId, {
        party: 'shipper',
        outcome: input.outcome,
        ...(input.rate !== undefined ? { rate: input.rate } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.contactName ? { contactName: input.contactName } : {}),
        ...(input.phone ? { phone: input.phone } : {}),
        ...(input.callBackMinutes ? { callBackMinutes: input.callBackMinutes } : {}),
      });

      if (agreed && acts) {
        await this.actOnAgreedLoad(actorId, sourcing, input, call.id, approvalId);
      } else if (live && input.outcome === 'revised_rate' && input.rate !== undefined) {
        const loadRate = tripToLoadRate(
          input.rate,
          sourcing.load.freightType,
          Number(sourcing.load.plannedCapacityTonnes),
        );
        if (loadRate === null)
          throw new ValidationError('This load has no weight for a per-tonne rate');
        await this.bids.setLoadsmartBidRateFromCall(
          sourcing.tenantId,
          actorId,
          sourcing.loadId,
          live.id,
          String(loadRate),
        );
        await this.acceptForShipper(sourcing, actorId, live.id);
        if (approvalId) await this.useApproval(approvalId);
        await this.repository.updateSourcing(sourcing.id, {
          callRate: String(loadRate),
          callRateAt: this.now(),
          callRateDisputedAt: null,
        });
        await this.step(sourcing, actorId, 'offer.call_agreed', 'LS_BID_WON', {
          callId: call.id,
          price: input.rate,
          floorApprovalId: approvalId ?? null,
        });
        // LS_N_0137 on WhatsApp and in app.
        await this.notifyParties?.({
          kind: 'call_rate_agreed',
          tenantId: sourcing.tenantId,
          loadId: sourcing.loadId,
          price: String(input.rate),
          vehicleNumber: live.vehicleNumber,
        });
        await this.callRateInApp?.({
          tenantId: sourcing.tenantId,
          loadId: sourcing.loadId,
          price: String(input.rate),
        });
      } else if (live && input.outcome === 'accepted_our_bid') {
        if (live.counterStatus === 'pending') {
          // He takes Loadsmart's price after all: his Negotiate price is answered no.
          await this.bids.answerCounter(
            sourcing.tenantId,
            actorId,
            sourcing.loadId,
            live.id,
            { accepted: false },
            true,
          );
        }
        await this.acceptForShipper(sourcing, actorId, live.id);
        await this.step(sourcing, actorId, 'offer.accepted', 'LS_BID_WON', {
          by: 'placement_after_call',
          callId: call.id,
        });
      } else if (live && input.outcome === 'rejected_our_bid') {
        await this.bids.rejectBid(sourcing.tenantId, actorId, sourcing.loadId, live.id);
        await this.step(sourcing, actorId, 'offer.rejected', 'LS_BID_SENT', {
          by: 'placement_after_call',
          callId: call.id,
        });
      }
      return { call };
    } catch (error) {
      rethrow(error, 'Failed to log the shipper call');
    }
  }

  /** A new memo version carries the revised rate: checked before anything changes. */
  private async assertMemoCanBeReissued(sourcing: LsSourcingEntity): Promise<void> {
    const [latest] = await this.sourcingService.listMemos(sourcing.tenantId, sourcing.loadId);
    if (latest?.status !== 'sent' && latest?.status !== 'expired') return;
    const checks = await this.sourcingService.memoChecks(sourcing.tenantId, sourcing.loadId);
    if (!checks.clear) {
      throw new ConflictError('The truck and driver checks must pass before the rate changes', {
        checks,
      });
    }
  }

  /** Log shipper call after he accepted the bid: a revised rate moves the price and confirms an
   *  updated memo, "accepted" confirms the memo, "rejected" takes the truck off the load. With no
   *  memo out yet, a revised rate goes on the memo still to be sent. */
  private async actOnAgreedLoad(
    actorId: string,
    sourcing: LsSourcingEntity,
    input: ShipperCallInput,
    callId: string,
    approvalId: string | undefined,
  ): Promise<void> {
    const { tenantId, loadId, load } = sourcing;
    if (input.outcome === 'revised_rate' && input.rate !== undefined) {
      const loadRate = tripToLoadRate(
        input.rate,
        load.freightType,
        Number(load.plannedCapacityTonnes),
      );
      if (loadRate === null) {
        throw new ValidationError('This load has no weight for a per-tonne rate');
      }
      await this.bids.setAwardedRateFromCall(tenantId, actorId, loadId, String(loadRate));
      if (approvalId) await this.useApproval(approvalId);
      await this.repository.updateSourcing(sourcing.id, {
        shipperPrice: String(loadRate),
        effectiveMarginPercent: String(
          effectiveMarginPercent(loadRate, Number(sourcing.partnerRate)),
        ),
        callRate: String(loadRate),
        callRateAt: this.now(),
        callRateDisputedAt: null,
      });
      await this.step(sourcing, actorId, 'offer.call_agreed', 'LS_BID_WON', {
        callId,
        price: input.rate,
        floorApprovalId: approvalId ?? null,
      });
      await this.notifyParties?.({
        kind: 'call_rate_agreed',
        tenantId,
        loadId,
        price: String(input.rate),
        vehicleNumber: load.vehicleNumber,
      });
      await this.callRateInApp?.({ tenantId, loadId, price: String(input.rate) });
      await this.sourcingService.answerMemoOnCall(actorId, sourcing, 'revised');
    } else if (input.outcome === 'accepted_our_bid') {
      await this.sourcingService.answerMemoOnCall(actorId, sourcing, 'accepted');
    } else if (input.outcome === 'rejected_our_bid') {
      const memoRejected = await this.sourcingService.answerMemoOnCall(
        actorId,
        sourcing,
        'rejected',
        input.notes?.slice(0, 500),
      );
      // Rejecting the memo releases the award by itself.
      if (!memoRejected) {
        await this.bids.releaseAwardAfterMemoRejected(tenantId, actorId, loadId, 'ls_team');
      }
      // The released bid is live again; he turned it down, so close it.
      for (const bid of await this.bids.listLiveLoadsmartBids(tenantId, loadId)) {
        await this.bids.rejectBid(tenantId, actorId, loadId, bid.id);
      }
      await this.step(sourcing, actorId, 'offer.rejected', 'LS_BID_SENT', {
        by: 'placement_after_call',
        callId,
      });
    }
  }

  // --- The shipper disputes a call rate (LS_N_0137) --------------------------------------------

  /** "Not confirmed by me" — WhatsApp (ShipperReplyActions) or the app. Before he accepts the
   *  memo the rate is marked Disputed and Placement is alerted; after, the tap changes nothing. */
  async disputeCallRate(tenantId: string, loadId: string, userId: string) {
    const sourcing = await this.repository.findSourcingByLoad(loadId);
    if (!sourcing || sourcing.tenantId !== tenantId) return 'no_call_rate' as const;
    const outcome = disputeOutcome({
      callRateAt: sourcing.callRateAt,
      disputedAt: sourcing.callRateDisputedAt,
      memoAccepted: Boolean(sourcing.load.memoAcceptedAt),
    });
    if (outcome !== 'disputed') return outcome;
    await this.repository.updateSourcing(sourcing.id, { callRateDisputedAt: this.now() });
    await this.step(sourcing, userId, 'offer.disputed', 'LS_BID_SENT', {
      callRate: sourcing.callRate === null ? null : this.tripOf(sourcing.callRate, sourcing.load),
    });
    await this.alert(sourcing, {
      type: 'placement.call_rate_disputed',
      title: `${sourcing.load.code}: shipper disputed the call rate`,
      body: 'He tapped Not confirmed by me. Call the shipper.',
      loadId,
      metadata: { sourcingId: sourcing.id, action: 'call_shipper', tab: 'shipper_bid' },
    });
    return outcome;
  }

  // --- Shipper answers on Loadsmart's bid (LoadBidService hooks) ------------------------------

  /** Negotiate: the load moves to Shipper negotiating and Placement is alerted with his price,
   *  the margin it leaves and whether it is below the floor. */
  onShipperNegotiated = async (bid: LoadBidEntity, load: LoadEntity): Promise<void> => {
    const sourcing = await this.repository.findSourcingByLoad(load.id);
    if (!sourcing || !bid.counterRate || !bid.lsPartnerBidId) return;
    await this.repository.updateSourcing(sourcing.id, { placementStatus: 'shipper_negotiating' });
    const partnerBid = await this.repository.partnerBids.findOneBy({ id: bid.lsPartnerBidId });
    const asked = this.tripOf(bid.counterRate, load);
    const margins = await this.marginsOf(load);
    const view = partnerBid ? marginView(asked, this.tripOf(partnerBid.rate, load), margins) : null;
    await this.alert(sourcing, {
      type: 'placement.shipper_negotiate',
      title: `${load.code}: shipper asked for ₹${asked.toLocaleString('en-IN')}`,
      body: view
        ? `Margin ${view.percent}%${view.tone === 'red' ? ' — below the floor' : ''}. Call the shipper.`
        : 'Call the shipper.',
      loadId: load.id,
      metadata: { sourcingId: sourcing.id, action: 'call_shipper', tab: 'shipper_bid' },
    });
  };

  onShipperRejected = async (bid: LoadBidEntity, load: LoadEntity): Promise<void> => {
    // Replaced by a newer bid, or Placement turned his asked price down — no "shipper rejected".
    if (bid.rejectionReason === 'replaced' || bid.rejectionReason === PLACEMENT_DECLINED) return;
    const sourcing = await this.repository.findSourcingByLoad(load.id);
    if (!sourcing) return;
    await this.alert(sourcing, {
      type: 'placement.shipper_rejected',
      title: `${load.code}: shipper rejected Loadsmart's bid`,
      body: 'Pick the next bid, or call the shipper.',
      loadId: load.id,
      metadata: { sourcingId: sourcing.id, tab: 'brokers_and_bids' },
    });
  };

  onShipperAccepted = async (bid: LoadBidEntity, load: LoadEntity, actorId: string) => {
    // Placement accepting on his behalf already knows.
    if (this.acceptingForShipper.has(load.id)) return;
    const sourcing = await this.repository.findSourcingByLoad(load.id);
    if (!sourcing || actorId === sourcing.placementOwnerId) return;
    await this.alert(sourcing, {
      type: 'placement.shipper_accepted',
      title: `${load.code}: shipper accepted Loadsmart's bid`,
      body: 'The broker was asked for the driver details (LS_N_0107).',
      loadId: load.id,
      metadata: { sourcingId: sourcing.id, tab: 'truck_and_driver' },
    });
  };

  // --- The bid thread (ADM-PLC-012) ------------------------------------------------------------

  /** Every Loadsmart bid to this shipper, newest first: price, truck, status (sent, accepted,
   *  rejected, replaced, expired), the price he asked when he tapped Negotiate, and the margin
   *  each leaves; plus the rate agreed on a call and whether he disputed it. */
  async thread(sourcingId: string) {
    const sourcing = await this.assertSourcing(sourcingId);
    const load = sourcing.load;
    const [bids, margins, approvals] = await Promise.all([
      this.dataSource.getRepository(LoadBidEntity).find({
        where: { loadId: load.id, source: 'loadsmart' },
        order: { createdAt: 'DESC' },
      }),
      this.marginsOf(load),
      this.dataSource.getRepository(LsFloorApprovalEntity).find({
        where: { sourcingId },
        order: { createdAt: 'DESC' },
      }),
    ]);
    const partnerBids = bids.length
      ? await this.repository.partnerBids.findBy({
          id: In(bids.map((bid) => bid.lsPartnerBidId).filter(Boolean) as string[]),
        })
      : [];
    // Each version keeps the broker rate it was priced on: his rate history up to when it went
    // (Ask the broker can move his bid lower afterwards); his bid now when there is no history.
    const history = partnerBids.length
      ? await this.repository.partnerBidResponses.find({
          where: {
            sourcingId,
            partnerId: In([...new Set(partnerBids.map((row) => row.partnerId))]),
            response: 'bid',
          },
          order: { createdAt: 'ASC' },
        })
      : [];
    const brokerRateOf = (bid: LoadBidEntity) => {
      const partnerBid = partnerBids.find((row) => row.id === bid.lsPartnerBidId);
      if (!partnerBid) return null;
      const then = history.filter(
        (row) =>
          row.partnerId === partnerBid.partnerId &&
          row.rate !== null &&
          row.createdAt.getTime() <= bid.createdAt.getTime() + 1000,
      );
      const rate = then.length ? then[then.length - 1].rate! : partnerBid.rate;
      return this.tripOf(rate, load);
    };
    const brokerAskOf = (bid: LoadBidEntity) => {
      const partnerBid = partnerBids.find((row) => row.id === bid.lsPartnerBidId);
      if (!partnerBid?.brokerCounterRate || !partnerBid.brokerCounterSentAt) return null;
      if (bid.counterStatus !== 'pending') return null;
      const rate = Number(partnerBid.brokerCounterRate);
      const asked = bid.counterRate ? this.tripOf(bid.counterRate, load) : null;
      return {
        rate,
        sentAt: partnerBid.brokerCounterSentAt,
        answer: partnerBid.brokerCounterAnswer ?? 'pending',
        answeredAt: partnerBid.brokerCounterAnsweredAt,
        // The margin at the shipper's price once the broker is at this rate.
        margin: asked === null ? null : marginOf(asked, rate, margins),
      };
    };
    const versions = bids.length;
    return {
      bids: bids.map((bid, index) => {
        const price = this.tripOf(bid.rate, load);
        const brokerRate = brokerRateOf(bid);
        const asked = bid.counterRate ? this.tripOf(bid.counterRate, load) : null;
        return {
          id: bid.id,
          version: versions - index,
          price,
          // The broker behind this version: "Send revised bid" and "Call the broker".
          partnerId: partnerBids.find((row) => row.id === bid.lsPartnerBidId)?.partnerId ?? null,
          partnerBidId: bid.lsPartnerBidId,
          // His bid now — lower than `brokerRate` once he agreed to Ask the broker.
          brokerRateNow: (() => {
            const partnerBid = partnerBids.find((row) => row.id === bid.lsPartnerBidId);
            return partnerBid ? this.tripOf(partnerBid.rate, load) : null;
          })(),
          brokerAsk: brokerAskOf(bid),
          brokerRate,
          vehicleNumber: bid.vehicleNumber,
          status:
            bid.status === 'rejected' && bid.rejectionReason === 'replaced'
              ? 'replaced'
              : bid.status === 'received' && bid.counterStatus === 'pending'
                ? 'negotiate'
                : bid.status === 'received'
                  ? 'sent'
                  : bid.status,
          sentAt: bid.createdAt,
          decidedAt: bid.decidedAt,
          margin: brokerRate === null ? null : marginOf(price, brokerRate, margins),
          priceAsked:
            asked === null
              ? null
              : {
                  price: asked,
                  at: bid.counteredAt,
                  answer: bid.counterStatus,
                  margin: brokerRate === null ? null : marginOf(asked, brokerRate, margins),
                  lowestAllowed:
                    brokerRate === null ? null : lowestPriceAllowed(brokerRate, margins),
                  // What Ask the broker offers him by default.
                  brokerAskDefault: brokerAskDefault(asked, margins),
                },
        };
      }),
      callRate: sourcing.callRateAt
        ? {
            price: sourcing.callRate === null ? null : this.tripOf(sourcing.callRate, load),
            at: sourcing.callRateAt,
            disputedAt: sourcing.callRateDisputedAt,
            status: sourcing.callRateDisputedAt
              ? 'disputed'
              : load.memoAcceptedAt
                ? 'confirmed'
                : 'confirmed_by_default',
          }
        : null,
      floorApprovals: await Promise.all(approvals.map((row) => this.approvalView(row, margins))),
      settings: margins,
    };
  }

  // --- Helpers ---------------------------------------------------------------------------------

  /** Accepts Loadsmart's bid as Placement, for the shipper (his price, or after a call). The award
   *  runs the usual hooks: Truck and driver, LS_N_0107 to the broker, LS_N_0068 to the shipper. */
  private async acceptForShipper(sourcing: LsSourcingEntity, actorId: string, bidId: string) {
    this.acceptingForShipper.add(sourcing.loadId);
    try {
      await this.bids.acceptBid(sourcing.tenantId, actorId, sourcing.loadId, bidId);
    } finally {
      this.acceptingForShipper.delete(sourcing.loadId);
    }
  }

  private tripOf(rate: string, load: Pick<LoadEntity, 'freightType' | 'plannedCapacityTonnes'>) {
    return this.tripRateOf(rate, load) ?? Number(rate);
  }

  private async marginsOf(load: { settingsVersionId: string | null }): Promise<MarginSettings> {
    const { values } = await this.settings.forLoad(load);
    return {
      centralMarginPercent: values.centralMarginPercent,
      marginFloorPercent: values.marginFloorPercent,
    };
  }

  /** The floor check, refusing a price below it that Super Admin hasn't approved (409
   *  `below_floor` with the margin and the lowest price allowed — the floor prompt). */
  private async checkFloor(
    sourcing: LsSourcingEntity,
    price: number,
    brokerRate: number,
    wanted: { kind: FloorApprovalKind; partnerBidId: string | null },
  ): Promise<{ approvalId?: string }> {
    const approvals = await this.dataSource
      .getRepository(LsFloorApprovalEntity)
      .findBy({ sourcingId: sourcing.id });
    const check = floorCheck(
      price,
      brokerRate,
      await this.marginsOf(sourcing.load),
      wanted,
      approvals.map((row) => ({
        id: row.id,
        kind: row.kind,
        partnerBidId: row.partnerBidId,
        price: Number(row.price),
        status: row.status,
        usedAt: row.usedAt,
      })),
    );
    if (!check.ok) {
      throw new ConflictError(
        check.pending
          ? 'This price is waiting for Super Admin'
          : 'This price is below the margin floor — send it to Super Admin first',
        check,
      );
    }
    return check.approvalId ? { approvalId: check.approvalId } : {};
  }

  private async useApproval(approvalId: string): Promise<void> {
    await this.dataSource
      .getRepository(LsFloorApprovalEntity)
      .update({ id: approvalId }, { usedAt: this.now() });
  }

  private async partnerBidOn(sourcingId: string, partnerBidId: string) {
    const bid = await this.repository.partnerBids.findOne({
      where: { id: partnerBidId, sourcingId },
      relations: { partner: true },
    });
    if (!bid || (bid.status !== 'received' && bid.status !== 'sent')) {
      throw new NotFoundError('Broker bid not found on this load');
    }
    return bid;
  }

  /** Loadsmart's bid now with the shipper. */
  private async liveLoadsmartBid(sourcing: LsSourcingEntity): Promise<LoadBidEntity> {
    const [live] = await this.bids.listLiveLoadsmartBids(sourcing.tenantId, sourcing.loadId);
    if (!live) throw new ConflictError("Loadsmart's bid isn't with the shipper");
    return live;
  }

  /** The broker bid behind Loadsmart's bid now with the shipper, or the one he accepted. */
  private async partnerBidWithShipper(sourcing: LsSourcingEntity): Promise<LsPartnerBidEntity> {
    const partnerBidId =
      sourcing.status === 'won'
        ? sourcing.partnerBidId
        : (await this.liveLoadsmartBid(sourcing)).lsPartnerBidId;
    const partnerBid = partnerBidId
      ? await this.repository.partnerBids.findOneBy({ id: partnerBidId })
      : null;
    if (!partnerBid) throw new NotFoundError("The broker bid behind Loadsmart's bid is gone");
    return partnerBid;
  }

  private async approvalView(row: LsFloorApprovalEntity, margins: MarginSettings) {
    const brokerRate = Number(row.brokerRate);
    return {
      id: row.id,
      sourcingId: row.sourcingId,
      loadId: row.loadId,
      kind: row.kind,
      partnerBidId: row.partnerBidId,
      price: Number(row.price),
      brokerRate,
      marginPercent: row.marginPercent === null ? null : Number(row.marginPercent),
      lowestAllowed: lowestPriceAllowed(brokerRate, margins),
      floorPercent: margins.marginFloorPercent,
      note: row.note,
      status: row.status,
      requestedBy: row.requestedBy,
      requestedAt: row.createdAt,
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt,
      decisionNote: row.decisionNote,
      used: Boolean(row.usedAt),
    };
  }

  private async notifyDecided(
    sourcing: LsSourcingEntity,
    requestedBy: string,
    notice: StaffNotice,
  ): Promise<void> {
    if (!this.staffNotifier) return;
    const sent = await this.staffNotifier.notifyUsers(
      [requestedBy, sourcing.placementOwnerId],
      notice,
    );
    if (!sent) await this.staffNotifier.notifyPermission([LS_PLACEMENT], notice);
  }

  /** Alerts go to the load's owner; an unclaimed load's to every Placement member. */
  private async alert(sourcing: LsSourcingEntity, notice: StaffNotice): Promise<void> {
    if (!this.staffNotifier) return;
    const sent = await this.staffNotifier.notifyUsers([sourcing.placementOwnerId], notice);
    if (!sent) await this.staffNotifier.notifyPermission([LS_PLACEMENT], notice);
  }
}

/** A margin under the key the margin redaction strips for teams without margin view. */
function marginOf(price: number, brokerRate: number, margins: MarginSettings) {
  const view = marginView(price, brokerRate, margins);
  return view ? { marginPercent: view.percent, tone: view.tone } : null;
}
