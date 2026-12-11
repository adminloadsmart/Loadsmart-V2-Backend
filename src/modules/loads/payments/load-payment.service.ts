import { ConflictError, NotFoundError, rethrow, ValidationError } from '../../../shared/errors';
import { StorageService } from '../../storage/storage.service';
import { LoadDocumentService } from '../documents/load-document.service';
import { assertConfirmedUpload } from '../documents/upload-check';
import { chargeLockedReason, LoadChargeService } from '../money/load-charge.service';
import {
  freightTotalOf,
  MONEY_TOLERANCE,
  moneySummary,
  PaymentHeads,
  paymentProofError,
  round2,
  sumHeads,
} from '../money/money-rules';
import { AuditService } from '../../audit/audit.service';
import { TransporterService } from '../../masters/transporter/transporter.service';
import { toDateString } from '../../../shared/utils/date';
import { LoadPaymentRepository } from './load-payment.repository';
import { LoadRepository } from '../core/load.repository';
import { LoadActivityService } from '../activity/load-activity.service';
import { LoadStageService } from '../core/load-stage.service';
import { advanceDue } from '../core/stage-rules';
import { LoadEntity } from '../entities/load.entity';
import { LoadPaymentEntity } from '../entities/load-payment.entity';
import type { AmountDue } from '../utils/trip-view';
import { MONEY_LOAD_STATUSES } from '../utils/loads.types';
import { ShipperAction, shipperActionFor } from '../utils/shipper-action';
import { shipperAdvanceCharges, shownToShipper } from '../money/charge-paid-with';
import {
  RecordAdvanceInput,
  RecordBalanceInput,
  LoadsmartBilling,
  UpdatePaymentInput,
} from '../utils/load-payment.interface';
import { LoadPartyNotifier } from '../utils/load-party-notifier.interface';

export function computeShareAmount(load: LoadEntity, percentage: string): string {
  const pct = Number(percentage) / 100;
  const freightValue = Number(load.freightValue ?? 0);
  const base =
    load.freightType === 'flat' ? freightValue : freightValue * Number(load.plannedCapacityTonnes);
  return (base * pct).toFixed(2);
}

export class LoadPaymentService {
  private loadsmartBilling?: LoadsmartBilling;

  setLoadsmartBilling(billing: LoadsmartBilling): void {
    this.loadsmartBilling = billing;
  }

  /** Tells the shipper's own transporter on WhatsApp that a payment was recorded (LS_N_0126). */
  private notifyParties?: LoadPartyNotifier;

  setPartyNotifier(notifier: LoadPartyNotifier): void {
    this.notifyParties = notifier;
  }

  constructor(
    private readonly repository: LoadPaymentRepository,
    private readonly loadRepository: LoadRepository,
    private readonly transporterService: TransporterService,
    private readonly loadActivityService: LoadActivityService,
    private readonly auditService: AuditService,
    private readonly stageService: LoadStageService,
    private readonly charges: LoadChargeService,
    private readonly storageService: StorageService,
    private readonly documents: LoadDocumentService,
  ) {}

  private async assertLoad(tenantId: string, loadId: string): Promise<LoadEntity> {
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (!load) throw new NotFoundError(`Load ${loadId} not found`);
    return load;
  }

  /** The advance — own transporter / indent (and Loadsmart), once the load is Loaded. "Paid
   *  outside Loadsmart; recorded for the load's accounts": the amount (the advance share of the
   *  freight unless given), UTR, the account it was paid from, NEFT or UPI, and an optional
   *  proof. */
  async recordAdvance(
    tenantId: string,
    actorId: string,
    actorRole: string,
    loadId: string,
    input: RecordAdvanceInput,
  ): Promise<LoadPaymentEntity> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      if (load.postingType === 'own_fleet') {
        throw new ConflictError('Advance payment applies to market and indent loads only');
      }
      if (!load.loadingConfirmedAt) {
        throw new ConflictError('Advance can only be recorded once the load is loaded');
      }
      if (load.advancePaidAt) {
        throw new ConflictError('Advance has already been recorded for this load');
      }
      // A Loadsmart load: the shipper's advance goes to Loadsmart, whose Receivables matches it
      // against the bank (LsReceivablesService confirms it and stamps advancePaidAt). One at a
      // time: only one Receivables sent back can be reported again.
      const toLoadsmart = load.route === 'loadsmart';
      if (toLoadsmart) {
        const reported = await this.repository.listByLoad(tenantId, loadId);
        if (
          reported.some(
            (payment) =>
              payment.paymentType === 'advance' && payment.verificationStatus !== 'rejected',
          )
        ) {
          throw new ConflictError(
            "Your advance is already with Loadsmart — it's being matched against the bank",
          );
        }
      }
      // The balance is what's left after the advance: an advance added after it would pay the
      // transporter twice (or pay what the balance wrote off as a deduction).
      if (load.balancePaidAt && load.route !== 'loadsmart') {
        throw new ConflictError(
          "The balance is already recorded — it settled what was owed, so there's no advance to add",
        );
      }
      if (input.proofFileKey) {
        await assertConfirmedUpload(
          this.storageService,
          tenantId,
          actorRole,
          input.proofFileKey,
          'loads/payment-proof',
        );
      }

      // A Loadsmart advance also carries its approved loading-side charges in full.
      const share = computeShareAmount(load, load.advancePercentage ?? '0');
      const advanceDue =
        load.route === 'loadsmart'
          ? (
              Number(share) +
              shipperAdvanceCharges(await this.charges.listForLoad(tenantId, loadId), load)
            ).toFixed(2)
          : share;
      const amount = input.amount !== undefined ? input.amount.toFixed(2) : advanceDue;
      if (load.route === 'loadsmart' && Number(amount) > Number(advanceDue) + MONEY_TOLERANCE) {
        throw new ConflictError(`The advance can't be more than the ₹${advanceDue} due`);
      }
      if (load.route !== 'loadsmart') {
        const freightTotal = freightTotalOf(load);
        if (freightTotal !== null && Number(amount) > freightTotal + MONEY_TOLERANCE) {
          throw new ConflictError(
            `The advance can't be more than the agreed freight of ₹${freightTotal.toFixed(2)}`,
          );
        }
      }
      const payment = await this.repository.create({
        tenantId,
        loadId,
        transporterId: load.transporterId,
        paymentType: 'advance',
        amount,
        utrReference: input.utrReference.trim(),
        transactionId: input.transactionId?.trim() || null,
        proofFileKey: input.proofFileKey ?? null,
        paymentMode: input.paymentMode,
        account: input.account.trim(),
        paidBy: input.paidBy?.trim() || null,
        paymentDate: input.paymentDate,
        recordedBy: actorId,
        ...(toLoadsmart ? { verificationStatus: 'pending' as const } : {}),
      });

      // A Loadsmart advance counts once Receivables confirms it; any other counts at once.
      const updated = toLoadsmart
        ? load
        : await this.loadRepository.update(tenantId, loadId, {
            advancePaidAt: new Date(),
            updatedBy: actorId,
          });
      if (input.proofFileKey && updated)
        await this.fileProof(tenantId, updated, actorId, input.proofFileKey);

      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'PAYMENT_RECORDED',
        null,
        'advance',
        {
          amount,
          paymentMode: input.paymentMode,
          ...(toLoadsmart ? { verification: 'pending' } : {}),
        },
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_PAYMENT_RECORDED',
        resourceType: 'load_payment',
        newData: { id: payment.id, loadId, paymentType: 'advance', amount },
      });
      if (load.route !== 'loadsmart') {
        await this.notifyParties?.({
          kind: 'transporter_payment_recorded',
          tenantId,
          loadId,
          paymentId: payment.id,
        });
      }
      // The balance may already be in (Payment, stage 12) — the advance is the last thing owed.
      if (updated) await this.stageService.closeIfReady(tenantId, actorId, updated);
      return payment;
    } catch (error) {
      rethrow(error, 'Failed to record advance payment');
    }
  }

  /** Own transporter / indent, stage 11 → 12: the shipper records the payment once the
   *  transporter's invoice is in. "Amount under the same heads, less deduction; proof: UTR,
   *  payment advice, transaction ID or screenshot — proof is mandatory." The heads default to what
   *  is due (freight less the advance, plus each charge head); the amount is their sum less the
   *  deduction for an issue on the POD. The load closes once the advance is paid too. Due date is
   *  the E-POD date plus the transporter's credit days. A Loadsmart load pays Loadsmart's invoice
   *  instead. */
  async recordBalance(
    tenantId: string,
    actorId: string,
    actorRole: string,
    loadId: string,
    input: RecordBalanceInput,
  ): Promise<LoadPaymentEntity> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      if (load.postingType === 'own_fleet') {
        throw new ConflictError('Balance payment applies to market and indent loads only');
      }
      if (load.route === 'loadsmart') {
        return await this.recordLoadsmartPayment(load, actorId, actorRole, input);
      }
      if (load.status !== 'invoice_generated' || !load.deliveredAt) {
        throw new ConflictError("Upload the transporter's invoice before recording the balance");
      }
      if (load.balancePaidAt) {
        throw new ConflictError('Balance has already been recorded for this load');
      }
      // The balance is freight − advance + charges − deduction: with the advance still to be
      // recorded it would come out as the whole freight, and the advance would then pay it twice.
      if (advanceDue(load) && !load.advancePaidAt) {
        throw new ConflictError(
          "Record the advance first — the balance is what's left of the freight after it",
        );
      }
      const proofError = paymentProofError(input);
      if (proofError) throw new ValidationError(proofError);
      if (input.proofFileKey) {
        await assertConfirmedUpload(
          this.storageService,
          tenantId,
          actorRole,
          input.proofFileKey,
          'loads/payment-proof',
        );
      }

      const summary = await this.summaryOf(load);
      const heads: PaymentHeads = input.heads ?? summary.balanceHeads;
      const amount = round2(sumHeads(heads) - summary.deduction);
      if (amount < 0) {
        throw new ValidationError('The deduction is more than the amount under the heads');
      }
      // "Closed: all money lines settled" — the balance pays what is owed, or the gap is a
      // deduction with its reason (the load closes right after).
      if (amount > summary.balanceDue + MONEY_TOLERANCE) {
        throw new ConflictError(
          `₹${amount.toFixed(2)} is more than the ₹${summary.balanceDue.toFixed(2)} still owed`,
        );
      }
      const shortfall = round2(summary.balanceDue - amount);
      const shortfallReason = input.shortfallReason?.trim() || null;
      if (shortfall > MONEY_TOLERANCE && !shortfallReason) {
        throw new ValidationError(
          `₹${shortfall.toFixed(2)} less than the ₹${summary.balanceDue.toFixed(2)} owed — say why, and it is recorded as a deduction`,
        );
      }
      const deduction = round2(summary.deduction + (shortfall > MONEY_TOLERANCE ? shortfall : 0));

      const transporter = load.transporterId
        ? await this.transporterService.getTransporterForHistory(tenantId, load.transporterId)
        : null;
      const dueDate = transporter
        ? toDateString(
            new Date(
              load.deliveredAt.getTime() + (transporter.creditDays ?? 1) * 24 * 60 * 60 * 1000,
            ),
          )
        : null;

      const payment = await this.repository.create({
        tenantId,
        loadId,
        transporterId: load.transporterId,
        paymentType: 'balance',
        amount: amount.toFixed(2),
        heads,
        deductionAmount: deduction ? deduction.toFixed(2) : null,
        utrReference: input.utrReference?.trim() || null,
        transactionId: input.transactionId?.trim() || null,
        proofFileKey: input.proofFileKey ?? null,
        paymentMode: input.paymentMode ?? null,
        account: input.account?.trim() || null,
        paidBy: input.paidBy?.trim() || null,
        verificationStatus: null,
        paymentDate: input.paymentDate,
        dueDate,
        recordedBy: actorId,
      });

      const updated = await this.loadRepository.update(tenantId, loadId, {
        balancePaidAt: new Date(),
        updatedBy: actorId,
      });
      if (input.proofFileKey && updated)
        await this.fileProof(tenantId, updated, actorId, input.proofFileKey);

      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'PAYMENT_RECORDED',
        null,
        'balance',
        { amount: payment.amount, heads, deduction, shortfall, shortfallReason, dueDate },
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_PAYMENT_RECORDED',
        resourceType: 'load_payment',
        newData: {
          id: payment.id,
          loadId,
          paymentType: 'balance',
          amount: payment.amount,
          deduction,
          shortfallReason,
          dueDate,
        },
      });
      await this.notifyParties?.({
        kind: 'transporter_payment_recorded',
        tenantId,
        loadId,
        paymentId: payment.id,
      });

      if (updated) {
        const paid = await this.stageService.transition({
          tenantId,
          loadId,
          trigger: 'payment_recorded',
          actorId,
          load: updated,
          metadata: { paymentId: payment.id, amount: payment.amount },
        });
        await this.stageService.closeIfReady(tenantId, actorId, paid);
      }

      return payment;
    } catch (error) {
      rethrow(error, 'Failed to record balance payment');
    }
  }

  /** Set by the loads module once the memo repository exists: is a memo out for the shipper? */
  private memoWaiting?: (tenantId: string, loadId: string) => Promise<boolean>;

  setMemoReader(reader: (tenantId: string, loadId: string) => Promise<boolean>): void {
    this.memoWaiting = reader;
  }

  /** The one thing the shipper's load screen asks of them now (utils/shipper-action.ts). */
  async nextAction(tenantId: string, loadId: string): Promise<ShipperAction> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      const [charges, payments, memoWaiting] = await Promise.all([
        this.charges.listForLoad(tenantId, loadId),
        this.repository.listByLoad(tenantId, loadId),
        this.memoWaiting?.(tenantId, loadId) ?? Promise.resolve(false),
      ]);
      // A charge the shipper asked about is still theirs to approve or reject — keep the
      // charges card up until they decide.
      const pending = charges.filter(
        (charge) => charge.status === 'raised' || charge.status === 'queried',
      );
      const invoiceOpen =
        load.route === 'loadsmart'
          ? await this.loadsmartBilling?.balanceDueOf(tenantId, loadId)
          : null;
      return shipperActionFor({
        ...load,
        pendingCharges: {
          count: pending.length,
          total: pending.reduce((sum, charge) => sum + Number(charge.amount), 0),
        },
        invoiceOpen: invoiceOpen === null || invoiceOpen === undefined ? null : Number(invoiceOpen),
        paymentPendingMatch: payments.some(
          (payment) =>
            payment.paymentType === 'balance' && payment.verificationStatus === 'pending',
        ),
        advancePendingMatch: payments.some(
          (payment) =>
            payment.paymentType === 'advance' && payment.verificationStatus === 'pending',
        ),
        memoWaiting,
      });
    } catch (error) {
      rethrow(error, 'Failed to work out the next action');
    }
  }

  /** What the shipper owes on the load right now — a list row's "Pay ₹…": Loadsmart's invoice
   *  (what is still open), the balance to their transporter once its invoice is in, or the
   *  advance once Loaded. Null when nothing is due. */
  amountDueFor = async (load: LoadEntity): Promise<AmountDue | null> => {
    if (load.route === 'own_fleet' || load.status === 'closed' || load.status === 'cancelled') {
      return null;
    }
    if (load.route === 'loadsmart') {
      if (load.balancePaidAt || !MONEY_LOAD_STATUSES.includes(load.status)) return null;
      const open = await this.loadsmartBilling?.balanceDueOf(load.tenantId, load.id);
      return open && Number(open) > 0 ? { kind: 'invoice', amount: open } : null;
    }
    if (load.route !== 'own_transporter' && load.route !== 'indent') return null;
    // The advance comes first: the balance can't be recorded until it is (recordBalance).
    if (load.loadingConfirmedAt && !load.advancePaidAt && advanceDue(load)) {
      const summary = await this.summaryOf(load);
      const advance = ((summary.freightTotal ?? 0) * Number(load.advancePercentage)) / 100;
      return advance > 0 ? { kind: 'advance', amount: advance.toFixed(2) } : null;
    }
    if (MONEY_LOAD_STATUSES.includes(load.status) && !load.balancePaidAt) {
      const summary = await this.summaryOf(load);
      return summary.balanceDue > 0
        ? { kind: 'balance', amount: summary.balanceDue.toFixed(2) }
        : null;
    }
    return null;
  };

  /** Where the load's money stands — freight, advance, approved charges by head, the deduction,
   *  and the balance due under each head. */
  async summary(tenantId: string, loadId: string) {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      const [payments, charges] = await Promise.all([
        this.repository.listByLoad(tenantId, loadId),
        this.charges.listForLoad(tenantId, loadId),
      ]);
      return {
        loadId,
        route: load.route,
        ...moneySummary(load, payments, charges),
        payments,
        // A charge Loadsmart raised is not shown before Super Admin approves it.
        chargeItems: charges.filter(shownToShipper),
      };
    } catch (error) {
      rethrow(error, 'Failed to read the load money');
    }
  }

  /** What the transporter is owed in all: agreed freight + approved charges − the deduction.
   *  Null until a rate is agreed. The transporter's invoice is checked against it. */
  expectedTotal = async (load: LoadEntity): Promise<number | null> => {
    const summary = await this.summaryOf(load);
    if (summary.freightTotal === null) return null;
    return round2(summary.freightTotal + summary.chargesTotal - summary.deduction);
  };

  private async summaryOf(load: LoadEntity) {
    const [payments, charges] = await Promise.all([
      this.repository.listByLoad(load.tenantId, load.id),
      this.charges.listForLoad(load.tenantId, load.id),
    ]);
    return moneySummary(load, payments, charges);
  }

  private async fileProof(tenantId: string, load: LoadEntity, actorId: string, fileKey: string) {
    await this.documents.save(
      tenantId,
      load,
      { updatedBy: actorId },
      { userId: actorId, source: 'web' },
      [{ docType: 'payment_proof', fileKey }],
    );
  }

  /** "No payment gateway yet": the shipper of a Loadsmart load pays the invoice by UPI QR or bank
   *  transfer and reports the UTR. The load moves to Payment; the payment stays pending until
   *  Loadsmart's Receivables matches it against the bank (a receipt), which is what settles the
   *  invoice. */
  private async recordLoadsmartPayment(
    load: LoadEntity,
    actorId: string,
    actorRole: string,
    input: RecordBalanceInput,
  ): Promise<LoadPaymentEntity> {
    if (load.status !== 'invoice_generated' && load.status !== 'payment') {
      throw new ConflictError(
        "The balance is paid against Loadsmart's invoice, once it's generated",
      );
    }
    if (load.balancePaidAt) throw new ConflictError("Loadsmart's invoice is already settled");
    // The UTR, or a screenshot of the payment to read it from — Receivables matches it on the bank.
    const utrReference = input.utrReference?.trim() || null;
    if (!utrReference && !input.proofFileKey) {
      throw new ValidationError(
        "Add the UTR of the payment to Loadsmart's invoice, or a screenshot",
      );
    }
    if (input.proofFileKey) {
      await assertConfirmedUpload(
        this.storageService,
        load.tenantId,
        actorRole,
        input.proofFileKey,
        'loads/payment-proof',
      );
    }
    const amount = await this.loadsmartBilling?.balanceDueOf(load.tenantId, load.id);
    if (!amount) throw new ConflictError("Loadsmart's invoice for this load isn't generated yet");

    // One balance payment per load: one already with Loadsmart is waiting to be matched (or is
    // settled); only one Receivables rejected can be sent again.
    const existing = await this.repository.findByLoadAndType(load.tenantId, load.id, 'balance');
    if (existing && existing.verificationStatus !== 'rejected') {
      throw new ConflictError(
        existing.verificationStatus === 'verified'
          ? "Loadsmart's invoice is already settled"
          : "Your payment is already with Loadsmart — it's being matched against the bank",
      );
    }
    if (existing) {
      const resent = await this.repository.resubmit(load.tenantId, existing.id, {
        utrReference,
        proofFileKey: input.proofFileKey ?? null,
        paymentMode: input.paymentMode ?? null,
        account: input.account?.trim() || null,
        paidBy: input.paidBy?.trim() || null,
        paymentDate: input.paymentDate,
        recordedBy: actorId,
      });
      if (!resent) throw new ConflictError('This payment was already sent again');
      if (input.proofFileKey) {
        await this.fileProof(load.tenantId, load, actorId, input.proofFileKey);
      }
      return resent;
    }

    const payment = await this.repository.create({
      tenantId: load.tenantId,
      loadId: load.id,
      transporterId: null,
      paymentType: 'balance',
      amount,
      utrReference,
      proofFileKey: input.proofFileKey ?? null,
      paymentMode: input.paymentMode ?? null,
      account: input.account?.trim() || null,
      paidBy: input.paidBy?.trim() || null,
      paymentDate: input.paymentDate,
      recordedBy: actorId,
      verificationStatus: 'pending',
      verifiedBy: null,
      verifiedAt: null,
    });
    if (input.proofFileKey) await this.fileProof(load.tenantId, load, actorId, input.proofFileKey);
    if (load.status === 'invoice_generated') {
      await this.stageService.transition({
        tenantId: load.tenantId,
        loadId: load.id,
        trigger: 'payment_recorded',
        actorId,
        load,
        metadata: { paymentId: payment.id, amount },
      });
    }
    await this.loadActivityService.record(
      load.tenantId,
      load.id,
      actorId,
      'PAYMENT_RECORDED',
      null,
      'balance',
      {
        amount,
        verification: 'pending',
      },
    );
    await this.auditService.log({
      tenantId: load.tenantId,
      userId: actorId,
      action: 'LOAD_PAYMENT_RECORDED',
      resourceType: 'load_payment',
      newData: { id: payment.id, loadId: load.id, paymentType: 'balance', amount },
    });
    return payment;
  }

  // --- The money ledger (U94) ---------------------------------------------------------------

  /** Can this payment still be corrected? Null when it can, else why not. */
  private static paymentLockedReason(payment: LoadPaymentEntity): string | null {
    return payment.verificationStatus === 'verified'
      ? 'Loadsmart has matched this payment against its bank — it can no longer change'
      : null;
  }

  /** A file's signed link, or null when it is gone or the caller can't read it. */
  private async proofOf(tenantId: string, role: string, key: string | null) {
    if (!key) return null;
    try {
      const file = await this.storageService.getByKey({ tenantId, role }, key);
      return { fileKey: key, name: key.split('/').pop() ?? key, url: file.downloadUrl };
    } catch {
      return { fileKey: key, name: key.split('/').pop() ?? key, url: null };
    }
  }

  /**
   * U94 "Anything entered must be retrievable": every payment and charge on the load, oldest
   * first — date, amount, mode, UTR / transaction ID, the account it was paid from, who paid it,
   * the proof, who recorded it and when — each with whether it can still be edited (and why not).
   * The totals are the same money summary the price card shows.
   */
  async ledger(tenantId: string, actorRole: string, loadId: string) {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      const [payments, allCharges] = await Promise.all([
        this.repository.listByLoad(tenantId, loadId),
        this.charges.listForLoad(tenantId, loadId),
      ]);
      // A charge Loadsmart raised is not shown before Super Admin approves it.
      const charges = allCharges.filter(shownToShipper);
      const names = await this.loadActivityService.namesOf([
        ...payments.map((payment) => payment.recordedBy),
        ...charges.map((charge) => charge.raisedBy),
      ]);
      const person = (id: string | null) => (id ? { id, name: names.get(id) ?? null } : null);
      const paymentRows = await Promise.all(
        payments.map(async (payment) => {
          const locked = LoadPaymentService.paymentLockedReason(payment);
          return {
            kind: 'payment' as const,
            id: payment.id,
            type: payment.paymentType,
            date: payment.paymentDate,
            amount: Number(payment.amount),
            mode: payment.paymentMode,
            utrReference: payment.utrReference,
            transactionId: payment.transactionId,
            paidFrom: payment.account,
            paidBy: payment.paidBy,
            heads: payment.heads,
            deduction: payment.deductionAmount === null ? null : Number(payment.deductionAmount),
            dueDate: payment.dueDate,
            status: payment.verificationStatus ?? 'recorded',
            rejectionReason: payment.rejectionReason,
            proof: await this.proofOf(tenantId, actorRole, payment.proofFileKey),
            recordedBy: person(payment.recordedBy),
            recordedAt: payment.createdAt,
            updatedAt: payment.updatedAt,
            editable: !locked,
            lockedReason: locked,
          };
        }),
      );
      const chargeRows = await Promise.all(
        charges.map(async (charge) => {
          const locked = chargeLockedReason(charge, load);
          return {
            kind: 'charge' as const,
            id: charge.id,
            type: charge.chargeType,
            date: toDateString(charge.decidedAt ?? charge.createdAt),
            amount: Number(charge.amount),
            note: charge.note,
            status: charge.status,
            raisedByParty: charge.raisedByParty,
            proof: await this.proofOf(tenantId, actorRole, charge.proofFileKey),
            recordedBy: person(charge.raisedBy),
            recordedAt: charge.createdAt,
            editable: !locked,
            lockedReason: locked,
          };
        }),
      );
      const entries = [...paymentRows, ...chargeRows].sort(
        (a, b) => a.date.localeCompare(b.date) || a.recordedAt.getTime() - b.recordedAt.getTime(),
      );
      return {
        loadId,
        route: load.route,
        totals: moneySummary(load, payments, allCharges),
        entries,
      };
    } catch (error) {
      rethrow(error, 'Failed to read the money ledger');
    }
  }

  /**
   * U94: correct a recorded payment — its date, mode, UTR / transaction ID, the account it was
   * paid from, who paid it, or the proof; the amount too on an own-transporter / indent advance.
   * A payment Loadsmart has matched against its bank can't change. The change (before → after,
   * with the reason) is on the load's timeline and in the audit log.
   */
  async updatePayment(
    tenantId: string,
    actorId: string,
    actorRole: string,
    loadId: string,
    paymentId: string,
    input: UpdatePaymentInput,
  ): Promise<LoadPaymentEntity> {
    try {
      const load = await this.assertLoad(tenantId, loadId);
      const payment = await this.repository.findById(tenantId, loadId, paymentId);
      if (!payment) throw new NotFoundError(`Payment ${paymentId} not found`);
      const locked = LoadPaymentService.paymentLockedReason(payment);
      if (locked) throw new ConflictError(locked);

      const fields: Parameters<LoadPaymentRepository['update']>[2] = {};
      if (input.paymentDate !== undefined) fields.paymentDate = input.paymentDate;
      if (input.paymentMode !== undefined) fields.paymentMode = input.paymentMode;
      if (input.utrReference !== undefined)
        fields.utrReference = input.utrReference?.trim() || null;
      if (input.transactionId !== undefined)
        fields.transactionId = input.transactionId?.trim() || null;
      if (input.account !== undefined) fields.account = input.account?.trim() || null;
      if (input.paidBy !== undefined) fields.paidBy = input.paidBy?.trim() || null;
      if (input.proofFileKey !== undefined) fields.proofFileKey = input.proofFileKey;

      if (input.amount !== undefined) {
        if (payment.paymentType !== 'advance' || load.route === 'loadsmart') {
          throw new ConflictError(
            payment.paymentType === 'advance'
              ? "A Loadsmart advance is what Loadsmart's terms set — its amount can't be edited"
              : 'The balance is worked out from the heads and the deduction — its amount can’t be edited',
          );
        }
        const freightTotal = freightTotalOf(load);
        if (freightTotal !== null && input.amount > freightTotal + MONEY_TOLERANCE) {
          throw new ConflictError(
            `The advance can't be more than the agreed freight of ₹${freightTotal.toFixed(2)}`,
          );
        }
        fields.amount = input.amount.toFixed(2);
      }

      // The advance needs its UTR, account and mode; a balance needs at least one proof.
      const merged = { ...payment, ...fields };
      if (payment.paymentType === 'advance') {
        if (!merged.utrReference) throw new ValidationError('The advance needs its UTR');
        if (!merged.account) throw new ValidationError('Say which account it was paid from');
        if (!merged.paymentMode) throw new ValidationError('Say how it was paid');
      } else if (load.route === 'loadsmart') {
        if (!merged.utrReference && !merged.proofFileKey) {
          throw new ValidationError(
            "Add the UTR of the payment to Loadsmart's invoice, or a screenshot",
          );
        }
      } else {
        const proofError = paymentProofError({
          utrReference: merged.utrReference ?? undefined,
          transactionId: merged.transactionId ?? undefined,
          proofFileKey: merged.proofFileKey ?? undefined,
        });
        if (proofError) throw new ValidationError(proofError);
      }
      if (input.proofFileKey) {
        await assertConfirmedUpload(
          this.storageService,
          tenantId,
          actorRole,
          input.proofFileKey,
          'loads/payment-proof',
        );
      }

      const before = Object.fromEntries(
        Object.keys(fields).map((key) => [key, payment[key as keyof typeof fields] ?? null]),
      );
      const updated = await this.repository.update(tenantId, payment.id, fields);
      if (!updated) throw new NotFoundError(`Payment ${paymentId} not found`);
      if (input.proofFileKey) await this.fileProof(tenantId, load, actorId, input.proofFileKey);
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'PAYMENT_UPDATED',
        null,
        payment.paymentType,
        { paymentId, before, after: fields, reason: input.reason ?? null },
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_PAYMENT_UPDATED',
        resourceType: 'load_payment',
        oldData: { id: paymentId, ...before },
        newData: { id: paymentId, ...fields, reason: input.reason ?? null },
      });
      return updated;
    } catch (error) {
      rethrow(error, 'Failed to update the payment');
    }
  }

  async listByLoad(tenantId: string, loadId: string): Promise<LoadPaymentEntity[]> {
    try {
      return await this.repository.listByLoad(tenantId, loadId);
    } catch (error) {
      rethrow(error, 'Failed to list load payments');
    }
  }
}
