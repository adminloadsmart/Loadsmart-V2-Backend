import { In, IsNull } from 'typeorm';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
  rethrow,
} from '../../shared/errors';
import { LS_RECEIVABLES } from '../../shared/constants/permissions';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadRepository } from '../loads/core/load.repository';
import { CodeSequenceRepository } from '../loads/code-sequence/code-sequence.repository';
import { StorageService } from '../storage/storage.service';
import { LsArTicketEntity } from './entities/ls-ar-ticket.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { LsCommercialTermsEntity } from './entities/ls-commercial-terms.entity';
import {
  AR_ATTENTION_VIEWS,
  AR_STAGES,
  ArAttentionView,
  ArContactMode,
  ArFlag,
  ArStage,
  BillingParty,
  POD_LATE_FROM_BROKER_DAYS,
  counts,
  daysBetween,
  overdueDays,
  backDatedProblem,
} from './ar-rules';
import { ArActor, LsArBase, TicketContext, seesEveryTicket } from './ls-ar-base';
import { LsStaffNotifier } from './ls-staff-notifier';
import { LoadsmartRepository } from './loadsmart.repository';
import { LsReceivablesService } from './ls-receivables.service';
import { LOADSMART_SEQUENCE_SCOPE } from './loadsmart.types';

const TICKET_NUMBER_OFFSET = 1000;
const QUEUE_CAP = 1000;

export interface ArQueueQuery {
  scope: 'mine' | 'unclaimed' | 'everyone';
  stage?: ArStage[];
  attention?: ArAttentionView;
  tenantId?: string;
  ownerId?: string;
  flag?: ArFlag;
  podTerms?: 'original' | 'image';
  search?: string;
  page?: number;
  limit?: number;
}

export interface FollowUpInput {
  mode: ArContactMode;
  withWhom: string;
  note: string;
  attachmentFileKey?: string;
  /** IST date and time it happened; default now. */
  happenedAt?: Date;
}

export interface ReminderInput {
  remindOn: string;
  remindTime: string;
  mode: ArContactMode;
  toWhom: string;
  note?: string;
}

export interface ReminderPatch extends Partial<ReminderInput> {
  done?: boolean;
}

export interface ConsigneeInput {
  name: string;
  phone: string;
  email?: string;
}

/**
 * Receivables tickets (handover §9): the queue, claiming, the ticket page, follow-ups and
 * reminders, the consignee contact, shippers and search. AR works on tickets, not loads — each
 * load has up to two, an advance ticket and a balance ticket.
 */
export class LsArService extends LsArBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    receivables: LsReceivablesService,
    loadRepository: LoadRepository,
    storageService: StorageService,
    private readonly codeSequenceRepository: CodeSequenceRepository,
    private readonly staffNotifier: LsStaffNotifier,
    now?: () => Date,
  ) {
    super(
      repository,
      loadActivityService,
      auditService,
      receivables,
      loadRepository,
      storageService,
      now,
    );
  }

  // --- Ticket creation (§9.1) -----------------------------------------------------------------

  /** The advance ticket once the truck is Loaded (only with an advance %), the balance ticket once
   *  the POD image is in. Safe to call any time — it only fills in what is missing. */
  async ensureTickets(sourcing: LsSourcingEntity): Promise<void> {
    const load = sourcing.load;
    const have = await this.repository.arTickets.findBy({ loadId: load.id });
    const wants: ('advance' | 'balance')[] = [];
    if (load.loadingConfirmedAt && !have.some((ticket) => ticket.kind === 'advance')) {
      const [fact] = await this.receivables.factsFor([sourcing]);
      if (fact && fact.advancePercent > 0) wants.push('advance');
    }
    if (load.podFileKey && !have.some((ticket) => ticket.kind === 'balance')) wants.push('balance');
    for (const kind of wants) {
      const ticket = await this.repository.transaction(async (manager) => {
        const sequence = await this.codeSequenceRepository.next(
          'ls_ar_ticket',
          LOADSMART_SEQUENCE_SCOPE,
          manager,
        );
        return manager.getRepository(LsArTicketEntity).save(
          manager.getRepository(LsArTicketEntity).create({
            ticketNumber: `AR-${TICKET_NUMBER_OFFSET + sequence}`,
            tenantId: sourcing.tenantId,
            loadId: load.id,
            sourcingId: sourcing.id,
            kind,
            stage: kind === 'advance' ? 'advance_due' : 'pod_image_in',
          }),
        );
      });
      await this.ticketStep(ticket, null, 'ar_ticket_created', 'LS_AR_TICKET_ASSIGNED', {
        from: null,
        to: null,
        by: 'system',
      });
      await this.staffNotifier.notifyPermission([LS_RECEIVABLES], {
        type: 'ar.ticket_created',
        title: `New ${kind} ticket — ${load.code}`,
        body: `${ticket.ticketNumber} is waiting in New tickets.`,
        loadId: load.id,
      });
    }
    if (wants.length) await this.adoptEarlier(sourcing);
  }

  /** The hook the Tracking and POD steps call so a ticket exists at once. */
  async ensureTicketsForLoad(loadId: string): Promise<void> {
    const sourcing = await this.repository.findSourcingByLoad(loadId);
    if (sourcing?.status === 'won') await this.ensureTickets(sourcing);
  }

  /** Catches up loads whose ticket was never made (loaded or delivered before this existed). */
  private async syncMissing(): Promise<void> {
    for (const sourcing of await this.repository.sourcingsMissingArTickets(100)) {
      await this.ensureTickets(sourcing);
    }
    for (const sourcing of await this.repository.sourcingsToAdopt(100)) {
      await this.adoptEarlier(sourcing);
    }
  }

  // --- Queue ----------------------------------------------------------------------------------

  async queue(actor: ArActor, query: ArQueueQuery) {
    await this.syncMissing();
    const where =
      query.scope === 'mine'
        ? { ownerId: actor.id }
        : query.scope === 'unclaimed'
          ? { ownerId: IsNull() }
          : {};
    const tickets = await this.repository.arTickets.find({
      where,
      order: { createdAt: 'ASC' },
      take: QUEUE_CAP,
    });
    const [rows, mine, unclaimed, everyone] = await Promise.all([
      this.rowsFor(actor, tickets),
      this.repository.arTickets.countBy({ ownerId: actor.id }),
      this.repository.arTickets.countBy({ ownerId: IsNull() }),
      this.repository.arTickets.count(),
    ]);
    const stageCounts = Object.fromEntries(AR_STAGES.map((stage) => [stage, 0]));
    for (const row of rows) stageCounts[row.stage] = (stageCounts[row.stage] ?? 0) + 1;
    const attention = Object.fromEntries(
      AR_ATTENTION_VIEWS.map((view) => [view, rows.filter((row) => inAttention(row, view)).length]),
    );
    const search = query.search?.trim().toLowerCase();
    const filtered = rows
      .filter((row) => !query.stage?.length || query.stage.includes(row.stage))
      .filter((row) => !query.attention || inAttention(row, query.attention))
      .filter((row) => !query.tenantId || row.tenantId === query.tenantId)
      .filter((row) => !query.ownerId || row.ownerId === query.ownerId)
      .filter((row) => !query.flag || row.flags.includes(query.flag))
      .filter(
        (row) =>
          !query.podTerms || (query.podTerms === 'original') === row.shipper.needsOriginalPod,
      )
      .filter((row) => !search || row.searchText.includes(search));
    // Most overdue first, then the nearest due date; tickets with no due date last.
    filtered.sort(
      (a, b) =>
        b.overdueDays - a.overdueDays ||
        (a.dueOn ?? '9999-12-31').localeCompare(b.dueOn ?? '9999-12-31'),
    );
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 100);
    return {
      items: filtered.slice((page - 1) * limit, page * limit).map(({ searchText, ...row }) => row),
      total: filtered.length,
      page,
      limit,
      counts: { stages: stageCounts, attention, scopes: { mine, unclaimed, everyone } },
    };
  }

  /** One queue row per ticket: money, due dates, flags and what the member may do. */
  async rowsFor(actor: ArActor, tickets: LsArTicketEntity[]) {
    const contexts = await this.contexts(tickets);
    const ticketIds = tickets.map((ticket) => ticket.id);
    const [orgs, reminders, followUps, consignees, invoicedWithAdvance] = await Promise.all([
      this.repository.organizationNames([...new Set(tickets.map((ticket) => ticket.tenantId))]),
      this.repository.arReminders.findBy({ ticketId: In(ticketIds) }),
      this.repository.arFollowUps.findBy({ ticketId: In(ticketIds) }),
      this.repository.consigneeContacts.findBy({
        loadId: In(tickets.map((ticket) => ticket.loadId)),
      }),
      // The balance ticket may be outside this list, so its invoice is read by load.
      this.repository.arInvoices.findBy({
        loadId: In(tickets.map((ticket) => ticket.loadId)),
        advanceIncluded: true,
        status: In(['draft', 'sent']),
      }),
    ]);
    const today = this.today();
    const nowStamp = this.now();
    const everyTicket = seesEveryTicket(actor);
    return contexts.map((context) => {
      const { ticket, load, invoice, money, dispatch, originalPod } = context;
      const open = !ticket.closedHow;
      const shipperName = orgs.find((org) => org.id === ticket.tenantId)?.name ?? null;
      const myReminders = reminders.filter((reminder) => reminder.ticketId === ticket.id);
      const myFollowUps = followUps.filter((followUp) => followUp.ticketId === ticket.id);
      const cheques = context.payments.filter((payment) => payment.mode === 'cheque');
      const collectingWithBalance =
        ticket.kind === 'advance' &&
        open &&
        invoicedWithAdvance.some((row) => row.loadId === ticket.loadId);
      const lastPaid = context.payments.filter(counts).at(-1);
      const days =
        ticket.kind === 'balance' && invoice?.status === 'sent'
          ? overdueDays(context.dueOn, today, open)
          : ticket.kind === 'advance' && !collectingWithBalance
            ? overdueDays(context.dueOn, today, open)
            : 0;
      const dueReminder = myReminders.filter((reminder) => !reminder.doneAt);
      const missed = dueReminder.some(
        (reminder) => new Date(`${reminder.remindOn}T${reminder.remindTime}:00+05:30`) < nowStamp,
      );
      const followUpDue =
        ticket.kind === 'balance' &&
        open &&
        invoice?.status === 'sent' &&
        !!context.followUpOn &&
        context.followUpOn <= today &&
        !myFollowUps.some((followUp) => this.istDate(followUp.happenedAt) >= context.followUpOn!);
      const consigneePays = context.terms?.balancePayer === 'consignee';
      const flags: ArFlag[] = [];
      if (days > 0) flags.push('overdue');
      if (followUpDue) flags.push('follow_up_due');
      if (ticket.kind === 'advance' && open && !ticket.advanceRequestedAt) {
        flags.push('not_requested');
      }
      if (collectingWithBalance) flags.push('collecting_with_balance');
      if (dueReminder.some((reminder) => reminder.remindOn === today)) flags.push('reminder_today');
      if (missed) flags.push('reminder_missed');
      if (invoice?.advanceIncluded) flags.push('includes_advance');
      if (consigneePays) flags.push('consignee_pays');
      if (consigneePays && !consignees.some((contact) => contact.loadId === ticket.loadId)) {
        flags.push('consignee_contact_missing');
      }
      if (cheques.some((payment) => payment.chequeStatus === 'clearing')) {
        flags.push('cheque_clearing');
      }
      if (cheques.some((payment) => payment.chequeStatus === 'bounced')) {
        flags.push('cheque_bounced');
      }
      if (
        ticket.kind === 'balance' &&
        context.needsOriginalPod &&
        originalPod &&
        originalPod.status !== 'received_filed' &&
        daysBetween(originalPod.deliveredOn, today) > POD_LATE_FROM_BROKER_DAYS
      ) {
        flags.push('pod_late_from_broker');
      }
      const expectedOn = dispatch?.receivedByShipperOn ? null : (dispatch?.expectedOn ?? null);
      if (
        (expectedOn && expectedOn < today) ||
        (originalPod?.method === 'courier' &&
          originalPod.status !== 'received_filed' &&
          originalPod.expectedOn &&
          originalPod.expectedOn < today)
      ) {
        flags.push('courier_past_expected');
      }
      if (!ticket.ownerId && daysBetween(this.istDate(ticket.createdAt), today) >= 2) {
        flags.push('unclaimed_2_days');
      }
      return {
        id: ticket.id,
        ticketNumber: ticket.ticketNumber,
        kind: ticket.kind,
        stage: ticket.stage,
        closedHow: ticket.closedHow,
        closedAt: ticket.closedAt,
        closedBy: ticket.closedBy,
        closedRemark: ticket.closedRemark,
        advanceRequestedAt: ticket.advanceRequestedAt,
        tenantId: ticket.tenantId,
        loadId: ticket.loadId,
        loadCode: load.code,
        lrNumber: load.elrNumber,
        route: context.fact.route,
        vehicleNumber: load.vehicleNumber,
        freight: context.fact.freight,
        approvedCharges: context.fact.approvedCharges,
        advanceReceived: round2(
          context.advanceCash + context.fact.advanceReceived - context.fact.advanceFromTickets,
        ),
        shipperInvoiceNumber: load.invoiceNumber,
        invoiceSentAt: invoice?.sentAt ?? null,
        loadedAt: load.loadingConfirmedAt,
        deliveredAt: load.deliveredAt,
        lastPayment: lastPaid
          ? { paidOn: lastPaid.paidOn, utrReference: lastPaid.utrReference }
          : null,
        ownerId: ticket.ownerId,
        claimedAt: ticket.claimedAt,
        canAct: everyTicket || ticket.ownerId === actor.id,
        shipper: {
          name: shipperName,
          needsOriginalPod: context.needsOriginalPod,
          balancePayer: context.terms?.balancePayer ?? 'shipper',
          creditDays: context.creditDays,
        },
        invoiceNumber: invoice?.invoiceNumber ?? null,
        combinedInvoiceId: invoice?.combinedInvoiceId ?? null,
        money,
        dueOn: context.dueOn,
        followUpOn: context.followUpOn,
        overdueDays: days,
        flags,
        createdAt: ticket.createdAt,
        searchText: [
          load.code,
          load.elrNumber,
          shipperName,
          ticket.ticketNumber,
          invoice?.invoiceNumber,
          originalPod?.docketNumber,
          dispatch?.awb,
          ...context.payments.flatMap((payment) => [payment.utrReference, payment.chequeNumber]),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase(),
      };
    });
  }

  private istDate(value: Date): string {
    return new Date(value.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  }

  // --- Ownership (§3.1) -----------------------------------------------------------------------

  async claim(actorId: string, ticketId: string) {
    try {
      const ticket = await this.assertTicket(ticketId);
      const result = await this.repository.arTickets.update(
        { id: ticketId, ownerId: IsNull() },
        { ownerId: actorId, claimedAt: this.now(), releasedAt: null },
      );
      if (!result.affected) {
        throw new ConflictError(
          ticket.ownerId === actorId
            ? 'This ticket is already yours'
            : 'Another Receivables member already owns this ticket',
        );
      }
      await this.ticketStep(ticket, actorId, 'ar_ticket_claimed', 'LS_AR_TICKET_ASSIGNED', {
        from: null,
        to: actorId,
        by: 'self_claim',
      });
      return this.assertTicket(ticketId);
    } catch (error) {
      rethrow(error, 'Failed to claim the ticket');
    }
  }

  async release(actor: ArActor, ticketId: string) {
    try {
      const ticket = await this.assertTicket(ticketId);
      if (!ticket.ownerId) throw new ConflictError('Nobody owns this ticket');
      this.assertCanAct(actor, ticket);
      const result = await this.repository.arTickets.update(
        { id: ticketId, ownerId: ticket.ownerId },
        { ownerId: null, claimedAt: null, releasedAt: this.now() },
      );
      if (!result.affected) throw new ConflictError('This ticket changed hands; reload it');
      await this.ticketStep(ticket, actor.id, 'ar_ticket_released', 'LS_AR_TICKET_ASSIGNED', {
        from: ticket.ownerId,
        to: null,
        by: ticket.ownerId === actor.id ? 'self_release' : 'super_admin',
      });
      return this.assertTicket(ticketId);
    } catch (error) {
      rethrow(error, 'Failed to release the ticket');
    }
  }

  /** The owner (or Super Admin) hands the ticket to another Receivables member. */
  async reassign(actor: ArActor, ticketId: string, ownerId: string) {
    try {
      const ticket = await this.assertTicket(ticketId);
      if (!ticket.ownerId) throw new ConflictError('Claim the ticket before reassigning it');
      this.assertCanAct(actor, ticket);
      if (ticket.ownerId === ownerId) throw new ConflictError('The ticket is already with them');
      await this.assertOnTeam(ownerId);
      const result = await this.repository.arTickets.update(
        { id: ticketId, ownerId: ticket.ownerId },
        { ownerId, claimedAt: this.now() },
      );
      if (!result.affected) throw new ConflictError('This ticket changed hands; reload it');
      await this.ticketStep(ticket, actor.id, 'ar_ticket_moved', 'LS_AR_TICKET_ASSIGNED', {
        from: ticket.ownerId,
        to: ownerId,
        by: ticket.ownerId === actor.id ? 'reassigned_by_owner' : 'super_admin',
      });
      await this.staffNotifier.notifyUsers([ownerId], {
        type: 'ar.assigned',
        title: `A ticket was assigned to you — ${ticket.ticketNumber}`,
        body: `${ticket.ticketNumber} was reassigned to you.`,
        loadId: ticket.loadId,
      });
      return this.assertTicket(ticketId);
    } catch (error) {
      rethrow(error, 'Failed to reassign the ticket');
    }
  }

  /** Super Admin moves any ticket to any member (or back to New with a null owner). */
  async move(actor: ArActor, ticketId: string, ownerId: string | null) {
    try {
      if (!seesEveryTicket(actor)) {
        throw new AuthorizationError('Only Super Admin can move another member’s ticket');
      }
      const actorId = actor.id;
      const ticket = await this.assertTicket(ticketId);
      if (ownerId) await this.assertOnTeam(ownerId);
      await this.repository.arTickets.update(
        { id: ticketId },
        {
          ownerId,
          claimedAt: ownerId ? this.now() : null,
          releasedAt: ownerId ? null : this.now(),
        },
      );
      await this.ticketStep(ticket, actorId, 'ar_ticket_moved', 'LS_AR_TICKET_ASSIGNED', {
        from: ticket.ownerId,
        to: ownerId,
        by: 'super_admin',
      });
      return this.assertTicket(ticketId);
    } catch (error) {
      rethrow(error, 'Failed to move the ticket');
    }
  }

  private async assertOnTeam(userId: string) {
    const holders = await this.repository.listStaffWithPermission([LS_RECEIVABLES]);
    if (!holders.some((user) => user.id === userId)) {
      throw new ValidationError(`Not on the Receivables team: ${userId}`);
    }
  }

  // --- Ticket page ----------------------------------------------------------------------------

  async detail(actor: ArActor, ticketId: string) {
    await this.adoptEarlier((await this.context(ticketId)).sourcing);
    const context = await this.context(ticketId);
    const { ticket, load, fact, invoice, money } = context;
    const [invoices, followUps, reminders, consignee, charges, documents, gst] = await Promise.all([
      this.repository.arInvoices.find({ where: { ticketId }, order: { createdAt: 'ASC' } }),
      this.repository.arFollowUps.find({ where: { ticketId }, order: { happenedAt: 'DESC' } }),
      this.repository.arReminders.find({ where: { ticketId }, order: { remindOn: 'ASC' } }),
      this.repository.consigneeContacts.findOneBy({ loadId: ticket.loadId }),
      this.repository.listCharges(ticket.tenantId, ticket.loadId),
      this.repository.currentLoadDocuments(ticket.tenantId, ticket.loadId),
      ticket.kind === 'balance' ? this.receivables.chargedGst(context.sourcing) : 0,
    ]);
    // What the shipper says they paid from the app, waiting for Receivables to record it.
    const reported =
      (await this.receivables.reportedPayment(context.sourcing, ticket.kind)) ?? null;
    const [row] = await this.rowsFor(actor, [ticket]);
    const { searchText: _searchText, ...queueRow } = row!;
    return {
      ticket: queueRow,
      load: {
        id: load.id,
        code: load.code,
        lrNumber: load.elrNumber,
        vehicleNumber: load.vehicleNumber,
        route: fact.route,
        consignee: fact.consignee,
        driver: { name: load.driverName, phone: load.driverNumber },
        loadedAt: load.loadingConfirmedAt,
        deliveredAt: load.deliveredAt,
        shipperInvoiceNumber: load.invoiceNumber,
      },
      charges: charges
        .filter((charge) => charge.status === 'approved')
        .map((charge) => ({ head: charge.chargeType, amount: Number(charge.amount) })),
      documents: documents.map((document) => ({
        docType: document.docType,
        fileKey: document.fileKey,
      })),
      reportedPayment: reported,
      invoiceDefault: { amount: round2(money.toCollect + gst), gst },
      terms: {
        creditDays: context.creditDays,
        advancePercent: fact.advancePercent,
        billingInstructions: context.terms?.billingInstructions ?? [],
        billingNote: context.terms?.billingNote ?? null,
      },
      // The advance ticket shows the shipper salesperson and contacts; every ticket whether the
      // balance is paid by the shipper or the consignee.
      shipper: {
        name: queueRow.shipper.name,
        accountsContact: {
          name: context.terms?.accountsContactName ?? null,
          phone: context.terms?.accountsContactPhone ?? null,
          email: context.terms?.accountsContactEmail ?? null,
        },
        billTo: context.terms?.billTo ?? null,
        shipTo: context.terms?.shipTo ?? null,
        podTerms: context.needsOriginalPod ? 'original' : 'image',
        weeklyCombinedBilling: context.terms?.weeklyCombinedBilling ?? false,
        balancePayer: context.terms?.balancePayer ?? 'shipper',
      },
      money: {
        ...money,
        freight: fact.freight,
        approvedCharges: fact.approvedCharges,
        advanceReceived: round2(
          context.advanceCash + fact.advanceReceived - fact.advanceFromTickets,
        ),
        advancePercent: fact.advancePercent,
      },
      nextStep: nextStep(context),
      invoice,
      invoices,
      payments: context.payments,
      originalPod: {
        atLoadsmart: context.originalPod?.status === 'received_filed',
        expectedOn: context.originalPod?.expectedOn ?? null,
        dispatch: context.dispatch,
      },
      followUps,
      reminders,
      consigneeContact: consignee,
    };
  }

  async activity(ticketId: string) {
    const ticket = await this.assertTicket(ticketId);
    const events = await this.loadActivityService.listByLoad(ticket.tenantId, ticket.loadId);
    return events.filter((event) => event.metadata?.ticketId === ticketId).reverse();
  }

  // --- Follow-ups and reminders (§9.9) --------------------------------------------------------

  async addFollowUp(actor: ArActor, ticketId: string, input: FollowUpInput) {
    try {
      const ticket = await this.assertTicket(ticketId);
      this.assertCanAct(actor, ticket);
      const withWhom = this.requireText(input.withWhom, 'Say who you spoke to');
      const note = this.requireText(input.note, 'Add a note');
      if (input.attachmentFileKey) {
        await this.adoptFile(actor.id, input.attachmentFileKey, 'loads/document', ticket.tenantId);
      }
      const saved = await this.repository.arFollowUps.save(
        this.repository.arFollowUps.create({
          ticketId,
          mode: input.mode,
          withWhom,
          note,
          attachmentFileKey: input.attachmentFileKey ?? null,
          happenedAt: input.happenedAt ?? this.now(),
          createdBy: actor.id,
        }),
      );
      await this.ticketStep(ticket, actor.id, 'ar_follow_up_logged', 'LS_AR_FOLLOW_UP', {
        mode: input.mode,
        withWhom,
      });
      return saved;
    } catch (error) {
      rethrow(error, 'Failed to log the follow up');
    }
  }

  /** "Log advance request": AR asked the shipper for the advance from its own Gmail. */
  async logAdvanceRequest(
    actor: ArActor,
    ticketId: string,
    input: { withWhom: string; note?: string; attachmentFileKey?: string },
  ) {
    try {
      const ticket = await this.assertTicket(ticketId);
      this.assertCanAct(actor, ticket);
      if (ticket.kind !== 'advance') throw new ConflictError('Only an advance ticket has this');
      this.requireOpen(ticket);
      const saved = await this.addFollowUp(actor, ticketId, {
        mode: 'email',
        withWhom: input.withWhom,
        note: input.note?.trim() || 'Advance requested',
        attachmentFileKey: input.attachmentFileKey,
      });
      await this.repository.arTickets.update({ id: ticketId }, { advanceRequestedAt: this.now() });
      return saved;
    } catch (error) {
      rethrow(error, 'Failed to log the advance request');
    }
  }

  async addReminder(actor: ArActor, ticketId: string, input: ReminderInput) {
    try {
      const ticket = await this.assertTicket(ticketId);
      this.assertCanAct(actor, ticket);
      const problem = backDatedProblem(this.today(), input.remindOn, null, '');
      if (problem === 'The date cannot be in the future') {
        throw new ValidationError('A reminder cannot be set in the past');
      }
      const saved = await this.repository.arReminders.save(
        this.repository.arReminders.create({
          ticketId,
          remindOn: input.remindOn,
          remindTime: input.remindTime,
          mode: input.mode,
          toWhom: this.requireText(input.toWhom, 'Say who to remind'),
          note: input.note?.trim() || null,
          createdBy: actor.id,
        }),
      );
      await this.ticketStep(ticket, actor.id, 'ar_reminder_set', 'LS_AR_FOLLOW_UP', {
        remindOn: input.remindOn,
        remindTime: input.remindTime,
      });
      return saved;
    } catch (error) {
      rethrow(error, 'Failed to set the reminder');
    }
  }

  async updateReminder(actor: ArActor, ticketId: string, reminderId: string, patch: ReminderPatch) {
    try {
      const ticket = await this.assertTicket(ticketId);
      this.assertCanAct(actor, ticket);
      const reminder = await this.repository.arReminders.findOneBy({ id: reminderId, ticketId });
      if (!reminder) throw new NotFoundError(`Reminder ${reminderId} not found`);
      await this.repository.arReminders.update(
        { id: reminderId },
        {
          ...(patch.remindOn ? { remindOn: patch.remindOn } : {}),
          ...(patch.remindTime ? { remindTime: patch.remindTime } : {}),
          ...(patch.mode ? { mode: patch.mode } : {}),
          ...(patch.toWhom ? { toWhom: patch.toWhom.trim() } : {}),
          ...(patch.note !== undefined ? { note: patch.note.trim() || null } : {}),
          ...(patch.done === true ? { doneAt: this.now() } : {}),
          ...(patch.done === false ? { doneAt: null } : {}),
        },
      );
      if (patch.done !== undefined) {
        await this.ticketStep(ticket, actor.id, 'ar_reminder_done', 'LS_AR_FOLLOW_UP', {
          reminderId,
          done: patch.done,
        });
      }
      return (await this.repository.arReminders.findOneBy({ id: reminderId }))!;
    } catch (error) {
      rethrow(error, 'Failed to update the reminder');
    }
  }

  async deleteReminder(actor: ArActor, ticketId: string, reminderId: string) {
    try {
      const ticket = await this.assertTicket(ticketId);
      this.assertCanAct(actor, ticket);
      const result = await this.repository.arReminders.delete({ id: reminderId, ticketId });
      if (!result.affected) throw new NotFoundError(`Reminder ${reminderId} not found`);
      return { deleted: true };
    } catch (error) {
      rethrow(error, 'Failed to delete the reminder');
    }
  }

  async updateShipperBilling(
    actorId: string,
    tenantId: string,
    input: {
      creditDays?: number;
      shipperAdvancePercent?: number;
      billingInstructions?: { head: string; notBilledUnder: number }[];
      billingNote?: string | null;
      billTo?: BillingParty | null;
      shipTo?: BillingParty | null;
      weeklyCombinedBilling?: boolean;
    },
  ) {
    try {
      const { shipperAdvancePercent, ...rest } = input;
      return await this.receivables.saveBillingTerms(actorId, tenantId, {
        ...(rest as Partial<LsCommercialTermsEntity>),
        ...(shipperAdvancePercent === undefined
          ? {}
          : { shipperAdvancePercent: String(shipperAdvancePercent) }),
      });
    } catch (error) {
      rethrow(error, 'Failed to update the shipper billing details');
    }
  }

  /** The consignee who pays the balance, entered by hand for now. */
  async setConsigneeContact(actor: ArActor, ticketId: string, input: ConsigneeInput) {
    try {
      const ticket = await this.assertTicket(ticketId);
      this.assertCanAct(actor, ticket);
      const existing = await this.repository.consigneeContacts.findOneBy({ loadId: ticket.loadId });
      const fields = {
        name: this.requireText(input.name, 'Add the consignee name'),
        phone: this.requireText(input.phone, 'Add the consignee phone'),
        email: input.email?.trim() || null,
        updatedBy: actor.id,
      };
      if (existing) await this.repository.consigneeContacts.update({ id: existing.id }, fields);
      else {
        await this.repository.consigneeContacts.save(
          this.repository.consigneeContacts.create({ loadId: ticket.loadId, ...fields }),
        );
      }
      await this.ticketStep(ticket, actor.id, 'ar_consignee_contact_set', 'LS_AR_FOLLOW_UP', {
        name: fields.name,
      });
      return (await this.repository.consigneeContacts.findOneBy({ loadId: ticket.loadId }))!;
    } catch (error) {
      rethrow(error, 'Failed to save the consignee contact');
    }
  }

  // --- Shippers, invoice tracker, original POD tracker, search (§9.2) -------------------------

  async shippers(actor: ArActor) {
    const tickets = await this.repository.arTickets.find({ take: QUEUE_CAP });
    const rows = await this.rowsFor(actor, tickets);
    const terms = await this.repository.terms.find();
    const byTenant = new Map<string, typeof rows>();
    for (const row of rows)
      byTenant.set(row.tenantId, [...(byTenant.get(row.tenantId) ?? []), row]);
    return [...byTenant.entries()].map(([tenantId, tenantRows]) => {
      const term = terms.find((row) => row.tenantId === tenantId);
      const open = tenantRows.filter((row) => !row.closedHow);
      return {
        tenantId,
        name: tenantRows[0]?.shipper.name ?? null,
        podTerms: term?.podType ?? 'image',
        creditDays: term?.creditDays ?? 0,
        billing: term?.weeklyCombinedBilling ? 'weekly_combined' : 'per_load',
        outstanding: round2(open.reduce((sum, row) => sum + Math.max(row.money.outstanding, 0), 0)),
        overdue: round2(
          open
            .filter((row) => row.overdueDays > 0)
            .reduce((sum, row) => sum + Math.max(row.money.outstanding, 0), 0),
        ),
        openTickets: open.length,
      };
    });
  }

  async shipperDetail(actor: ArActor, tenantId: string) {
    const tickets = await this.repository.arTickets.find({ where: { tenantId }, take: QUEUE_CAP });
    const rows = await this.rowsFor(actor, tickets);
    const terms = await this.repository.terms.findOneBy({ tenantId });
    if (!terms && !rows.length) throw new NotFoundError(`Shipper ${tenantId} not found`);
    return {
      tenantId,
      name: rows[0]?.shipper.name ?? null,
      terms,
      tickets: rows.map(({ searchText: _s, ...row }) => row),
    };
  }

  /** Per shipper: Ready to invoice (POD in, not invoiced), Invoice sent, Combined invoices. */
  async invoiceTracker(actor: ArActor) {
    const tickets = await this.repository.arTickets.find({
      where: { kind: 'balance' },
      take: QUEUE_CAP,
    });
    const rows = (await this.rowsFor(actor, tickets)).map(({ searchText: _s, ...row }) => row);
    const combined = await this.repository.combinedInvoices.find({ order: { createdAt: 'DESC' } });
    const byTenant = new Map<string, typeof rows>();
    for (const row of rows)
      byTenant.set(row.tenantId, [...(byTenant.get(row.tenantId) ?? []), row]);
    return [...byTenant.entries()].map(([tenantId, tenantRows]) => ({
      tenantId,
      name: tenantRows[0]?.shipper.name ?? null,
      readyToInvoice: tenantRows.filter((row) => !row.closedHow && !row.invoiceNumber),
      invoiceSent: tenantRows.filter((row) => row.invoiceNumber),
      combinedInvoices: combined.filter((item) => item.tenantId === tenantId),
    }));
  }

  /** Loads of original POD shippers: waiting from the broker, received by AP and ready to send,
   *  in transit to the shipper, received. */
  async originalPodTracker(actor: ArActor) {
    const tickets = await this.repository.arTickets.find({
      where: { kind: 'balance' },
      take: QUEUE_CAP,
    });
    const contexts = (await this.contexts(tickets)).filter((context) => context.needsOriginalPod);
    const rows = await this.rowsFor(
      actor,
      contexts.map((context) => context.ticket),
    );
    const groups = {
      waitingFromBroker: [] as unknown[],
      readyToSend: [] as unknown[],
      inTransit: [] as unknown[],
      received: [] as unknown[],
    };
    for (const context of contexts) {
      const row = rows.find((item) => item.id === context.ticket.id);
      if (!row) continue;
      const { searchText: _s, ...view } = row;
      const item = { ...view, dispatch: context.dispatch };
      if (context.dispatch?.receivedByShipperOn) groups.received.push(item);
      else if (context.dispatch) groups.inTransit.push(item);
      else if (context.originalPod?.status === 'received_filed') groups.readyToSend.push(item);
      else groups.waitingFromBroker.push(item);
    }
    return groups;
  }

  /** Global search in the header: tickets by load, LR, shipper, invoice number, UTR, cheque, AWB. */
  async search(actor: ArActor, q: string) {
    const result = await this.queue(actor, { scope: 'everyone', search: q, limit: 20 });
    return { tickets: result.items, total: result.total };
  }
}

const round2 = (value: number) => Math.round(value * 100) / 100;

type QueueRow = Awaited<ReturnType<LsArService['rowsFor']>>[number];

function inAttention(
  row: Pick<QueueRow, 'kind' | 'flags' | 'closedHow' | 'invoiceNumber'>,
  view: ArAttentionView,
): boolean {
  switch (view) {
    case 'overdue_invoices':
      return row.kind === 'balance' && row.flags.includes('overdue');
    case 'advances_overdue':
      return row.kind === 'advance' && row.flags.includes('overdue');
    case 'follow_ups_due_today':
      return row.flags.includes('follow_up_due');
    case 'reminders_due':
      return row.flags.includes('reminder_today') || row.flags.includes('reminder_missed');
    case 'delivered_not_invoiced':
      return row.kind === 'balance' && !row.closedHow && !row.invoiceNumber;
  }
}

/** "A next step box that always says the one thing to do now." */
function nextStep(context: TicketContext): string {
  const { ticket, invoice, money } = context;
  if (ticket.closedHow) return 'Closed. Reopen it with a reason if something changed.';
  if (!ticket.ownerId) return 'Claim this ticket to start.';
  if (ticket.kind === 'advance') {
    if (!ticket.advanceRequestedAt) return 'Ask the shipper for the advance, then log the request.';
    return 'Record the advance when the shipper pays.';
  }
  if (!invoice) return 'Download the invoice sheet for accounts, then upload the Zoho PDF.';
  if (invoice.status === 'draft') return 'Review the invoice and send it to the shipper.';
  if (!context.payments.some(counts) && context.needsOriginalPod && !context.dispatch) {
    return 'Courier the original POD to the shipper once AP has it.';
  }
  if (money.outstanding > 0) return 'Follow up and record the payment when it arrives.';
  return 'Close the ticket.';
}
