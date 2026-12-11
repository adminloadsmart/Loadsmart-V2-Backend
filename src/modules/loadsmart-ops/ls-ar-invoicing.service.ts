import { Workbook } from 'exceljs';
import { In } from 'typeorm';
import { ConflictError, NotFoundError, ValidationError, rethrow } from '../../shared/errors';
import { AuditService } from '../audit/audit.service';
import { CodeSequenceRepository } from '../loads/code-sequence/code-sequence.repository';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadRepository } from '../loads/core/load.repository';
import { istDateOf } from '../loads/verification/verification-rules';
import { StorageService } from '../storage/storage.service';
import { LOADSMART_SEQUENCE_SCOPE } from './loadsmart.types';
import { LsArInvoiceEntity } from './entities/ls-ar-invoice.entity';
import { LsArPodDispatchEntity } from './entities/ls-ar-notes.entities';
import {
  AR_CANCEL_REASONS,
  ArCancelReason,
  AWB_PATTERN,
  BillingParty,
  INVOICE_NUMBER_MESSAGE,
  INVOICE_NUMBER_PATTERN,
  addDays,
  backDatedProblem,
} from './ar-rules';
import { ArActor, LsArBase, TicketContext, seesEveryTicket } from './ls-ar-base';
import { LoadsmartRepository } from './loadsmart.repository';
import { LsReceivablesService } from './ls-receivables.service';

const round2 = (value: number) => Math.round(value * 100) / 100;
const COMBINED_NUMBER_OFFSET = 1000;

export interface InvoiceUploadInput {
  invoiceNumber: string;
  /** The Zoho PDF AR uploaded (purpose loads/invoice). */
  pdfFileKey: string;
  /** What the Zoho invoice collects; defaults to the balance to invoice. */
  amount?: number;
  sheetFileKey?: string;
}

export interface OriginalPodSendInput {
  ticketIds: string[];
  sentVia: 'courier' | 'hand';
  courierName?: string;
  awb?: string;
  sentOn: string;
  expectedOn?: string;
}

/** Receivables invoicing (handover §9.5–9.8): the invoice sheet for accounts, the Zoho PDF with
 *  its number, sending, cancel and reissue, combined invoices for weekly-billed shippers, and
 *  the original POD sent on to the shipper. */
export class LsArInvoicingService extends LsArBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    receivables: LsReceivablesService,
    loadRepository: LoadRepository,
    storageService: StorageService,
    private readonly codeSequenceRepository: CodeSequenceRepository,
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

  // --- Invoice sheet ---------------------------------------------------------------------------

  /** Step 1: the sheet accounts key into Zoho Books. The exact template is still to come, so it
   *  carries the working lines (freight, approved charges, advance already received). */
  async invoiceSheet(actor: ArActor, ticketId: string) {
    try {
      const context = await this.balanceContext(actor, ticketId);
      const workbook = await this.sheetFor([context]);
      return {
        fileName: `invoice-sheet-${context.ticket.ticketNumber}.xlsx`,
        buffer: workbook,
      };
    } catch (error) {
      rethrow(error, 'Failed to build the invoice sheet');
    }
  }

  /** One sheet for several loads — a combined invoice that is still being put together. */
  async invoiceSheets(actor: ArActor, ticketIds: string[]) {
    try {
      const contexts: TicketContext[] = [];
      for (const ticketId of ticketIds) {
        contexts.push(await this.balanceContext(actor, ticketId));
      }
      return { fileName: 'invoice-sheet-combined.xlsx', buffer: await this.sheetFor(contexts) };
    } catch (error) {
      rethrow(error, 'Failed to build the invoice sheet');
    }
  }

  private async sheetFor(contexts: TicketContext[]): Promise<Buffer> {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('Invoice');
    sheet.columns = [
      { header: 'Ticket', key: 'ticket', width: 14 },
      { header: 'Load', key: 'load', width: 14 },
      { header: 'Shipper', key: 'shipper', width: 28 },
      { header: 'Bill to', key: 'billTo', width: 30 },
      { header: 'Ship to', key: 'shipTo', width: 30 },
      { header: 'From', key: 'from', width: 18 },
      { header: 'To', key: 'to', width: 18 },
      { header: 'Freight', key: 'freight', width: 14 },
      { header: 'Approved charges', key: 'charges', width: 16 },
      { header: 'Advance received', key: 'advance', width: 16 },
      { header: 'Balance to invoice', key: 'balance', width: 18 },
    ];
    for (const context of contexts) {
      const billTo = context.invoice?.billTo ?? context.terms?.billTo ?? null;
      const shipTo = context.invoice?.shipTo ?? context.terms?.shipTo ?? null;
      sheet.addRow({
        ticket: context.ticket.ticketNumber,
        load: context.load.code,
        shipper: context.fact.shipperName,
        billTo: billTo
          ? [billTo.name, billTo.gstin, billTo.address].filter(Boolean).join(', ')
          : '',
        shipTo: shipTo
          ? [shipTo.name, shipTo.gstin, shipTo.address].filter(Boolean).join(', ')
          : '',
        from: context.fact.route.from,
        to: context.fact.route.to,
        freight: context.fact.freight,
        charges: context.fact.approvedCharges,
        advance: round2(context.fact.advanceReceived + context.advanceCash),
        balance: context.money.toCollect,
      });
    }
    sheet.getRow(1).font = { bold: true };
    const out = await workbook.xlsx.writeBuffer();
    return Buffer.from(out as ArrayBuffer);
  }

  // --- Invoice PDF, addresses, sending ---------------------------------------------------------

  /** Step 2: the Zoho PDF and its number. Replaces a draft; a sent invoice is changed only by
   *  cancel and reissue. */
  async uploadInvoice(actor: ArActor, ticketId: string, input: InvoiceUploadInput) {
    try {
      const context = await this.balanceContext(actor, ticketId);
      if (context.invoice?.status === 'sent') {
        throw new ConflictError(
          'This invoice is already sent — cancel and reissue it to change it',
        );
      }
      if (context.invoice?.combinedInvoiceId) {
        throw new ConflictError('This invoice belongs to a combined invoice');
      }
      const invoice = await this.saveDraft(actor, context, input, null);
      return invoice;
    } catch (error) {
      rethrow(error, 'Failed to upload the invoice');
    }
  }

  /** The number and amount a draft would take — checked before anything is changed. */
  private async checkDraft(context: TicketContext, input: InvoiceUploadInput) {
    const number = input.invoiceNumber.trim();
    if (!INVOICE_NUMBER_PATTERN.test(number)) throw new ValidationError(INVOICE_NUMBER_MESSAGE);
    const clash = await this.repository.arInvoices.findOne({
      where: { invoiceNumber: number },
    });
    if (clash && clash.status !== 'cancelled' && clash.id !== context.invoice?.id) {
      throw new ConflictError(`Invoice number ${number} is already used`);
    }
    const amount = round2(
      input.amount ??
        context.money.toCollect + (await this.receivables.chargedGst(context.sourcing)),
    );
    if (!(amount > 0)) throw new ValidationError('The invoice amount must be more than zero');
    return { number, amount };
  }

  private async saveDraft(
    actor: ArActor,
    context: TicketContext,
    input: InvoiceUploadInput,
    combinedInvoiceId: string | null,
    reissuedFromId: string | null = null,
  ): Promise<LsArInvoiceEntity> {
    const { ticket } = context;
    const { number, amount } = await this.checkDraft(context, input);
    await this.adoptFile(actor.id, input.pdfFileKey, 'loads/invoice', ticket.tenantId);
    if (input.sheetFileKey) {
      await this.adoptFile(actor.id, input.sheetFileKey, 'loads/invoice', ticket.tenantId);
    }
    const advance = await this.repository.arTickets.findOneBy({
      loadId: ticket.loadId,
      kind: 'advance',
    });
    const advanceIncluded =
      !!advance &&
      !advance.closedHow &&
      context.fact.advanceReceived + context.advanceCash <= 0.005;
    const draft = context.invoice?.status === 'draft' ? context.invoice : null;
    const row = draft ?? this.repository.arInvoices.create({ ticketId: ticket.id });
    Object.assign(row, {
      loadId: ticket.loadId,
      tenantId: ticket.tenantId,
      invoiceNumber: number,
      amount: String(amount),
      advanceIncluded,
      pdfFileKey: input.pdfFileKey,
      sheetFileKey: input.sheetFileKey ?? row.sheetFileKey ?? null,
      status: 'draft',
      combinedInvoiceId,
      reissuedFromId: reissuedFromId ?? row.reissuedFromId ?? null,
      createdBy: actor.id,
    });
    const saved = await this.repository.arInvoices.save(row);
    await this.ticketStep(ticket, actor.id, 'ar_invoice_uploaded', 'LS_AR_INVOICE_SAVED', {
      invoiceId: saved.id,
      invoiceNumber: number,
      amount,
      advanceIncluded,
    });
    await this.refreshTicket(ticket.id);
    return saved;
  }

  /** Edits Bill to / Ship to for this invoice only; the shipper master stays as it was. */
  async updateBillingAddresses(
    actor: ArActor,
    ticketId: string,
    input: { billTo?: BillingParty; shipTo?: BillingParty },
  ) {
    try {
      const context = await this.balanceContext(actor, ticketId);
      if (!context.invoice) throw new ConflictError('Upload the invoice first');
      if (context.invoice.status !== 'draft') {
        throw new ConflictError('Only a draft invoice can have its addresses changed');
      }
      if (input.billTo) context.invoice.billTo = input.billTo;
      if (input.shipTo) context.invoice.shipTo = input.shipTo;
      return await this.repository.arInvoices.save(context.invoice);
    } catch (error) {
      rethrow(error, 'Failed to update the billing addresses');
    }
  }

  /** Step 3: review and send. Email is recorded here, not delivered (§14 leaves the route open);
   *  the invoice receipt date is the IST day it was sent. */
  async sendInvoice(actor: ArActor, ticketId: string) {
    try {
      const context = await this.balanceContext(actor, ticketId);
      const invoice = context.invoice;
      if (!invoice) throw new ConflictError('Upload the invoice first');
      if (invoice.status !== 'draft')
        throw new ConflictError(`The invoice is already ${invoice.status}`);
      if (invoice.combinedInvoiceId) {
        throw new ConflictError('Send the combined invoice, not this one on its own');
      }
      await this.receivables.assertTicketCanBill(context.sourcing, invoice.invoiceNumber);
      const sentTo = this.accountsEmail(context);
      await this.markSent(invoice, sentTo);
      await this.ticketStep(context.ticket, actor.id, 'ar_invoice_sent', 'LS_AR_INVOICE_SAVED', {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        sentTo,
      });
      await this.refreshTicket(ticketId);
      await this.syncShipper(actor.id, context.ticket.loadId);
      return invoice;
    } catch (error) {
      rethrow(error, 'Failed to send the invoice');
    }
  }

  /** The shipper's accounts email on file, if any. Nothing is emailed yet. */
  private accountsEmail(context: TicketContext): string | null {
    return context.terms?.accountsContactEmail?.trim() || null;
  }

  private async markSent(invoice: LsArInvoiceEntity, sentTo: string | null) {
    const now = this.now();
    invoice.status = 'sent';
    invoice.sentTo = sentTo;
    invoice.sentAt = now;
    invoice.receiptDate = this.today();
    await this.repository.arInvoices.save(invoice);
  }

  /** The old invoice stays on record as cancelled; the reissue is a new draft with a new number. */
  async cancelAndReissue(
    actor: ArActor,
    ticketId: string,
    input: InvoiceUploadInput & { reason: ArCancelReason; remark?: string },
  ) {
    try {
      const context = await this.balanceContext(actor, ticketId);
      const old = context.invoice;
      if (!old) throw new ConflictError('There is no invoice to cancel');
      if (!AR_CANCEL_REASONS.includes(input.reason)) {
        throw new ValidationError('Pick a reason for cancelling');
      }
      if (input.reason === 'other') this.requireText(input.remark, 'Add a remark for "other"');
      if (old.combinedInvoiceId) {
        throw new ConflictError(
          'An invoice inside a combined invoice cannot be reissued on its own',
        );
      }
      if (
        context.payments.some(
          (payment) => payment.mode !== 'cheque' || payment.chequeStatus !== 'bounced',
        )
      ) {
        throw new ConflictError('Payments are recorded against this invoice — edit those first');
      }
      // The replacement is checked first, so a bad one never leaves the load without an invoice.
      await this.checkDraft({ ...context, invoice: null }, input);
      await this.adoptFile(actor.id, input.pdfFileKey, 'loads/invoice', context.ticket.tenantId);
      old.status = 'cancelled';
      old.cancelReason = input.reason;
      old.cancelRemark = input.remark?.trim() || null;
      old.cancelledAt = this.now();
      await this.repository.arInvoices.save(old);
      const fresh = await this.context(ticketId);
      const reissued = await this.saveDraft(actor, fresh, input, null, old.id);
      await this.ticketStep(
        context.ticket,
        actor.id,
        'ar_invoice_cancelled',
        'LS_AR_INVOICE_SAVED',
        {
          cancelled: old.invoiceNumber,
          reason: input.reason,
          remark: input.remark ?? null,
          reissuedAs: reissued.invoiceNumber,
        },
      );
      return reissued;
    } catch (error) {
      rethrow(error, 'Failed to cancel and reissue the invoice');
    }
  }

  // --- Combined invoices -----------------------------------------------------------------------

  /** Two or more balance tickets of one weekly-billed shipper, all owned by the same member, each
   *  with its own Zoho invoice. */
  async createCombined(
    actor: ArActor,
    input: { invoices: ({ ticketId: string } & InvoiceUploadInput)[] },
  ) {
    try {
      if (input.invoices.length < 2) {
        throw new ValidationError('A combined invoice needs at least two loads');
      }
      const contexts: TicketContext[] = [];
      for (const item of input.invoices)
        contexts.push(await this.balanceContext(actor, item.ticketId));
      const tenantId = contexts[0]!.ticket.tenantId;
      // Super Admin can bundle unclaimed tickets; they become the sender's.
      const ownerId = contexts.find((c) => c.ticket.ownerId)?.ticket.ownerId ?? actor.id;
      const numbers = new Set(input.invoices.map((item) => item.invoiceNumber.trim()));
      if (numbers.size !== input.invoices.length) {
        throw new ValidationError('Each load needs its own invoice number');
      }
      for (const [index, context] of contexts.entries()) {
        if (context.ticket.tenantId !== tenantId) {
          throw new ValidationError('Every load must be the same shipper');
        }
        if (context.ticket.ownerId && context.ticket.ownerId !== ownerId) {
          throw new ValidationError('Every ticket must belong to the same member');
        }
        if (!context.terms?.weeklyCombinedBilling) {
          throw new ValidationError('This shipper is not on weekly combined billing');
        }
        if (context.invoice && context.invoice.status !== 'draft') {
          throw new ConflictError(`${context.ticket.ticketNumber} already has an invoice sent`);
        }
        if (context.invoice?.combinedInvoiceId) {
          throw new ConflictError(
            `${context.ticket.ticketNumber} is already in a combined invoice`,
          );
        }
        await this.checkDraft(context, input.invoices[index]!);
      }
      for (const context of contexts) {
        if (!context.ticket.ownerId) {
          await this.repository.arTickets.update(
            { id: context.ticket.id },
            { ownerId, claimedAt: this.now() },
          );
        }
      }
      const combined = await this.repository.transaction(async (manager) => {
        const sequence = await this.codeSequenceRepository.next(
          'ls_combined_invoice',
          LOADSMART_SEQUENCE_SCOPE,
          manager,
        );
        const repo = manager.getRepository(this.repository.combinedInvoices.target);
        return repo.save(
          repo.create({
            tenantId,
            combinedNumber: `CI-${COMBINED_NUMBER_OFFSET + sequence}`,
            ownerId,
            status: 'draft',
          }),
        );
      });
      for (const [index, item] of input.invoices.entries()) {
        await this.saveDraft(actor, contexts[index]!, item, combined.id);
      }
      return combined;
    } catch (error) {
      rethrow(error, 'Failed to create the combined invoice');
    }
  }

  async combinedSummarySheet(actor: ArActor, combinedId: string) {
    try {
      const { combined, contexts } = await this.combinedContexts(actor, combinedId);
      return {
        fileName: `combined-${combined.combinedNumber}.xlsx`,
        buffer: await this.sheetFor(contexts),
      };
    } catch (error) {
      rethrow(error, 'Failed to build the combined sheet');
    }
  }

  async sendCombined(actor: ArActor, combinedId: string) {
    try {
      const { combined, contexts, invoices } = await this.combinedContexts(actor, combinedId);
      if (combined.status !== 'draft')
        throw new ConflictError('The combined invoice is already sent');
      for (const invoice of invoices) {
        const context = contexts.find((c) => c.ticket.id === invoice.ticketId)!;
        await this.receivables.assertTicketCanBill(context.sourcing, invoice.invoiceNumber);
      }
      const sentTo = this.accountsEmail(contexts[0]!);
      for (const invoice of invoices) await this.markSent(invoice, sentTo);
      combined.status = 'sent';
      combined.sentTo = sentTo;
      combined.sentAt = this.now();
      await this.repository.combinedInvoices.save(combined);
      for (const context of contexts) {
        await this.ticketStep(context.ticket, actor.id, 'ar_invoice_sent', 'LS_AR_INVOICE_SAVED', {
          combinedInvoiceId: combined.id,
          combinedNumber: combined.combinedNumber,
          sentTo,
        });
        await this.refreshTicket(context.ticket.id);
        await this.syncShipper(actor.id, context.ticket.loadId);
      }
      return combined;
    } catch (error) {
      rethrow(error, 'Failed to send the combined invoice');
    }
  }

  private async combinedContexts(actor: ArActor, combinedId: string) {
    const combined = await this.assertCombined(combinedId);
    if (!seesEveryTicket(actor) && combined.ownerId !== actor.id) {
      throw new ValidationError('This combined invoice belongs to another member');
    }
    const invoices = await this.repository.arInvoices.findBy({
      combinedInvoiceId: combinedId,
      status: In(['draft', 'sent']),
    });
    const tickets = await this.repository.arTickets.findBy({
      id: In(invoices.map((invoice) => invoice.ticketId)),
    });
    return { combined, invoices, contexts: await this.contexts(tickets) };
  }

  /** A combined invoice with its loads' invoices and tickets. */
  async combinedDetail(actor: ArActor, combinedId: string) {
    const combined = await this.assertCombined(combinedId);
    const invoices = await this.repository.arInvoices.find({
      where: { combinedInvoiceId: combinedId, status: In(['draft', 'sent']) },
      order: { createdAt: 'ASC' },
    });
    const contexts = await this.contexts(
      await this.repository.arTickets.findBy({ id: In(invoices.map((i) => i.ticketId)) }),
    );
    return {
      combined,
      canAct: seesEveryTicket(actor) || combined.ownerId === actor.id,
      items: invoices.map((invoice) => {
        const context = contexts.find((c) => c.ticket.id === invoice.ticketId)!;
        return {
          invoice,
          ticketId: context.ticket.id,
          ticketNumber: context.ticket.ticketNumber,
          loadCode: context.load.code,
          lrNumber: context.load.elrNumber,
          route: context.fact.route,
          closedHow: context.ticket.closedHow,
          stage: context.ticket.stage,
          money: context.money,
          dueOn: context.dueOn,
          payments: context.payments,
        };
      }),
    };
  }

  /** Takes one load out of a draft; with fewer than two left there is nothing to combine. */
  async removeFromCombined(actor: ArActor, combinedId: string, ticketId: string) {
    try {
      const { combined, invoices } = await this.combinedContexts(actor, combinedId);
      this.requireDraft(combined.status);
      const invoice = invoices.find((row) => row.ticketId === ticketId);
      if (!invoice) throw new NotFoundError('That load is not in this combined invoice');
      if (invoices.length <= 2) {
        throw new ConflictError('A combined invoice needs two loads — cancel it instead');
      }
      await this.repository.arInvoices.delete({ id: invoice.id });
      await this.refreshTicket(ticketId);
      return { removed: true };
    } catch (error) {
      rethrow(error, 'Failed to remove the load from the combined invoice');
    }
  }

  /** Drops a draft; its loads go back to be invoiced. */
  async cancelCombined(actor: ArActor, combinedId: string) {
    try {
      const { combined, invoices } = await this.combinedContexts(actor, combinedId);
      this.requireDraft(combined.status);
      for (const invoice of invoices) {
        await this.repository.arInvoices.delete({ id: invoice.id });
        await this.refreshTicket(invoice.ticketId);
      }
      await this.repository.combinedInvoices.delete({ id: combinedId });
      return { cancelled: true };
    } catch (error) {
      rethrow(error, 'Failed to cancel the combined invoice');
    }
  }

  async attachCombinedSummary(actor: ArActor, combinedId: string, fileKey: string) {
    try {
      const { combined } = await this.combinedContexts(actor, combinedId);
      this.requireDraft(combined.status);
      await this.adoptFile(actor.id, fileKey, 'loads/invoice', combined.tenantId);
      combined.summaryFileKey = fileKey;
      return await this.repository.combinedInvoices.save(combined);
    } catch (error) {
      rethrow(error, 'Failed to attach the summary sheet');
    }
  }

  private requireDraft(status: string): void {
    if (status !== 'draft') throw new ConflictError('The combined invoice is already sent');
  }

  private async assertCombined(combinedId: string) {
    const combined = await this.repository.combinedInvoices.findOneBy({ id: combinedId });
    if (!combined) throw new NotFoundError(`Combined invoice ${combinedId} not found`);
    return combined;
  }

  /** The day the shipper actually got the invoice, when it differs from the day it was sent —
   *  it starts the credit days. */
  async recordInvoiceReceipt(actor: ArActor, ticketId: string, receiptDate: string) {
    try {
      const context = await this.balanceContext(actor, ticketId);
      const invoice = context.invoice;
      if (invoice?.status !== 'sent') throw new ConflictError('Send the invoice first');
      const sentOn = invoice.sentAt ? istDateOf(invoice.sentAt) : null;
      const problem = backDatedProblem(receiptDate, this.today(), sentOn, 'the day it was sent');
      if (problem) throw new ValidationError(problem);
      invoice.receiptDate = receiptDate;
      const saved = await this.repository.arInvoices.save(invoice);
      await this.refreshTicket(ticketId);
      await this.syncShipper(actor.id, context.ticket.loadId);
      return saved;
    } catch (error) {
      rethrow(error, 'Failed to record when the invoice was received');
    }
  }

  // --- Original POD to the shipper --------------------------------------------------------------

  /** Sends one or many loads' original PODs on to the shipper. Needs the POD to be in and filed
   *  with Loadsmart first. */
  async sendOriginalPod(actor: ArActor, input: OriginalPodSendInput) {
    try {
      if (!input.ticketIds.length) throw new ValidationError('Pick at least one load');
      if (input.sentVia === 'courier') {
        this.requireText(input.courierName, 'Add the courier name');
        if (!input.awb || !AWB_PATTERN.test(input.awb)) {
          throw new ValidationError('AWB should be 5 to 20 letters or digits');
        }
      }
      if (input.sentOn > this.today())
        throw new ValidationError('The date cannot be in the future');
      const contexts: TicketContext[] = [];
      for (const ticketId of input.ticketIds) {
        const context = await this.balanceContext(actor, ticketId);
        if (!context.needsOriginalPod) {
          throw new ConflictError(
            `${context.ticket.ticketNumber}: this shipper does not need the original POD`,
          );
        }
        if (context.originalPod?.status !== 'received_filed') {
          throw new ConflictError(
            `${context.ticket.ticketNumber}: the original POD has not reached Loadsmart yet`,
          );
        }
        if (context.dispatch) {
          throw new ConflictError(
            `${context.ticket.ticketNumber}: the original POD is already sent`,
          );
        }
        contexts.push(context);
      }
      const sent: LsArPodDispatchEntity[] = [];
      for (const context of contexts) {
        const dispatch = await this.repository.arPodDispatches.save(
          this.repository.arPodDispatches.create({
            loadId: context.ticket.loadId,
            tenantId: context.ticket.tenantId,
            sentVia: input.sentVia,
            courierName: input.sentVia === 'courier' ? input.courierName!.trim() : null,
            awb: input.sentVia === 'courier' ? input.awb! : null,
            sentOn: input.sentOn,
            expectedOn: input.expectedOn ?? null,
            createdBy: actor.id,
          }),
        );
        sent.push(dispatch);
        await this.ticketStep(context.ticket, actor.id, 'ar_original_pod_sent', 'LS_AR_POD_SENT', {
          sentVia: input.sentVia,
          awb: dispatch.awb,
          sentOn: input.sentOn,
        });
        await this.refreshTicket(context.ticket.id);
        await this.syncShipper(actor.id, context.ticket.loadId);
      }
      return sent;
    } catch (error) {
      rethrow(error, 'Failed to send the original POD');
    }
  }

  /** Courier details can be corrected until the shipper has it. */
  async updateOriginalPodDispatch(
    actor: ArActor,
    ticketId: string,
    input: { courierName?: string; awb?: string; expectedOn?: string },
  ) {
    try {
      const context = await this.balanceContext(actor, ticketId);
      const dispatch = context.dispatch;
      if (!dispatch) throw new ConflictError('The original POD has not been sent');
      if (dispatch.receivedByShipperOn) throw new ConflictError('The shipper already has it');
      if (input.awb && !AWB_PATTERN.test(input.awb)) {
        throw new ValidationError('AWB should be 5 to 20 letters or digits');
      }
      if (input.courierName !== undefined) dispatch.courierName = input.courierName.trim() || null;
      if (input.awb !== undefined) dispatch.awb = input.awb;
      if (input.expectedOn !== undefined) dispatch.expectedOn = input.expectedOn;
      const saved = await this.repository.arPodDispatches.save(dispatch);
      await this.syncShipper(actor.id, context.ticket.loadId);
      return saved;
    } catch (error) {
      rethrow(error, 'Failed to update the original POD dispatch');
    }
  }

  /** The shipper's receiving date starts the due-date clock; back-dating allowed, never future
   *  or before it was sent. */
  async markReceivedByShipper(actor: ArActor, ticketId: string, input: { receivedOn: string }) {
    try {
      const context = await this.balanceContext(actor, ticketId);
      const dispatch = context.dispatch;
      if (!dispatch) throw new ConflictError('The original POD has not been sent');
      if (dispatch.receivedByShipperOn) throw new ConflictError('Already marked received');
      const problem = backDatedProblem(
        input.receivedOn,
        this.today(),
        dispatch.sentOn,
        'the day it was sent',
      );
      if (problem) throw new ValidationError(problem);
      dispatch.receivedByShipperOn = input.receivedOn;
      dispatch.receivedRecordedAt = this.now();
      await this.repository.arPodDispatches.save(dispatch);
      await this.ticketStep(
        context.ticket,
        actor.id,
        'ar_original_pod_received',
        'LS_AR_POD_SENT',
        {
          receivedOn: input.receivedOn,
          dueOn: addDays(input.receivedOn, context.creditDays),
        },
      );
      await this.refreshTicket(ticketId);
      await this.syncShipper(actor.id, context.ticket.loadId);
      return dispatch;
    } catch (error) {
      rethrow(error, 'Failed to record the shipper receiving the original POD');
    }
  }

  // --- Shared ----------------------------------------------------------------------------------

  /** A balance ticket the actor may act on (invoices exist only on balance tickets). */
  private async balanceContext(actor: ArActor, ticketId: string): Promise<TicketContext> {
    const context = await this.context(ticketId);
    this.assertCanAct(actor, context.ticket);
    if (context.ticket.kind !== 'balance') {
      throw new ConflictError('Invoices and the original POD are on the balance ticket');
    }
    this.requireOpen(context.ticket);
    return context;
  }
}
