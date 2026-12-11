import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError, rethrow } from '../../shared/errors';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadRepository } from '../loads/core/load.repository';
import { istDateOf } from '../loads/verification/verification-rules';
import { StorageService } from '../storage/storage.service';
import { ArDeduction, LsArPaymentEntity } from './entities/ls-ar-payment.entity';
import { LsArTicketEntity } from './entities/ls-ar-ticket.entity';
import {
  ArClosedHow,
  ArPayer,
  ArPaymentMode,
  CHEQUE_NUMBER_PATTERN,
  UTR_MESSAGE,
  UTR_PATTERN,
  backDatedProblem,
  counts,
  outcomeOf,
  splitCombined,
} from './ar-rules';
import { ArActor, LsArBase, TicketContext, seesEveryTicket } from './ls-ar-base';
import { LoadsmartRepository } from './loadsmart.repository';
import { LsReceivablesService } from './ls-receivables.service';

const round2 = (value: number) => Math.round(value * 100) / 100;
const sum = (values: number[]) => round2(values.reduce((total, value) => total + value, 0));

export interface ChequeInput {
  number: string;
  bank: string;
  branch?: string;
  date: string;
}

export interface ArPaymentInput {
  amount: number;
  paidOn: string;
  mode: ArPaymentMode;
  /** Describes mode "other". */
  modeNote?: string;
  paidFrom?: string;
  /** Shipper, or the consignee on a consignee-pays load. */
  payer?: ArPayer;
  /** At least 6 letters or digits; not needed for a cheque. */
  utrReference?: string;
  proofFileKey?: string;
  /** TDS the payer held back, as an amount. */
  tdsHeld?: number;
  deductions?: ArDeduction[];
  remark?: string;
  cheque?: ChequeInput;
  /** Ticks "this is a different payment" when the UTR is already on another ticket. */
  confirmDifferentUtr?: boolean;
  /** When the payment leaves something short: keep the ticket open as partly paid, or close it
   *  and write the rest off with a reason. */
  ifShort?: 'keep_open' | 'write_off';
  writeOffReason?: string;
  /** A required remark when the payment is more than the outstanding (closes as excess). */
  excessRemark?: string;
}

export interface CombinedPaymentInput extends Omit<
  ArPaymentInput,
  'amount' | 'tdsHeld' | 'deductions' | 'ifShort' | 'writeOffReason' | 'excessRemark'
> {
  /** What actually reached the bank. */
  amount: number;
  tdsHeld?: number;
  deduction?: number;
  deductionReason?: string;
  /** How much of each invoice this one payment settles; the total must equal amount + TDS +
   *  deduction. */
  settles: { ticketId: string; amount: number; shortRemark?: string }[];
}

export interface PaymentEditInput {
  /** Required — it goes into the payment's edit history. */
  reason: string;
  paidOn?: string;
  mode?: ArPaymentMode;
  modeNote?: string;
  paidFrom?: string;
  utrReference?: string;
  proofFileKey?: string;
  remark?: string;
  /** Locked on a combined payment. */
  amount?: number;
  tdsHeld?: number;
  deductions?: ArDeduction[];
  confirmDifferentUtr?: boolean;
}

/** Receivables payments (handover §9.7): recording, cheques, edits with history, closing short,
 *  excess or written off, reopening, and one payment across a combined invoice. */
export class LsArPaymentsService extends LsArBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    receivables: LsReceivablesService,
    loadRepository: LoadRepository,
    storageService: StorageService,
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

  // --- Recording ------------------------------------------------------------------------------

  async recordPayment(actor: ArActor, ticketId: string, input: ArPaymentInput) {
    try {
      // An advance taken on the load itself since the ticket was made counts first.
      const before = await this.context(ticketId);
      await this.adoptEarlier(before.sourcing);
      const context = await this.context(ticketId);
      const { ticket } = context;
      this.assertCanAct(actor, ticket);
      this.requireOpen(ticket);
      const deductions = (input.deductions ?? []).map((deduction) => ({
        amount: deduction.amount,
        reason: this.requireText(deduction.reason, 'Give a reason for each deduction'),
      }));
      const tdsHeld = round2(input.tdsHeld ?? 0);
      if (ticket.kind === 'balance' && context.invoice?.status !== 'sent') {
        throw new ConflictError('Send the invoice before recording its payment');
      }
      await this.validateCommon(actor, context, input);
      // Everything the outcome needs is checked before anything is saved.
      if (input.mode !== 'cheque') {
        const covers = sum([input.amount, tdsHeld, ...deductions.map((item) => item.amount)]);
        const outcome = outcomeOf(round2(context.money.outstanding - covers));
        if (outcome === 'excess') {
          this.requireText(
            input.excessRemark ?? input.remark,
            'Add a remark — this is more than was outstanding',
          );
        } else if (outcome === 'short' && input.ifShort === 'write_off') {
          this.requireText(input.writeOffReason, 'Give a reason to write the rest off');
        }
      }
      const cheque = this.chequeFields(input);
      const payment = await this.repository.arPayments.save(
        this.repository.arPayments.create({
          ticketId,
          loadId: ticket.loadId,
          amount: String(round2(input.amount)),
          paidOn: input.paidOn,
          mode: input.mode,
          modeNote: input.mode === 'other' ? input.modeNote!.trim() : null,
          paidFrom: input.paidFrom?.trim() || null,
          payer: input.payer ?? 'shipper',
          utrReference: input.utrReference?.trim() || null,
          proofFileKey: input.proofFileKey ?? null,
          tdsHeld: String(tdsHeld),
          deductions,
          remark: input.remark?.trim() || null,
          ...cheque,
          recordedBy: actor.id,
          recordedAt: this.now(),
        }),
      );
      await this.ticketStep(ticket, actor.id, 'ar_payment_recorded', 'LS_AR_PAYMENT_RECORDED', {
        paymentId: payment.id,
        amount: input.amount,
        mode: input.mode,
        paidOn: input.paidOn,
        utrReference: input.utrReference ?? null,
        tdsHeld,
      });
      await this.afterPayment(actor, ticket.id, input, payment);
      await this.syncShipper(actor.id, ticket.loadId);
      return payment;
    } catch (error) {
      rethrow(error, 'Failed to record the payment');
    }
  }

  /** What every payment needs: dates, mode details, the UTR and its duplicate warning, proof. */
  private async validateCommon(
    actor: ArActor,
    context: TicketContext,
    input: Pick<
      ArPaymentInput,
      | 'amount'
      | 'paidOn'
      | 'mode'
      | 'modeNote'
      | 'utrReference'
      | 'proofFileKey'
      | 'cheque'
      | 'confirmDifferentUtr'
      | 'payer'
    >,
    ignoreTicketIds: string[] = [],
  ) {
    const { ticket, load } = context;
    if (!(input.amount > 0)) throw new ValidationError('Enter the amount received');
    const dependsOn =
      ticket.kind === 'advance' ? load.loadingConfirmedAt : (load.deliveredAt ?? null);
    const problem = backDatedProblem(
      input.paidOn,
      this.today(),
      dependsOn ? istDateOf(dependsOn) : null,
      ticket.kind === 'advance' ? 'the day the truck was loaded' : 'the POD image upload',
    );
    if (problem) throw new ValidationError(problem);
    if (input.mode === 'other' && !input.modeNote?.trim()) {
      throw new ValidationError('Describe the payment mode');
    }
    if (input.payer === 'consignee' && context.terms?.balancePayer !== 'consignee') {
      throw new ValidationError('This shipper pays the balance itself, not the consignee');
    }
    if (input.mode === 'cheque') {
      const cheque = input.cheque;
      if (!cheque || !CHEQUE_NUMBER_PATTERN.test(cheque.number)) {
        throw new ValidationError('Cheque number should be 6 digits');
      }
      this.requireText(cheque.bank, 'Add the cheque bank');
      if (!cheque.date) throw new ValidationError('Add the cheque date');
    } else {
      if (!input.utrReference || !UTR_PATTERN.test(input.utrReference.trim())) {
        throw new ValidationError(UTR_MESSAGE);
      }
      await this.assertUtrNotElsewhere(
        input.utrReference.trim(),
        [ticket.id, ...ignoreTicketIds],
        input.confirmDifferentUtr,
      );
    }
    if (input.proofFileKey) {
      await this.adoptFile(actor.id, input.proofFileKey, 'loads/payment-proof', ticket.tenantId);
    }
  }

  /** "If the UTR is already on another ticket, warn and require a tick confirming it is a
   *  different payment." */
  private async assertUtrNotElsewhere(
    utr: string,
    ownTicketIds: string[],
    confirmed: boolean | undefined,
  ) {
    const found = await this.repository.arPayments.findBy({ utrReference: utr });
    const elsewhere = found.filter((payment) => !ownTicketIds.includes(payment.ticketId));
    if (elsewhere.length && !confirmed) {
      throw new ConflictError(
        'This UTR is already on another ticket — tick the box to confirm it is a different payment',
      );
    }
  }

  private chequeFields(input: Pick<ArPaymentInput, 'mode' | 'cheque'>) {
    if (input.mode !== 'cheque' || !input.cheque) {
      return {
        chequeNumber: null,
        chequeBank: null,
        chequeBranch: null,
        chequeDate: null,
        chequeStatus: null,
      };
    }
    return {
      chequeNumber: input.cheque.number,
      chequeBank: input.cheque.bank.trim(),
      chequeBranch: input.cheque.branch?.trim() || null,
      chequeDate: input.cheque.date,
      chequeStatus: 'clearing' as const,
    };
  }

  /** After a payment: close the ticket when the money is all in, or write off / close short, and
   *  carry an unpaid advance on the balance invoice. */
  private async afterPayment(
    actor: ArActor,
    ticketId: string,
    input: Pick<ArPaymentInput, 'ifShort' | 'writeOffReason' | 'excessRemark' | 'remark'>,
    payment: LsArPaymentEntity,
  ) {
    const context = await this.context(ticketId);
    const { ticket } = context;
    if (counts(payment)) {
      const outcome = outcomeOf(context.money.outstanding);
      if (outcome === 'exact') {
        await this.closeTicket(ticket, 'paid', null, actor.id);
      } else if (outcome === 'excess') {
        const remark = this.requireText(
          input.excessRemark ?? input.remark,
          'Add a remark — this is more than was outstanding',
        );
        await this.closeTicket(ticket, 'excess', remark, actor.id);
      } else if (input.ifShort === 'write_off') {
        const reason = this.requireText(
          input.writeOffReason,
          'Give a reason to write the rest off',
        );
        await this.closeTicket(ticket, 'written_off', reason, actor.id);
      }
      if (ticket.kind === 'balance') await this.closeAdvanceWithBalance(context, payment);
    }
    await this.refreshTicket(ticketId);
    if (ticket.kind === 'balance' && counts(payment)) {
      await this.onShipperSettled?.(ticket.sourcingId);
    }
  }

  /** "When the balance payment is recorded, the advance ticket closes as Paid with balance, with
   *  the UTR carried over and a note." */
  private async closeAdvanceWithBalance(context: TicketContext, payment: LsArPaymentEntity) {
    if (!context.invoice?.advanceIncluded) return;
    const advance = await this.repository.arTickets.findOneBy({
      loadId: context.ticket.loadId,
      kind: 'advance',
    });
    if (!advance || advance.closedHow) return;
    const note = `Collected with the balance invoice ${context.invoice.invoiceNumber}${
      payment.utrReference ? `, UTR ${payment.utrReference}` : ''
    }`;
    await this.closeTicket(advance, 'paid_with_balance', note, null);
    await this.refreshTicket(advance.id);
  }

  private async closeTicket(
    ticket: LsArTicketEntity,
    how: ArClosedHow,
    remark: string | null,
    actorId: string | null,
  ) {
    const now = this.now();
    await this.repository.arTickets.update(
      { id: ticket.id },
      { closedHow: how, closedRemark: remark, closedBy: actorId, closedAt: now },
    );
    ticket.closedHow = how;
    if (ticket.kind === 'advance' && how === 'paid') {
      const load = await this.loadRepository.findById(ticket.tenantId, ticket.loadId);
      if (load && !load.advancePaidAt) {
        await this.loadRepository.update(ticket.tenantId, ticket.loadId, {
          advancePaidAt: now,
          updatedBy: actorId ?? undefined,
        });
      }
    }
    await this.ticketStep(ticket, actorId, 'ar_ticket_closed', 'LS_AR_TICKET_CLOSED', {
      how,
      remark,
    });
  }

  // --- Closing and reopening -----------------------------------------------------------------

  /** Close as paid (nothing outstanding), short or excess (with a remark). */
  async close(
    actor: ArActor,
    ticketId: string,
    input: { how: 'paid' | 'short' | 'excess'; remark?: string },
  ) {
    try {
      const context = await this.context(ticketId);
      this.assertCanAct(actor, context.ticket);
      this.requireOpen(context.ticket);
      const outcome = outcomeOf(context.money.outstanding);
      const expected = { paid: 'exact', short: 'short', excess: 'excess' }[input.how];
      if (outcome !== expected) {
        throw new ConflictError(
          input.how === 'paid'
            ? `₹${context.money.outstanding} is still outstanding`
            : `The ticket is ${outcome === 'exact' ? 'paid exactly' : outcome} — close it as ${
                outcome === 'exact' ? 'paid' : outcome
              }`,
        );
      }
      const remark =
        input.how === 'paid' ? null : this.requireText(input.remark, 'Add a remark to close it');
      await this.closeTicket(context.ticket, input.how, remark, actor.id);
      await this.refreshTicket(ticketId);
      await this.syncShipper(actor.id, context.ticket.loadId);
      if (context.ticket.kind === 'balance')
        await this.onShipperSettled?.(context.ticket.sourcingId);
      return this.assertTicket(ticketId);
    } catch (error) {
      rethrow(error, 'Failed to close the ticket');
    }
  }

  /** Close what is still short and write it off — a reason is required. */
  async writeOff(actor: ArActor, ticketId: string, input: { reason: string }) {
    try {
      const context = await this.context(ticketId);
      this.assertCanAct(actor, context.ticket);
      this.requireOpen(context.ticket);
      if (context.money.outstanding <= 0.005) throw new ConflictError('Nothing is outstanding');
      const reason = this.requireText(input.reason, 'Give a reason to write it off');
      await this.closeTicket(context.ticket, 'written_off', reason, actor.id);
      await this.refreshTicket(ticketId);
      await this.syncShipper(actor.id, context.ticket.loadId);
      if (context.ticket.kind === 'balance')
        await this.onShipperSettled?.(context.ticket.sourcingId);
      return this.assertTicket(ticketId);
    } catch (error) {
      rethrow(error, 'Failed to write the ticket off');
    }
  }

  /** The owner reopens a closed ticket with a reason; the history keeps every reopening. */
  async reopen(actor: ArActor, ticketId: string, input: { reason: string }) {
    try {
      const ticket = await this.assertTicket(ticketId);
      this.assertCanAct(actor, ticket);
      if (!ticket.closedHow) throw new ConflictError('The ticket is not closed');
      const reason = this.requireText(input.reason, 'Give a reason to reopen it');
      const history = [
        ...ticket.reopenHistory,
        { at: this.now().toISOString(), by: actor.id, reason, wasClosedHow: ticket.closedHow },
      ];
      await this.repository.arTickets.update(
        { id: ticketId },
        {
          closedHow: null,
          closedRemark: null,
          closedBy: null,
          closedAt: null,
          reopenHistory: history,
        },
      );
      await this.ticketStep(ticket, actor.id, 'ar_ticket_reopened', 'LS_AR_TICKET_CLOSED', {
        reason,
        wasClosedHow: ticket.closedHow,
      });
      await this.refreshTicket(ticketId);
      await this.syncShipper(actor.id, ticket.loadId);
      return this.assertTicket(ticketId);
    } catch (error) {
      rethrow(error, 'Failed to reopen the ticket');
    }
  }

  // --- Cheques --------------------------------------------------------------------------------

  /** A cheque counts only once cleared. */
  async chequeCleared(actor: ArActor, paymentId: string, input: { clearedOn: string }) {
    try {
      const { payment, siblings } = await this.chequeGroup(actor, paymentId);
      const problem = backDatedProblem(
        input.clearedOn,
        this.today(),
        payment.chequeDate ?? payment.paidOn,
        'the cheque date',
      );
      if (problem) throw new ValidationError(problem);
      for (const row of siblings) {
        await this.repository.arPayments.update(
          { id: row.id },
          { chequeStatus: 'cleared', chequeClearedOn: input.clearedOn },
        );
        await this.settleAfterCheque(actor, row.ticketId, row.id);
        await this.syncShipper(actor.id, row.loadId);
      }
      return (await this.repository.arPayments.findOneBy({ id: paymentId }))!;
    } catch (error) {
      rethrow(error, 'Failed to mark the cheque cleared');
    }
  }

  /** Bounced means it never counts; the ticket stays open and the overdue clock keeps running. */
  async chequeBounced(
    actor: ArActor,
    paymentId: string,
    input: { bouncedOn: string; reason: string },
  ) {
    try {
      const { payment, siblings } = await this.chequeGroup(actor, paymentId);
      const problem = backDatedProblem(
        input.bouncedOn,
        this.today(),
        payment.chequeDate ?? payment.paidOn,
        'the cheque date',
      );
      if (problem) throw new ValidationError(problem);
      const reason = this.requireText(input.reason, 'Give the reason it bounced');
      for (const row of siblings) {
        await this.repository.arPayments.update(
          { id: row.id },
          { chequeStatus: 'bounced', chequeBouncedOn: input.bouncedOn, chequeBounceReason: reason },
        );
        const ticket = await this.assertTicket(row.ticketId);
        await this.ticketStep(ticket, actor.id, 'ar_cheque_bounced', 'LS_AR_PAYMENT_RECORDED', {
          paymentId: row.id,
          chequeNumber: row.chequeNumber,
          reason,
        });
        await this.refreshTicket(row.ticketId);
        await this.syncShipper(actor.id, row.loadId);
      }
      return (await this.repository.arPayments.findOneBy({ id: paymentId }))!;
    } catch (error) {
      rethrow(error, 'Failed to mark the cheque bounced');
    }
  }

  private async chequeGroup(actor: ArActor, paymentId: string) {
    const payment = await this.assertPayment(paymentId);
    if (payment.mode !== 'cheque') throw new ConflictError('This payment is not a cheque');
    if (payment.chequeStatus !== 'clearing') {
      throw new ConflictError(`This cheque is already ${payment.chequeStatus}`);
    }
    const ticket = await this.assertTicket(payment.ticketId);
    this.assertCanAct(actor, ticket);
    const siblings = payment.combinedPaymentId
      ? await this.repository.arPayments.findBy({ combinedPaymentId: payment.combinedPaymentId })
      : [payment];
    return { payment, siblings };
  }

  /** A cleared cheque now counts: close the ticket if it is all in. */
  private async settleAfterCheque(actor: ArActor, ticketId: string, paymentId: string) {
    const payment = await this.assertPayment(paymentId);
    const context = await this.context(ticketId);
    const outcome = outcomeOf(context.money.outstanding);
    if (!context.ticket.closedHow) {
      if (outcome === 'exact') await this.closeTicket(context.ticket, 'paid', null, actor.id);
      else if (outcome === 'excess') {
        await this.closeTicket(
          context.ticket,
          'excess',
          payment.remark ?? 'The cleared cheque was more than outstanding',
          actor.id,
        );
      }
    }
    if (context.ticket.kind === 'balance') await this.closeAdvanceWithBalance(context, payment);
    await this.ticketStep(context.ticket, actor.id, 'ar_cheque_cleared', 'LS_AR_PAYMENT_RECORDED', {
      paymentId,
      chequeNumber: payment.chequeNumber,
    });
    await this.refreshTicket(ticketId);
    if (context.ticket.kind === 'balance') await this.onShipperSettled?.(context.ticket.sourcingId);
  }

  // --- Editing --------------------------------------------------------------------------------

  /** "Editing a payment needs a reason; every change and its reason go into the edit history. On
   *  a combined payment, amounts are locked and date, mode, UTR, remark and proof change on every
   *  invoice in it." */
  async editPayment(actor: ArActor, paymentId: string, input: PaymentEditInput) {
    try {
      const payment = await this.assertPayment(paymentId);
      const ticket = await this.assertTicket(payment.ticketId);
      this.assertCanAct(actor, ticket);
      const reason = this.requireText(input.reason, 'Give a reason for the change');
      const combined = !!payment.combinedPaymentId;
      if (
        combined &&
        (input.amount !== undefined || input.tdsHeld !== undefined || input.deductions)
      ) {
        throw new ValidationError('The amounts of a combined payment are locked');
      }
      const group = combined
        ? await this.repository.arPayments.findBy({ combinedPaymentId: payment.combinedPaymentId! })
        : [payment];
      const context = await this.context(ticket.id);
      const mode = input.mode ?? payment.mode;
      const paidOn = input.paidOn ?? payment.paidOn;
      const utr = input.utrReference?.trim() ?? payment.utrReference ?? undefined;
      await this.validateCommon(
        actor,
        context,
        {
          amount: input.amount ?? Number(payment.amount),
          paidOn,
          mode,
          modeNote: input.modeNote ?? payment.modeNote ?? undefined,
          utrReference: utr,
          proofFileKey: input.proofFileKey,
          cheque:
            mode === 'cheque'
              ? {
                  number: payment.chequeNumber ?? '',
                  bank: payment.chequeBank ?? '',
                  date: payment.chequeDate ?? paidOn,
                }
              : undefined,
          confirmDifferentUtr: input.confirmDifferentUtr,
        },
        group.map((row) => row.ticketId),
      );
      for (const row of group) {
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        const patch: Partial<LsArPaymentEntity> = {};
        const set = <K extends keyof LsArPaymentEntity>(key: K, to: LsArPaymentEntity[K]) => {
          if (to !== undefined && JSON.stringify(row[key]) !== JSON.stringify(to)) {
            changes[key] = { from: row[key], to };
            patch[key] = to;
          }
        };
        set('paidOn', paidOn);
        set('mode', mode);
        if (input.modeNote !== undefined) set('modeNote', input.modeNote.trim() || null);
        if (input.paidFrom !== undefined) set('paidFrom', input.paidFrom.trim() || null);
        if (input.utrReference !== undefined) set('utrReference', input.utrReference.trim());
        if (input.proofFileKey !== undefined) set('proofFileKey', input.proofFileKey);
        if (input.remark !== undefined) set('remark', input.remark.trim() || null);
        if (!combined) {
          if (input.amount !== undefined) set('amount', String(round2(input.amount)));
          if (input.tdsHeld !== undefined) set('tdsHeld', String(round2(input.tdsHeld)));
          if (input.deductions) set('deductions', input.deductions);
        }
        if (!Object.keys(changes).length) continue;
        Object.assign(row, patch, {
          editHistory: [
            ...row.editHistory,
            { at: this.now().toISOString(), by: actor.id, reason, changes },
          ],
        });
        await this.repository.arPayments.save(row);
        const rowTicket = await this.assertTicket(row.ticketId);
        await this.ticketStep(rowTicket, actor.id, 'ar_payment_edited', 'LS_AR_PAYMENT_RECORDED', {
          paymentId: row.id,
          reason,
          changes,
        });
        await this.reconsider(actor, row.ticketId, reason);
        await this.syncShipper(actor.id, row.loadId);
      }
      return (await this.repository.arPayments.findOneBy({ id: paymentId }))!;
    } catch (error) {
      rethrow(error, 'Failed to edit the payment');
    }
  }

  /** A corrected amount can undo a closing, or make the money all in. A write-off stands. */
  private async reconsider(actor: ArActor, ticketId: string, reason: string) {
    const context = await this.context(ticketId);
    const { ticket } = context;
    const outcome = outcomeOf(context.money.outstanding);
    const closed = ticket.closedHow;
    const paidInFull = closed === 'paid' || closed === 'excess';
    if (paidInFull && outcome === 'short') {
      await this.repository.arTickets.update(
        { id: ticketId },
        {
          closedHow: null,
          closedRemark: null,
          closedBy: null,
          closedAt: null,
          reopenHistory: [
            ...ticket.reopenHistory,
            { at: this.now().toISOString(), by: actor.id, reason, wasClosedHow: closed },
          ],
        },
      );
      await this.ticketStep(ticket, actor.id, 'ar_ticket_reopened', 'LS_AR_TICKET_CLOSED', {
        reason,
        wasClosedHow: closed,
      });
    } else if (!closed && outcome === 'exact' && context.payments.some(counts)) {
      await this.closeTicket(ticket, 'paid', null, actor.id);
    }
    await this.refreshTicket(ticketId);
  }

  private async assertPayment(paymentId: string) {
    const payment = await this.repository.arPayments.findOneBy({ id: paymentId });
    if (!payment) throw new NotFoundError(`Payment ${paymentId} not found`);
    return payment;
  }

  // --- One payment for a combined invoice ----------------------------------------------------

  /** One UTR for the combined invoice: how much each invoice settles, the total equal to the
   *  amount received + TDS + deduction. TDS and any deduction are spread across the invoices in
   *  proportion to what each settles; the last takes the rounding remainder. Invoices left short
   *  stay open as partly paid, each with a required remark. */
  async recordCombinedPayment(actor: ArActor, combinedId: string, input: CombinedPaymentInput) {
    try {
      const combined = await this.repository.combinedInvoices.findOneBy({ id: combinedId });
      if (!combined) throw new NotFoundError(`Combined invoice ${combinedId} not found`);
      if (combined.status !== 'sent') {
        throw new ConflictError('Send the combined invoice before recording its payment');
      }
      const tickets = await this.repository.arInvoices
        .findBy({ combinedInvoiceId: combinedId })
        .then((invoices) =>
          invoices.filter((invoice) => invoice.status === 'sent').map((i) => i.ticketId),
        );
      if (
        input.settles.length !== tickets.length ||
        input.settles.some((s) => !tickets.includes(s.ticketId))
      ) {
        throw new ValidationError('Say how much each invoice in the combined invoice settles');
      }
      const tdsHeld = round2(input.tdsHeld ?? 0);
      const deduction = round2(input.deduction ?? 0);
      if (deduction > 0) this.requireText(input.deductionReason, 'Give a reason for the deduction');
      const settledTotal = sum(input.settles.map((item) => item.amount));
      if (Math.abs(settledTotal - round2(input.amount + tdsHeld + deduction)) > 0.005) {
        throw new ValidationError(
          `The invoices settle ₹${settledTotal}, but amount + TDS + deduction is ₹${round2(
            input.amount + tdsHeld + deduction,
          )}`,
        );
      }
      const contexts = [];
      for (const item of input.settles) {
        const context = await this.context(item.ticketId);
        this.assertCanAct(actor, context.ticket);
        if (context.ticket.ownerId !== combined.ownerId && !seesEveryTicket(actor)) {
          throw new ValidationError('Every ticket must belong to the member sending it');
        }
        this.requireOpen(context.ticket);
        if (!(item.amount > 0) || item.amount > context.money.outstanding + 0.005) {
          throw new ValidationError(
            `${context.ticket.ticketNumber}: settle more than ₹0 and at most ₹${context.money.outstanding}`,
          );
        }
        if (item.amount < context.money.outstanding - 0.005) {
          this.requireText(
            item.shortRemark,
            `${context.ticket.ticketNumber} is left short — add a remark`,
          );
        }
        contexts.push(context);
      }
      await this.validateCommon(
        actor,
        contexts[0]!,
        input,
        contexts.map((c) => c.ticket.id),
      );
      const cheque = this.chequeFields(input);
      const split = splitCombined(
        input.settles.map((item) => item.amount),
        tdsHeld,
        deduction,
      );
      const combinedPaymentId = randomUUID();
      const saved: LsArPaymentEntity[] = [];
      for (const [index, item] of input.settles.entries()) {
        const context = contexts[index]!;
        const share = split[index]!;
        const payment = await this.repository.arPayments.save(
          this.repository.arPayments.create({
            ticketId: item.ticketId,
            loadId: context.ticket.loadId,
            amount: String(share.cash),
            paidOn: input.paidOn,
            mode: input.mode,
            modeNote: input.mode === 'other' ? input.modeNote!.trim() : null,
            paidFrom: input.paidFrom?.trim() || null,
            payer: input.payer ?? 'shipper',
            utrReference: input.utrReference?.trim() || null,
            proofFileKey: input.proofFileKey ?? null,
            tdsHeld: String(share.tds),
            deductions:
              share.deduction > 0
                ? [{ amount: share.deduction, reason: input.deductionReason!.trim() }]
                : [],
            remark: item.shortRemark?.trim() || input.remark?.trim() || null,
            ...cheque,
            combinedPaymentId,
            recordedBy: actor.id,
            recordedAt: this.now(),
          }),
        );
        saved.push(payment);
        await this.ticketStep(
          context.ticket,
          actor.id,
          'ar_payment_recorded',
          'LS_AR_PAYMENT_RECORDED',
          {
            paymentId: payment.id,
            combinedPaymentId,
            combinedInvoiceId: combinedId,
            settles: item.amount,
            cash: share.cash,
          },
        );
        await this.afterPayment(actor, item.ticketId, {}, payment);
        await this.syncShipper(actor.id, context.ticket.loadId);
      }
      return { combinedPaymentId, payments: saved };
    } catch (error) {
      rethrow(error, 'Failed to record the combined payment');
    }
  }
}
