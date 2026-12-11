import JSZip from 'jszip';
import type { ApprovalReminderScheduler } from './approvals/approval-notice.interface';
import { chargeNeedsAdmin } from './ls-tracking.service';
import {
  DRIVER_DOCUMENT_SOURCES,
  LoadDocumentType,
  SHIPPER_PRECEDENCE_TYPES,
} from '../loads/documents/load-document.types';
import { sanitizeFileName } from '../storage/utils/sanitize-filename';
import { ConflictError, NotFoundError, ValidationError, rethrow } from '../../shared/errors';
import { isLoadsmartLoad } from '../loads/utils/load-stages';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../storage/storage.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadEntity } from '../loads/entities/load.entity';
import { LoadPaymentRepository } from '../loads/payments/load-payment.repository';
import { LoadRepository } from '../loads/core/load.repository';
import { LoadMemoRepository } from '../loads/memo/load-memo.repository';
import { LoadChargeEntity } from '../loads/money/load-charge.entity';
import { assertConfirmedUpload } from '../loads/documents/upload-check';
import type { LoadDocumentService } from '../loads/documents/load-document.service';
import { LoadClaimEntity } from './entities/load-claim.entity';
import { LsInvoiceEntity } from './entities/ls-invoice.entity';
import { LoadsmartRepository } from './loadsmart.repository';
import { gstView, splitFor, type InvoiceGstView } from './billing-rules';
import { ChargeType } from './loadsmart.types';
import { shipperPaidWith, shownToShipper } from '../loads/money/charge-paid-with';
import { LsServiceBase } from './ls-base';
import { LsStaffNotifier } from './ls-staff-notifier';
import { LOADING_SIDE_HEADS } from '../loads/money/charge.types';
import { LS_MONEY_APPROVE } from '../../shared/constants/permissions';
import { SettingsReader } from '../settings/settings.types';
import {
  AddChargeInput,
  BundleDocument,
  ChargeDecisionInput,
  ChargeStageRule,
  ClaimValueInput,
  LoadDocumentKey,
} from './loadsmart.interface';

/** Names for the register's papers in the bundle and the zip. */
const BUNDLE_DOCUMENT_LABELS: Partial<Record<LoadDocumentType, string>> = {
  load_memo: 'Load memo',
  loading_photo: 'Loading photo',
  stamped_invoice: 'Stamped invoice',
  damage_photo: 'Damage photo',
  charge_proof: 'Charge proof',
  payment_proof: 'Payment proof',
  driver_licence_front: 'Driving licence front',
  driver_licence_back: 'Driving licence back',
  rc_copy: 'RC copy',
  claim_evidence: 'Claim evidence',
  debit_note: 'Debit note',
  invoice: 'Goods invoice',
  eway_bill: 'E-way bill',
  signed_lr: 'Signed LR',
  elr: 'e-LR',
  weighing_slip: 'Weighing slip',
  pod_front: 'POD front',
  pod_back: 'POD back',
  transporter_invoice: "Transporter's invoice",
  loading_slip: 'Loading slip',
  other: 'Other document',
};

/** When each charge can be added: the loading-side heads at the gate, the unloading-side ones at
 *  the drop, detention/toll/other any time the truck is held or on the trip. */
const CHARGE_STAGES: Record<ChargeType, ChargeStageRule> = {
  loading: {
    statuses: ['reached_loading', 'loaded'],
    message: 'The loading charge is added at the loading point',
  },
  loading_detention: {
    statuses: ['reached_loading', 'loaded'],
    message: 'Loading detention is added at the loading point',
  },
  tarpaulin: {
    statuses: ['reached_loading', 'loaded'],
    message: 'Tarpaulin is added at the loading point',
  },
  overloading: {
    statuses: ['reached_loading', 'loaded'],
    message: 'The overload charge is added at the loading point',
  },
  unloading: {
    statuses: ['reached_unloading', 'delivered_ok', 'delivered_with_issues'],
    message: 'The unloading charge is settled at the drop',
  },
  unloading_detention: {
    statuses: ['reached_unloading', 'delivered_ok', 'delivered_with_issues'],
    message: 'Unloading detention is settled at the drop',
  },
  parking: {
    statuses: [
      'in_transit_loading',
      'reached_loading',
      'loaded',
      'in_transit_unloading',
      'reached_unloading',
      'delivered_ok',
      'delivered_with_issues',
    ],
    message: 'Parking is added while the truck is on the trip',
  },
  godown: {
    statuses: [
      'in_transit_loading',
      'reached_loading',
      'loaded',
      'in_transit_unloading',
      'reached_unloading',
      'delivered_ok',
      'delivered_with_issues',
    ],
    message: 'The godown charge is added while the truck is on the trip',
  },
  toll: {
    statuses: [
      'in_transit_loading',
      'reached_loading',
      'loaded',
      'in_transit_unloading',
      'reached_unloading',
      'delivered_ok',
      'delivered_with_issues',
    ],
    message: 'Toll / entry tax is added while the truck is on the trip',
  },
  other: {
    statuses: [
      'in_transit_loading',
      'reached_loading',
      'loaded',
      'in_transit_unloading',
      'reached_unloading',
      'delivered_ok',
      'delivered_with_issues',
    ],
    message: 'Added while the truck is on the trip',
  },
  detention: {
    statuses: [
      'in_transit_loading',
      'reached_loading',
      'loaded',
      'in_transit_unloading',
      'reached_unloading',
      'delivered_ok',
      'delivered_with_issues',
    ],
    message: 'Detention is added while the truck is on the trip',
  },
};

/**
 * The shipper's side of a Loadsmart load, on the shipper's own loads router: add the loading,
 * unloading and detention charges, add the unloading contact and the claim value, see the
 * invoice, and download every document on the load. Approving the papers, settling the claim and
 * generating the invoice run through LsSourcingService / LsSettlementService.
 */
export class LsShipperService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly loadRepository: LoadRepository,
    private readonly loadPaymentRepository: LoadPaymentRepository,
    private readonly memoRepository: LoadMemoRepository,
    private readonly storageService: StorageService,
    /** Loadsmart's bank account for Pay invoice (Super Admin → Settings). */
    private readonly settings: SettingsReader,
    private readonly notifier: LsStaffNotifier,
    private readonly documents: LoadDocumentService,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  private approvalReminders?: ApprovalReminderScheduler;

  /** The 30-minute reminder for what waits for Super Admin (set once, at module wiring). */
  setApprovalReminders(reminders: ApprovalReminderScheduler): void {
    this.approvalReminders = reminders;
  }

  /** Called once the shipper approves a loading-side charge, so it can travel with a carrier
   *  advance still waiting for Super Admin (LsTrackingService.attachChargeToWaitingAdvance). Set
   *  in index.ts; optional so tests and callers without it still work. */
  private onLoadingChargeApproved?: (loadId: string, chargeId: string) => Promise<void>;
  setLoadingChargeApprovedHook(hook: (loadId: string, chargeId: string) => Promise<void>): void {
    this.onLoadingChargeApproved = hook;
  }

  private async assertLoad(tenantId: string, loadId: string): Promise<LoadEntity> {
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (!load) throw new NotFoundError(`Load ${loadId} not found`);
    return load;
  }

  private async assertLoadsmartLoad(tenantId: string, loadId: string): Promise<LoadEntity> {
    const load = await this.assertLoad(tenantId, loadId);
    if (!isLoadsmartLoad(load)) throw new ConflictError('This is not a Loadsmart load');
    return load;
  }

  /** The load's charges, each with what it is paid with (loading-side charges with the advance
   *  while it is still open, the rest with the balance — charge-paid-with.ts) and a link to its
   *  proof. A charge Loadsmart raised shows only once Super Admin has approved it. */
  async listCharges(tenantId: string, loadId: string, role = 'org_admin') {
    const load = await this.assertLoad(tenantId, loadId);
    const charges = (await this.repository.listCharges(tenantId, loadId)).filter(shownToShipper);
    const urlOf = (key: string | null) =>
      key
        ? this.storageService
            .getByKey({ tenantId, role }, key)
            .then((file) => file.downloadUrl)
            .catch(() => null)
        : Promise.resolve(null);
    return Promise.all(
      charges.map(async (charge) => ({
        ...charge,
        paidWith: shipperPaidWith(charge, load),
        proofUrl: await urlOf(charge.proofFileKey),
        queryAttachmentUrl: await urlOf(charge.queryFileKey),
        replyAttachmentUrl: await urlOf(charge.replyFileKey),
      })),
    );
  }

  /** "Approve charges of ₹4,850" — several decisions in one go; each is applied in turn and the
   *  first that fails stops the rest. */
  async decideCharges(
    tenantId: string,
    actorId: string,
    loadId: string,
    decisions: (ChargeDecisionInput & { chargeId: string })[],
    actorRole = 'org_admin',
  ): Promise<LoadChargeEntity[]> {
    const decided: LoadChargeEntity[] = [];
    for (const { chargeId, ...input } of decisions) {
      decided.push(await this.decideCharge(tenantId, actorId, loadId, chargeId, input, actorRole));
    }
    return decided;
  }

  /** "Approves the loading charge if Loadsmart raises one" — and detention, and unloading. */
  async decideCharge(
    tenantId: string,
    actorId: string,
    loadId: string,
    chargeId: string,
    input: ChargeDecisionInput,
    actorRole = 'org_admin',
  ): Promise<LoadChargeEntity> {
    try {
      await this.assertLoadsmartLoad(tenantId, loadId);
      const charge = await this.repository.charges.findOneBy({ id: chargeId, tenantId, loadId });
      if (!charge) throw new NotFoundError(`Charge ${chargeId} not found`);
      // A queried charge can still be approved or rejected (the shipper may not wait for the
      // answer); asking again waits for Loadsmart's answer first.
      const decidable =
        charge.status === 'raised' || (charge.status === 'queried' && input.decision !== 'queried');
      if (!decidable) {
        throw new ConflictError(
          charge.status === 'queried'
            ? 'You already asked about this charge — Loadsmart will answer it'
            : charge.status === 'pending_admin'
              ? 'This charge is already approved for you — Loadsmart is checking it'
              : `This charge is already ${charge.status}`,
        );
      }
      if (input.decision !== 'approved' && !input.reason) {
        throw new ValidationError(
          `reason is required to ${input.decision === 'queried' ? 'query' : 'reject'} a charge`,
        );
      }
      if (input.attachmentFileKey) {
        if (input.decision !== 'queried') {
          throw new ValidationError('An attachment can only be sent with a question');
        }
        await assertConfirmedUpload(
          this.storageService,
          tenantId,
          actorRole,
          input.attachmentFileKey,
          'loads/charge-proof',
        );
      }
      // The shipper approves first; Super Admin's check then makes it final (pending_admin →
      // approved). A charge Super Admin already approved under the old order (before 8 Dec 2026)
      // is final on the shipper's approval.
      const final = !!charge.adminDecidedAt;
      const result = await this.repository.charges.update(
        { id: chargeId, status: charge.status },
        input.decision === 'queried'
          ? {
              status: 'queried',
              queryReason: input.reason!,
              queriedAt: this.now(),
              queriedBy: actorId,
              queryFileKey: input.attachmentFileKey ?? null,
              // A new question starts a new thread — the last answer no longer applies.
              queryReply: null,
              repliedAt: null,
              repliedBy: null,
              replyTag: null,
              replyFileKey: null,
            }
          : {
              status: input.decision === 'approved' && !final ? 'pending_admin' : input.decision,
              shipperApprovalVia: input.decision === 'approved' ? 'shipper' : null,
              decidedBy: actorId,
              decidedAt: this.now(),
              rejectionReason: input.reason ?? null,
            },
      );
      if (!result.affected) throw new ConflictError('The charge changed — reload it');
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'LOADSMART_STEP',
        'raised',
        `${charge.chargeType}_charge_${input.decision}`,
        {
          chargeId,
          amount: charge.amount,
        },
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LS_CHARGE_DECIDED',
        resourceType: 'load',
        newData: { loadId, chargeId, decision: input.decision },
      });
      const code = (await this.loadRepository.findById(tenantId, loadId))?.code ?? loadId;
      if (input.decision === 'approved') {
        if (
          final &&
          LOADING_SIDE_HEADS.includes(charge.chargeType) &&
          this.onLoadingChargeApproved
        ) {
          await this.onLoadingChargeApproved(loadId, chargeId);
        }
        if (!final) {
          await this.notifier.notifyPermission(
            [LS_MONEY_APPROVE],
            chargeNeedsAdmin(
              code,
              charge,
              charge.chargeType,
              charge.raisedBy
                ? ((await this.repository.staffNames([charge.raisedBy])).get(charge.raisedBy) ??
                    null)
                : null,
            ),
          );
          await this.approvalReminders?.schedule('charge', chargeId);
        }
        await this.notifier.notifyUsers([charge.raisedBy], {
          type: 'charge.approved',
          title: `Shipper approved a charge — ${code}`,
          body: `The shipper approved the ${charge.chargeType.replace(/_/g, ' ')} charge of ₹${charge.amount} on ${code}${final ? '' : ' — Super Admin checks it next'}.`,
          loadId,
          metadata: { chargeId, decision: input.decision },
        });
      } else {
        await this.notifier.notifyUsers([charge.raisedBy], {
          type: `charge.shipper_${input.decision}`,
          title: `Shipper ${input.decision === 'queried' ? 'queried' : 'rejected'} a charge — ${code}`,
          body: `The ${charge.chargeType.replace(/_/g, ' ')} charge of ₹${charge.amount} on ${code}: ${input.reason}.`,
          loadId,
          metadata: { chargeId, decision: input.decision, reason: input.reason },
        });
      }
      return (await this.repository.charges.findOneBy({ id: chargeId }))!;
    } catch (error) {
      rethrow(error, 'Failed to decide the charge');
    }
  }

  /** A loading, unloading or detention charge, entered by the shipper — it counts as approved
   *  and goes on Loadsmart's invoice. "Settles the unloading charge: approves the amount asked at
   *  the gate, or enters the amount agreed with the receiver." */
  async addCharge(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: AddChargeInput,
  ): Promise<LoadChargeEntity> {
    try {
      const load = await this.assertLoadsmartLoad(tenantId, loadId);
      const rule = CHARGE_STAGES[input.chargeType];
      if (!rule.statuses.includes(load.status)) throw new ConflictError(rule.message);
      const charge = await this.repository.charges.save(
        this.repository.charges.create({
          tenantId,
          loadId,
          chargeType: input.chargeType,
          amount: String(input.amount),
          note: input.note ?? null,
          status: 'approved',
          raisedByParty: 'shipper',
          raisedBy: actorId,
          decidedBy: actorId,
          decidedAt: this.now(),
        }),
      );
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'LOADSMART_STEP',
        null,
        `${input.chargeType}_charge_entered`,
        {
          chargeId: charge.id,
          amount: input.amount,
        },
      );
      return charge;
    } catch (error) {
      rethrow(error, 'Failed to add the charge');
    }
  }

  /** "The shipper adds the claim value" on a Loadsmart load delivered with issues. */
  async addClaimValue(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: ClaimValueInput,
    actorRole = 'org_admin',
  ): Promise<LoadClaimEntity> {
    try {
      const load = await this.assertLoadsmartLoad(tenantId, loadId);
      const claim = await this.repository.findClaim(loadId);
      if (!claim || claim.status !== 'open') throw new ConflictError('This load has no open claim');
      if (input.debitNoteFileKey) {
        await assertConfirmedUpload(
          this.storageService,
          tenantId,
          actorRole,
          input.debitNoteFileKey,
          'loads/debit-note',
        );
        await this.documents.save(
          tenantId,
          load,
          { updatedBy: actorId },
          { userId: actorId, source: 'web' },
          [{ docType: 'debit_note', fileKey: input.debitNoteFileKey }],
        );
      }
      await this.repository.claims.update(
        { id: claim.id },
        { claimValue: String(input.claimValue), shipperNote: input.note ?? null },
      );
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'LOADSMART_STEP',
        null,
        'claim_value_added',
        {
          claimValue: input.claimValue,
          debitNote: Boolean(input.debitNoteFileKey),
        },
      );
      return (await this.repository.findClaim(loadId))!;
    } catch (error) {
      rethrow(error, 'Failed to add the claim value');
    }
  }

  /** LS_N_0089 — the shipper accepts CS's resolution. The claim's close (credit note, carrier
   *  deduction, the load's move) is CS's service's; set in index.ts. */
  private claimAcceptor?: (tenantId: string, actorId: string, loadId: string) => Promise<unknown>;
  setClaimAcceptor(
    acceptor: (tenantId: string, actorId: string, loadId: string) => Promise<unknown>,
  ) {
    this.claimAcceptor = acceptor;
  }

  async acceptClaimResolution(tenantId: string, actorId: string, loadId: string) {
    await this.assertLoadsmartLoad(tenantId, loadId);
    if (!this.claimAcceptor) throw new ConflictError('Accepting a resolution is not available');
    return this.claimAcceptor(tenantId, actorId, loadId);
  }

  /** LS_N_0092 — the shipper marks the original POD Loadsmart sent them received. Done by
   *  Receivables' service; set in index.ts. */
  private originalPodReceiver?: (
    tenantId: string,
    actorId: string,
    loadId: string,
  ) => Promise<unknown>;
  setOriginalPodReceiver(
    receiver: (tenantId: string, actorId: string, loadId: string) => Promise<unknown>,
  ) {
    this.originalPodReceiver = receiver;
  }

  async markOriginalPodReceived(tenantId: string, actorId: string, loadId: string) {
    await this.assertLoadsmartLoad(tenantId, loadId);
    if (!this.originalPodReceiver) {
      throw new ConflictError('Marking the original POD received is not available');
    }
    return this.originalPodReceiver(tenantId, actorId, loadId);
  }

  async getClaim(tenantId: string, loadId: string): Promise<LoadClaimEntity | null> {
    await this.assertLoad(tenantId, loadId);
    return this.repository.findClaim(loadId);
  }

  /** The shipper's own Loadsmart load — what a shipper-side action on its invoice checks first. */
  async assertOwnLoadsmartLoad(tenantId: string, loadId: string): Promise<void> {
    await this.assertLoadsmartLoad(tenantId, loadId);
  }

  async getInvoice(tenantId: string, role: string, loadId: string) {
    await this.assertLoadsmartLoad(tenantId, loadId);
    const invoice = await this.repository.findInvoice(tenantId, loadId);
    if (!invoice) throw new NotFoundError("Loadsmart's invoice for this load isn't generated yet");
    const downloadUrl = invoice.fileKey
      ? (await this.storageService.getByKey({ tenantId, role }, invoice.fileKey)).downloadUrl
      : null;
    const { values } = await this.settings.current();
    const gst = await this.invoiceGst(tenantId, invoice, values.loadsmartGstStateCode);
    // Pay invoice: where to pay, what is still open, and when it falls due.
    return {
      invoice,
      downloadUrl,
      // CGST + SGST or IGST with the place of supply — never one lumped "GST" line.
      gst,
      gstTreatment: gst ? (gst.reverseCharge ? 'reverse_charge' : 'forward_charge') : null,
      payTo: values.loadsmartPayee,
      openAmount: invoice.openAmount ?? invoice.balanceDue,
      dueDate: invoice.dueDate,
      creditDays: invoice.creditDays,
    };
  }

  /** The invoice's GST split as the screen shows it. Invoices issued before the split was stored
   *  get it rebuilt from Loadsmart's and the shipper's GST states (null if the shipper's GSTIN is
   *  gone); under reverse charge their total was left without the GST. */
  private async invoiceGst(
    tenantId: string,
    invoice: LsInvoiceEntity,
    loadsmartStateCode: string,
  ): Promise<InvoiceGstView | null> {
    const amounts = {
      percent: Number(invoice.gstPercent),
      taxable: Number(invoice.taxableAmount),
      gst: Number(invoice.gstAmount),
      total: Number(invoice.totalAmount),
    };
    if (invoice.gstSplit) return gstView(invoice.gstSplit, amounts);
    const shipperStateCode = await this.repository.shipperGstStateCode(tenantId);
    if (!shipperStateCode) return null;
    const reverseCharge = amounts.gst > 0 && amounts.total === amounts.taxable;
    return gstView(
      splitFor({ gst: amounts.gst, reverseCharge, loadsmartStateCode, shipperStateCode }),
      amounts,
    );
  }

  /** A file's signed link — null when it is gone from storage or the caller can't read it, so
   *  one missing file never hides the rest of the load's papers (as LoadDocumentService.toView). */
  private async downloadUrlOf(tenantId: string, role: string, key: string) {
    try {
      return (await this.storageService.getByKey({ tenantId, role }, key)).downloadUrl;
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  }

  /** Download all: every file in the bundle in one zip (LOAD-XXXX-documents.zip). A file that
   *  can't be fetched is left out and named in missing.txt. */
  async documentsZip(tenantId: string, role: string, loadId: string) {
    try {
      const bundle = await this.documentsBundle(tenantId, role, loadId);
      const zip = new JSZip();
      const used = new Set<string>();
      const missing: string[] = [];
      for (const document of bundle.documents) {
        const response = document.downloadUrl ? await fetch(document.downloadUrl) : null;
        if (!response?.ok) {
          missing.push(document.label);
          continue;
        }
        const extension = /\.[a-z0-9]{1,5}$/i.exec(document.fileKey)?.[0] ?? '';
        const base = sanitizeFileName(document.label);
        let name = `${base}${extension}`;
        for (let n = 2; used.has(name); n += 1) name = `${base} (${n})${extension}`;
        used.add(name);
        zip.file(name, Buffer.from(await response.arrayBuffer()));
      }
      if (missing.length) {
        zip.file('missing.txt', `Not available to download:\n${missing.join('\n')}\n`);
      }
      return {
        fileName: `${bundle.loadCode}-documents.zip`,
        buffer: await zip.generateAsync({ type: 'nodebuffer' }),
      };
    } catch (error) {
      rethrow(error, 'Failed to build the documents zip');
    }
  }

  /** "The load memo, documents and payments stay on the load to download." */
  async documentsBundle(tenantId: string, role: string, loadId: string) {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      const documentKeys: LoadDocumentKey[] = [
        { type: 'elr', label: 'e-LR', key: load.elrDocumentFileKey },
        { type: 'signed_lr', label: 'Signed LR', key: load.elrFileKey },
        { type: 'invoice', label: 'Goods invoice', key: load.invoiceFileKey },
        { type: 'eway_bill', label: 'E-way bill', key: load.ewayBillFileKey },
        { type: 'weighing_slip', label: 'Weighing slip', key: load.weighingSlipFileKey },
        { type: 'pod_front', label: 'POD front', key: load.podFileKey },
        { type: 'pod_back', label: 'POD back', key: load.podBackFileKey },
        {
          type: 'transporter_invoice',
          label: "Transporter's invoice",
          key: load.transporterInvoiceFileKey,
        },
      ];
      const invoice = await this.repository.findInvoice(tenantId, loadId);
      if (invoice?.fileKey) {
        documentKeys.push({
          type: 'loadsmart_invoice',
          label: `Loadsmart invoice ${invoice.invoiceNumber}`,
          key: invoice.fileKey,
        });
      }
      const payments = await this.loadPaymentRepository.listByLoad(tenantId, loadId);
      const register = await this.repository.currentLoadDocuments(tenantId, loadId);
      // A driver's paper reaches the shipper only once Tracking approved it (Scope of Work §6).
      const hidden = new Set(
        register
          .filter(
            (doc) =>
              DRIVER_DOCUMENT_SOURCES.includes(doc.source) && doc.reviewStatus !== 'approved',
          )
          .map((doc) => doc.fileKey),
      );
      // Loadsmart's own copy of a paper the shipper hasn't uploaded is for reference only.
      const referenceTypes = new Set(
        register
          .filter((doc) => doc.source === 'console')
          .map((doc) => doc.docType)
          .filter((type) => SHIPPER_PRECEDENCE_TYPES.includes(type)),
      );
      // Every other current paper in the register (memo, loading and damage photos, stamped
      // invoice, payment and charge proofs, the driver's papers) — "a closed load keeps them all".
      const listed = new Set(documentKeys.map((documentKey) => documentKey.key));
      for (const doc of register) {
        if (listed.has(doc.fileKey)) continue;
        listed.add(doc.fileKey);
        const named =
          doc.docType === 'other' && typeof doc.extracted?.documentName === 'string'
            ? doc.extracted.documentName
            : null;
        documentKeys.push({
          type: doc.docType,
          label: named ?? BUNDLE_DOCUMENT_LABELS[doc.docType] ?? doc.docType,
          key: doc.fileKey,
        });
      }

      const documents: BundleDocument[] = [];
      for (const documentKey of documentKeys) {
        if (!documentKey.key || hidden.has(documentKey.key)) continue;
        documents.push({
          type: documentKey.type,
          label: documentKey.label,
          fileKey: documentKey.key,
          downloadUrl: await this.downloadUrlOf(tenantId, role, documentKey.key),
          ...(referenceTypes.has(documentKey.type as never) ? { referenceOnly: true } : {}),
        });
      }
      return {
        loadId,
        loadCode: load.code,
        memo: await this.memoRepository.findLatest(tenantId, loadId),
        payments,
        documents,
      };
    } catch (error) {
      rethrow(error, 'Failed to build the documents bundle');
    }
  }
}
