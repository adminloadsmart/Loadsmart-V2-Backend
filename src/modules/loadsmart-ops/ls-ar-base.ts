import { In } from 'typeorm';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../shared/errors';
import {
  hasPermission,
  PermissionHolder,
} from '../../shared/middleware/require-permission.middleware';
import { LS_MONEY_APPROVE, LS_SETTINGS_MANAGE } from '../../shared/constants/permissions';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadRepository } from '../loads/core/load.repository';
import { LoadEntity } from '../loads/entities/load.entity';
import { istDateOf } from '../loads/verification/verification-rules';
import { StorageService } from '../storage/storage.service';
import type { UploadPurpose } from '../storage/storage.constants';
import { LsArInvoiceEntity } from './entities/ls-ar-invoice.entity';
import { LsArPaymentEntity } from './entities/ls-ar-payment.entity';
import { LsArTicketEntity } from './entities/ls-ar-ticket.entity';
import { LsArPodDispatchEntity } from './entities/ls-ar-notes.entities';
import { LsCommercialTermsEntity } from './entities/ls-commercial-terms.entity';
import { LsOriginalPodEntity } from './entities/ls-original-pod.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import {
  ArStage,
  ArTicketKind,
  CountablePayment,
  addDays,
  arStage,
  balanceToInvoice,
  counts,
  dueDate,
  followUpDate,
  settled,
} from './ar-rules';
import { LoadsmartRepository } from './loadsmart.repository';
import { LsReceivablesService, ReceivableFacts } from './ls-receivables.service';
import { LsServiceBase } from './ls-base';
import type { AuditAction } from '../audit/audit.types';

export type ArActor = PermissionHolder & { id: string };

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Super Admin acts on every ticket; a member only on their own (handover §3.2). */
export function seesEveryTicket(actor: PermissionHolder): boolean {
  return hasPermission(actor, LS_SETTINGS_MANAGE) || hasPermission(actor, LS_MONEY_APPROVE);
}

/** Everything the ticket's page, drawers and queue row work out from — gathered once. */
export interface TicketContext {
  ticket: LsArTicketEntity;
  sourcing: LsSourcingEntity;
  load: LoadEntity;
  fact: ReceivableFacts;
  terms: LsCommercialTermsEntity | null;
  /** The balance ticket's live (not cancelled) invoice, newest. */
  invoice: LsArInvoiceEntity | null;
  payments: LsArPaymentEntity[];
  /** What the load's advance ticket collected in cash (counted payments). */
  advanceCash: number;
  dispatch: LsArPodDispatchEntity | null;
  originalPod: LsOriginalPodEntity | null;
  creditDays: number;
  needsOriginalPod: boolean;
  money: TicketMoney;
  dueOn: string | null;
  followUpOn: string | null;
}

export interface TicketMoney {
  /** Advance: what is expected. Balance: what is to be invoiced. */
  toCollect: number;
  /** The invoice amount (balance ticket), else the same as toCollect. */
  chargeable: number;
  settled: number;
  outstanding: number;
}

export const countable = (payment: LsArPaymentEntity): CountablePayment => ({
  amount: Number(payment.amount),
  tdsHeld: Number(payment.tdsHeld),
  deductions: round2(payment.deductions.reduce((sum, d) => sum + d.amount, 0)),
  mode: payment.mode,
  chequeStatus: payment.chequeStatus,
});

/** Shared lookups and the stage/amount work every Receivables service uses. */
export abstract class LsArBase extends LsServiceBase {
  /** Told when a balance ticket's shipper has paid (Delivered with issues unlocks Payables). */
  protected onShipperSettled?: (sourcingId: string) => Promise<void>;

  setShipperSettledHook(hook: (sourcingId: string) => Promise<void>): void {
    this.onShipperSettled = hook;
  }

  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    protected readonly receivables: LsReceivablesService,
    protected readonly loadRepository: LoadRepository,
    protected readonly storageService: StorageService,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  protected today(): string {
    return istDateOf(this.now());
  }

  protected async assertTicket(ticketId: string): Promise<LsArTicketEntity> {
    const ticket = await this.repository.arTickets.findOneBy({ id: ticketId });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found`);
    return ticket;
  }

  /** A member acts only on tickets they own; Super Admin on every one. */
  protected assertCanAct(actor: ArActor, ticket: LsArTicketEntity): void {
    if (seesEveryTicket(actor)) return;
    if (!ticket.ownerId) throw new AuthorizationError('Claim this ticket first');
    if (ticket.ownerId !== actor.id) {
      throw new AuthorizationError('Another Receivables member owns this ticket');
    }
  }

  /** Adopts a file AR uploaded into the shipper's tenant, so it is served through signed links. */
  protected async adoptFile(
    actorId: string,
    key: string,
    purpose: UploadPurpose,
    tenantId: string,
  ): Promise<void> {
    await this.storageService.attachStaffUpload(actorId, key, purpose, tenantId);
  }

  /** One ticket step on the load timeline and the audit log; `ticketId` ties it to the ticket. */
  protected async ticketStep(
    ticket: LsArTicketEntity,
    actorId: string | null,
    step: string,
    auditAction: AuditAction,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await this.step(ticket, actorId, step, auditAction, {
      ticketId: ticket.id,
      ticketNumber: ticket.ticketNumber,
      kind: ticket.kind,
      ...metadata,
    });
  }

  protected async contexts(tickets: LsArTicketEntity[]): Promise<TicketContext[]> {
    if (!tickets.length) return [];
    const sourcingIds = [...new Set(tickets.map((ticket) => ticket.sourcingId))];
    const loadIds = [...new Set(tickets.map((ticket) => ticket.loadId))];
    const tenantIds = [...new Set(tickets.map((ticket) => ticket.tenantId))];
    const ticketIds = tickets.map((ticket) => ticket.id);
    const sourcings = await this.repository.findSourcingsByIds(sourcingIds);
    const [facts, terms, invoices, payments, advanceTickets, dispatches, originalPods] =
      await Promise.all([
        this.receivables.factsFor(sourcings),
        this.repository.terms.findBy({ tenantId: In(tenantIds) }),
        this.repository.arInvoices.find({
          where: { ticketId: In(ticketIds) },
          order: { createdAt: 'DESC' },
        }),
        this.repository.arPayments.find({
          where: { loadId: In(loadIds) },
          order: { paidOn: 'ASC', recordedAt: 'ASC' },
        }),
        this.repository.arTickets.findBy({ loadId: In(loadIds), kind: 'advance' }),
        this.repository.arPodDispatches.findBy({ loadId: In(loadIds) }),
        this.repository.originalPods.findBy({ loadId: In(loadIds) }),
      ]);
    const out: TicketContext[] = [];
    for (const ticket of tickets) {
      const sourcing = sourcings.find((row) => row.id === ticket.sourcingId);
      const fact = facts.find((row) => row.sourcing.id === ticket.sourcingId);
      if (!sourcing || !fact) continue;
      const termsRow = terms.find((row) => row.tenantId === ticket.tenantId) ?? null;
      const ticketPayments = payments.filter((payment) => payment.ticketId === ticket.id);
      const advanceTicket = advanceTickets.find((row) => row.loadId === ticket.loadId);
      const advanceCash = settled(
        payments
          .filter((payment) => advanceTicket && payment.ticketId === advanceTicket.id)
          .map(countable),
      );
      const invoice =
        invoices.find((row) => row.ticketId === ticket.id && row.status !== 'cancelled') ?? null;
      const needsOriginalPod = termsRow?.podType === 'original';
      const dispatch = dispatches.find((row) => row.loadId === ticket.loadId) ?? null;
      const creditDays = fact.creditDays;
      const money = this.moneyOf(ticket.kind, fact, invoice, ticketPayments, advanceCash);
      const dueOn =
        ticket.kind === 'balance'
          ? dueDate({
              needsOriginalPod,
              invoiceReceiptDate: invoice?.receiptDate ?? null,
              podReceivedByShipperOn: dispatch?.receivedByShipperOn ?? null,
              creditDays,
            })
          : addDays(istDateOf(sourcing.load.loadingConfirmedAt ?? ticket.createdAt), 1);
      out.push({
        ticket,
        sourcing,
        load: sourcing.load,
        fact,
        terms: termsRow,
        invoice,
        payments: ticketPayments,
        advanceCash,
        dispatch,
        originalPod: originalPods.find((row) => row.loadId === ticket.loadId) ?? null,
        creditDays,
        needsOriginalPod,
        money,
        dueOn,
        followUpOn: ticket.kind === 'balance' ? followUpDate(dueOn, creditDays) : null,
      });
    }
    return out;
  }

  protected async context(ticketId: string): Promise<TicketContext> {
    const ticket = await this.assertTicket(ticketId);
    const [context] = await this.contexts([ticket]);
    if (!context) throw new NotFoundError(`Ticket ${ticketId} not found`);
    return context;
  }

  /** §10.5: advance expected, balance to invoice, settled and outstanding. */
  protected moneyOf(
    kind: ArTicketKind,
    fact: ReceivableFacts,
    invoice: LsArInvoiceEntity | null,
    payments: LsArPaymentEntity[],
    advanceCash: number,
  ): TicketMoney {
    const settledSum = settled(payments.map(countable));
    // An advance verified outside the tickets; what the tickets wrote is already in their payments.
    const outside = round2(fact.advanceReceived - fact.advanceFromTickets);
    if (kind === 'advance') {
      const received = round2(outside + settledSum);
      return {
        toCollect: fact.advanceExpected,
        chargeable: fact.advanceExpected,
        settled: received,
        outstanding: round2(fact.advanceExpected - received),
      };
    }
    const toInvoice = balanceToInvoice(
      fact.freight,
      fact.approvedCharges,
      round2(outside + advanceCash),
    );
    const chargeable = invoice ? Number(invoice.amount) : toInvoice;
    return {
      toCollect: toInvoice,
      chargeable,
      settled: settledSum,
      outstanding: round2(chargeable - settledSum),
    };
  }

  /** Re-works the saved stage after anything that can change it. An advance ticket whose money
   *  is all in closes itself; the balance ticket is closed by AR (paid, short, excess…). */
  async refreshTicket(ticketId: string): Promise<LsArTicketEntity> {
    const context = await this.context(ticketId);
    const { ticket } = context;
    if (
      ticket.kind === 'advance' &&
      !ticket.closedHow &&
      context.money.toCollect > 0 &&
      context.money.outstanding <= 0.005
    ) {
      const now = this.now();
      await this.repository.arTickets.update(
        { id: ticket.id },
        { closedHow: 'paid', closedAt: now, closedBy: null, closedRemark: null },
      );
      ticket.closedHow = 'paid';
    }
    const stage = this.stageOf(context, ticket.closedHow);
    if (stage !== ticket.stage) {
      await this.repository.arTickets.update({ id: ticket.id }, { stage });
      ticket.stage = stage;
    }
    return ticket;
  }

  protected stageOf(context: TicketContext, closedHow: LsArTicketEntity['closedHow']): ArStage {
    return arStage({
      kind: context.ticket.kind,
      closedHow,
      invoiceSent: context.invoice?.status === 'sent',
      anyPaid: context.payments.some(counts),
      needsOriginalPod: context.needsOriginalPod,
      podDispatched: !!context.dispatch,
      podReceivedByShipper: !!context.dispatch?.receivedByShipperOn,
    });
  }

  /** Brings over what was recorded on the load itself, then works its tickets out again. */
  protected async adoptEarlier(sourcing: LsSourcingEntity): Promise<void> {
    if (!(await this.receivables.adoptEarlierRecords(sourcing))) return;
    for (const ticket of await this.repository.arTickets.findBy({ loadId: sourcing.loadId })) {
      await this.refreshTicket(ticket.id);
    }
  }

  /** Keeps the load's invoice, receipts, advance, original POD and stage in step with its
   *  tickets, so the shipper sees what Receivables did. Safe to run after any ticket change. */
  protected async syncShipper(actorId: string, loadId: string): Promise<void> {
    const contexts = await this.contexts(await this.repository.arTickets.findBy({ loadId }));
    const advance = contexts.find((context) => context.ticket.kind === 'advance');
    if (advance) {
      await this.receivables.mirrorTicketAdvance(
        actorId,
        advance.sourcing,
        advance.ticket.id,
        advance.payments.filter(counts),
      );
    }
    const balance = contexts.find((context) => context.ticket.kind === 'balance');
    if (!balance) return;
    if (balance.invoice?.status === 'sent') {
      await this.receivables.mirrorTicketInvoice(actorId, balance.sourcing, balance.invoice, {
        freight: balance.fact.freight,
        approvedCharges: balance.fact.approvedCharges,
        advanceReceived: round2(
          balance.fact.advanceReceived - balance.fact.advanceFromTickets + balance.advanceCash,
        ),
        creditDays: balance.creditDays,
        needsOriginalPod: balance.needsOriginalPod,
        podReceivedOn: balance.dispatch?.receivedByShipperOn ?? null,
      });
    }
    await this.receivables.mirrorTicketReceipts(
      actorId,
      balance.sourcing,
      balance.payments.filter(counts),
      balance.ticket.closedHow,
    );
    if (balance.dispatch) {
      await this.receivables.mirrorTicketPod(balance.sourcing, balance.dispatch);
    }
  }

  protected requireOpen(ticket: LsArTicketEntity): void {
    if (ticket.closedHow) throw new ConflictError('This ticket is closed — reopen it first');
  }

  protected requireText(value: string | undefined, message: string): string {
    const text = value?.trim();
    if (!text) throw new ValidationError(message);
    return text;
  }
}
