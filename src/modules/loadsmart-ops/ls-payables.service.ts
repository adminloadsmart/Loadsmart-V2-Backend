import { randomUUID } from 'node:crypto';
import type { ApprovalReminderScheduler } from './approvals/approval-notice.interface';
import { approvalNotice } from './approvals/approval-notice';
import { In, IsNull } from 'typeorm';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
  rethrow,
} from '../../shared/errors';
import { PermissionHolder } from '../../shared/middleware/require-permission.middleware';
import { LS_MONEY_APPROVE, LS_PAYABLES } from '../../shared/constants/permissions';
import { seesEveryPayablesLoad } from './console-rules';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadRepository } from '../loads/core/load.repository';
import { LoadStageService } from '../loads/core/load-stage.service';
import { LoadEntity } from '../loads/entities/load.entity';
import { istDateOf } from '../loads/verification/verification-rules';
import { SettingsReader } from '../settings/settings.types';
import { LsBalanceRequestEntity } from './entities/ls-balance-request.entity';
import { LsOriginalPodEntity, PodCallContact } from './entities/ls-original-pod.entity';
import { LsPartnerPaymentEntity } from './entities/ls-partner-payment.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { LoadsmartRepository } from './loadsmart.repository';
import {
  ApStatus,
  INVOICE_SETTLED_STATUSES,
  LOADSMART_SEQUENCE_SCOPE,
  PodLostBy,
  PodMethod,
  ORIGINAL_POD_STATUSES,
  OriginalPodStatus,
} from './loadsmart.types';
import { daysBetween, originalPodPenalty } from './billing-rules';
import {
  AWB_MESSAGE,
  AWB_PATTERN,
  apStatus,
  availableToRequest,
  balanceBeforeTds,
  businessDateProblem,
  isWholeRupees,
  requestAmounts,
  requestPaid,
} from './payables-rules';
import { LsStaffNotifier } from './ls-staff-notifier';
import { CodeSequenceRepository } from '../loads/code-sequence/code-sequence.repository';
import { PaymentMode } from '../loads/money/charge.types';
import { LsServiceBase } from './ls-base';
import { attachPaymentProof } from './ls-payment-proof';
import { StorageService } from '../storage/storage.service';
import { LoadDocumentService } from '../loads/documents/load-document.service';

export interface OriginalPodUpdateInput {
  status?: OriginalPodStatus;
  courierName?: string;
  docketNumber?: string;
  holder?: string;
}

/** The member acting: their id and the permissions that say whether they see every load. */
export type ApActor = PermissionHolder & { id: string };

const round2 = (value: number) => Math.round(value * 100) / 100;
const BALANCE_REQUEST_OFFSET = 1000;

export interface PayablesQueueQuery {
  view: 'new' | 'mine' | 'all';
  status?: ApStatus[];
  search?: string;
  /** Super Admin's member filter on view=all. */
  ownerId?: string;
  page?: number;
  limit?: number;
}

export interface PodMethodInput {
  method: PodMethod;
  courierName?: string;
  awb?: string;
  expectedOn: string;
  note?: string;
}

export interface PodLostInput {
  lostBy: PodLostBy;
  lostOn: string;
  note?: string;
}

export interface DeductionInput {
  amount: number;
  reason: string;
}

export interface RaiseBalanceInput {
  /** Whole rupees; omitted asks for everything available. */
  amount?: number;
  note?: string;
}

export interface BalanceDecisionInput {
  decision: 'approved' | 'rejected';
  reason?: string;
}

export interface BalancePaymentInput {
  amount: number;
  utrReference: string;
  mode: PaymentMode;
  paidOn: string;
  proofFileKey: string;
}

export interface PodCallInput {
  outcome: string;
  note?: string;
  contact?: PodCallContact;
  name?: string;
  phone?: string;
  followUpOn?: string;
}

/** The papers Payables works from — never the shipper's invoices, debit notes or payments. */
const AP_DOCUMENT_TYPES: readonly string[] = [
  'signed_lr',
  'elr',
  'load_memo',
  'loading_slip',
  'loading_photo',
  'weighing_slip',
  'pod_front',
  'pod_back',
  'damage_photo',
  'claim_evidence',
  'rc_copy',
  'driver_licence_front',
  'driver_licence_back',
];

/** The timeline steps Payables sees on a load: its own, not the shipper-side money. */
const AP_STEP_PATTERN = /^(payables_|original_pod|partner_|deduction_)/;

export interface OriginalPodFilter {
  status?: OriginalPodStatus[];
  pastDue?: boolean;
  /** Shippers billed on the original POD. */
  shipperNeedsOriginal?: boolean;
}

/**
 * Payables (Y01, Y03): follows up the original POD until it is filed at Mohali, raises the
 * carrier's balance on it for Super Admin, and records the UTR once paid. "Never on the image.
 * With damage noted, waits for the shipper's payment." Shipper rates are never shown here. The
 * partner gets the payment advice (LS_N_0112) and the original POD receipt (LS_N_0117) on
 * WhatsApp through the party notifier.
 */
export class LsPayablesService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly loadRepository: LoadRepository,
    private readonly stageService: LoadStageService,
    private readonly settings: SettingsReader,
    private readonly storageService: StorageService,
    private readonly documents: LoadDocumentService,
    private readonly staffNotifier: LsStaffNotifier,
    private readonly codeSequenceRepository: CodeSequenceRepository,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  private approvalReminders?: ApprovalReminderScheduler;

  /** The 30-minute reminder for what waits for Super Admin (set once, at module wiring). */
  setApprovalReminders(reminders: ApprovalReminderScheduler): void {
    this.approvalReminders = reminders;
  }

  /** Stage hook: a delivered Loadsmart load joins the original POD tracker. */
  async openTracker(load: LoadEntity): Promise<void> {
    if (await this.repository.originalPods.findOneBy({ loadId: load.id })) return;
    const sourcing = await this.repository.findSourcingByLoad(load.id);
    if (!sourcing) return;
    await this.repository.originalPods.save(
      this.repository.originalPods.create({
        tenantId: load.tenantId,
        loadId: load.id,
        sourcingId: sourcing.id,
        deliveredOn: istDateOf(load.deliveredAt ?? this.now()),
      }),
    );
    await this.refreshApStatus(sourcing.id);
  }

  // --- Original POD tracker (Y03) ------------------------------------------------------------

  async listOriginalPods(filter: OriginalPodFilter) {
    const rows = await this.repository.originalPods.find({
      where: filter.status?.length
        ? { status: In(filter.status) }
        : { status: In(ORIGINAL_POD_STATUSES.filter((status) => status !== 'received_filed')) },
      order: { deliveredOn: 'ASC' },
      take: 500,
    });
    const today = istDateOf(this.now());
    const views = [];
    for (const row of rows) {
      const sourcing = await this.repository.findSourcingByLoad(row.loadId);
      if (!sourcing) continue;
      const view = await this.trackerView(row, sourcing, today);
      if (filter.pastDue && view.daysLate === 0) continue;
      if (filter.shipperNeedsOriginal && !view.shipperNeedsOriginal) continue;
      views.push(view);
    }
    return views;
  }

  /** The tracker's status by hand (dispatched, not contactable, not traceable). Received goes
   *  through markPodReceived, so it always carries a checked date. */
  async updateOriginalPod(actor: ApActor, loadId: string, input: OriginalPodUpdateInput) {
    try {
      if (input.status === 'received_filed') {
        return await this.markPodReceived(actor, loadId, { receivedOn: istDateOf(this.now()) });
      }
      const sourcing = await this.assertCanAct(actor, loadId);
      const row = await this.assertTracker(loadId);
      if (row.status === 'received_filed') {
        throw new ConflictError('The original POD is already received and filed');
      }
      const now = this.now();
      const status = input.status ?? row.status;
      if (status === 'dispatched' && !(input.docketNumber ?? row.docketNumber)) {
        throw new ValidationError('Add the courier docket number');
      }
      if (input.docketNumber !== undefined && !AWB_PATTERN.test(input.docketNumber)) {
        throw new ValidationError(AWB_MESSAGE);
      }
      const fields: Partial<LsOriginalPodEntity> = {
        status,
        ...(input.courierName !== undefined ? { courierName: input.courierName } : {}),
        ...(input.docketNumber !== undefined ? { docketNumber: input.docketNumber } : {}),
        ...(input.holder !== undefined ? { holder: input.holder } : {}),
        ...(status === 'dispatched' && !row.dispatchedAt ? { dispatchedAt: now } : {}),
        ...(status === 'not_traceable' ? { indemnityBondRequired: true } : {}),
        updatedBy: actor.id,
      };
      await this.repository.originalPods.update({ id: row.id }, fields);
      await this.step(sourcing, actor.id, `original_pod_${status}`, 'LS_ORIGINAL_POD_RECEIVED', {
        ...input,
      });
      await this.refreshApStatus(sourcing.id);
      return (await this.repository.originalPods.findOneBy({ id: row.id }))!;
    } catch (error) {
      rethrow(error, 'Failed to update the original POD');
    }
  }

  async logCall(actor: ApActor, loadId: string, input: PodCallInput) {
    try {
      await this.assertCanAct(actor, loadId);
      const row = await this.assertTracker(loadId);
      await this.repository.originalPods.update(
        { id: row.id },
        {
          calls: [
            ...row.calls,
            {
              id: randomUUID(),
              at: this.now().toISOString(),
              by: actor.id,
              ...this.callFields(input),
            },
          ],
          updatedBy: actor.id,
        },
      );
      return (await this.repository.originalPods.findOneBy({ id: row.id }))!;
    } catch (error) {
      rethrow(error, 'Failed to log the call');
    }
  }

  /** Corrects a logged call; when it was made and by whom stay as they were. */
  async updateCall(actor: ApActor, loadId: string, callId: string, input: PodCallInput) {
    try {
      await this.assertCanAct(actor, loadId);
      const row = await this.assertTracker(loadId);
      if (!row.calls.some((call) => (call.id ?? call.at) === callId)) {
        throw new NotFoundError(`Call ${callId} not found`);
      }
      row.calls = row.calls.map((call) =>
        (call.id ?? call.at) === callId ? { ...call, ...this.callFields(input) } : call,
      );
      row.updatedBy = actor.id;
      await this.repository.originalPods.save(row);
      return row;
    } catch (error) {
      rethrow(error, 'Failed to update the call');
    }
  }

  private callFields(input: PodCallInput) {
    return {
      outcome: input.outcome,
      note: input.note?.trim() || null,
      contact: input.contact ?? 'other',
      name: input.name?.trim() || null,
      phone: input.phone?.trim() || null,
      followUpOn: input.followUpOn ?? null,
    };
  }

  // --- Ownership -----------------------------------------------------------------------------

  /** "Claim this load as mine": a Payables member takes a load nobody runs yet. The first claim
   *  wins — one update that only succeeds while the owner is empty. */
  async claimLoad(actorId: string, loadId: string) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const result = await this.repository.sourcings.update(
        { id: sourcing.id, payablesOwnerId: IsNull() },
        { payablesOwnerId: actorId, payablesClaimedAt: this.now() },
      );
      if (!result.affected) {
        throw new ConflictError(
          sourcing.payablesOwnerId === actorId
            ? 'This load is already yours'
            : 'Another Payables member already runs this load',
        );
      }
      await this.step(sourcing, actorId, 'payables_owner_claimed', 'LS_PAYABLES_ASSIGNED', {
        from: null,
        to: actorId,
        by: 'self_claim',
      });
      await this.refreshApStatus(sourcing.id);
      return this.repository.findSourcingByLoad(loadId);
    } catch (error) {
      rethrow(error, 'Failed to claim the load');
    }
  }

  /** "Mark as unclaimed": the load goes back to New loads. Its owner or Super Admin may do it. */
  async unclaimLoad(actor: PermissionHolder & { id: string }, loadId: string) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      if (!sourcing.payablesOwnerId) throw new ConflictError('Nobody has claimed this load');
      this.assertRunsLoad(actor, sourcing.payablesOwnerId);
      const moved = await this.repository.movePayablesOwner(
        sourcing.id,
        sourcing.payablesOwnerId,
        null,
        this.now(),
      );
      if (!moved) throw new ConflictError('This load changed hands; reload it');
      await this.step(sourcing, actor.id, 'payables_owner_released', 'LS_PAYABLES_ASSIGNED', {
        from: sourcing.payablesOwnerId,
        to: null,
        by: sourcing.payablesOwnerId === actor.id ? 'self_release' : 'super_admin',
      });
      await this.refreshApStatus(sourcing.id);
      return this.repository.findSourcingByLoad(loadId);
    } catch (error) {
      rethrow(error, 'Failed to mark the load as unclaimed');
    }
  }

  /** "Reassign": the load's owner (or Super Admin) hands it to another Payables member, who sees
   *  its whole history. */
  async reassignLoad(actor: PermissionHolder & { id: string }, loadId: string, ownerId: string) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      if (!sourcing.payablesOwnerId) {
        throw new ConflictError('Claim the load before reassigning it');
      }
      this.assertRunsLoad(actor, sourcing.payablesOwnerId);
      if (ownerId === sourcing.payablesOwnerId) {
        throw new ConflictError('The load is already with this member');
      }
      await this.assertOnPayablesTeam(ownerId);
      const moved = await this.repository.movePayablesOwner(
        sourcing.id,
        sourcing.payablesOwnerId,
        ownerId,
        this.now(),
      );
      if (!moved) throw new ConflictError('This load changed hands; reload it');
      await this.step(sourcing, actor.id, 'payables_owner_moved', 'LS_PAYABLES_ASSIGNED', {
        from: sourcing.payablesOwnerId,
        to: ownerId,
        by: sourcing.payablesOwnerId === actor.id ? 'reassigned_by_owner' : 'super_admin',
      });
      await this.refreshApStatus(sourcing.id);
      return this.repository.findSourcingByLoad(loadId);
    } catch (error) {
      rethrow(error, 'Failed to reassign the load');
    }
  }

  /** Super Admin moves a load to any Payables member (or back to New loads with a null owner). */
  async moveOwner(actorId: string, sourcingId: string, ownerId: string | null) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      if (ownerId) await this.assertOnPayablesTeam(ownerId);
      await this.repository.updateSourcing(sourcing.id, {
        payablesOwnerId: ownerId,
        payablesClaimedAt: ownerId ? this.now() : null,
      });
      await this.step(sourcing, actorId, 'payables_owner_moved', 'LS_PAYABLES_ASSIGNED', {
        from: sourcing.payablesOwnerId,
        to: ownerId,
        by: 'super_admin',
      });
      await this.refreshApStatus(sourcing.id);
      return this.repository.findSourcingByLoad(sourcing.loadId);
    } catch (error) {
      rethrow(error, 'Failed to move the load');
    }
  }

  /** Only the member running the load, or Super Admin, may release or hand it on. */
  private assertRunsLoad(actor: PermissionHolder & { id: string }, ownerId: string) {
    if (ownerId !== actor.id && !seesEveryPayablesLoad(actor)) {
      throw new AuthorizationError('Only the member running this load or Super Admin can do this');
    }
  }

  private async assertOnPayablesTeam(userId: string) {
    const holders = await this.repository.listStaffWithPermission([LS_PAYABLES]);
    if (!holders.some((user) => user.id === userId)) {
      throw new ValidationError(`Not on the Payables team: ${userId}`);
    }
  }

  // --- Queue (handover §8.1) ------------------------------------------------------------------

  /** New loads (nobody claimed), My loads (the member's own, filtered by AP status) or All loads
   *  (Super Admin, unclaimed ones included). A member never lists another member's loads. */
  async queue(actor: ApActor, query: PayablesQueueQuery) {
    const everyLoad = seesEveryPayablesLoad(actor);
    if (query.view === 'all' && !everyLoad) {
      throw new AuthorizationError('Only Super Admin sees every Payables load');
    }
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 100);
    const { rows, total } = await this.repository.payablesQueue({
      view: query.view,
      ownerId: actor.id,
      memberId: query.ownerId,
      status: query.status,
      search: query.search?.trim() || undefined,
      page,
      limit,
    });
    // Routes come from the posting and requisition, which the queue query does not join.
    const routed = await this.repository.findSourcingsByIds(rows.map((row) => row.sourcing.id));
    const names = await this.repository.staffNames(
      rows.flatMap((row) => row.sourcing.payablesOwnerId ?? []),
    );
    const items = [];
    for (const { sourcing, shipperName } of rows) {
      const facts = await this.balanceFacts(sourcing);
      items.push(
        this.queueItem(
          sourcing,
          sourcing.tracker,
          facts,
          routed.find((row) => row.id === sourcing.id)?.load ?? sourcing.load,
          shipperName,
          names,
        ),
      );
    }
    // Super Admin without a member filter sees every load, unclaimed ones included.
    const wholeDesk = everyLoad && !query.ownerId;
    const countsFor = query.view === 'mine' || !everyLoad ? actor.id : query.ownerId;
    const counts = await this.repository.payablesStatusCounts(countsFor);
    if (everyLoad && !countsFor) {
      const unclaimed = await this.repository.payablesUnclaimedByIssue();
      counts.delivered_with_issues = (counts.delivered_with_issues ?? 0) + unclaimed.withIssues;
      counts.delivered_without_issues =
        (counts.delivered_without_issues ?? 0) + unclaimed.withoutIssues;
    }
    const tabs = await this.repository.payablesTabCounts(everyLoad ? query.ownerId : actor.id);
    return {
      items,
      total,
      page,
      limit,
      counts,
      tabCounts: {
        new: tabs.new,
        mine: wholeDesk ? tabs.all : tabs.claimed,
        approvals: everyLoad ? await this.repository.countPendingBalanceRequests() : 0,
      },
    };
  }

  private queueItem(
    sourcing: LsSourcingEntity,
    tracker: LsOriginalPodEntity,
    facts: Awaited<ReturnType<LsPayablesService['balanceFacts']>>,
    routeLoad: LoadEntity,
    shipperName: string | null,
    names: Map<string, string>,
  ) {
    const load = sourcing.load;
    const endsOn = tracker.receivedOn ?? tracker.lostOn ?? istDateOf(this.now());
    const owner = sourcing.payablesOwnerId;
    return {
      sourcingId: sourcing.id,
      load: {
        id: sourcing.loadId,
        code: load.code,
        lrNumber: load.elrNumber,
        tenantId: sourcing.tenantId,
        vehicleNumber: load.vehicleNumber,
      },
      route: {
        from: routeLoad.posting?.pickupAddress?.city ?? null,
        to:
          routeLoad.posting?.dropAddress?.city ??
          routeLoad.requisition?.customerDeliveryPoint?.city ??
          null,
      },
      shipperName,
      carrier: sourcing.partner
        ? {
            id: sourcing.partner.id,
            name: sourcing.partner.name,
            type: sourcing.partner.partnerType,
          }
        : null,
      apStatus: sourcing.apStatus,
      deliveredWithIssues: facts.hasIssues,
      owner: owner ? { id: owner, name: names.get(owner) ?? null } : null,
      claimedAt: sourcing.payablesClaimedAt,
      podImageOn: tracker.deliveredOn,
      originalPod: {
        method: tracker.method,
        courierName: tracker.courierName,
        awb: tracker.docketNumber,
        expectedOn: tracker.expectedOn,
        receivedOn: tracker.receivedOn,
        lostBy: tracker.lostBy,
        lostOn: tracker.lostOn,
      },
      daysInBucket: daysBetween(tracker.deliveredOn, endsOn),
      podPenalty: facts.figures.penalty,
      beforeTds: facts.beforeTds,
      carrierBalance: facts.available,
      lastRequestRejected: facts.requests.at(-1)?.status === 'rejected',
    };
  }

  // --- The load page ---------------------------------------------------------------------------

  /** Everything the Payables load page shows. A member sees unclaimed loads and their own. */
  async loadDetail(actor: ApActor, loadId: string) {
    const won = await this.assertWonLoad(loadId);
    const everyLoad = seesEveryPayablesLoad(actor);
    if (!everyLoad && won.payablesOwnerId && won.payablesOwnerId !== actor.id) {
      throw new AuthorizationError('Another Payables member runs this load');
    }
    const [sourcing] = await this.repository.findSourcingsByIds([won.id]);
    if (!sourcing) throw new NotFoundError(`Loadsmart load ${loadId} not found`);
    const tracker = await this.assertTracker(loadId);
    const load = sourcing.load;
    const [facts, balance, partner, organizations, terms, charges, documents, activity, invoice] =
      await Promise.all([
        this.balanceFacts(sourcing),
        this.balancePreview(loadId),
        sourcing.partnerId ? this.repository.findPartnerWithBroker(sourcing.partnerId) : null,
        this.repository.organizationNames([sourcing.tenantId]),
        this.repository.findTerms(sourcing.tenantId),
        this.repository.listCharges(sourcing.tenantId, loadId),
        this.repository.loadDocumentRows(sourcing.tenantId, loadId),
        this.loadActivityService.listByLoad(sourcing.tenantId, loadId),
        this.repository.findInvoice(sourcing.tenantId, loadId),
      ]);
    const arTicket = await this.repository.arTickets.findOneBy({ loadId, kind: 'balance' });
    const names = await this.repository.staffNames(
      [
        sourcing.payablesOwnerId,
        ...tracker.calls.map((call) => call.by),
        ...balance.requests.flatMap((request) => [request.raisedBy, request.decidedBy]),
        ...balance.requests.flatMap((request) => request.payments.map((p) => p.recordedBy)),
        ...documents.map((document) => document.uploadedBy),
      ].filter((id): id is string => !!id),
    );
    const nameOf = (id: string | null) => (id ? (names.get(id) ?? null) : null);
    const shipperPaid =
      (!!arTicket?.closedHow && ['paid', 'excess', 'short'].includes(arTicket.closedHow)) ||
      (!!invoice && INVOICE_SETTLED_STATUSES.includes(invoice.status));
    const broker = partner?.broker ?? null;
    return {
      ...this.queueItem(sourcing, tracker, facts, load, organizations[0]?.name ?? null, names),
      podNote: tracker.note,
      lostNote: tracker.lostNote,
      driver: { name: load.driverName, phone: load.driverNumber },
      carrierDetail: {
        phone: partner?.phone ?? null,
        bankName: partner?.bankName ?? null,
        bankAccountName: partner?.bankAccountName ?? null,
        panNumber: broker?.panNumber ?? null,
        aadhaarLinked: broker?.aadhaarLinkedToPan ?? false,
        tdsDeclarationOnFile: partner?.tdsDeclarationOnFile ?? false,
      },
      delivery: {
        issue: load.shortageOrDamage,
        details: load.deliveryIssueDetails,
        remarks: load.podRemarks,
      },
      shipperNeedsOriginal: terms?.podType === 'original',
      shipperPayment: {
        paid: shipperPaid,
        paidAt: shipperPaid ? (arTicket?.closedAt ?? null) : null,
      },
      // A charge that did not go with the advance is paid with the balance.
      charges: charges
        .filter((charge) => charge.status === 'approved')
        .map((charge) => ({
          id: charge.id,
          type: charge.chargeType,
          amount: Number(charge.amount),
          withAdvance: charge.partnerPaymentId !== null,
        })),
      balance: {
        ...balance,
        requests: balance.requests.map((request) => ({
          ...request,
          raisedByName: nameOf(request.raisedBy),
          decidedByName: nameOf(request.decidedBy),
          payments: request.payments.map((payment) => ({
            ...payment,
            recordedByName: nameOf(payment.recordedBy),
          })),
        })),
      },
      documents: documents
        .filter((document) => AP_DOCUMENT_TYPES.includes(document.docType))
        .map((document) => ({
          id: document.id,
          docType: document.docType,
          fileKey: document.fileKey,
          uploadedByName: nameOf(document.uploadedBy),
          createdAt: document.createdAt,
        })),
      calls: tracker.calls
        .map((call) => ({ ...call, id: call.id ?? call.at, byName: nameOf(call.by) }))
        .reverse(),
      activity: activity
        .filter((entry) => entry.toValue && AP_STEP_PATTERN.test(entry.toValue))
        .map((entry) => ({
          id: entry.id,
          step: entry.toValue!,
          byName: entry.actorName,
          at: entry.createdAt,
          metadata: entry.metadata,
        }))
        .reverse(),
    };
  }

  // --- Original POD: how it is coming, received, lost (handover §8.3) -------------------------

  /** "First action after claiming": the driver brings the original, or a courier carries it
   *  (courier name and AWB), with the day it is expected at the office. Editable until received. */
  async setPodMethod(actor: ApActor, loadId: string, input: PodMethodInput) {
    try {
      const sourcing = await this.assertCanAct(actor, loadId);
      const row = await this.assertTracker(loadId);
      if (row.status === 'received_filed') {
        throw new ConflictError('The original POD is already received and filed');
      }
      if (input.method === 'courier') {
        if (!input.courierName?.trim()) throw new ValidationError('Add the courier name');
        if (!input.awb || !AWB_PATTERN.test(input.awb)) throw new ValidationError(AWB_MESSAGE);
      }
      const now = this.now();
      const fields: Partial<LsOriginalPodEntity> = {
        method: input.method,
        courierName: input.method === 'courier' ? input.courierName!.trim() : null,
        docketNumber: input.method === 'courier' ? input.awb! : null,
        expectedOn: input.expectedOn,
        note: input.note?.trim() || null,
        ...(row.status === 'yet_to_dispatch' ? { status: 'dispatched', dispatchedAt: now } : {}),
        updatedBy: actor.id,
      };
      await this.repository.originalPods.update({ id: row.id }, fields);
      await this.step(sourcing, actor.id, 'original_pod_method_set', 'LS_ORIGINAL_POD_RECEIVED', {
        method: input.method,
        courierName: fields.courierName,
        awb: fields.docketNumber,
        expectedOn: input.expectedOn,
      });
      await this.refreshApStatus(sourcing.id);
      return (await this.repository.originalPods.findOneBy({ id: row.id }))!;
    } catch (error) {
      rethrow(error, 'Failed to record how the original POD is coming');
    }
  }

  /** "Mark received" with the day it reached the office — back dating allowed, never in the future
   *  or before the POD image was uploaded. It clears a lost mark. */
  async markPodReceived(actor: ApActor, loadId: string, input: { receivedOn: string }) {
    try {
      const sourcing = await this.assertCanAct(actor, loadId);
      const row = await this.assertTracker(loadId);
      if (row.status === 'received_filed') {
        throw new ConflictError('The original POD is already received and filed');
      }
      if (!sourcing.load.deliveredAt || sourcing.load.podStatus !== 'accepted') {
        throw new ConflictError('The original POD follows a decided POD');
      }
      const now = this.now();
      const problem = businessDateProblem(
        input.receivedOn,
        istDateOf(now),
        row.deliveredOn,
        'the POD image upload',
      );
      if (problem) throw new ValidationError(problem);
      const penalty = row.lostBy
        ? 0
        : (
            await this.penaltyFor(
              { ...row, receivedOn: input.receivedOn },
              sourcing,
              istDateOf(now),
            )
          ).penalty;
      await this.repository.originalPods.update(
        { id: row.id },
        {
          status: 'received_filed',
          receivedAt: now,
          filedAt: now,
          receivedOn: input.receivedOn,
          penaltyAmount: String(penalty),
          lostBy: null,
          lostOn: null,
          lostNote: null,
          updatedBy: actor.id,
        },
      );
      await this.loadRepository.update(sourcing.tenantId, loadId, {
        originalPodReceivedAt: now,
        updatedBy: actor.id,
      });
      await this.step(
        sourcing,
        actor.id,
        'original_pod_received_filed',
        'LS_ORIGINAL_POD_RECEIVED',
        {
          receivedOn: input.receivedOn,
          penalty,
        },
      );
      await this.notifyParties?.({
        kind: 'original_pod_received',
        tenantId: sourcing.tenantId,
        loadId,
      });
      await this.refreshApStatus(sourcing.id);
      return (await this.repository.originalPods.findOneBy({ id: row.id }))!;
    } catch (error) {
      rethrow(error, 'Failed to mark the original POD received');
    }
  }

  /** "Mark lost": by the courier or by the driver, the day it was found lost, a note. The balance
   *  can still be requested; no penalty applies to a lost POD for now. */
  async markPodLost(actor: ApActor, loadId: string, input: PodLostInput) {
    try {
      const sourcing = await this.assertCanAct(actor, loadId);
      const row = await this.assertTracker(loadId);
      if (row.status === 'received_filed') {
        throw new ConflictError('The original POD is already received and filed');
      }
      const problem = businessDateProblem(
        input.lostOn,
        istDateOf(this.now()),
        row.deliveredOn,
        'the POD image upload',
      );
      if (problem) throw new ValidationError(problem);
      await this.repository.originalPods.update(
        { id: row.id },
        {
          lostBy: input.lostBy,
          lostOn: input.lostOn,
          lostNote: input.note?.trim() || null,
          penaltyAmount: null,
          updatedBy: actor.id,
        },
      );
      await this.step(sourcing, actor.id, 'original_pod_lost', 'LS_ORIGINAL_POD_RECEIVED', {
        lostBy: input.lostBy,
        lostOn: input.lostOn,
      });
      await this.refreshApStatus(sourcing.id);
      return (await this.repository.originalPods.findOneBy({ id: row.id }))!;
    } catch (error) {
      rethrow(error, 'Failed to mark the original POD lost');
    }
  }

  /** The lost mark can be removed. */
  async clearPodLost(actor: ApActor, loadId: string) {
    try {
      const sourcing = await this.assertCanAct(actor, loadId);
      const row = await this.assertTracker(loadId);
      if (!row.lostBy) throw new ConflictError('The original POD is not marked lost');
      await this.repository.originalPods.update(
        { id: row.id },
        { lostBy: null, lostOn: null, lostNote: null, updatedBy: actor.id },
      );
      await this.step(
        sourcing,
        actor.id,
        'original_pod_lost_cleared',
        'LS_ORIGINAL_POD_RECEIVED',
        {},
      );
      await this.refreshApStatus(sourcing.id);
      return (await this.repository.originalPods.findOneBy({ id: row.id }))!;
    } catch (error) {
      rethrow(error, 'Failed to remove the lost mark');
    }
  }

  // --- Deductions (handover §8.4) -------------------------------------------------------------

  async addDeduction(actor: ApActor, loadId: string, input: DeductionInput) {
    try {
      const sourcing = await this.assertCanAct(actor, loadId);
      const facts = await this.balanceFacts(sourcing);
      this.assertNoPendingRequest(facts);
      this.assertDeductionAmount(input.amount, facts.available);
      const saved = await this.repository.deductions.save(
        this.repository.deductions.create({
          sourcingId: sourcing.id,
          loadId,
          amount: String(input.amount),
          reason: input.reason.trim(),
          source: 'ap',
          createdBy: actor.id,
        }),
      );
      await this.step(sourcing, actor.id, 'deduction_added', 'LS_DEDUCTION_SAVED', {
        amount: input.amount,
        reason: input.reason,
      });
      await this.refreshApStatus(sourcing.id);
      return saved;
    } catch (error) {
      rethrow(error, 'Failed to add the deduction');
    }
  }

  async updateDeduction(
    actor: ApActor,
    loadId: string,
    deductionId: string,
    input: Partial<DeductionInput>,
  ) {
    try {
      const sourcing = await this.assertCanAct(actor, loadId);
      const deduction = await this.assertDeduction(sourcing.id, deductionId);
      const facts = await this.balanceFacts(sourcing);
      this.assertNoPendingRequest(facts);
      const amount = input.amount ?? Number(deduction.amount);
      this.assertDeductionAmount(amount, round2(facts.available + Number(deduction.amount)));
      await this.repository.deductions.update(
        { id: deduction.id },
        { amount: String(amount), reason: input.reason?.trim() ?? deduction.reason },
      );
      await this.step(sourcing, actor.id, 'deduction_edited', 'LS_DEDUCTION_SAVED', {
        deductionId,
        from: Number(deduction.amount),
        to: amount,
      });
      await this.refreshApStatus(sourcing.id);
      return (await this.repository.deductions.findOneBy({ id: deduction.id }))!;
    } catch (error) {
      rethrow(error, 'Failed to edit the deduction');
    }
  }

  async removeDeduction(actor: ApActor, loadId: string, deductionId: string) {
    try {
      const sourcing = await this.assertCanAct(actor, loadId);
      const deduction = await this.assertDeduction(sourcing.id, deductionId);
      this.assertNoPendingRequest(await this.balanceFacts(sourcing));
      await this.repository.deductions.delete({ id: deduction.id });
      await this.step(sourcing, actor.id, 'deduction_removed', 'LS_DEDUCTION_SAVED', {
        deductionId,
        amount: Number(deduction.amount),
      });
      await this.refreshApStatus(sourcing.id);
      return { removed: true };
    } catch (error) {
      rethrow(error, 'Failed to remove the deduction');
    }
  }

  // --- Carrier balance requests (handover §8.5, §8.6) ----------------------------------------

  /** What can be requested now, what holds it, the requests so far and their transfers. */
  async balancePreview(loadId: string) {
    const sourcing = await this.assertWonLoad(loadId);
    const facts = await this.balanceFacts(sourcing);
    const holds = await this.requestBlocks(sourcing, facts);
    const full = requestAmounts(Math.max(facts.available, 0), facts.tdsPercent);
    return {
      beforeTds: facts.beforeTds,
      alreadyRequested: round2(facts.beforeTds - facts.available),
      available: facts.available,
      tdsPercent: facts.tdsPercent,
      figures: facts.figures,
      holds,
      canRaise: holds.length === 0,
      // What a request for everything available would transfer.
      amounts: { ...full, lines: this.requestLines(facts, full.gross) },
      bank: this.bankOf(sourcing),
      deductions: facts.deductions,
      requests: facts.requests.map((request) => ({
        ...request,
        paidTotal: round2(
          facts.transfers
            .filter((transfer) => transfer.requestId === request.id)
            .reduce((sum, transfer) => sum + Number(transfer.amount), 0),
        ),
        payments: facts.transfers.filter((transfer) => transfer.requestId === request.id),
      })),
    };
  }

  /** Raise a request for the full available balance or part of it (whole rupees, not more than
   *  available). One pending at a time; a rejected one is fixed and raised again. */
  async raiseBalanceRequest(actor: ApActor, loadId: string, input: RaiseBalanceInput) {
    try {
      const sourcing = await this.assertCanAct(actor, loadId);
      const facts = await this.balanceFacts(sourcing);
      const holds = await this.requestBlocks(sourcing, facts);
      if (holds.length) throw new ConflictError(`Cannot raise a request: ${holds.join('; ')}`);
      const gross = input.amount ?? facts.available;
      if (gross <= 0 || gross > facts.available + 0.005) {
        throw new ValidationError(`Ask for more than ₹0 and at most ₹${facts.available}`);
      }
      if (gross !== facts.available && !isWholeRupees(gross)) {
        throw new ValidationError('Use whole rupees');
      }
      const amounts = requestAmounts(gross, facts.tdsPercent);
      const now = this.now();
      const request = await this.repository.transaction(async (manager) => {
        const sequence = await this.codeSequenceRepository.next(
          'ls_balance_request',
          LOADSMART_SEQUENCE_SCOPE,
          manager,
        );
        return manager.getRepository(LsBalanceRequestEntity).save(
          manager.getRepository(LsBalanceRequestEntity).create({
            sourcingId: sourcing.id,
            loadId,
            partnerId: sourcing.partnerId!,
            requestNumber: `BR-${BALANCE_REQUEST_OFFSET + sequence}`,
            grossAmount: String(amounts.gross),
            tdsPercent: String(facts.tdsPercent),
            tdsAmount: String(amounts.tds),
            netAmount: String(amounts.net),
            note: input.note?.trim() || null,
            lines: this.requestLines(facts, amounts.gross),
            status: 'pending',
            raisedBy: actor.id,
            raisedAt: now,
          }),
        );
      });
      await this.step(sourcing, actor.id, 'partner_balance_raised', 'LS_PARTNER_BALANCE_RAISED', {
        requestId: request.id,
        requestNumber: request.requestNumber,
        gross: amounts.gross,
        tds: amounts.tds,
        net: amounts.net,
      });
      await this.staffNotifier.notifyPermission(
        [LS_MONEY_APPROVE],
        approvalNotice({
          kind: 'balance',
          type: 'balance_request.raised',
          loadId,
          loadCode: sourcing.load.code,
          amount: amounts.net,
          raisedByName: (await this.repository.staffNames([actor.id])).get(actor.id) ?? null,
          detail: `${request.requestNumber}, net to transfer.`,
          refs: { requestId: request.id },
        }),
        actor.id,
      );
      await this.approvalReminders?.schedule('balance', request.id);
      await this.refreshApStatus(sourcing.id);
      return request;
    } catch (error) {
      rethrow(error, 'Failed to raise the carrier balance request');
    }
  }

  /** Withdraw a pending request: it leaves Super Admin's queue and the deductions unlock. */
  async withdrawBalanceRequest(actor: ApActor, requestId: string) {
    try {
      const request = await this.assertRequest(requestId);
      const sourcing = await this.assertCanAct(actor, request.loadId);
      const result = await this.repository.balanceRequests.update(
        { id: request.id, status: 'pending' },
        { status: 'withdrawn', withdrawnAt: this.now() },
      );
      if (!result.affected) {
        throw new ConflictError(`This request is already ${request.status}`);
      }
      await this.step(
        sourcing,
        actor.id,
        'partner_balance_withdrawn',
        'LS_BALANCE_REQUEST_WITHDRAWN',
        {
          requestId,
          requestNumber: request.requestNumber,
        },
      );
      await this.refreshApStatus(sourcing.id);
      return (await this.repository.balanceRequests.findOneBy({ id: request.id }))!;
    } catch (error) {
      rethrow(error, 'Failed to withdraw the balance request');
    }
  }

  /** Super Admin approves, or rejects with a reason — a rejection goes back to the AP member. */
  async decideBalanceRequest(actorId: string, requestId: string, input: BalanceDecisionInput) {
    try {
      const request = await this.assertRequest(requestId);
      const reason = input.reason?.trim() || null;
      if (input.decision === 'rejected' && !reason) {
        throw new ValidationError('Give a reason to reject the request');
      }
      const result = await this.repository.balanceRequests.update(
        { id: request.id, status: 'pending' },
        {
          status: input.decision,
          decidedBy: actorId,
          decidedAt: this.now(),
          decisionReason: reason,
        },
      );
      if (!result.affected) throw new ConflictError(`This request is already ${request.status}`);
      const sourcing = await this.assertSourcing(request.sourcingId);
      await this.step(
        sourcing,
        actorId,
        `partner_balance_${input.decision}`,
        'LS_PARTNER_PAYMENT_DECIDED',
        { requestId, requestNumber: request.requestNumber, decision: input.decision, reason },
      );
      const verb = input.decision === 'approved' ? 'approved' : 'rejected';
      await this.staffNotifier.notifyUsers([request.raisedBy, sourcing.payablesOwnerId], {
        type: `balance_request.${input.decision}`,
        title: `Carrier balance ${verb} — ${request.requestNumber}`,
        body: `Super Admin ${verb} ${request.requestNumber} for ${sourcing.load.code}${reason ? `: ${reason}` : ''}.`,
        loadId: request.loadId,
        metadata: { requestId, decision: input.decision, reason },
      });
      await this.refreshApStatus(sourcing.id);
      return (await this.repository.balanceRequests.findOneBy({ id: request.id }))!;
    } catch (error) {
      rethrow(error, 'Failed to decide the balance request');
    }
  }

  /** One transfer, recorded only once it has gone through: amount, UTR, mode (NEFT, RTGS or UPI),
   *  the day it was paid (back dating allowed) and the payment advice (required). The request is
   *  paid when its transfers add up to its net; the load, when every live request is paid and
   *  nothing is left to request. */
  async recordBalancePayment(actor: ApActor, requestId: string, input: BalancePaymentInput) {
    try {
      const request = await this.assertRequest(requestId);
      const sourcing = await this.assertCanAct(actor, request.loadId);
      if (request.status !== 'approved') {
        throw new ConflictError(
          request.status === 'pending'
            ? 'The request is paid once Super Admin approves it'
            : `This request is ${request.status}`,
        );
      }
      if (request.paidAt) throw new ConflictError('This request is already paid');
      const earlier = await this.repository.listBalancePayments([request.id]);
      const left = round2(
        Number(request.netAmount) - earlier.reduce((sum, p) => sum + Number(p.amount), 0),
      );
      if (input.amount <= 0 || input.amount > left + 0.005) {
        throw new ValidationError(`Pay more than ₹0 and at most ₹${left}`);
      }
      const now = this.now();
      const problem = businessDateProblem(
        input.paidOn,
        istDateOf(now),
        request.decidedAt ? istDateOf(request.decidedAt) : null,
        'the approval',
      );
      if (problem) throw new ValidationError(problem);
      await attachPaymentProof(
        this.storageService,
        this.documents,
        actor.id,
        sourcing.tenantId,
        sourcing.load,
        input.proofFileKey,
      );
      const payment = await this.repository.balancePayments.save(
        this.repository.balancePayments.create({
          requestId: request.id,
          sourcingId: sourcing.id,
          loadId: request.loadId,
          amount: String(input.amount),
          utrReference: input.utrReference.trim(),
          mode: input.mode,
          paidOn: input.paidOn,
          proofFileKey: input.proofFileKey,
          recordedBy: actor.id,
          recordedAt: now,
        }),
      );
      const requestPaidNow = requestPaid(Number(request.netAmount), [
        ...earlier.map((p) => Number(p.amount)),
        input.amount,
      ]);
      if (requestPaidNow) {
        await this.repository.balanceRequests.update({ id: request.id }, { paidAt: now });
      }
      await this.step(sourcing, actor.id, 'partner_balance_paid', 'LS_PARTNER_PAID', {
        requestId,
        requestNumber: request.requestNumber,
        amount: input.amount,
        utrReference: input.utrReference,
        mode: input.mode,
        paidOn: input.paidOn,
        requestPaid: requestPaidNow,
      });
      await this.closeIfFullyPaid(actor.id, sourcing, now);
      await this.refreshApStatus(sourcing.id);
      return payment;
    } catch (error) {
      rethrow(error, 'Failed to record the balance payment');
    }
  }

  /** Corrects a recorded transfer, under the same checks as recording it. Once the carrier is
   *  fully paid the amount is fixed (the load has moved on it); the rest can still be corrected. */
  async updateBalancePayment(
    actor: ApActor,
    requestId: string,
    paymentId: string,
    input: BalancePaymentInput,
  ) {
    try {
      const request = await this.assertRequest(requestId);
      const sourcing = await this.assertCanAct(actor, request.loadId);
      const all = await this.repository.listBalancePayments([request.id]);
      const payment = all.find((row) => row.id === paymentId);
      if (!payment) throw new NotFoundError(`Payment ${paymentId} not found`);
      const others = all.filter((row) => row.id !== paymentId).map((row) => Number(row.amount));
      const left = round2(Number(request.netAmount) - others.reduce((sum, a) => sum + a, 0));
      if (input.amount <= 0 || input.amount > left + 0.005) {
        throw new ValidationError(`Pay more than ₹0 and at most ₹${left}`);
      }
      const amountChanged = Math.abs(input.amount - Number(payment.amount)) > 0.005;
      if (amountChanged && sourcing.load.partnerBalancePaidAt) {
        throw new ConflictError('The carrier is fully paid, so the amount cannot change');
      }
      const now = this.now();
      const problem = businessDateProblem(
        input.paidOn,
        istDateOf(now),
        request.decidedAt ? istDateOf(request.decidedAt) : null,
        'the approval',
      );
      if (problem) throw new ValidationError(problem);
      if (input.proofFileKey !== payment.proofFileKey) {
        await attachPaymentProof(
          this.storageService,
          this.documents,
          actor.id,
          sourcing.tenantId,
          sourcing.load,
          input.proofFileKey,
        );
      }
      const before = {
        amount: Number(payment.amount),
        utrReference: payment.utrReference,
        mode: payment.mode,
        paidOn: payment.paidOn,
      };
      Object.assign(payment, {
        amount: String(input.amount),
        utrReference: input.utrReference.trim(),
        mode: input.mode,
        paidOn: input.paidOn,
        proofFileKey: input.proofFileKey,
      });
      await this.repository.balancePayments.save(payment);
      const paidNow = requestPaid(Number(request.netAmount), [...others, input.amount]);
      if (paidNow !== (request.paidAt !== null)) {
        await this.repository.balanceRequests.update(
          { id: request.id },
          { paidAt: paidNow ? now : null },
        );
      }
      await this.step(sourcing, actor.id, 'partner_balance_payment_edited', 'LS_PARTNER_PAID', {
        requestId,
        requestNumber: request.requestNumber,
        paymentId,
        before,
        amount: input.amount,
        utrReference: input.utrReference,
        mode: input.mode,
        paidOn: input.paidOn,
      });
      await this.closeIfFullyPaid(actor.id, sourcing, now);
      await this.refreshApStatus(sourcing.id);
      return payment;
    } catch (error) {
      rethrow(error, 'Failed to edit the balance payment');
    }
  }

  /** Every live request paid and nothing left to request: the carrier is paid up. */
  private async closeIfFullyPaid(actorId: string, sourcing: LsSourcingEntity, now: Date) {
    if (sourcing.load.partnerBalancePaidAt) return;
    const facts = await this.balanceFacts(sourcing);
    const allPaid =
      facts.live.length > 0 &&
      facts.live.every((live) => live.paidAt !== null) &&
      facts.available <= 0.005;
    if (!allPaid) return;
    const updated = await this.loadRepository.update(sourcing.tenantId, sourcing.loadId, {
      partnerBalancePaidAt: now,
      updatedBy: actorId,
    });
    if (updated) await this.stageService.closeIfReady(sourcing.tenantId, actorId, updated);
  }

  /** Re-works the saved AP status after anything that can change it — also called by the other
   *  teams' services (a shipper payment unlocks the balance on a Delivered with issues load). */
  async refreshApStatus(sourcingId: string): Promise<void> {
    const sourcing = await this.assertSourcing(sourcingId);
    const tracker = await this.repository.originalPods.findOneBy({ loadId: sourcing.loadId });
    if (!tracker) return;
    const facts = await this.balanceFacts(sourcing);
    const status = apStatus({
      unclaimed: !sourcing.payablesOwnerId,
      requests: facts.requests.map((request) => ({
        status: request.status,
        paid: request.paidAt !== null,
      })),
      availableToRequest: facts.available,
      podLost: facts.podLost,
      podReceived: facts.podReceived,
      podMethodRecorded: tracker.method !== null,
      deliveredWithIssues: facts.hasIssues,
    });
    if (status !== sourcing.apStatus) {
      await this.repository.sourcings.update({ id: sourcing.id }, { apStatus: status });
    }
  }

  /** What can still be requested, from the load's current facts. */
  private async balanceFacts(sourcing: LsSourcingEntity) {
    const load = sourcing.load;
    const tracker = await this.repository.originalPods.findOneBy({ loadId: load.id });
    const advance = await this.repository.findPartnerPayment(sourcing.id, 'advance');
    const claim = await this.repository.findClaim(load.id);
    const deductions = await this.repository.listDeductions(sourcing.id);
    const requests = await this.repository.listBalanceRequests(sourcing.id);
    const transfers = await this.repository.listBalancePayments(requests.map((r) => r.id));
    const podReceived = tracker?.status === 'received_filed';
    const podLost = !!tracker?.lostBy && !podReceived;
    const penalty =
      !tracker || podLost
        ? 0
        : tracker.penaltyAmount !== null
          ? Number(tracker.penaltyAmount)
          : (await this.penaltyFor(tracker, sourcing, istDateOf(this.now()))).penalty;
    const figures = {
      partnerTrip: this.partnerTrip(sourcing, load),
      approvedCharges: await this.repository.approvedChargesTotal(sourcing.tenantId, load.id),
      advancePaid: advance?.status === 'paid' ? Number(advance.grossAmount) : 0,
      penalty,
      csDeduction: Number(claim?.partnerRecovery ?? 0),
      apDeductions: round2(deductions.reduce((sum, d) => sum + Number(d.amount), 0)),
    };
    const beforeTds = balanceBeforeTds(figures);
    const live = requests.filter((r) => r.status === 'pending' || r.status === 'approved');
    return {
      tracker,
      advance,
      claim,
      deductions,
      requests,
      transfers,
      live,
      figures,
      beforeTds,
      available: availableToRequest(
        beforeTds,
        live.map((r) => Number(r.grossAmount)),
      ),
      tdsPercent: await this.carrierTdsPercent(sourcing.partnerId),
      podReceived,
      podLost,
      hasIssues:
        !!claim || load.status === 'delivered_with_issues' || load.deliveryIssueDetails !== null,
    };
  }

  /** Why a request cannot be raised now (§8.5) — shown on the page when blocked. */
  private async requestBlocks(
    sourcing: LsSourcingEntity,
    facts: Awaited<ReturnType<LsPayablesService['balanceFacts']>>,
  ): Promise<string[]> {
    const holds: string[] = [];
    if (!facts.podReceived && !facts.podLost) {
      holds.push('the original POD is not received or marked lost');
    }
    if (facts.advance && facts.advance.status !== 'paid' && facts.advance.status !== 'rejected') {
      holds.push('the carrier advance is not paid yet');
    }
    if (facts.claim && facts.claim.status !== 'settled') holds.push('the claim is still open');
    if (facts.hasIssues) {
      const invoice = await this.repository.findInvoice(sourcing.tenantId, sourcing.loadId);
      // Receivables recording the shipper's payment closes the AR balance ticket as paid.
      const arTicket = await this.repository.arTickets.findOneBy({
        loadId: sourcing.loadId,
        kind: 'balance',
      });
      const arPaid =
        !!arTicket?.closedHow && ['paid', 'excess', 'short'].includes(arTicket.closedHow);
      if (!arPaid && (!invoice || !INVOICE_SETTLED_STATUSES.includes(invoice.status))) {
        holds.push("the shipper hasn't paid yet (delivered with issues)");
      }
    }
    const bank = this.bankOf(sourcing);
    if (!bank.bankAccountNumber || !bank.bankIfsc) {
      holds.push('the carrier has no bank account on file — ask Approval to add it');
    }
    if (facts.requests.some((request) => request.status === 'pending')) {
      holds.push('another balance request is pending');
    }
    if (facts.available <= 0.005) holds.push('nothing is left to request');
    return holds;
  }

  private bankOf(sourcing: LsSourcingEntity) {
    const partner = sourcing.partner;
    return {
      partnerName: partner?.name ?? null,
      bankAccountNumber: partner?.bankAccountNumber ?? null,
      bankIfsc: partner?.bankIfsc ?? null,
      upiId: partner?.upiId ?? null,
    };
  }

  private requestLines(
    facts: Awaited<ReturnType<LsPayablesService['balanceFacts']>>,
    gross: number,
  ) {
    const f = facts.figures;
    const tds = requestAmounts(gross, facts.tdsPercent).tds;
    const alreadyRequested = round2(facts.beforeTds - facts.available);
    const lines = [
      { label: 'Carrier freight', amount: round2(f.partnerTrip) },
      { label: 'Approved charges', amount: round2(f.approvedCharges) },
      { label: 'Advance paid', amount: -round2(f.advancePaid) },
      ...(f.penalty ? [{ label: 'Late original POD', amount: -round2(f.penalty) }] : []),
      ...(f.csDeduction
        ? [{ label: 'Customer Support deduction', amount: -round2(f.csDeduction) }]
        : []),
      ...(f.apDeductions ? [{ label: 'Deductions', amount: -round2(f.apDeductions) }] : []),
      ...(alreadyRequested ? [{ label: 'Already requested', amount: -alreadyRequested }] : []),
      ...(round2(facts.available - gross) > 0
        ? [{ label: 'Left for a later request', amount: -round2(facts.available - gross) }]
        : []),
      { label: `TDS at ${facts.tdsPercent}%`, amount: -tds },
    ];
    return lines.filter((line) => line.amount !== 0 || line.label.startsWith('TDS'));
  }

  private assertNoPendingRequest(facts: { requests: LsBalanceRequestEntity[] }) {
    if (facts.requests.some((request) => request.status === 'pending')) {
      throw new ConflictError(
        'Deductions can only change while no balance request is pending — withdraw it first',
      );
    }
  }

  private assertDeductionAmount(amount: number, available: number) {
    if (!isWholeRupees(amount) || amount <= 0) {
      throw new ValidationError('Use whole rupees, above zero');
    }
    if (amount > available + 0.005) {
      throw new ValidationError(
        `A deduction cannot be more than the ₹${available} not yet requested`,
      );
    }
  }

  private async assertDeduction(sourcingId: string, deductionId: string) {
    const deduction = await this.repository.deductions.findOneBy({ id: deductionId, sourcingId });
    if (!deduction) throw new NotFoundError(`Deduction ${deductionId} not found`);
    return deduction;
  }

  private async assertRequest(requestId: string) {
    const request = await this.repository.balanceRequests.findOneBy({ id: requestId });
    if (!request) throw new NotFoundError(`Balance request ${requestId} not found`);
    return request;
  }

  /** A member acts only on loads they have claimed; Super Admin on every load (handover §3.2). */
  private async assertCanAct(actor: ApActor, loadId: string): Promise<LsSourcingEntity> {
    const sourcing = await this.assertWonLoad(loadId);
    if (seesEveryPayablesLoad(actor)) return sourcing;
    if (!sourcing.payablesOwnerId) throw new AuthorizationError('Claim this load first');
    if (sourcing.payablesOwnerId !== actor.id) {
      throw new AuthorizationError('Another Payables member runs this load');
    }
    return sourcing;
  }

  private async penaltyFor(row: LsOriginalPodEntity, sourcing: LsSourcingEntity, today: string) {
    const { values } = await this.settings.forLoad(sourcing.load);
    return originalPodPenalty(
      row.deliveredOn,
      row.receivedOn ?? (row.receivedAt ? istDateOf(row.receivedAt) : today),
      values.originalPodDueDays,
      values.originalPodPenaltyPerDay,
    );
  }

  private async trackerView(row: LsOriginalPodEntity, sourcing: LsSourcingEntity, today: string) {
    const terms = await this.repository.terms.findOneBy({ tenantId: sourcing.tenantId });
    const { daysLate, penalty } =
      row.penaltyAmount !== null
        ? { daysLate: 0, penalty: Number(row.penaltyAmount) }
        : await this.penaltyFor(row, sourcing, today);
    const load = sourcing.load;
    return {
      tracker: row,
      load: {
        id: load.id,
        code: load.code,
        tenantId: load.tenantId,
        vehicleNumber: load.vehicleNumber,
        status: load.status,
      },
      partner: sourcing.partner
        ? { id: sourcing.partner.id, name: sourcing.partner.name, phone: sourcing.partner.phone }
        : null,
      days: daysBetween(row.deliveredOn, today),
      daysLate,
      penalty,
      lastCall: row.calls.at(-1) ?? null,
      shipperNeedsOriginal: terms?.podType === 'original',
    };
  }

  private async assertTracker(loadId: string): Promise<LsOriginalPodEntity> {
    const row = await this.repository.originalPods.findOneBy({ loadId });
    if (!row) throw new NotFoundError('This load is not on the original POD tracker');
    return row;
  }
}
