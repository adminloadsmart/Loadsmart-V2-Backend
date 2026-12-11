import { IsNull } from 'typeorm';
import { LoadPaymentRepository } from '../loads/payments/load-payment.repository';
import { LsArPaymentEntity } from './entities/ls-ar-payment.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { ArClosedHow, ArPaymentMode, AR_PAYMENT_MODES } from './ar-rules';
import { LoadsmartRepository } from './loadsmart.repository';

const NOTE = 'Recorded before Receivables tickets';

const modeOf = (mode: string | null): { mode: ArPaymentMode; modeNote: string | null } =>
  mode && (AR_PAYMENT_MODES as readonly string[]).includes(mode) && mode !== 'cheque'
    ? { mode: mode as ArPaymentMode, modeNote: null }
    : { mode: 'other', modeNote: NOTE };

const CLOSED_AS: Record<string, ArClosedHow> = {
  paid: 'paid',
  short_paid: 'short',
  excess: 'excess',
};

/** Brings a load's earlier money records (an invoice, receipts or an advance recorded on the load
 *  itself) onto its tickets, so nothing is asked for twice. Safe to run again. */
export class LsArAdoption {
  constructor(
    private readonly repository: LoadsmartRepository,
    private readonly loadPaymentRepository: LoadPaymentRepository,
  ) {}

  /** True when something was brought over, so the tickets need working out again. */
  async adopt(sourcing: LsSourcingEntity): Promise<boolean> {
    const tickets = await this.repository.arTickets.findBy({ loadId: sourcing.loadId });
    let changed = false;
    for (const ticket of tickets) {
      const brought =
        ticket.kind === 'advance'
          ? await this.adoptAdvance(sourcing, ticket.id)
          : await this.adoptInvoice(sourcing, ticket.id);
      changed ||= brought;
    }
    return changed;
  }

  private payment(data: Partial<LsArPaymentEntity>): Promise<LsArPaymentEntity> {
    return this.repository.arPayments.save(
      this.repository.arPayments.create({
        payer: 'shipper',
        tdsHeld: '0',
        deductions: [],
        ...data,
      }),
    );
  }

  private async adoptAdvance(sourcing: LsSourcingEntity, ticketId: string) {
    const { tenantId, loadId } = sourcing;
    const row = await this.loadPaymentRepository.findByLoadAndType(tenantId, loadId, 'advance');
    if (!row || row.arTicketId) return false;
    if (row.verificationStatus === 'pending' || row.verificationStatus === 'rejected') return false;
    await this.payment({
      ticketId,
      loadId,
      amount: row.amount,
      paidOn: row.paymentDate,
      ...modeOf(row.paymentMode),
      utrReference: row.utrReference,
      proofFileKey: row.proofFileKey,
      recordedBy: row.recordedBy,
      recordedAt: row.createdAt,
    });
    await this.loadPaymentRepository.linkToTicket(tenantId, row.id, ticketId);
    return true;
  }

  private async adoptInvoice(sourcing: LsSourcingEntity, ticketId: string) {
    const { tenantId, loadId } = sourcing;
    const invoice = await this.repository.findInvoice(tenantId, loadId);
    if (!invoice || (await this.repository.arInvoices.findOneBy({ ticketId }))) return false;
    // Billed in full with the advance still unpaid: the invoice is collecting it.
    const advanceIncluded =
      Number(invoice.advanceReceived) === 0 &&
      !!(await this.repository.arTickets.findOneBy({ loadId, kind: 'advance' }));
    await this.repository.arInvoices.save(
      this.repository.arInvoices.create({
        advanceIncluded,
        ticketId,
        loadId,
        tenantId,
        invoiceNumber: invoice.invoiceNumber.slice(0, 20),
        amount: invoice.balanceDue,
        pdfFileKey: invoice.fileKey ?? '',
        status: 'sent',
        sentAt: invoice.sentAt ?? invoice.createdAt,
        receiptDate: invoice.receivedOn,
        createdBy: invoice.issuedBy,
      }),
    );
    const receipts = await this.repository.receipts.findBy({
      invoiceId: invoice.id,
      arPaymentId: IsNull(),
    });
    for (const receipt of receipts) {
      const saved = await this.payment({
        ticketId,
        loadId,
        amount: receipt.amount,
        paidOn: receipt.receivedOn,
        mode: 'other',
        modeNote: NOTE,
        utrReference: receipt.utrReference,
        proofFileKey: receipt.proofFileKey,
        tdsHeld: receipt.tdsCut,
        remark: receipt.shortfallNote,
        recordedBy: receipt.recordedBy,
        recordedAt: receipt.createdAt,
      });
      await this.repository.receipts.update({ id: receipt.id }, { arPaymentId: saved.id });
    }
    const closedHow = CLOSED_AS[invoice.status];
    if (closedHow) {
      await this.repository.arTickets.update(
        { id: ticketId },
        { closedHow, closedAt: invoice.settledAt ?? invoice.createdAt, closedRemark: NOTE },
      );
    }
    return true;
  }
}
