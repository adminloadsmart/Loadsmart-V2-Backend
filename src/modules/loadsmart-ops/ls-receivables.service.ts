import { DataSource, In } from 'typeorm';
import { ConflictError, NotFoundError, ValidationError, rethrow } from '../../shared/errors';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../storage/storage.service';
import { bundleIntoPdf } from '../../shared/utils/pdf-bundle';
import type { NotificationTriggers } from '../notifications/notifications.interface';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { CodeSequenceRepository } from '../loads/code-sequence/code-sequence.repository';
import { LoadRepository } from '../loads/core/load.repository';
import { LoadStageService } from '../loads/core/load-stage.service';
import { renderElrPdf } from '../loads/elr/elr-pdf';
import { LoadDocumentService } from '../loads/documents/load-document.service';
import { LoadEntity } from '../loads/entities/load.entity';
import { LoadPaymentEntity } from '../loads/entities/load-payment.entity';
import { LoadPaymentRepository } from '../loads/payments/load-payment.repository';
import { istDateOf } from '../loads/verification/verification-rules';
import { SettingsReader } from '../settings/settings.types';
import { OrganizationEntity } from '../organization/entities/organization.entity';
import { LsArAdoption } from './ls-ar-adopt';
import { LsArInvoiceEntity } from './entities/ls-ar-invoice.entity';
import { LsArPodDispatchEntity } from './entities/ls-ar-notes.entities';
import { LsArPaymentEntity } from './entities/ls-ar-payment.entity';
import type { ArClosedHow } from './ar-rules';
import { LsCommercialTermsEntity } from './entities/ls-commercial-terms.entity';
import { LsInvoiceEntity } from './entities/ls-invoice.entity';
import { ORIGINAL_POD_REMINDER_DELAY_MS } from './loadsmart.constants';
import { LsOriginalPodEntity } from './entities/ls-original-pod.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { LsUnclaimedPaymentEntity } from './entities/ls-unclaimed-payment.entity';
import { LoadsmartRepository } from './loadsmart.repository';
import {
  INVOICE_SETTLED_STATUSES,
  InvoiceSendChannel,
  LOADSMART_SEQUENCE_SCOPE,
  PaymentModeIn,
  ReceiptChannel,
  ShortfallReason,
  UnclaimedStatus,
} from './loadsmart.types';
import {
  AGEING_BUCKETS,
  AgeingBucket,
  InvoiceDraft,
  ageingBucket,
  buildInvoiceDraft,
  daysBetween,
  dueDateFrom,
  rebalance,
  gstRows,
  placeOfSupplyLabel,
  reconcile,
  gstView,
  type InvoiceGstView,
} from './billing-rules';
import { tripAmount } from './loadsmart-rules';
import { shipperAdvanceCharges, shipperPaidWith } from '../loads/money/charge-paid-with';
import { attachPaymentProof } from './ls-payment-proof';
import {
  GstTreatment,
  GstTreatmentSource,
  PayerPodStatus,
  RECEIVABLE_LOAD_STATUSES,
  RECEIVABLE_STATUSES,
  ReceivableStatus,
  expectedAdvance,
  receivableStatus,
  resolveGstTreatment,
} from './receivables-rules';
import { LsServiceBase } from './ls-base';
import { LoadsmartActor } from './loadsmart.interface';

const INVOICE_NUMBER_OFFSET = 1000;
const rupees = (value: string | number) => `₹${Number(value).toFixed(2)}`;

export interface InvoiceDeliveryInput {
  via?: InvoiceSendChannel;
  /** The shipper's receipt date (IST). Sent in the app: received the same day. */
  receivedOn?: string;
}

export interface ReceiptInput {
  amount: number;
  receivedOn: string;
  paidThrough: ReceiptChannel;
  utrReference?: string;
  tdsCut?: number;
  shortfallReason?: ShortfallReason;
  shortfallNote?: string;
  /** The payment the shipper reported in the app that this receipt verifies. */
  loadPaymentId?: string;
  /** The payment advice, uploaded for purpose loads/payment-proof. */
  proofFileKey?: string;
}

/** "Record receipt" on a load (R01 drawer): the shipper's advance, or money against the invoice. */
export interface LoadReceiptInput {
  paymentType: 'advance' | 'balance';
  amount: number;
  receivedOn: string;
  /** Optional only with loadPaymentId — the shipper's reported UTR is used then. */
  utrReference?: string;
  paidThrough?: ReceiptChannel;
  proofFileKey?: string;
  tdsCut?: number;
  shortfallReason?: ShortfallReason;
  shortfallNote?: string;
  /** A payment the shipper reported in the app that this receipt confirms. */
  loadPaymentId?: string;
}

/** The original POD sent on from Loadsmart to the balance payer. */
export interface PayerPodInput {
  status: Exclude<PayerPodStatus, 'not_sent'>;
  courierName?: string;
  docketNumber?: string;
  /** The IST date it went out / arrived; default today. */
  on?: string;
}

export interface ReceivablesBoardQuery {
  status?: ReceivableStatus[];
  tenantId?: string;
  q?: string;
  page?: number;
  limit?: number;
}

/** Where the shipper's advance % comes from: its onboarding terms, the load as posted, or the
 *  settings' default. */
type AdvanceSource = 'terms' | 'load' | 'settings';

/** Everything the board and the load page compute from — gathered once per load. */
export interface ReceivableFacts {
  sourcing: LsSourcingEntity;
  load: LoadEntity;
  shipperName: string | null;
  consignee: { name: string | null; city: string | null };
  route: { from: string | null; to: string | null };
  terms: LsCommercialTermsEntity | null;
  invoice: LsInvoiceEntity | null;
  originalPod: LsOriginalPodEntity | null;
  advancePayments: LoadPaymentEntity[];
  freight: number;
  approvedLoadingCharges: number;
  approvedCharges: number;
  advancePercent: number;
  advanceSource: AdvanceSource;
  advanceExpected: number;
  advanceReceived: number;
  /** The shipper's credit days: its terms, else the settings' default, within the maximum. */
  creditDays: number;
  /** The part of advanceReceived that a Receivables ticket wrote from its own payments. */
  advanceFromTickets: number;
  status: ReceivableStatus;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** A payment the shipper sent from the app — anything Receivables did not record and verify in
 *  one go (its own advance has recordedBy === verifiedBy). */
const reportedByShipper = (payment: LoadPaymentEntity) =>
  payment.verificationStatus !== 'verified' || payment.recordedBy !== payment.verifiedBy;
const BOARD_CAP = 1000;

export interface UnclaimedInput {
  amount: number;
  payerName: string;
  mode: PaymentModeIn;
  utrReference?: string;
  remitterBank?: string;
  receivedOn: string;
  remark?: string;
}

/** What the builder shows before issuing: the draft and what still stops it. */
export interface InvoicePreview {
  draft: InvoiceDraft | null;
  creditDays: number;
  blockers: string[];
  /** Prefilled: the request's choice, else the shipper master's, else Settings' default. */
  gstTreatment: GstTreatment;
  gstTreatmentSource: GstTreatmentSource;
  /** CGST + SGST or IGST with the place of supply, ready to show (null without a draft). */
  gst: InvoiceGstView | null;
}

/**
 * Receivables (R01–R03): bills the shipper on the POD image, records receipts against the bank,
 * reconciles each invoice and works unclaimed payments. Carrier rates are never shown here. No
 * email, WhatsApp or reminders are sent from this build — sending is recorded, not done.
 */
export class LsReceivablesService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly dataSource: DataSource,
    private readonly loadRepository: LoadRepository,
    private readonly stageService: LoadStageService,
    private readonly loadPaymentRepository: LoadPaymentRepository,
    private readonly codeSequenceRepository: CodeSequenceRepository,
    private readonly storageService: StorageService,
    private readonly settings: SettingsReader,
    /** Files a receipt's payment advice in the load's documents register. */
    private readonly loadDocumentService: LoadDocumentService | null = null,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  private notificationTriggers?: NotificationTriggers;
  setNotificationTriggers(triggers: NotificationTriggers | undefined): void {
    this.notificationTriggers = triggers;
  }

  /** LS_N_0093 — tells the shipper a payment was matched. Best-effort: a notification that fails
   *  must not undo the receipt. One card per payment (the dedupe key is the payment's id). */
  private async notifyPaymentMatched(input: {
    tenantId: string;
    loadId: string;
    paymentId: string;
    amount: number;
    matchedTo: string;
    paymentKind: 'advance' | 'invoice';
    inAppOnly?: boolean;
  }): Promise<void> {
    if (!this.notificationTriggers) return;
    await this.notificationTriggers
      .enqueue('load.payment_matched', input.tenantId, {
        loadId: input.loadId,
        paymentId: input.paymentId,
        amount: `₹${input.amount.toLocaleString('en-IN')}`,
        matchedTo: input.matchedTo,
        paymentKind: input.paymentKind,
        matchedAt: this.now().toISOString(),
        ...(input.inAppOnly ? { inAppOnly: true } : {}),
      })
      .catch((error) => console.warn('Payment matched notification failed', error));
  }

  // --- Inbox (R01) ---------------------------------------------------------------------------

  async inbox() {
    const today = istDateOf(this.now());
    const delivered = await this.repository.listLoadsAt(['delivered_ok', 'delivered_with_issues']);
    const toInvoice = [];
    for (const sourcing of delivered) {
      const load = sourcing.load;
      if (load.podStatus !== 'accepted' || !load.deliveredAt) continue;
      if (await this.repository.findInvoice(sourcing.tenantId, load.id)) continue;
      const [terms, settings] = await Promise.all([
        this.repository.terms.findOneBy({ tenantId: sourcing.tenantId }),
        this.settings.forLoad(load),
      ]);
      const days = daysBetween(istDateOf(load.deliveredAt), today);
      toInvoice.push({
        load: this.shipperView(load),
        deliveredDays: days,
        late: days > settings.values.invoiceTargetDays,
        // "Shippers who pay on the original POD wait for it."
        waitingForOriginalPod: terms?.podType === 'original' && !load.originalPodReceivedAt,
      });
    }

    const open = await this.repository.invoices.find({
      where: { status: In(['issued', 'partly_paid', 'excess']) },
      order: { createdAt: 'ASC' },
      take: 500,
    });
    const ageing = Object.fromEntries(AGEING_BUCKETS.map((bucket) => [bucket, 0])) as Record<
      AgeingBucket,
      number
    >;
    let totalOpen = 0;
    for (const invoice of open) {
      const amount = Number(invoice.openAmount ?? invoice.balanceDue);
      if (amount <= 0) continue;
      totalOpen += amount;
      ageing[ageingBucket(invoice.dueDate, today)] += amount;
    }
    return {
      toInvoice,
      overdue: open.filter(
        (invoice) =>
          invoice.status !== 'excess' && invoice.dueDate !== null && invoice.dueDate < today,
      ),
      shortOrExcess: open.filter(
        (invoice) => invoice.status === 'partly_paid' || invoice.status === 'excess',
      ),
      notReceived: open.filter((invoice) => !invoice.receivedOn),
      unclaimedPayments: await this.repository.unclaimed.count({
        where: { status: In(['unclaimed', 'under_review']) },
      }),
      totalOpen: Math.round(totalOpen * 100) / 100,
      ageing,
    };
  }

  // --- Invoice builder (R02) -----------------------------------------------------------------

  /** The draft as it would be issued now, with anything that stops it. */
  async preview(loadId: string, gstTreatment?: GstTreatment): Promise<InvoicePreview> {
    const sourcing = await this.assertWonLoad(loadId);
    return this.buildPreview(sourcing, gstTreatment);
  }

  async issue(
    actor: LoadsmartActor,
    loadId: string,
    gstTreatment?: GstTreatment,
    options: { sendWhatsapp?: boolean } = {},
  ) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const load = sourcing.load;
      if (await this.repository.findInvoice(sourcing.tenantId, loadId)) {
        throw new ConflictError('This load is already invoiced');
      }
      const preview = await this.buildPreview(sourcing, gstTreatment);
      if (preview.blockers.length || !preview.draft) {
        throw new ConflictError(`Not ready to invoice: ${preview.blockers.join('; ')}`);
      }
      const draft = preview.draft;
      const sequence = await this.dataSource.transaction((manager) =>
        this.codeSequenceRepository.next('ls_invoice', LOADSMART_SEQUENCE_SCOPE, manager),
      );
      const invoiceNumber = `LSI-${INVOICE_NUMBER_OFFSET + sequence}`;
      const now = this.now();
      const file = await this.uploadInvoicePdf(
        actor.id,
        sourcing.tenantId,
        load,
        invoiceNumber,
        draft,
        preview.creditDays,
        now,
      );
      // The invoice is in the shipper's app the moment it is issued — that is its receipt, so the
      // due date (receipt + credit days) is set now. Receivables can still record a later
      // receipt date (a hard copy, an email) on POST /invoices/{id}/delivery.
      const receivedOn = istDateOf(now);
      const invoice = await this.repository.invoices.save(
        this.repository.invoices.create({
          tenantId: sourcing.tenantId,
          loadId,
          invoiceNumber,
          freightAmount: String(draft.lines[0].amount),
          chargesAmount: String(draft.charges),
          // Claims come off as credit notes, never on the invoice.
          claimCredit: '0',
          taxableAmount: String(draft.taxable),
          gstPercent: String(draft.gstPercent),
          gstAmount: String(draft.gst),
          totalAmount: String(draft.total),
          advanceReceived: String(draft.advanceReceived),
          balanceDue: String(draft.balanceDue),
          openAmount: String(draft.balanceDue),
          dueDate: dueDateFrom(receivedOn, preview.creditDays),
          receivedOn,
          sentVia: 'app',
          sentAt: now,
          status: 'issued',
          lines: draft.lines,
          gstSplit: draft.split,
          creditDays: preview.creditDays,
          ...(await this.balancePayerOf(sourcing)),
          fileKey: file.key,
          issuedBy: actor.id,
        }),
      );
      await this.stageService.transition({
        tenantId: sourcing.tenantId,
        loadId,
        trigger: 'invoice_issued',
        actorType: 'ls_team',
        actorId: actor.id,
        load,
        auditAction: 'LS_INVOICE_GENERATED',
        metadata: { invoiceNumber, balanceDue: draft.balanceDue },
      });
      // LS_N_0090 — the shipper's "Invoice ready": the in-app card and the email always, the
      // WhatsApp copy only when Receivables ticked it. Best-effort: never undoes the invoice.
      await this.notifyInvoiceReady({
        tenantId: sourcing.tenantId,
        load,
        invoiceId: invoice.id,
        invoiceNumber,
        invoiceFileKey: file.key,
        amount: draft.balanceDue,
        dueDate: invoice.dueDate ?? null,
        sendWhatsapp: options.sendWhatsapp === true,
        actorId: actor.id,
      });
      // Credit notes already issued (a claim closed before billing) count at once.
      return await this.refreshInvoice(actor.id, invoice);
    } catch (error) {
      rethrow(error, 'Failed to issue the invoice');
    }
  }

  /** LS_N_0090. The POD as one PDF (front, then back) for the email, and — when Receivables
   *  ticked WhatsApp — the invoice and the POD merged into one PDF for the template's document
   *  header. A copy that cannot be built is left off (the card and the email still go). */
  private async notifyInvoiceReady(input: {
    tenantId: string;
    load: LoadEntity;
    invoiceId: string;
    invoiceNumber: string;
    invoiceFileKey: string;
    amount: number;
    dueDate: string | null;
    sendWhatsapp: boolean;
    actorId: string;
  }): Promise<void> {
    const { load } = input;
    let podFileKey: string | null = null;
    let mergedFileKey: string | null = null;
    try {
      const podParts = await this.podPartsOf(load);
      if (podParts.length) {
        const podPdf = await bundleIntoPdf(podParts);
        podFileKey = (await this.storeInvoiceCopy(input, `POD ${load.code}.pdf`, podPdf)).key;
        if (input.sendWhatsapp) {
          mergedFileKey = await this.storeMergedInvoice(input, podParts);
        }
      }
    } catch (error) {
      console.warn(`Invoice PDFs for ${input.invoiceNumber} could not be built`, error);
    }
    await this.notificationTriggers
      ?.enqueue('load.invoice_ready', input.tenantId, {
        loadId: load.id,
        invoiceId: input.invoiceId,
        invoiceNumber: input.invoiceNumber,
        amount: `₹${input.amount.toLocaleString('en-IN')}`,
        dueDate: input.dueDate,
        invoiceFileKey: input.invoiceFileKey,
        podFileKey,
      })
      .catch((error) => console.warn('Invoice ready notification failed', error));
    if (input.sendWhatsapp && mergedFileKey && this.notifyParties) {
      await this.notifyParties({
        kind: 'invoice_issued',
        tenantId: input.tenantId,
        loadId: load.id,
        invoiceNumber: input.invoiceNumber,
        amount: String(input.amount),
        dueDate: input.dueDate,
        mergedFileKey,
      }).catch((error) => console.warn('Invoice WhatsApp notice failed', error));
    }
  }

  /** The POD front, then back, as PDF source parts (none when the load has no POD). */
  private async podPartsOf(load: LoadEntity) {
    const podKeys = [load.podFileKey, load.podBackFileKey].filter((key): key is string => !!key);
    return Promise.all(
      podKeys.map(async (key, index) => ({
        bytes: await this.storageService.readBytesForKey(key),
        label: index === 0 ? 'POD front' : 'POD back',
      })),
    );
  }

  /** The invoice, then the POD front and back, as one stored PDF for a WhatsApp document header
   *  (LS_N_0090, LS_N_0091). Returns its file key. */
  private async storeMergedInvoice(
    input: {
      tenantId: string;
      actorId: string;
      invoiceNumber: string;
      invoiceFileKey: string;
    },
    podParts: readonly { bytes: Uint8Array; label: string }[],
  ): Promise<string> {
    const invoiceBytes = await this.storageService.readBytesForKey(input.invoiceFileKey);
    const merged = await bundleIntoPdf([
      { bytes: invoiceBytes, label: 'The invoice' },
      ...podParts,
    ]);
    return (await this.storeInvoiceCopy(input, `Invoice ${input.invoiceNumber}.pdf`, merged)).key;
  }

  /** LS_N_0079 — what the shipper still owes on the advance, and when. Null when nothing is owed:
   *  the invoice is out (it takes the advance off), no advance is agreed, the truck is not loaded,
   *  or the advance is in (a report waiting to be matched counts, so reminders stop at once).
   *  Due = the loading date plus the shipper's advance days (none set: the loading date). */
  private async advanceOwed(sourcing: LsSourcingEntity) {
    const [fact] = await this.factsFor([sourcing]);
    const loadedAt = fact.load.loadingConfirmedAt;
    if (fact.invoice || !loadedAt || fact.advanceExpected <= 0) return null;
    const reported = round2(
      fact.advancePayments.reduce((sum, payment) => sum + Number(payment.amount), 0),
    );
    const open = round2(fact.advanceExpected - reported);
    if (open <= 0.005) return null;
    const dueDate = dueDateFrom(istDateOf(loadedAt), fact.terms?.shipperAdvanceDays ?? 0);
    const daysOverdue = Math.max(0, daysBetween(dueDate, istDateOf(this.now())));
    return { tenantId: sourcing.tenantId, loadId: fact.load.id, open, dueDate, daysOverdue };
  }

  private async sendAdvanceDue(
    owed: NonNullable<Awaited<ReturnType<LsReceivablesService['advanceOwed']>>>,
    remindedAt: number | null,
  ): Promise<void> {
    await this.notificationTriggers
      ?.enqueue(
        owed.daysOverdue > 0 ? 'load.ls_advance_overdue' : 'load.ls_advance_due',
        owed.tenantId,
        {
          loadId: owed.loadId,
          amount: `₹${owed.open.toLocaleString('en-IN')}`,
          dueDate: owed.dueDate,
          daysOverdue: owed.daysOverdue,
          remindedAt,
        },
      )
      .catch((error) => console.warn('Advance due notification failed', error));
    await this.notifyParties?.({
      kind: 'advance_due',
      tenantId: owed.tenantId,
      loadId: owed.loadId,
      amount: String(owed.open),
      dueDate: owed.dueDate,
      remindedAt,
    }).catch((error) => console.warn('Advance due WhatsApp notice failed', error));
  }

  /** LS_N_0079 — Payables recorded the carrier advance paid: the shipper owes Loadsmart its
   *  advance. In app and WhatsApp, once, on creation. Best-effort: never fails the payment. */
  async notifyAdvanceDue(tenantId: string, loadId: string): Promise<void> {
    try {
      const owed = await this.advanceOwed(await this.assertWonLoad(loadId, tenantId));
      if (owed) await this.sendAdvanceDue(owed, null);
    } catch (error) {
      console.warn(`Advance due for load ${loadId} could not be sent`, error);
    }
  }

  /** LS_N_0079 — Receivables tapped "Remind shipper" on the advance: the same card (P1, "Advance
   *  overdue by N days", once past the due date) and WhatsApp again. Only the tap sends one.
   *  Refused when nothing is owed: the advance is in, or reported and waiting to be matched. */
  async remindAdvance(_actor: LoadsmartActor, loadId: string) {
    try {
      const owed = await this.advanceOwed(await this.assertWonLoad(loadId));
      if (!owed) throw new ConflictError('No advance is owed on this load');
      await this.sendAdvanceDue(owed, this.now().getTime());
      return { loadId, daysOverdue: owed.daysOverdue, dueDate: owed.dueDate };
    } catch (error) {
      rethrow(error, 'Failed to remind the shipper');
    }
  }

  /** LS_N_0091 — Receivables tapped "Remind shipper" on a due or overdue invoice. Sends the in-app
   *  card (P1 once overdue) and the WhatsApp reminder with the invoice and POD as one PDF. There
   *  are no automatic reminders: every tap sends one. Refused once the invoice is settled. */
  async remindShipper(actor: LoadsmartActor, invoiceId: string) {
    try {
      const invoice = await this.assertInvoice(invoiceId);
      if (INVOICE_SETTLED_STATUSES.includes(invoice.status)) {
        throw new ConflictError(`This invoice is already ${invoice.status.replace('_', ' ')}`);
      }
      const sourcing = await this.assertWonLoad(invoice.loadId);
      const { load, tenantId } = sourcing;
      const amount = Number(invoice.openAmount);
      const today = istDateOf(this.now());
      const daysOverdue = invoice.dueDate ? Math.max(0, daysBetween(invoice.dueDate, today)) : 0;
      let mergedFileKey: string | null = null;
      try {
        const podParts = await this.podPartsOf(load);
        if (podParts.length && invoice.fileKey) {
          mergedFileKey = await this.storeMergedInvoice(
            {
              tenantId,
              actorId: actor.id,
              invoiceNumber: invoice.invoiceNumber,
              invoiceFileKey: invoice.fileKey,
            },
            podParts,
          );
        }
      } catch (error) {
        console.warn(`Reminder PDF for ${invoice.invoiceNumber} could not be built`, error);
      }
      await this.notificationTriggers
        ?.enqueue(
          daysOverdue > 0 ? 'load.payment_overdue_reminder' : 'load.payment_reminder',
          tenantId,
          {
            loadId: load.id,
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            amount: `₹${amount.toLocaleString('en-IN')}`,
            dueDate: invoice.dueDate ?? null,
            daysOverdue,
            remindedAt: this.now().getTime(),
          },
        )
        .catch((error) => console.warn('Payment reminder notification failed', error));
      if (mergedFileKey && this.notifyParties) {
        await this.notifyParties({
          kind: 'payment_reminder',
          tenantId,
          loadId: load.id,
          invoiceNumber: invoice.invoiceNumber,
          amount: String(amount),
          dueDate: invoice.dueDate ?? null,
          mergedFileKey,
        }).catch((error) => console.warn('Payment reminder WhatsApp notice failed', error));
      }
      return { invoiceId: invoice.id, daysOverdue, whatsappSent: mergedFileKey !== null };
    } catch (error) {
      rethrow(error, 'Failed to remind the shipper');
    }
  }

  private storeInvoiceCopy(
    input: { tenantId: string; actorId: string },
    fileName: string,
    pdf: Buffer,
  ) {
    return this.storageService.uploadTenantFile(
      input.tenantId,
      input.actorId,
      {
        purpose: 'loads/invoice',
        fileName,
        mimeType: 'application/pdf',
        sizeBytes: pdf.length,
      },
      pdf,
    );
  }

  /** Renders Loadsmart's tax invoice PDF and stores it under the shipper. */
  private async uploadInvoicePdf(
    actorId: string,
    tenantId: string,
    load: LoadEntity,
    invoiceNumber: string,
    draft: NonNullable<InvoicePreview['draft']>,
    creditDays: number,
    date: Date,
  ) {
    const pdf = await renderElrPdf({
      title: 'Loadsmart · Tax Invoice',
      numberLabel: 'Invoice number',
      elrNumber: invoiceNumber,
      date: istDateOf(date),
      sections: [
        {
          heading: 'Load',
          rows: [
            { label: 'Load', value: load.code },
            { label: 'LR', value: load.elrNumber ?? '—' },
            { label: 'Vehicle', value: load.vehicleNumber ?? '—' },
            { label: 'Shipper invoice', value: load.invoiceNumber ?? '—' },
          ],
        },
        {
          heading: 'Amounts',
          rows: [
            ...draft.lines.map((line) => ({
              label: line.notBilled ? `${line.label} (not billed)` : line.label,
              value: rupees(line.amount),
            })),
            { label: 'Taxable value', value: rupees(draft.taxable) },
            { label: 'Place of supply', value: placeOfSupplyLabel(draft.split) },
            { label: 'Reverse charge', value: draft.split.reverseCharge ? 'Yes' : 'No' },
            ...gstRows(draft.split, draft.gstPercent).map((row) => ({
              label: row.label,
              value: rupees(row.amount),
            })),
            ...(draft.split.reverseCharge
              ? [{ label: 'GST payable by', value: 'Recipient (reverse charge)' }]
              : []),
            { label: 'Invoice total', value: rupees(draft.total) },
            { label: 'Advance received', value: `− ${rupees(draft.advanceReceived)}` },
            { label: 'Balance due', value: rupees(draft.balanceDue) },
            { label: 'Terms', value: `${creditDays} days from receipt` },
          ],
        },
      ],
    });
    return this.storageService.uploadTenantFile(
      tenantId,
      actorId,
      {
        purpose: 'loads/invoice',
        fileName: `${invoiceNumber}.pdf`,
        mimeType: 'application/pdf',
        sizeBytes: pdf.length,
      },
      pdf,
    );
  }

  /**
   * Brings an issued invoice in line with the load's approved charges (B48: a charge approved
   * after the invoice went out never reached it, so the shipper and Receivables showed different
   * totals). Same number, GST treatment and advance; the lines, totals and PDF are redrawn and
   * the open amount re-reconciled. Refused once the invoice is settled.
   */
  async recalculateInvoice(actor: LoadsmartActor, invoiceId: string) {
    try {
      const invoice = await this.assertInvoice(invoiceId);
      if (INVOICE_SETTLED_STATUSES.includes(invoice.status)) {
        throw new ConflictError(`This invoice is already ${invoice.status.replace('_', ' ')}`);
      }
      const sourcing = await this.assertWonLoad(invoice.loadId);
      const preview = await this.buildPreview(
        sourcing,
        invoice.gstSplit?.reverseCharge ? 'reverse_charge' : 'forward_charge',
      );
      const undecided = preview.blockers.filter((blocker) => blocker.includes('charge'));
      if (undecided.length) throw new ConflictError(`Not ready: ${undecided.join('; ')}`);
      if (!preview.draft) throw new ConflictError(`Not ready: ${preview.blockers.join('; ')}`);
      // The advance on the invoice stays what it was when issued.
      const draft = rebalance(preview.draft, Number(invoice.advanceReceived));
      if (
        Number(invoice.chargesAmount) === draft.charges &&
        Number(invoice.totalAmount) === draft.total
      ) {
        return invoice;
      }
      const file = await this.uploadInvoicePdf(
        actor.id,
        sourcing.tenantId,
        sourcing.load,
        invoice.invoiceNumber,
        draft,
        invoice.creditDays ?? preview.creditDays,
        invoice.createdAt,
      );
      await this.repository.invoices.update(
        { id: invoice.id },
        {
          chargesAmount: String(draft.charges),
          taxableAmount: String(draft.taxable),
          gstAmount: String(draft.gst),
          totalAmount: String(draft.total),
          balanceDue: String(draft.balanceDue),
          lines: draft.lines,
          gstSplit: draft.split,
          fileKey: file.key,
        },
      );
      await this.auditService.log({
        tenantId: invoice.tenantId,
        userId: actor.id,
        action: 'LS_INVOICE_RECALCULATED',
        resourceType: 'ls_invoice',
        oldData: { id: invoice.id, charges: invoice.chargesAmount, total: invoice.totalAmount },
        newData: { id: invoice.id, charges: draft.charges, total: draft.total },
      });
      return await this.refreshInvoice(actor.id, {
        ...invoice,
        balanceDue: String(draft.balanceDue),
      });
    } catch (error) {
      rethrow(error, 'Failed to recalculate the invoice');
    }
  }

  /** How the invoice went and when the shipper received it — "receipt date sets the due date".
   *  Generating it already sends it in the app; this records, once, that it went another way
   *  (email, WhatsApp, courier) and when the shipper got it. Not once the invoice is settled. */
  async recordDelivery(actorId: string, invoiceId: string, input: InvoiceDeliveryInput) {
    try {
      const invoice = await this.assertInvoice(invoiceId);
      if (input.via === undefined && input.receivedOn === undefined) {
        throw new ValidationError('Say how it was sent or when the shipper received it');
      }
      if (INVOICE_SETTLED_STATUSES.includes(invoice.status)) {
        throw new ConflictError(`This invoice is already ${invoice.status.replace('_', ' ')}`);
      }
      if (invoice.sentVia && invoice.sentVia !== 'app') {
        throw new ConflictError(
          `This invoice is already recorded as sent by ${invoice.sentVia}` +
            (invoice.receivedOn ? `, received ${invoice.receivedOn}` : ''),
        );
      }
      if (invoice.sentVia === 'app' && (input.via ?? 'app') === 'app') {
        throw new ConflictError(
          'This invoice already went to the shipper in the app when it was generated',
        );
      }
      const now = this.now();
      const receivedOn =
        input.receivedOn ?? (input.via === 'app' ? istDateOf(now) : invoice.receivedOn);
      if (receivedOn && receivedOn > istDateOf(now)) {
        throw new ValidationError('The receipt date cannot be in the future');
      }
      await this.repository.invoices.update(
        { id: invoice.id },
        {
          ...(input.via ? { sentVia: input.via, sentAt: now } : {}),
          ...(receivedOn
            ? { receivedOn, dueDate: dueDateFrom(receivedOn, invoice.creditDays ?? 0) }
            : {}),
        },
      );
      await this.auditService.log({
        tenantId: invoice.tenantId,
        userId: actorId,
        action: 'LS_INVOICE_SENT',
        resourceType: 'ls_invoice',
        newData: { id: invoice.id, ...input, receivedOn },
      });
      return (await this.repository.invoices.findOneBy({ id: invoice.id }))!;
    } catch (error) {
      rethrow(error, 'Failed to record the invoice delivery');
    }
  }

  // --- Receipts and reconciliation (R03) -----------------------------------------------------

  async listReceipts(invoiceId: string) {
    const invoice = await this.assertInvoice(invoiceId);
    const [receipts, creditNotes, reported] = await Promise.all([
      this.repository.receipts.find({ where: { invoiceId }, order: { createdAt: 'ASC' } }),
      this.repository.creditNotes.findBy({ loadId: invoice.loadId }),
      this.loadPaymentRepository.listByLoad(invoice.tenantId, invoice.loadId),
    ]);
    return {
      invoice,
      receipts,
      creditNotes,
      // What the shipper reported paying in the app, waiting to be matched.
      reportedPayments: reported.filter((payment) => payment.paymentType === 'balance'),
    };
  }

  async recordReceipt(actorId: string, invoiceId: string, input: ReceiptInput) {
    try {
      const invoice = await this.assertInvoice(invoiceId);
      if (INVOICE_SETTLED_STATUSES.includes(invoice.status) && invoice.status !== 'excess') {
        throw new ConflictError(`This invoice is already ${invoice.status.replace('_', ' ')}`);
      }
      if (input.shortfallReason === 'other' && !input.shortfallNote?.trim()) {
        throw new ValidationError('Add a note for a shortfall under "other"');
      }
      // Receivables' own payment advice is filed on the load; the shipper's already is.
      const ownProof = input.proofFileKey;
      if (input.loadPaymentId) {
        const payment = await this.loadPaymentRepository.findById(
          invoice.tenantId,
          invoice.loadId,
          input.loadPaymentId,
        );
        if (!payment) throw new NotFoundError('That reported payment is not on this load');
        if (payment.verificationStatus !== 'pending') {
          throw new ConflictError('That reported payment is already matched');
        }
        // Verifying what the shipper sent: its UTR and payment advice carry over to the receipt
        // unless Receivables typed or uploaded their own.
        input = {
          ...input,
          utrReference: input.utrReference?.trim() || payment.utrReference || undefined,
          proofFileKey: input.proofFileKey ?? payment.proofFileKey ?? undefined,
        };
      }
      if (ownProof) await this.fileProof(actorId, invoice.tenantId, invoice.loadId, ownProof);
      return await this.saveReceipt(actorId, invoice, input, null);
    } catch (error) {
      rethrow(error, 'Failed to record the receipt');
    }
  }

  // --- Unclaimed payments --------------------------------------------------------------------

  listUnclaimed(statuses: UnclaimedStatus[]): Promise<LsUnclaimedPaymentEntity[]> {
    return this.repository.unclaimed.find({
      where: { status: In(statuses) },
      order: { receivedOn: 'ASC' },
    });
  }

  async addUnclaimed(actorId: string, input: UnclaimedInput) {
    const now = this.now().toISOString();
    return this.repository.unclaimed.save(
      this.repository.unclaimed.create({
        amount: String(input.amount),
        payerName: input.payerName,
        mode: input.mode,
        utrReference: input.utrReference ?? null,
        remitterBank: input.remitterBank ?? null,
        receivedOn: input.receivedOn,
        createdBy: actorId,
        remarks: input.remark ? [{ at: now, by: actorId, text: input.remark }] : [],
      }),
    );
  }

  /** A remark, and optionally under review or refunded to the payer. */
  async updateUnclaimed(
    actorId: string,
    id: string,
    input: { status?: 'under_review' | 'refunded'; remark: string },
  ) {
    const row = await this.assertUnclaimed(id);
    await this.repository.unclaimed.update(
      { id },
      {
        ...(input.status ? { status: input.status } : {}),
        remarks: [
          ...row.remarks,
          { at: this.now().toISOString(), by: actorId, text: input.remark },
        ],
      },
    );
    return (await this.repository.unclaimed.findOneBy({ id }))!;
  }

  /** "Matched to invoice": the money becomes a receipt on that invoice. */
  async matchUnclaimed(
    actorId: string,
    id: string,
    input: { invoiceId: string; paidThrough: ReceiptChannel; tdsCut?: number; remark?: string },
  ) {
    try {
      const row = await this.assertUnclaimed(id);
      const invoice = await this.assertInvoice(input.invoiceId);
      const result = await this.saveReceipt(
        actorId,
        invoice,
        {
          amount: Number(row.amount),
          receivedOn: row.receivedOn,
          paidThrough: input.paidThrough,
          utrReference: row.utrReference ?? undefined,
          tdsCut: input.tdsCut,
        },
        row.id,
      );
      await this.repository.unclaimed.update(
        { id },
        {
          status: 'matched',
          matchedInvoiceId: invoice.id,
          remarks: [
            ...row.remarks,
            {
              at: this.now().toISOString(),
              by: actorId,
              text: input.remark ?? `Matched to ${invoice.invoiceNumber}`,
            },
          ],
        },
      );
      return result;
    } catch (error) {
      rethrow(error, 'Failed to match the payment');
    }
  }

  // --- Receivables board and load page (R01) -------------------------------------------------

  /** Every Loadsmart load from the truck loaded to the shipper's money closing — one row each,
   *  with its status, the amount, who pays the balance and when — plus a count per status. */
  async board(query: ReceivablesBoardQuery) {
    const sourcings = await this.repository.sourcings.find({
      where: {
        status: 'won',
        ...(query.tenantId ? { tenantId: query.tenantId } : {}),
        load: { status: In([...RECEIVABLE_LOAD_STATUSES]) },
      },
      relations: { load: { posting: true, requisition: { customerDeliveryPoint: true } } },
      order: { updatedAt: 'DESC' },
      take: BOARD_CAP,
    });
    const facts = await this.factsFor(sourcings);
    const q = query.q?.toLowerCase();
    const searched = q
      ? facts.filter((fact) =>
          [
            fact.load.code,
            fact.load.elrNumber,
            fact.shipperName,
            fact.consignee.name,
            fact.invoice?.invoiceNumber,
            fact.invoice?.payerPodDocket,
          ].some((value) => value?.toLowerCase().includes(q)),
        )
      : facts;
    const counts = Object.fromEntries(RECEIVABLE_STATUSES.map((status) => [status, 0])) as Record<
      ReceivableStatus,
      number
    >;
    for (const fact of searched) counts[fact.status] += 1;
    const shown = query.status?.length
      ? searched.filter((fact) => query.status!.includes(fact.status))
      : searched;
    const limit = Math.min(query.limit ?? 50, 200);
    const page = Math.max(query.page ?? 1, 1);
    return {
      total: shown.length,
      all: searched.length,
      counts,
      page,
      limit,
      items: shown.slice((page - 1) * limit, page * limit).map((fact) => this.boardRow(fact)),
    };
  }

  /** The load's receivables page: freight invoice, the shipper's agreement and who pays, charges,
   *  receipt history, and delivery / POD. */
  async loadDetail(loadId: string) {
    const sourcing = await this.repository.sourcings.findOne({
      where: { loadId },
      relations: { load: { posting: true, requisition: { customerDeliveryPoint: true } } },
    });
    if (!sourcing || sourcing.status !== 'won') {
      throw new NotFoundError(`Loadsmart load ${loadId} not found`);
    }
    const [fact] = await this.factsFor([sourcing]);
    const { load, invoice, terms } = fact;
    const [charges, payments, receipts, preview] = await Promise.all([
      this.repository.listCharges(sourcing.tenantId, loadId),
      this.loadPaymentRepository.listByLoad(sourcing.tenantId, loadId),
      invoice
        ? this.repository.receipts.find({
            where: { invoiceId: invoice.id },
            order: { createdAt: 'ASC' },
          })
        : Promise.resolve([]),
      invoice ? Promise.resolve(null) : this.buildPreview(sourcing),
    ]);
    const settings = (await this.settings.forLoad(load)).values;
    const defaultTreatment: GstTreatment = settings.gstReverseCharge
      ? 'reverse_charge'
      : 'forward_charge';
    const balanceRemaining = invoice ? Number(invoice.openAmount ?? invoice.balanceDue) : null;
    return {
      ...this.boardRow(fact),
      agreement: {
        advancePayer: { type: 'shipper' as const, name: fact.shipperName },
        advancePercent: fact.advancePercent,
        advanceSource: fact.advanceSource,
        advanceExpected: fact.advanceExpected,
        advanceCalculation: `${fact.advancePercent}% of freight + shipper-approved loading charges`,
        balanceDueTermsDays:
          invoice?.creditDays ?? terms?.creditDays ?? settings.defaultShipperCreditDays,
        balancePaymentTrigger: terms?.podType ?? 'image',
        balancePayer: this.balancePayerView(fact),
        followUp: invoice ? (invoice.followUp ? 'follow_up' : 'invoiced') : 'not_yet_invoiced',
        billingInstructions: terms?.billingInstructions ?? [],
        billingNote: terms?.billingNote ?? null,
      },
      freightInvoice: {
        shipperFreight: fact.freight,
        approvedLoadingCharges: fact.approvedLoadingCharges,
        approvedCharges: fact.approvedCharges,
        freightPlusApprovedCharges: round2(fact.freight + fact.approvedCharges),
        // Issued: what the invoice carries. Before that: prefilled from the shipper master, else
        // Settings — never left unselected.
        gstTreatment: invoice?.gstSplit
          ? invoice.gstSplit.reverseCharge
            ? 'reverse_charge'
            : 'forward_charge'
          : (preview?.gstTreatment ?? defaultTreatment),
        gstTreatmentSource: invoice?.gstSplit
          ? ('invoice' as const)
          : (preview?.gstTreatmentSource ?? ('settings' as const)),
        defaultGstTreatment: defaultTreatment,
        // CGST + SGST or IGST and the place of supply — from the invoice once issued.
        gst: invoice?.gstSplit
          ? gstView(invoice.gstSplit, {
              percent: Number(invoice.gstPercent),
              taxable: Number(invoice.taxableAmount),
              gst: Number(invoice.gstAmount),
              total: Number(invoice.totalAmount),
            })
          : (preview?.gst ?? null),
        invoiceTotal: invoice ? Number(invoice.totalAmount) : null,
        advanceReceived: fact.advanceReceived,
        advanceRemaining: round2(Math.max(fact.advanceExpected - fact.advanceReceived, 0)),
        balanceRemaining,
        balanceDueDate: invoice?.dueDate ?? null,
        invoice: invoice
          ? {
              id: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              status: invoice.status,
              fileKey: invoice.fileKey,
              sentVia: invoice.sentVia,
              receivedOn: invoice.receivedOn,
              createdAt: invoice.createdAt,
            }
          : null,
        // What still stops "Generate invoice" (empty once it can be issued).
        blockers: preview?.blockers ?? [],
      },
      charges: charges.map((charge) => ({
        id: charge.id,
        head: charge.chargeType,
        amount: Number(charge.amount),
        status: charge.status,
        paidWith: shipperPaidWith(charge, load),
        includedInInvoice: charge.status === 'approved',
      })),
      // Advances, the shipper's reported balance still waiting to be matched (or sent back), and
      // the balance receipts — each with its UTR and payment advice, and who it came from.
      receipts: [
        ...payments
          .filter(
            (payment) =>
              payment.paymentType === 'advance' ||
              (payment.paymentType === 'balance' && payment.verificationStatus !== 'verified'),
          )
          .map((payment) => ({
            id: payment.id,
            paymentType: payment.paymentType as 'advance' | 'balance',
            amount: Number(payment.amount),
            receivedOn: payment.paymentDate,
            utrReference: payment.utrReference,
            paidThrough: null,
            proofFileKey: payment.proofFileKey,
            verificationStatus: payment.verificationStatus,
            rejectionReason: payment.rejectionReason,
            // Receivables' own advance is recorded and verified by the same person at once.
            source: reportedByShipper(payment) ? ('shipper' as const) : ('receivables' as const),
            loadPaymentId: reportedByShipper(payment) ? payment.id : null,
            recordedAt: payment.createdAt,
          })),
        ...receipts.map((receipt) => {
          const reported = receipt.loadPaymentId
            ? payments.find((payment) => payment.id === receipt.loadPaymentId)
            : undefined;
          return {
            id: receipt.id,
            paymentType: 'balance' as const,
            amount: Number(receipt.amount),
            receivedOn: receipt.receivedOn,
            utrReference: receipt.utrReference ?? reported?.utrReference ?? null,
            paidThrough: receipt.paidThrough,
            proofFileKey: receipt.proofFileKey ?? reported?.proofFileKey ?? null,
            verificationStatus: 'verified' as const,
            rejectionReason: null,
            source: receipt.loadPaymentId ? ('shipper' as const) : ('receivables' as const),
            loadPaymentId: receipt.loadPaymentId,
            tdsCut: Number(receipt.tdsCut),
            shortfallReason: receipt.shortfallReason,
            recordedAt: receipt.createdAt,
          };
        }),
      ].sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime()),
      // What the shipper reported paying in the app, waiting for Receivables to confirm.
      reportedPayments: payments.filter(
        (payment) =>
          payment.verificationStatus === 'pending' ||
          (payment.paymentType === 'advance' && payment.verificationStatus === null),
      ),
      delivery: {
        podImage: load.podFileKey ? 'submitted' : 'not_submitted',
        podStatus: load.podStatus,
        deliveredAt: load.deliveredAt,
        originalPod: {
          // The carrier's original reaching Loadsmart (Payables' tracker).
          atLoadsmart: this.originalAtLoadsmart(fact),
          trackerStatus: fact.originalPod?.status ?? null,
          // Then on to whoever pays the balance.
          toPayer: invoice?.payerPodStatus ?? 'not_sent',
          courierName: invoice?.payerPodCourier ?? null,
          docketNumber: invoice?.payerPodDocket ?? null,
          sentAt: invoice?.payerPodSentAt ?? null,
          receivedAt: invoice?.payerPodReceivedAt ?? null,
        },
        issue:
          load.shortageOrDamage && load.shortageOrDamage !== 'none' ? load.shortageOrDamage : null,
        // The invoice can go out while the claim is open (billing never waits for an issue) —
        // Receivables is told so before it generates.
        issueSettled: Boolean(load.deliveryIssueSettledAt),
      },
    };
  }

  /** "Record receipt": the shipper's advance (from the truck loaded until the invoice — it is
   *  taken off the invoice), or money against the invoice once it is out. */
  async recordLoadReceipt(actor: LoadsmartActor, loadId: string, input: LoadReceiptInput) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const load = sourcing.load;
      const invoice = await this.repository.findInvoice(sourcing.tenantId, loadId);

      if (input.paymentType === 'balance') {
        if (!invoice) {
          throw new ConflictError(
            'Generate the invoice first — the balance is received against it',
          );
        }
        await this.recordReceipt(actor.id, invoice.id, {
          amount: input.amount,
          receivedOn: input.receivedOn,
          paidThrough: input.paidThrough ?? 'company_account',
          utrReference: input.utrReference,
          tdsCut: input.tdsCut,
          shortfallReason: input.shortfallReason,
          shortfallNote: input.shortfallNote,
          loadPaymentId: input.loadPaymentId,
          proofFileKey: input.proofFileKey,
        });
        return this.loadDetail(loadId);
      }

      if (invoice) {
        throw new ConflictError(
          'The invoice is out and already takes the advance off — record this as a balance receipt',
        );
      }
      if (!load.loadingConfirmedAt) {
        throw new ConflictError('The advance is due once the truck is loaded');
      }
      if (input.receivedOn > istDateOf(this.now())) {
        throw new ValidationError('The receipt date cannot be in the future');
      }
      const [fact] = await this.factsFor([sourcing]);
      if (fact.advanceExpected <= 0) {
        throw new ConflictError('No advance is agreed with this shipper');
      }
      if (fact.advanceReceived + 0.005 >= fact.advanceExpected) {
        throw new ConflictError('The advance is already received in full');
      }
      // A load holds one advance row (unique per load and type).
      const existing = input.loadPaymentId
        ? null
        : await this.loadPaymentRepository.findByLoadAndType(sourcing.tenantId, loadId, 'advance');
      if (existing && existing.verificationStatus !== 'rejected') {
        const recorded = `₹${Number(existing.amount)}${
          existing.utrReference ? ` (UTR ${existing.utrReference})` : ''
        }`;
        throw new ConflictError(
          existing.verificationStatus === 'pending'
            ? `The shipper has already reported an advance of ${recorded} — confirm or reject that one first`
            : `An advance of ${recorded} is already recorded on this load. Only one advance receipt can be recorded; the rest is collected with the invoice`,
        );
      }
      if (input.proofFileKey) {
        await this.fileProof(actor.id, sourcing.tenantId, loadId, input.proofFileKey);
      }
      const now = this.now();
      let paymentId: string;
      if (input.loadPaymentId) {
        // Confirms the advance the shipper reported in the app.
        const reported = await this.loadPaymentRepository.findById(
          sourcing.tenantId,
          loadId,
          input.loadPaymentId,
        );
        if (!reported || reported.paymentType !== 'advance') {
          throw new NotFoundError('That reported advance is not on this load');
        }
        const verified = await this.loadPaymentRepository.markReportedVerified(
          sourcing.tenantId,
          reported.id,
          actor.id,
          now,
        );
        if (!verified) throw new ConflictError('That reported advance is already checked');
        // The advice Receivables attached while verifying shows in the receipt history.
        if (input.proofFileKey) {
          await this.loadPaymentRepository.update(sourcing.tenantId, reported.id, {
            proofFileKey: input.proofFileKey,
          });
        }
        paymentId = reported.id;
      } else {
        if (!input.utrReference?.trim()) {
          throw new ValidationError('Add the UTR / transaction ID');
        }
        const receipt = {
          amount: input.amount.toFixed(2),
          utrReference: input.utrReference.trim(),
          proofFileKey: input.proofFileKey ?? null,
          paymentDate: input.receivedOn,
          recordedBy: actor.id,
          verifiedAt: now,
        };
        if (existing) {
          const saved = await this.loadPaymentRepository.recordOverRejected(
            sourcing.tenantId,
            existing.id,
            receipt,
          );
          if (!saved) throw new ConflictError('This advance changed — reload and try again');
          paymentId = existing.id;
        } else {
          const payment = await this.loadPaymentRepository.create({
            ...receipt,
            tenantId: sourcing.tenantId,
            loadId,
            transporterId: null,
            paymentType: 'advance',
            verificationStatus: 'verified',
            verifiedBy: actor.id,
          });
          paymentId = payment.id;
        }
      }
      if (!load.advancePaidAt) {
        await this.loadRepository.update(sourcing.tenantId, loadId, {
          advancePaidAt: now,
          updatedBy: actor.id,
        });
      }
      await this.loadActivityService.record(
        sourcing.tenantId,
        loadId,
        actor.id,
        'PAYMENT_RECORDED',
        null,
        'advance',
        { amount: input.amount, utrReference: input.utrReference, by: 'loadsmart_receivables' },
      );
      await this.auditService.log({
        tenantId: sourcing.tenantId,
        userId: actor.id,
        action: 'LS_RECEIPT_RECORDED',
        resourceType: 'load_payment',
        newData: { id: paymentId, loadId, paymentType: 'advance', amount: input.amount },
      });
      await this.notifyPaymentMatched({
        tenantId: sourcing.tenantId,
        loadId,
        paymentId,
        amount: input.amount,
        matchedTo: 'the advance',
        paymentKind: 'advance',
      });
      return this.loadDetail(loadId);
    } catch (error) {
      rethrow(error, 'Failed to record the receipt');
    }
  }

  /** The original POD on its way from Loadsmart to whoever pays the balance: sent (courier and
   *  docket), then received. Only for shippers billed on the original. */
  async recordPayerPod(actorId: string, invoiceId: string, input: PayerPodInput) {
    try {
      const invoice = await this.assertInvoice(invoiceId);
      const terms = await this.repository.terms.findOneBy({ tenantId: invoice.tenantId });
      if (terms?.podType !== 'original') {
        throw new ConflictError(
          'This shipper is billed on the POD image — no original goes to them',
        );
      }
      if (input.status === 'in_transit' && invoice.payerPodStatus === 'received') {
        throw new ConflictError('The payer already has the original POD');
      }
      const today = istDateOf(this.now());
      if (input.on && input.on > today) {
        throw new ValidationError('The date cannot be in the future');
      }
      const at = input.on ? new Date(`${input.on}T12:00:00+05:30`) : this.now();
      await this.repository.invoices.update(
        { id: invoice.id },
        input.status === 'in_transit'
          ? {
              payerPodStatus: 'in_transit',
              payerPodSentAt: at,
              ...(input.courierName ? { payerPodCourier: input.courierName } : {}),
              ...(input.docketNumber ? { payerPodDocket: input.docketNumber } : {}),
            }
          : {
              payerPodStatus: 'received',
              payerPodReceivedAt: at,
              ...(invoice.payerPodSentAt ? {} : { payerPodSentAt: at }),
              ...(input.courierName ? { payerPodCourier: input.courierName } : {}),
              ...(input.docketNumber ? { payerPodDocket: input.docketNumber } : {}),
            },
      );
      await this.auditService.log({
        tenantId: invoice.tenantId,
        userId: actorId,
        action: 'LS_PAYER_POD_UPDATED',
        resourceType: 'ls_invoice',
        oldData: { id: invoice.id, payerPodStatus: invoice.payerPodStatus },
        newData: { id: invoice.id, ...input },
      });
      if (input.status === 'in_transit') await this.notifyOriginalPodSent(invoice, input, at);
      return this.loadDetail(invoice.loadId);
    } catch (error) {
      rethrow(error, 'Failed to update the original POD');
    }
  }

  /** LS_N_0092 — the shipper marks the original POD Loadsmart sent them received (the card's and
   *  the WhatsApp button's Mark received). Only while it is in transit; the courier and docket stay
   *  as Payables recorded them. */
  async markOwnOriginalPodReceived(tenantId: string, actorId: string, loadId: string) {
    const invoice = await this.repository.findInvoice(tenantId, loadId);
    if (!invoice || invoice.payerPodStatus !== 'in_transit') {
      throw new ConflictError('No original POD is on its way for this load');
    }
    return this.recordPayerPod(actorId, invoice.id, { status: 'received' });
  }

  /** LS_N_0092 — tell the shipper the original POD is on its way: the in-app card, a reminder after
   *  5 days (dropped once marked received) and the WhatsApp copy. Best-effort: never undoes the
   *  update. */
  private async notifyOriginalPodSent(
    invoice: LsInvoiceEntity,
    input: PayerPodInput,
    sentAt: Date,
  ): Promise<void> {
    const courierName = input.courierName ?? invoice.payerPodCourier ?? null;
    const docketNumber = input.docketNumber ?? invoice.payerPodDocket ?? null;
    const context = {
      loadId: invoice.loadId,
      courierName,
      docketNumber,
      sentAt: sentAt.toISOString(),
    };
    await this.notificationTriggers
      ?.enqueue('load.original_pod_sent', invoice.tenantId, context)
      .catch((error) => console.warn('Original POD sent notification failed', error));
    await this.notificationTriggers
      ?.enqueue(
        'load.original_pod_sent_reminder',
        invoice.tenantId,
        { ...context, reminder: true },
        { delayMs: ORIGINAL_POD_REMINDER_DELAY_MS },
      )
      .catch((error) => console.warn('Original POD reminder failed', error));
    await this.notifyParties?.({
      kind: 'original_pod_sent',
      tenantId: invoice.tenantId,
      loadId: invoice.loadId,
      courierName,
      docketNumber,
    }).catch((error) => console.warn('Original POD sent WhatsApp notice failed', error));
  }

  /** Gathers what the board and the load page need for these loads, a few queries for all. */
  /** The load's money facts (freight, approved charges, advance expected and received, terms). */
  async factsFor(sourcings: LsSourcingEntity[]): Promise<ReceivableFacts[]> {
    if (!sourcings.length) return [];
    const loadIds = sourcings.map((sourcing) => sourcing.loadId);
    const tenantIds = [...new Set(sourcings.map((sourcing) => sourcing.tenantId))];
    const [invoices, termsRows, orgs, originalPods, charges, payments] = await Promise.all([
      this.repository.invoices.findBy({ loadId: In(loadIds) }),
      this.repository.terms.findBy({ tenantId: In(tenantIds) }),
      this.dataSource
        .getRepository(OrganizationEntity)
        .find({ where: { id: In(tenantIds) }, select: { id: true, name: true } }),
      this.repository.originalPods.findBy({ loadId: In(loadIds) }),
      this.repository.charges.findBy({ loadId: In(loadIds), status: 'approved' }),
      this.dataSource
        .getRepository(LoadPaymentEntity)
        .findBy({ loadId: In(loadIds), paymentType: 'advance' }),
    ]);
    const facts: ReceivableFacts[] = [];
    for (const sourcing of sourcings) {
      const load = sourcing.load;
      const terms = termsRows.find((row) => row.tenantId === sourcing.tenantId) ?? null;
      const invoice = invoices.find((row) => row.loadId === load.id) ?? null;
      const originalPod = originalPods.find((row) => row.loadId === load.id) ?? null;
      const loadCharges = charges.filter((charge) => charge.loadId === load.id);
      const approvedCharges = round2(
        loadCharges.reduce((sum, charge) => sum + Number(charge.amount), 0),
      );
      // Only the loading-side charges approved while the advance was still open travel with it.
      const approvedLoadingCharges = shipperAdvanceCharges(loadCharges, load);
      const freight = load.freightValue
        ? tripAmount(
            Number(load.freightValue),
            load.freightType,
            Number(load.plannedCapacityTonnes),
          )
        : 0;
      const settings = (await this.settings.forLoad(load)).values;
      const { percent, source } = advancePercentOf(
        terms,
        load,
        settings.defaultShipperAdvancePercent,
      );
      const advancePayments = payments.filter(
        (payment) => payment.loadId === load.id && payment.verificationStatus !== 'rejected',
      );
      const advanceReceived = round2(
        advancePayments
          .filter((payment) => payment.verificationStatus !== 'pending')
          .reduce((sum, payment) => sum + Number(payment.amount), 0),
      );
      const advanceExpected = invoice
        ? Number(invoice.advanceReceived) ||
          expectedAdvance(percent, freight, approvedLoadingCharges)
        : expectedAdvance(percent, freight, approvedLoadingCharges);
      const fact: ReceivableFacts = {
        sourcing,
        load,
        shipperName: orgs.find((org) => org.id === sourcing.tenantId)?.name ?? null,
        consignee: consigneeOf(load),
        route: {
          from: load.posting?.pickupAddress?.city ?? null,
          to:
            load.posting?.dropAddress?.city ??
            load.requisition?.customerDeliveryPoint?.city ??
            null,
        },
        terms,
        invoice,
        originalPod,
        advancePayments,
        freight,
        approvedLoadingCharges,
        approvedCharges,
        advancePercent: percent,
        advanceSource: source,
        advanceExpected,
        advanceReceived,
        creditDays: Math.min(
          terms?.creditDays ?? settings.defaultShipperCreditDays,
          settings.maxShipperCreditDays,
        ),
        advanceFromTickets: round2(
          advancePayments
            .filter((payment) => payment.arTicketId && payment.verificationStatus !== 'pending')
            .reduce((sum, payment) => sum + Number(payment.amount), 0),
        ),
        status: 'advance_due',
      };
      fact.status = receivableStatus({
        loadStatus: load.status,
        podIn: Boolean(load.podFileKey),
        invoiceStatus: invoice?.status ?? null,
        needsOriginalPod: terms?.podType === 'original',
        originalPodAtLoadsmart: this.originalAtLoadsmart(fact),
        payerPodStatus: invoice?.payerPodStatus ?? 'not_sent',
        advanceExpected,
        advanceReceived,
      });
      facts.push(fact);
    }
    return facts;
  }

  private boardRow(fact: ReceivableFacts) {
    const { load, invoice } = fact;
    return {
      loadId: load.id,
      code: load.code,
      lrNumber: load.elrNumber,
      loadStatus: load.status,
      tenantId: fact.sourcing.tenantId,
      shipperName: fact.shipperName,
      route: fact.route,
      invoice: invoice
        ? { id: invoice.id, invoiceNumber: invoice.invoiceNumber, status: invoice.status }
        : null,
      // The invoice total once it is out; before that freight + approved charges.
      amount: invoice ? Number(invoice.totalAmount) : round2(fact.freight + fact.approvedCharges),
      balancePayer: this.balancePayerView(fact),
      balanceDueDate: invoice?.dueDate ?? null,
      status: fact.status,
    };
  }

  private balancePayerView(fact: ReceivableFacts) {
    const type = fact.invoice?.balancePayer ?? fact.terms?.balancePayer ?? 'shipper';
    return {
      type,
      name:
        fact.invoice?.balancePayerName ??
        (type === 'consignee'
          ? [fact.shipperName, fact.consignee.name].filter(Boolean).join(' · ') || null
          : fact.shipperName),
    };
  }

  /** Who the invoice's balance is collected from, as the shipper's terms say when it is issued. */
  private async balancePayerOf(sourcing: LsSourcingEntity) {
    const [fact] = await this.factsFor([
      (await this.repository.sourcings.findOne({
        where: { id: sourcing.id },
        relations: { load: { posting: true, requisition: { customerDeliveryPoint: true } } },
      }))!,
    ]);
    const view = this.balancePayerView({ ...fact, invoice: null });
    return { balancePayer: view.type, balancePayerName: view.name };
  }

  private originalAtLoadsmart(fact: Pick<ReceivableFacts, 'load' | 'originalPod'>): boolean {
    return (
      Boolean(fact.load.originalPodReceivedAt) || fact.originalPod?.status === 'received_filed'
    );
  }

  /** Adopts the payment advice the staff member uploaded and files it on the load. */
  private async fileProof(actorId: string, tenantId: string, loadId: string, fileKey: string) {
    if (!this.loadDocumentService) {
      throw new ConflictError('Payment advice files are not available on this server');
    }
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (!load) throw new NotFoundError(`Load ${loadId} not found`);
    await attachPaymentProof(
      this.storageService,
      this.loadDocumentService,
      actorId,
      tenantId,
      load,
      fileKey,
    );
  }

  // --- Shared --------------------------------------------------------------------------------

  // --- Receivables tickets → what the shipper sees ---------------------------------------------
  // The ticket work (ls-ar*.ts) keeps its own invoices and payments; these keep the load's
  // invoice, receipts, advance and stage in step. Each is safe to run again. Nothing is emailed
  // from here (`inAppOnly`) — the ticket screens' email is built later.

  /** Before a ticket's invoice goes: nothing left undecided, and a number nobody else has. */
  async assertTicketCanBill(sourcing: LsSourcingEntity, invoiceNumber: string): Promise<void> {
    const { loadId, tenantId } = sourcing;
    const clash = await this.repository.invoices.findOneBy({ invoiceNumber });
    if (clash && clash.loadId !== loadId) {
      throw new ConflictError(`Invoice number ${invoiceNumber} is already used`);
    }
    // A reissue replaces the invoice the load already has, so only the first one is gated.
    if (await this.repository.findInvoice(tenantId, loadId)) return;
    const { blockers } = await this.buildPreview(sourcing, undefined, true);
    if (blockers.length) throw new ConflictError(`Not ready to invoice: ${blockers.join('; ')}`);
  }

  /** An invoice, receipts or advance recorded on the load itself, carried onto its tickets. */
  adoptEarlierRecords(sourcing: LsSourcingEntity): Promise<boolean> {
    return new LsArAdoption(this.repository, this.loadPaymentRepository).adopt(sourcing);
  }

  /** The billing side of a shipper's terms, as Receivables keeps it. Margin and the carrier
   *  advance stay with Approval. */
  async saveBillingTerms(
    actorId: string,
    tenantId: string,
    patch: Partial<
      Pick<
        LsCommercialTermsEntity,
        | 'creditDays'
        | 'shipperAdvancePercent'
        | 'billingInstructions'
        | 'billingNote'
        | 'billTo'
        | 'shipTo'
        | 'weeklyCombinedBilling'
      >
    >,
  ): Promise<LsCommercialTermsEntity> {
    const existing = await this.repository.terms.findOneBy({ tenantId });
    const defaults = existing ? null : (await this.settings.current()).values;
    const row =
      existing ??
      this.repository.terms.create({
        tenantId,
        marginPercent: String(defaults!.centralMarginPercent),
        truckerAdvancePercent: String(defaults!.defaultCarrierAdvancePercent),
      });
    await this.repository.terms.save(Object.assign(row, patch, { updatedBy: actorId }));
    await this.auditService.log({
      tenantId,
      userId: actorId,
      action: 'LS_TERMS_SAVED',
      resourceType: 'ls_sourcing',
      newData: { tenantId, ...patch },
    });
    return await this.repository.terms.findOneByOrFail({ tenantId });
  }

  async reportedPayment(sourcing: LsSourcingEntity, paymentType: 'advance' | 'balance') {
    const row = await this.loadPaymentRepository.findByLoadAndType(
      sourcing.tenantId,
      sourcing.loadId,
      paymentType,
    );
    if (!row || row.verificationStatus !== 'pending') return null;
    return {
      id: row.id,
      amount: Number(row.amount),
      paidOn: row.paymentDate,
      mode: row.paymentMode,
      utrReference: row.utrReference,
      proofFileKey: row.proofFileKey,
    };
  }

  /** GST Loadsmart itself charges on this load (0 under reverse charge) — added to the ticket's
   *  default invoice amount. */
  async chargedGst(sourcing: LsSourcingEntity): Promise<number> {
    const { draft } = await this.buildPreview(sourcing, undefined, true);
    return draft && !draft.split.reverseCharge ? draft.gst : 0;
  }

  async mirrorTicketInvoice(
    actorId: string,
    sourcing: LsSourcingEntity,
    ticketInvoice: LsArInvoiceEntity,
    facts: {
      freight: number;
      approvedCharges: number;
      advanceReceived: number;
      creditDays: number;
      needsOriginalPod: boolean;
      podReceivedOn: string | null;
    },
  ): Promise<void> {
    const { tenantId, loadId } = sourcing;
    const existing = await this.repository.findInvoice(tenantId, loadId);
    const balanceDue = Number(ticketInvoice.amount);
    const receivedOn = ticketInvoice.receiptDate ?? istDateOf(this.now());
    const base = facts.needsOriginalPod ? facts.podReceivedOn : receivedOn;
    const dueDate = base ? dueDateFrom(base, facts.creditDays) : null;
    if (
      existing &&
      existing.invoiceNumber === ticketInvoice.invoiceNumber &&
      existing.fileKey === ticketInvoice.pdfFileKey &&
      Number(existing.balanceDue) === balanceDue
    ) {
      if (existing.dueDate !== dueDate || existing.receivedOn !== receivedOn) {
        await this.repository.invoices.update({ id: existing.id }, { dueDate, receivedOn });
      }
      return;
    }

    const { draft } = await this.buildPreview(sourcing, undefined, true);
    const fields = {
      invoiceNumber: ticketInvoice.invoiceNumber,
      fileKey: ticketInvoice.pdfFileKey,
      freightAmount: String(draft?.lines[0]?.amount ?? facts.freight),
      chargesAmount: String(draft?.charges ?? facts.approvedCharges),
      claimCredit: '0',
      taxableAmount: String(draft?.taxable ?? round2(facts.freight + facts.approvedCharges)),
      gstPercent: String(draft?.gstPercent ?? 0),
      gstAmount: String(draft?.gst ?? 0),
      totalAmount: String(round2(balanceDue + facts.advanceReceived)),
      advanceReceived: String(facts.advanceReceived),
      balanceDue: String(balanceDue),
      openAmount: String(balanceDue),
      lines: draft?.lines ?? [],
      gstSplit: draft?.split ?? null,
      creditDays: facts.creditDays,
      dueDate,
      receivedOn,
      sentVia: 'app' as const,
      sentAt: ticketInvoice.sentAt ?? this.now(),
    };
    const invoice = existing
      ? await this.repository.invoices.save(Object.assign(existing, fields))
      : await this.repository.invoices.save(
          this.repository.invoices.create({
            ...fields,
            tenantId,
            loadId,
            status: 'issued',
            ...(await this.balancePayerOf(sourcing)),
            issuedBy: ticketInvoice.createdBy ?? actorId,
          }),
        );
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (load && (load.status === 'delivered_ok' || load.status === 'delivered_with_issues')) {
      await this.stageService.transition({
        tenantId,
        loadId,
        trigger: 'invoice_issued',
        actorType: 'ls_team',
        actorId,
        load,
        auditAction: 'LS_INVOICE_GENERATED',
        metadata: { invoiceNumber: invoice.invoiceNumber, balanceDue },
      });
    }
    await this.notificationTriggers
      ?.enqueue('load.invoice_ready', tenantId, {
        loadId,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        amount: `₹${balanceDue.toLocaleString('en-IN')}`,
        dueDate,
        invoiceFileKey: ticketInvoice.pdfFileKey,
        podFileKey: null,
        inAppOnly: true,
      })
      .catch((error) => console.warn('Invoice ready notification failed', error));
  }

  /** The ticket's counted payments as the invoice's receipts; the ticket decides when it is
   *  settled, including short. */
  async mirrorTicketReceipts(
    actorId: string,
    sourcing: LsSourcingEntity,
    payments: LsArPaymentEntity[],
    closedHow: ArClosedHow | null,
  ): Promise<void> {
    const { tenantId, loadId } = sourcing;
    const invoice = await this.repository.findInvoice(tenantId, loadId);
    if (!invoice) return;
    const [existing, credited, reported] = await Promise.all([
      this.repository.receipts.findBy({ invoiceId: invoice.id }),
      this.repository.creditNotesTotal(loadId),
      this.loadPaymentRepository.findByLoadAndType(tenantId, loadId, 'balance'),
    ]);
    const ids = new Set(payments.map((payment) => payment.id));
    const stale = existing.filter((row) => row.arPaymentId && !ids.has(row.arPaymentId));
    if (stale.length) {
      await this.repository.receipts.delete({ id: In(stale.map((row) => row.id)) });
    }
    const others = existing.filter((row) => !row.arPaymentId);
    const covered =
      credited +
      others.reduce((sum, row) => sum + Number(row.amount) + Number(row.tdsCut), 0) +
      payments.reduce((sum, row) => sum + Number(row.amount) + Number(row.tdsHeld), 0);
    const short = !!closedHow && covered < Number(invoice.balanceDue) - 0.005;

    for (const payment of payments) {
      const row = existing.find((item) => item.arPaymentId === payment.id);
      // The shipper reported this very payment in the app: it is now checked.
      const matches =
        reported?.verificationStatus === 'pending' &&
        !!payment.utrReference &&
        reported.utrReference === payment.utrReference;
      const note = payment.deductions
        .map((item) => `${item.reason}: ₹${item.amount}`)
        .join('; ')
        .slice(0, 500);
      const saved = await this.repository.receipts.save(
        Object.assign(row ?? this.repository.receipts.create(), {
          tenantId,
          loadId,
          invoiceId: invoice.id,
          arPaymentId: payment.id,
          amount: payment.amount,
          receivedOn: payment.paidOn,
          paidThrough: payment.mode === 'cheque' ? 'pdc' : 'company_account',
          utrReference: payment.utrReference ?? payment.chequeNumber,
          tdsCut: payment.tdsHeld,
          shortfallReason: short ? 'other' : null,
          shortfallNote: note || null,
          proofFileKey: payment.proofFileKey,
          recordedBy: payment.recordedBy ?? actorId,
          ...(matches ? { loadPaymentId: reported.id } : {}),
        }),
      );
      if (matches) {
        await this.loadPaymentRepository.markVerified(tenantId, reported.id, actorId, this.now());
      }
      if (!row) {
        await this.notifyPaymentMatched({
          tenantId,
          loadId,
          paymentId: saved.id,
          amount: Number(saved.amount),
          matchedTo: `invoice ${invoice.invoiceNumber}`,
          paymentKind: 'invoice',
          inAppOnly: true,
        });
      }
    }

    const refreshed = await this.refreshInvoice(actorId, invoice);
    // Reopened: the shipper's balance is no longer settled (a closed load stays closed).
    if (!closedHow && !INVOICE_SETTLED_STATUSES.includes(refreshed.status)) {
      const load = await this.loadRepository.findById(tenantId, loadId);
      if (load?.balancePaidAt && load.status !== 'closed') {
        await this.loadRepository.update(tenantId, loadId, {
          balancePaidAt: null,
          updatedBy: actorId,
        });
      }
    }
    // Written off with nothing received: there is no receipt to reconcile, yet it is settled.
    if (closedHow && !payments.length && !others.length && refreshed.status === 'issued') {
      const now = this.now();
      await this.repository.invoices.update(
        { id: invoice.id },
        { status: 'short_paid', settledAt: now, followUp: false },
      );
      const load = await this.loadRepository.findById(tenantId, loadId);
      if (load && !load.balancePaidAt) {
        const updated = await this.loadRepository.update(tenantId, loadId, {
          balancePaidAt: now,
          updatedBy: actorId,
        });
        if (updated) await this.stageService.closeIfReady(tenantId, actorId, updated);
      }
    }
  }

  /** The advance ticket's payments as the load's one advance row, verified. */
  async mirrorTicketAdvance(
    actorId: string,
    sourcing: LsSourcingEntity,
    ticketId: string,
    payments: LsArPaymentEntity[],
  ): Promise<void> {
    if (!payments.length) return;
    const { tenantId, loadId } = sourcing;
    const total = round2(
      payments.reduce(
        (sum, row) =>
          sum +
          Number(row.amount) +
          Number(row.tdsHeld) +
          row.deductions.reduce((cut, item) => cut + item.amount, 0),
        0,
      ),
    );
    const latest = payments[payments.length - 1]!;
    const existing = await this.loadPaymentRepository.findByLoadAndType(
      tenantId,
      loadId,
      'advance',
    );
    const unchanged =
      existing?.arTicketId === ticketId &&
      Number(existing.amount) === total &&
      existing.utrReference === latest.utrReference &&
      existing.paymentDate === latest.paidOn;
    if (unchanged) return;
    const now = this.now();
    const paymentId = await this.loadPaymentRepository.saveFromTicket(existing?.id ?? null, {
      tenantId,
      loadId,
      arTicketId: ticketId,
      amount: total.toFixed(2),
      utrReference: latest.utrReference ?? latest.chequeNumber,
      proofFileKey: latest.proofFileKey,
      paymentDate: latest.paidOn,
      recordedBy: latest.recordedBy ?? actorId,
      verifiedAt: now,
    });
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (load && !load.advancePaidAt) {
      await this.loadRepository.update(tenantId, loadId, {
        advancePaidAt: now,
        updatedBy: actorId,
      });
    }
    await this.notifyPaymentMatched({
      tenantId,
      loadId,
      paymentId,
      amount: total,
      matchedTo: 'the advance',
      paymentKind: 'advance',
      inAppOnly: true,
    });
  }

  /** The original POD's way to the shipper, as their load shows it. */
  async mirrorTicketPod(
    sourcing: LsSourcingEntity,
    dispatch: LsArPodDispatchEntity,
  ): Promise<void> {
    const invoice = await this.repository.findInvoice(sourcing.tenantId, sourcing.loadId);
    if (!invoice) return;
    const status = dispatch.receivedByShipperOn ? 'received' : 'in_transit';
    const noon = (date: string) => new Date(`${date}T12:00:00+05:30`);
    await this.repository.invoices.update(
      { id: invoice.id },
      {
        payerPodStatus: status,
        payerPodCourier: dispatch.courierName,
        payerPodDocket: dispatch.awb,
        payerPodSentAt: noon(dispatch.sentOn),
        payerPodReceivedAt: dispatch.receivedByShipperOn
          ? noon(dispatch.receivedByShipperOn)
          : null,
      },
    );
    if (status === 'in_transit' && invoice.payerPodStatus === 'not_sent') {
      await this.notificationTriggers
        ?.enqueue('load.original_pod_sent', sourcing.tenantId, {
          loadId: sourcing.loadId,
          courierName: dispatch.courierName,
          docketNumber: dispatch.awb,
          sentAt: noon(dispatch.sentOn).toISOString(),
          inAppOnly: true,
        })
        .catch((error) => console.warn('Original POD sent notification failed', error));
    }
  }

  /** LoadsmartBilling for LoadPaymentService — what the shipper still owes on the invoice. */
  balanceDueOf = async (tenantId: string, loadId: string): Promise<string | null> => {
    const invoice = await this.repository.findInvoice(tenantId, loadId);
    return invoice ? (invoice.openAmount ?? invoice.balanceDue) : null;
  };

  /** Re-reconcile after a credit note (CS closed a claim on a billed load). */
  async refreshForLoad(actorId: string, tenantId: string, loadId: string) {
    const invoice = await this.repository.findInvoice(tenantId, loadId);
    if (invoice) await this.refreshInvoice(actorId, invoice);
  }

  private async saveReceipt(
    actorId: string,
    invoice: LsInvoiceEntity,
    input: ReceiptInput,
    unclaimedPaymentId: string | null,
  ) {
    const receipt = await this.repository.receipts.save(
      this.repository.receipts.create({
        tenantId: invoice.tenantId,
        loadId: invoice.loadId,
        invoiceId: invoice.id,
        amount: String(input.amount),
        receivedOn: input.receivedOn,
        paidThrough: input.paidThrough,
        utrReference: input.utrReference ?? null,
        tdsCut: String(input.tdsCut ?? 0),
        shortfallReason: input.shortfallReason ?? null,
        shortfallNote: input.shortfallNote?.trim() || null,
        loadPaymentId: input.loadPaymentId ?? null,
        unclaimedPaymentId,
        proofFileKey: input.proofFileKey ?? null,
        recordedBy: actorId,
      }),
    );
    if (input.loadPaymentId) {
      await this.loadPaymentRepository.markVerified(
        invoice.tenantId,
        input.loadPaymentId,
        actorId,
        this.now(),
      );
    }
    const refreshed = await this.refreshInvoice(actorId, invoice);
    await this.notifyPaymentMatched({
      tenantId: invoice.tenantId,
      loadId: invoice.loadId,
      paymentId: receipt.id,
      amount: Number(receipt.amount),
      matchedTo: `invoice ${invoice.invoiceNumber}`,
      paymentKind: 'invoice',
    });
    await this.auditService.log({
      tenantId: invoice.tenantId,
      userId: actorId,
      action: 'LS_RECEIPT_RECORDED',
      resourceType: 'ls_invoice',
      newData: {
        id: invoice.id,
        receiptId: receipt.id,
        amount: receipt.amount,
        status: refreshed.status,
      },
    });
    return { receipt, invoice: refreshed };
  }

  /** Reconcile the invoice; on the first money in the load moves to Payment, and once the shipper
   *  is settled the load closes if the carrier is paid too. */
  private async refreshInvoice(
    actorId: string,
    invoice: LsInvoiceEntity,
  ): Promise<LsInvoiceEntity> {
    const [receipts, credited] = await Promise.all([
      this.repository.receipts.findBy({ invoiceId: invoice.id }),
      this.repository.creditNotesTotal(invoice.loadId),
    ]);
    const result = reconcile({
      balanceDue: Number(invoice.balanceDue),
      receipts: receipts.map((receipt) => ({
        amount: Number(receipt.amount),
        tdsCut: Number(receipt.tdsCut),
        shortfallReason: receipt.shortfallReason,
      })),
      creditNotes: credited,
    });
    const settled = INVOICE_SETTLED_STATUSES.includes(result.status);
    const now = this.now();
    await this.repository.invoices.update(
      { id: invoice.id },
      {
        status: result.status,
        openAmount: String(result.gap),
        followUp: result.followUp,
        settledAt: settled ? (invoice.settledAt ?? now) : null,
      },
    );
    let load = await this.loadRepository.findById(invoice.tenantId, invoice.loadId);
    if (load && receipts.length && load.status === 'invoice_generated') {
      load = await this.stageService.transition({
        tenantId: invoice.tenantId,
        loadId: load.id,
        trigger: 'payment_recorded',
        actorType: 'ls_team',
        actorId,
        load,
        metadata: { invoiceNumber: invoice.invoiceNumber },
      });
    }
    if (load && settled && !load.balancePaidAt) {
      const updated = await this.loadRepository.update(invoice.tenantId, load.id, {
        balancePaidAt: now,
        updatedBy: actorId,
      });
      if (updated) await this.stageService.closeIfReady(invoice.tenantId, actorId, updated);
    }
    return (await this.repository.invoices.findOneBy({ id: invoice.id }))!;
  }

  private async buildPreview(
    sourcing: LsSourcingEntity,
    gstTreatment?: GstTreatment,
    /** A Receivables ticket bills on the POD image (the original follows) with the Zoho PDF's
     *  own GST, so neither the original POD nor the GSTIN holds it back. */
    forTicket = false,
  ): Promise<InvoicePreview> {
    const load = sourcing.load;
    const [terms, resolved, charges, payments, shipperState] = await Promise.all([
      this.repository.terms.findOneBy({ tenantId: sourcing.tenantId }),
      this.settings.forLoad(load),
      this.repository.listCharges(sourcing.tenantId, load.id),
      this.loadPaymentRepository.listByLoad(sourcing.tenantId, load.id),
      this.repository.shipperGstStateCode(sourcing.tenantId),
    ]);
    const settings = resolved.values;
    const blockers: string[] = [];
    if (load.status !== 'delivered_ok' && load.status !== 'delivered_with_issues') {
      blockers.push('the load is not delivered');
    }
    if (load.podStatus !== 'accepted') blockers.push('the POD image is not approved');
    const undecided = charges.filter(
      (charge) => charge.status === 'raised' || charge.status === 'queried',
    );
    if (undecided.length)
      blockers.push(`${undecided.length} charge(s) still waiting for the shipper`);
    // A charge Tracking raised that Super Admin hasn't passed to the shipper yet would be left off
    // the invoice and land on the shipper's total later (B48) — it must be decided first.
    const withAdmin = charges.filter((charge) => charge.status === 'pending_admin');
    if (withAdmin.length)
      blockers.push(`${withAdmin.length} charge(s) still waiting for Super Admin`);
    if (!forTicket && terms?.podType === 'original' && !load.originalPodReceivedAt) {
      blockers.push('this shipper is billed on the original POD, which is not in yet');
    }
    if (!forTicket && !shipperState) blockers.push("the shipper's GSTIN is not on file");
    if (!load.freightValue) blockers.push('no shipper price on the load');
    const creditDays = Math.min(
      terms?.creditDays ?? settings.defaultShipperCreditDays,
      settings.maxShipperCreditDays,
    );
    const treatment = resolveGstTreatment(
      gstTreatment,
      terms?.gstTreatment,
      settings.gstReverseCharge,
    );
    const draft =
      shipperState && load.freightValue
        ? buildInvoiceDraft({
            freight: {
              label: this.freightLabel(load),
              amount: tripAmount(
                Number(load.freightValue),
                load.freightType,
                Number(load.plannedCapacityTonnes),
              ),
            },
            charges: charges
              .filter((charge) => charge.status === 'approved')
              .map((charge) => ({ head: charge.chargeType, amount: Number(charge.amount) })),
            instructions: terms?.billingInstructions ?? [],
            gstPercent: settings.gstPercent,
            // The invoice's own choice, else the shipper master's, else Settings' default.
            reverseCharge: treatment.treatment === 'reverse_charge',
            loadsmartStateCode: settings.loadsmartGstStateCode,
            shipperStateCode: shipperState,
            advanceReceived: payments
              .filter(
                (payment) =>
                  payment.paymentType === 'advance' && payment.verificationStatus !== 'rejected',
              )
              .reduce((sum, payment) => sum + Number(payment.amount), 0),
          })
        : null;
    return {
      draft,
      creditDays,
      blockers,
      gstTreatment: treatment.treatment,
      gstTreatmentSource: treatment.source,
      gst: draft
        ? gstView(draft.split, {
            percent: draft.gstPercent,
            taxable: draft.taxable,
            gst: draft.gst,
            total: draft.total,
          })
        : null,
    };
  }

  private freightLabel(load: LoadEntity): string {
    return [
      `Transportation — ${load.code}`,
      load.elrNumber ? `LR ${load.elrNumber}` : null,
      load.vehicleNumber,
      load.invoiceNumber ? `shipper invoice ${load.invoiceNumber}` : null,
    ]
      .filter(Boolean)
      .join(', ');
  }

  /** Receivables sees shipper money only. */
  private shipperView(load: LoadEntity) {
    return {
      id: load.id,
      code: load.code,
      tenantId: load.tenantId,
      status: load.status,
      vehicleNumber: load.vehicleNumber,
      deliveredAt: load.deliveredAt,
      freightValue: load.freightValue,
      freightType: load.freightType,
    };
  }

  private async assertInvoice(id: string): Promise<LsInvoiceEntity> {
    const invoice = await this.repository.invoices.findOneBy({ id });
    if (!invoice) throw new NotFoundError(`Invoice ${id} not found`);
    return invoice;
  }

  private async assertUnclaimed(id: string): Promise<LsUnclaimedPaymentEntity> {
    const row = await this.repository.unclaimed.findOneBy({ id });
    if (!row) throw new NotFoundError(`Payment ${id} not found`);
    if (row.status === 'matched' || row.status === 'refunded') {
      throw new ConflictError(`This payment is already ${row.status}`);
    }
    return row;
  }
}

/** The shipper's advance %: its onboarding terms, else what the load was posted with, else the
 *  settings' default. */
function advancePercentOf(
  terms: LsCommercialTermsEntity | null,
  load: LoadEntity,
  settingsDefault: number,
): { percent: number; source: AdvanceSource } {
  if (terms?.shipperAdvancePercent != null) {
    return { percent: Number(terms.shipperAdvancePercent), source: 'terms' };
  }
  if (load.advancePercentage != null) {
    return { percent: Number(load.advancePercentage), source: 'load' };
  }
  return { percent: settingsDefault, source: 'settings' };
}

/** The drop — the consignee who may pay the balance. */
function consigneeOf(load: LoadEntity): { name: string | null; city: string | null } {
  const point = load.requisition?.customerDeliveryPoint;
  if (point) return { name: point.location, city: point.city ?? null };
  const drop = load.posting?.dropAddress;
  return { name: drop?.label ?? null, city: drop?.city ?? null };
}
