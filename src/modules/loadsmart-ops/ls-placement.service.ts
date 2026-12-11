import { whatsappFailureOf } from './placement-board-rules';
import { In, IsNull } from 'typeorm';
import { routeOf } from '../lane-matching';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  rethrow,
  ValidationError,
} from '../../shared/errors';
import {
  LS_MONEY_APPROVE,
  LS_PLACEMENT,
  LS_SETTINGS_MANAGE,
} from '../../shared/constants/permissions';
import { ADMIN_TEAM, PLACEMENT_TEAM } from '../../shared/constants/roles';
import {
  hasPermission,
  PermissionHolder,
} from '../../shared/middleware/require-permission.middleware';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadMemoService } from '../loads/memo/load-memo.service';
import {
  CancelTruckInput,
  TruckCancellationService,
} from '../loads/sourcing/truck-cancellation.service';
import { SettingsReader } from '../settings/settings.types';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { LsServiceBase } from './ls-base';
import { truckTypeListLabels } from '../masters/transporter/transporter-truck.constants';
import { LoadsmartRepository } from './loadsmart.repository';
import type {
  BrokerMatcher,
  BrokerWhatsappActivity,
  BrokerWhatsappReply,
} from './loadsmart.interface';
import type { LsStaffNotifier } from './ls-staff-notifier';
import type { MoveLoadReason } from './placement-status';
import { LOST_REASONS, reasonLabel } from './placement-bidding';
import {
  PLACEMENT_BUCKETS,
  PlacementBucket,
  placementBucket,
  RankedBroker,
  placementBrokerList,
} from './placement-rules';
import type { BlacklistChecks } from '../blacklist/blacklist.types';

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
/** Midnight in India — where "today" starts. */
const istMidnight = (now: Date) =>
  new Date(now.getTime() - ((now.getTime() + IST_OFFSET_MS) % DAY_MS));

const PLACEMENT_ROLES = [PLACEMENT_TEAM, ADMIN_TEAM];

export interface PartnerClaimsInput {
  lanes: { fromCity: string; toCity: string }[];
  truckTypes: { bodyType: string; capacityTons?: number }[];
}

export interface PartnerProfileInput {
  advancePercent?: number | null;
  noteForPlacement?: string | null;
  truckerSalesName?: string | null;
  truckerSalesPhone?: string | null;
}

export interface MoveLoadInput {
  /** The new owner, or null to send the load back to unclaimed. */
  ownerId: string | null;
  reason: MoveLoadReason;
  note?: string;
}

export interface MarkLostInput {
  reasonCode: string;
  note?: string;
  shipperRate?: number;
  brokerRate?: number;
  /** The rate the load went at elsewhere, when known (trip total). */
  winningRate?: number;
}

export interface PlacementInboxItem {
  sourcingId: string;
  loadId: string;
  loadCode: string;
  tenantId: string;
  bucket: PlacementBucket;
  ownerId: string | null;
  postedAt: string;
  reportingAt: string | null;
  fromCity: string | null;
  toCity: string | null;
}

/**
 * Loadsmart's Placement team — from Created to Truck assigned: brokers matched to the load, the
 * owner (claimed, or moved by Super Admin), the inbox, the truck and driver (LsSourcingService.nameDriver), the memo
 * (sent once every check passes, withdrawn, or confirmed after a call) and Mark lost. Bids and
 * WhatsApp to brokers are not in this build.
 */
/** What the matched-brokers list adds from the broker master. */
export interface MatchedBrokerProfile {
  added: boolean;
  truckTypes: string[];
  region: string | null;
  contactName: string | null;
  /** The requirement sent to this broker on WhatsApp and their latest WhatsApp reply; null when
   *  it was never sent to them. */
  whatsapp: BrokerWhatsappActivity | null;
}

export class LsPlacementService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly memoService: LoadMemoService,
    private readonly truckCancellations: TruckCancellationService,
    private readonly settings: SettingsReader,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  // --- Brokers -----------------------------------------------------------------------------

  /** Approval records the lanes and truck types a broker claims ("preferred lanes"); replaces
   *  the lists. */
  async setPartnerClaims(actorId: string, partnerId: string, input: PartnerClaimsInput) {
    try {
      const partner = await this.repository.partners.findOneBy({ id: partnerId });
      if (!partner) throw new NotFoundError(`Partner ${partnerId} not found`);
      await this.repository.transaction(async (manager) => {
        const lanes = manager.getRepository(this.repository.lanes.target);
        const trucks = manager.getRepository(this.repository.partnerTruckTypes.target);
        await lanes.delete({ partnerId });
        await trucks.delete({ partnerId });
        if (input.lanes.length) {
          await lanes.insert(
            input.lanes.map((lane) => ({
              partnerId,
              fromCity: lane.fromCity.trim(),
              toCity: lane.toCity.trim(),
            })),
          );
        }
        if (input.truckTypes.length) {
          await trucks.insert(
            input.truckTypes.map((truck) => ({
              partnerId,
              bodyType: truck.bodyType,
              capacityTons: truck.capacityTons === undefined ? null : String(truck.capacityTons),
            })),
          );
        }
      });
      await this.auditService.log({
        tenantId: null,
        userId: actorId,
        action: 'LS_PARTNER_SAVED',
        resourceType: 'ls_partner',
        newData: { id: partnerId, lanes: input.lanes, truckTypes: input.truckTypes },
      });
      return await this.repository.partners.findOne({
        where: { id: partnerId },
        relations: { lanes: true, truckTypes: true },
      });
    } catch (error) {
      rethrow(error, "Failed to save the partner's lanes and trucks");
    }
  }

  /** What Approval adds that onboarding doesn't: the advance on loading (85% or 80% needs Super
   *  Admin — loadsmart.money.approve), a note for Placement, the trucker salesperson. */
  async updatePartnerProfile(
    actor: PermissionHolder & { id: string },
    partnerId: string,
    input: PartnerProfileInput,
  ) {
    try {
      const partner = await this.repository.partners.findOneBy({ id: partnerId });
      if (!partner) throw new NotFoundError(`Partner ${partnerId} not found`);
      if (input.advancePercent !== undefined && !hasPermission(actor, LS_MONEY_APPROVE)) {
        throw new ConflictError("Changing a carrier's advance % needs Super Admin");
      }
      const data = {
        ...(input.advancePercent !== undefined
          ? { advancePercent: input.advancePercent === null ? null : String(input.advancePercent) }
          : {}),
        ...(input.noteForPlacement !== undefined
          ? { noteForPlacement: input.noteForPlacement }
          : {}),
        ...(input.truckerSalesName !== undefined
          ? { truckerSalesName: input.truckerSalesName }
          : {}),
        ...(input.truckerSalesPhone !== undefined
          ? { truckerSalesPhone: input.truckerSalesPhone }
          : {}),
      };
      if (Object.keys(data).length) await this.repository.partners.update({ id: partnerId }, data);
      await this.auditService.log({
        tenantId: null,
        userId: actor.id,
        action: 'LS_PARTNER_SAVED',
        resourceType: 'ls_partner',
        oldData: { id: partnerId, advancePercent: partner.advancePercent },
        newData: { id: partnerId, ...data },
      });
      return (await this.repository.partners.findOneBy({ id: partnerId }))!;
    } catch (error) {
      rethrow(error, "Failed to save the partner's details");
    }
  }

  private brokerMatcher?: BrokerMatcher;

  /** Which of Loadsmart's brokers run a load's lane (modules/lane-matching). */
  setBrokerMatcher(matcher: BrokerMatcher): void {
    this.brokerMatcher = matcher;
  }

  /** "Matched brokers come ticked, with why they matched, loads placed on this lane, rating."
   *  The brokers on the load's lane (lane-matching: runs the lane, or the load is on its way),
   *  best first, then any Placement added by hand. */
  /** Super Admin → Blacklist: a matching broker isn't listed. */
  private blacklist?: BlacklistChecks;

  setBlacklist(blacklist: BlacklistChecks): void {
    this.blacklist = blacklist;
  }

  async matchBrokers(
    sourcingId: string,
  ): Promise<{ lane: object; brokers: (RankedBroker & MatchedBrokerProfile)[] }> {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      const load = sourcing.load;
      const posting = load.postingId
        ? await this.repository.findPosting(load.tenantId, load.postingId)
        : null;
      const lane = {
        fromCity: posting?.pickupAddress?.city ?? null,
        fromState: posting?.pickupAddress?.state ?? null,
        toCity: posting?.dropAddress?.city ?? null,
        toState: posting?.dropAddress?.state ?? null,
      };
      const [matches, onLane, ratings, addedRows] = await Promise.all([
        this.brokerMatcher
          ? this.brokerMatcher.matchBrokers(routeOf(posting?.pickupAddress, posting?.dropAddress))
          : Promise.resolve([]),
        lane.fromCity && lane.toCity
          ? this.repository.loadsOnLane(lane.fromCity, lane.toCity)
          : Promise.resolve(new Map<string, number>()),
        this.repository.partnerRatings(),
        // Brokers Placement put on this load's list by hand ("Add broker").
        this.repository.sourcingBrokers.findBy({ sourcingId }),
      ]);
      const addedPartners = addedRows.length
        ? await this.repository.partners.findBy({ id: In(addedRows.map((row) => row.partnerId)) })
        : [];
      const listed = placementBrokerList(
        matches,
        addedPartners.map((partner) => ({
          partnerId: partner.id,
          brokerId: partner.brokerId,
          name: partner.name,
          phone: partner.phone,
        })),
        onLane,
        ratings,
      );
      // What the list shows next to each broker — truck types, base region and the person to call
      // — comes from the broker master behind the partner.
      const brokerIds = listed.map((broker) => broker.brokerId).filter(Boolean) as string[];
      const masters = brokerIds.length
        ? await this.repository.brokerMaster.findBy({ id: In(brokerIds) })
        : [];
      const blocked = await Promise.all(
        listed.map(async (broker) => {
          const master = masters.find((row) => row.id === broker.brokerId);
          return this.blacklist?.find('broker', {
            pan: master?.panNumber,
            phones: [broker.phone, master?.phone],
          });
        }),
      );
      const brokers = listed.filter((_, index) => !blocked[index]);
      const whatsapp = await this.whatsappActivityByPartner(sourcingId);
      return {
        lane,
        brokers: brokers.map((broker) => {
          const master = masters.find((row) => row.id === broker.brokerId);
          return {
            ...broker,
            truckTypes: truckTypeListLabels(master?.truckTypes),
            region: master?.base ?? null,
            contactName: master?.truckerName ?? null,
            whatsapp: whatsapp.get(broker.partnerId) ?? null,
          };
        }),
      };
    } catch (error) {
      rethrow(error, 'Failed to match brokers');
    }
  }

  /** Per broker: the load's WhatsApp requirement (sent / failed / not on WhatsApp, delivered and
   *  read times from WhatsApp's reports) and the newest response that came in on WhatsApp. */
  private async whatsappActivityByPartner(
    sourcingId: string,
  ): Promise<Map<string, BrokerWhatsappActivity>> {
    const [sourcing, sends, replies] = await Promise.all([
      this.assertSourcing(sourcingId),
      this.repository.requirementRecipients.findBy({ sourcingId }),
      this.repository.partnerBidResponses.find({
        where: { sourcingId, channel: 'whatsapp' },
        order: { createdAt: 'DESC' },
      }),
    ]);
    const lastReply = new Map<string, BrokerWhatsappReply>();
    for (const reply of replies) {
      if (lastReply.has(reply.partnerId)) continue;
      lastReply.set(reply.partnerId, {
        response: reply.response,
        // The trip total the broker gave.
        rate: this.tripRateOf(reply.rate, sourcing.load),
        at: reply.createdAt.toISOString(),
      });
    }
    return new Map(
      sends.map((send) => [
        send.partnerId,
        {
          status: send.status,
          sentAt: send.createdAt.toISOString(),
          deliveredAt: send.deliveredAt?.toISOString() ?? null,
          readAt: send.readAt?.toISOString() ?? null,
          failReason: send.failReason,
          failure: send.status === 'failed' ? whatsappFailureOf(send.failReason) : null,
          lastReply: lastReply.get(send.partnerId) ?? null,
        },
      ]),
    );
  }

  // --- Owner: Claim and Move load ------------------------------------------------------------

  /** In-app alerts to staff (the bell) — the new owner of a moved load. */
  private staffNotifier?: Pick<LsStaffNotifier, 'notifyUsers'>;

  setStaffNotifier(notifier: Pick<LsStaffNotifier, 'notifyUsers'>): void {
    this.staffNotifier = notifier;
  }

  /** "Claim is the only way a member takes a load." Sets the owner and writes the event. If two
   *  members claim at once the first wins; the second is told who has it ("Claimed by <name>"). An
   *  owned load stays with its owner until Super Admin moves it. */
  async claim(actorId: string, sourcingId: string) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      const now = this.now();
      const result = await this.repository.sourcings.update(
        { id: sourcing.id, placementOwnerId: IsNull() },
        { placementOwnerId: actorId, placementAssignedAt: now },
      );
      if (!result.affected) {
        const current = await this.repository.findSourcing(sourcing.id);
        const ownerId = current?.placementOwnerId ?? null;
        if (ownerId === actorId) throw new ConflictError('This load is already yours');
        const names = await this.repository.staffNames(ownerId ? [ownerId] : []);
        throw new ConflictError(
          `Claimed by ${(ownerId && names.get(ownerId)) || 'another member'}`,
        );
      }
      await this.step(sourcing, actorId, 'load.claimed', 'LS_PLACEMENT_ASSIGNED', {
        from: null,
        to: actorId,
        by: 'self_claim',
      });
      return this.repository.findSourcing(sourcing.id);
    } catch (error) {
      rethrow(error, 'Failed to claim the load');
    }
  }

  /** "Move load" (ADM-PLC-030, Super Admin only): to another Placement member, or back to
   *  unclaimed so anyone can claim it (`ownerId` null). A reason from the list is required; Other
   *  needs a note. The new owner gets an alert; the event keeps old owner, new owner, reason and
   *  who moved it. */
  async moveOwner(actorId: string, sourcingId: string, input: MoveLoadInput) {
    try {
      if (input.reason === 'other' && !input.note?.trim()) {
        throw new ValidationError('Say why the load is moving');
      }
      const sourcing = await this.assertSourcing(sourcingId);
      if (input.ownerId === sourcing.placementOwnerId) {
        throw new ConflictError(
          input.ownerId ? 'The load is already with this member' : 'The load is already unclaimed',
        );
      }
      if (input.ownerId) await this.assertPlacementUsers([input.ownerId]);
      const updated = await this.repository.updateSourcing(sourcing.id, {
        placementOwnerId: input.ownerId,
        placementAssignedAt: input.ownerId ? this.now() : null,
      });
      await this.step(sourcing, actorId, 'load.moved', 'LS_PLACEMENT_ASSIGNED', {
        from: sourcing.placementOwnerId,
        to: input.ownerId,
        by: 'super_admin',
        reason: input.reason,
        note: input.note?.trim() || null,
      });
      if (input.ownerId) {
        await this.staffNotifier?.notifyUsers([input.ownerId], {
          type: 'placement.load_moved',
          title: `${sourcing.load.code} moved to you`,
          body: 'Super Admin moved this load to you. Open it to see where it stands.',
          loadId: sourcing.loadId,
          metadata: { sourcingId: sourcing.id, reason: input.reason },
        });
      }
      return updated;
    } catch (error) {
      rethrow(error, 'Failed to move the load');
    }
  }

  /** "Reassign" (ADM-PLC-031) and "Mark as unclaimed": the owner hands a claimed load to another
   *  Placement member (who is alerted), or releases it back to New loads (`ownerId` null). Only
   *  the owner does this; Super Admin uses Move load. A reason is required; Other needs a note. */
  async reassign(actorId: string, sourcingId: string, input: MoveLoadInput) {
    try {
      if (input.reason === 'other' && !input.note?.trim()) {
        throw new ValidationError('Say why the load is changing hands');
      }
      const sourcing = await this.assertSourcing(sourcingId);
      if (sourcing.placementOwnerId !== actorId) {
        throw new ConflictError('Only the owner of this load can reassign or release it');
      }
      if (input.ownerId === actorId) throw new ConflictError('The load is already yours');
      if (input.ownerId) await this.assertPlacementUsers([input.ownerId]);
      const updated = await this.repository.updateSourcing(sourcing.id, {
        placementOwnerId: input.ownerId,
        placementAssignedAt: input.ownerId ? this.now() : null,
      });
      await this.step(
        sourcing,
        actorId,
        input.ownerId ? 'load.reassigned' : 'load.released',
        'LS_PLACEMENT_ASSIGNED',
        {
          from: actorId,
          to: input.ownerId,
          by: 'owner',
          reason: input.reason,
          note: input.note?.trim() || null,
        },
      );
      if (input.ownerId) {
        const names = await this.repository.staffNames([actorId]);
        await this.staffNotifier?.notifyUsers([input.ownerId], {
          type: 'placement.load_moved',
          title: `${sourcing.load.code} reassigned to you`,
          body: `${names.get(actorId) ?? 'A member'} handed this load to you. Open it to see where it stands.`,
          loadId: sourcing.loadId,
          metadata: { sourcingId: sourcing.id, reason: input.reason },
        });
      }
      return updated;
    } catch (error) {
      rethrow(error, 'Failed to reassign the load');
    }
  }

  /** Handover doc §3.2: "A [Placement] member sees every active load, claimed by anyone, and
   *  acts on their own claimed loads; Super Admin sees and acts on all. Enforce every rule on the
   *  server." Other teams a route lets through (the Admin team's manual checks) are not Placement
   *  members and pass. */
  async assertCanAct(
    user: PermissionHolder & { id: string },
    target: { sourcingId: string } | { loadId: string },
  ): Promise<void> {
    if (hasPermission(user, LS_SETTINGS_MANAGE) || !hasPermission(user, LS_PLACEMENT)) return;
    const sourcing =
      'sourcingId' in target
        ? await this.repository.findSourcing(target.sourcingId)
        : await this.repository.findSourcingByLoad(target.loadId);
    if (!sourcing) return; // the handler answers Not found
    if (sourcing.placementOwnerId === user.id) return;
    if (!sourcing.placementOwnerId) {
      throw new AuthorizationError('Claim this load first', { reason: 'unclaimed' });
    }
    const names = await this.repository.staffNames([sourcing.placementOwnerId]);
    throw new AuthorizationError(
      `This load is with ${names.get(sourcing.placementOwnerId) ?? 'another member'} — only the owner can act on it`,
      { reason: 'not_owner' },
    );
  }

  private async assertPlacementUsers(userIds: string[]): Promise<void> {
    const roles = await this.repository.findStaffRoles(userIds);
    const wrong = userIds.filter((id) => !PLACEMENT_ROLES.includes(roles.get(id) ?? ''));
    if (wrong.length) {
      throw new ValidationError(`Not on the Placement team: ${wrong.join(', ')}`);
    }
  }

  // --- Inbox -------------------------------------------------------------------------------

  /** "Buckets in work order … plus Reporting today and Waiting on me counts. Each card shows time
   *  since posting." Sorted by reporting time, soonest first. */
  async inbox(actorId: string, filters: { mine?: boolean; tenantId?: string }) {
    try {
      const now = this.now();
      const sourcings = (await this.repository.listPlacementLoads()).filter(
        (sourcing) =>
          (!filters.mine || sourcing.placementOwnerId === actorId) &&
          (!filters.tenantId || sourcing.tenantId === filters.tenantId),
      );
      const open = await this.repository.loadsWithOpenMemo(
        sourcings.map((sourcing) => sourcing.loadId),
        now,
      );
      const items: PlacementInboxItem[] = [];
      for (const sourcing of sourcings) {
        const bucket = placementBucket(
          sourcing.status,
          sourcing.load.status,
          open.has(sourcing.loadId),
        );
        if (!bucket) continue;
        items.push(this.inboxItem(sourcing, bucket));
      }
      items.sort((a, b) => (a.reportingAt ?? '9999').localeCompare(b.reportingAt ?? '9999'));

      const todayEnd = new Date(istMidnight(now).getTime() + DAY_MS).toISOString();
      const counts = Object.fromEntries(
        PLACEMENT_BUCKETS.map((bucket) => [
          bucket,
          items.filter((i) => i.bucket === bucket).length,
        ]),
      ) as Record<PlacementBucket, number>;
      return {
        counts: {
          ...counts,
          reportingToday: items.filter((item) => item.reportingAt && item.reportingAt < todayEnd)
            .length,
          waitingOnMe: items.filter((item) => item.ownerId === actorId).length,
        },
        items,
      };
    } catch (error) {
      rethrow(error, "Failed to read Placement's inbox");
    }
  }

  private inboxItem(sourcing: LsSourcingEntity, bucket: PlacementBucket): PlacementInboxItem {
    const posting = sourcing.load.posting;
    return {
      sourcingId: sourcing.id,
      loadId: sourcing.loadId,
      loadCode: sourcing.load.code,
      tenantId: sourcing.tenantId,
      bucket,
      ownerId: sourcing.placementOwnerId,
      postedAt: sourcing.load.createdAt.toISOString(),
      reportingAt: posting?.pickupAt?.toISOString() ?? null,
      fromCity: posting?.pickupAddress?.city ?? null,
      toCity: posting?.dropAddress?.city ?? null,
    };
  }

  // --- Lost and memo -------------------------------------------------------------------------

  /** "Mark load lost with reason and both rates." Before Loadsmart wins it. */
  async markLost(actorId: string, sourcingId: string, input: MarkLostInput) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      if (!['pending_approval', 'posted', 'bid_sent'].includes(sourcing.status)) {
        throw new ConflictError(`This load is already ${sourcing.status}`);
      }
      // Placement console v2 (ADM-PLC-027): the spec's fixed list, Other with a note. A code from
      // Super Admin → Settings is still taken (the console built before v2 sends those).
      const fixed = reasonLabel(LOST_REASONS, input.reasonCode);
      const reason = fixed
        ? { code: input.reasonCode, label: fixed }
        : (await this.settings.forLoad(sourcing.load)).values.reasonCodes.find(
            (code) => code.code === input.reasonCode && code.active,
          );
      if (!reason)
        throw new ValidationError(`"${input.reasonCode}" is not a reason for a lost load`);
      if (reason.code === 'other' && !input.note?.trim()) {
        throw new ValidationError('Say why the load was lost');
      }
      // "The shipper price, best broker rate and the winning rate (if known) are filled in
      // automatically" — trip totals; what Placement typed wins.
      const filled = await this.lostRatesOf(sourcing);
      const shipperRate = input.shipperRate ?? filled.shipperRate;
      const brokerRate = input.brokerRate ?? filled.brokerRate;
      const updated = await this.repository.updateSourcing(sourcing.id, {
        status: 'lost',
        placementStatus: 'lost',
        lostReasonCode: reason.code,
        lostNote: input.note?.trim() || null,
        lostShipperRate: shipperRate === null ? null : String(shipperRate),
        lostBrokerRate: brokerRate === null ? null : String(brokerRate),
        lostBy: actorId,
        lostAt: this.now(),
      });
      // "No message goes to the shipper or to brokers."
      await this.step(sourcing, actorId, 'load.lost', 'LS_SOURCING_LOST', {
        reasonCode: reason.code,
        reason: reason.label,
        note: input.note?.trim() || null,
        shipperRate,
        brokerRate,
        winningRate: input.winningRate ?? null,
      });
      return updated;
    } catch (error) {
      rethrow(error, 'Failed to mark the load lost');
    }
  }

  /** The shipper's price and the best broker bid, as trip totals, for Mark lost. */
  private async lostRatesOf(sourcing: LsSourcingEntity) {
    const load = sourcing.load;
    const expected = load.expectedRate ?? load.freightValue;
    const bids = await this.repository.partnerBids.findBy({
      sourcingId: sourcing.id,
      status: In(['received', 'sent']),
    });
    const brokerRates = bids
      .map((bid) => this.tripRateOf(bid.rate, load))
      .filter((rate): rate is number => rate !== null);
    return {
      shipperRate: expected ? this.tripRateOf(String(expected), load) : null,
      brokerRate: brokerRates.length ? Math.min(...brokerRates) : null,
    };
  }

  /** "Truck cancelled" — Placement marks the truck cancelled before loading (Truck assigned until
   *  Loaded): the memo is void and tracking stops. `new_truck` puts the load back at Bids received
   *  with the award kept, `reopen` back to Created. The shipper is told (LS_N_0100) and so is the
   *  driver (LS_N_0133). */
  async cancelTruck(actorId: string, loadId: string, input: CancelTruckInput) {
    const sourcing = await this.assertWonLoad(loadId);
    return this.truckCancellations.cancel(sourcing.tenantId, actorId, loadId, input, 'ls_team');
  }

  /** "Withdraw memo" — the open memo can no longer be accepted; a new version can go out. */
  async withdrawMemo(actorId: string, loadId: string, reason: string) {
    const sourcing = await this.assertWonLoad(loadId);
    return this.memoService.withdraw(sourcing.tenantId, actorId, loadId, reason, true);
  }
}
