import { In, IsNull } from 'typeorm';
import type { ApprovalReminderScheduler } from './approvals/approval-notice.interface';
import { approvalNotice } from './approvals/approval-notice';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
  rethrow,
} from '../../shared/errors';
import { PermissionHolder } from '../../shared/middleware/require-permission.middleware';
import { seesEveryTrackingLoad } from './console-rules';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../storage/storage.service';
import { CodeSequenceRepository } from '../loads/code-sequence/code-sequence.repository';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadDocumentService } from '../loads/documents/load-document.service';
import { ElrService } from '../loads/elr/elr.service';
import { LoadChargeEntity } from '../loads/money/load-charge.entity';
import {
  ChargePaidWith,
  ShipperApprovalVia,
  TransporterChargeHead,
} from '../loads/money/charge.types';
import { ElrEditInput, ElrInput } from '../loads/utils/elr.interface';
import { LsPartnerPaymentEntity } from './entities/ls-partner-payment.entity';
import { PreapprovedCharge } from './entities/ls-commercial-terms.entity';
import { LoadsmartRepository } from './loadsmart.repository';
import {
  LOADING_SIDE_HEADS,
  LOADSMART_SEQUENCE_SCOPE,
  PartnerPaymentStatus,
} from './loadsmart.types';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { MAX_ADVANCE_PERCENT, TRACKING_CHARGE_STAGES, paidWithOptions } from './ls-charge-rules';
import { partnerAdvanceWithCharges } from './loadsmart-rules';
import { LsServiceBase } from './ls-base';
import { LsStaffNotifier } from './ls-staff-notifier';
import { LS_MONEY_APPROVE, LS_PAYABLES, LS_TRACKING } from '../../shared/constants/permissions';
import {
  ChargePaymentInput,
  ChargeQueryReplyInput,
  LoadsmartActor,
  PartnerPayInput,
} from './loadsmart.interface';
import type { NotificationTriggers } from '../notifications/notifications.interface';
import { CHARGE_TO_APPROVE_REMINDER_DELAYS_MS } from '../notifications/notifications.constants';
import { attachPaymentProof } from './ls-payment-proof';

/** Tracking raises a charge on a Loadsmart load (with its proof). */
export interface RaiseChargeInput {
  head: TransporterChargeHead;
  amount: number;
  /** Required with the `other` head. */
  remark?: string;
  /** Optional. Uploaded by the Tracking member for purpose loads/charge-proof. */
  proofFileKey?: string;
  /** How the carrier is paid for it — ls-charge-rules paidWithOptions. */
  paidWith: ChargePaidWith;
  /** Tracking spoke to the shipper and approves it for them. */
  approveOnBehalf?: boolean;
}

/** Tracking approves a charge on the shipper's behalf (after a call). */
export interface ChargeOnBehalfInput {
  note?: string;
}

/** Super Admin's check on a charge the shipper approved. */
export interface ChargeAdminDecisionInput {
  decision: 'approved' | 'rejected';
  /** Required to reject. */
  reason?: string;
}

/** Which approved charges go with the advance (default: all marked "with the advance" not yet
 *  sent), and the advance itself when Tracking edits it (default: the partner's advance %; at most
 *  MAX_ADVANCE_PERCENT of the carrier's freight). */
export interface RaiseAdvanceInput {
  chargeIds?: string[];
  amount?: number;
  /** Remarks for Super Admin. */
  note?: string;
}

/** Super Admin's decision on money going out to a carrier. */
export interface PartnerPaymentDecisionInput {
  decision: 'approved' | 'on_hold' | 'rejected';
  /** Required to hold or reject. */
  reason?: string;
}

/** Does the shipper's pre-approval cover this charge? */
export function isPreapproved(
  preapproved: readonly PreapprovedCharge[],
  head: string,
  amount: number,
): boolean {
  return preapproved.some(
    (rule) => rule.head === head && (rule.maxAmount === null || amount <= rule.maxAmount),
  );
}

/** "unloading_detention" → "Unloading detention". */
export const chargeHeadLabel = (head: string) =>
  head.charAt(0).toUpperCase() + head.slice(1).replace(/_/g, ' ');

/** The notice Super Admin gets once the shipper's approval is in — their check comes next. */
export function chargeNeedsAdmin(
  loadCode: string,
  charge: LoadChargeEntity,
  head: string,
  raisedByName: string | null,
) {
  return approvalNotice({
    kind: 'charge',
    type: 'charge.pending_admin',
    loadId: charge.loadId,
    loadCode,
    amount: charge.amount,
    raisedByName,
    detail: `${head.replace(/_/g, ' ')}, approved for the shipper.`,
    refs: { chargeId: charge.id },
  });
}

const ADVANCE_NUMBER_OFFSET = 1000;

/**
 * Loadsmart's Tracking team on a load it won:
 * - charges (proof optional, paid now / with the advance / with the balance) — the shipper always
 *   approves first (or Tracking on their behalf after a call, or their pre-approved heads), then
 *   Super Admin checks it, which makes it final.
 *   Tracking answers the shipper's queries, records a charge paid now, and an approved advance
 *   charge joins a carrier advance still waiting;
 * - the e-LR (one series across Loadsmart): issue, edit with a reason, cancel, history;
 * - the carrier advance: Tracking raises it (advance % of the carrier's trip plus approved
 *   loading-side charges, less TDS), Super Admin approves, holds or rejects it, Payables pays it
 *   with the UTR. Each step drops an in-app notice in the ops inbox (LsStaffNotifier): raised → Payables
 *   and Super Admin; decided → the member who raised it (and Payables once approved); paid → the member
 *   who raised it. No email or WhatsApp goes out.
 */
export class LsTrackingService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly storageService: StorageService,
    private readonly documents: LoadDocumentService,
    private readonly elrService: ElrService,
    private readonly notifier: LsStaffNotifier,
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

  /** Moves the load to Loaded once its papers are in (LsSettlementService.moveIfPapersApproved). */
  private onElrIssued?: (tenantId: string, actor: LoadsmartActor, loadId: string) => Promise<void>;
  setElrIssuedHook(
    hook: (tenantId: string, actor: LoadsmartActor, loadId: string) => Promise<void>,
  ): void {
    this.onElrIssued = hook;
  }

  /** The advance was recorded paid: stamps the load (the In transit for unloading gate) and moves
   *  on a truck tracking already saw leave (LoadService.resumeHeldDeparture). Set at wiring. */
  private onAdvancePaid?: (tenantId: string, loadId: string, paidAt: Date) => Promise<void>;
  setAdvancePaidHook(hook: (tenantId: string, loadId: string, paidAt: Date) => Promise<void>) {
    this.onAdvancePaid = hook;
  }

  /** Notifications to shipper users — optional so tests and callers without a queue still work. */
  private notificationTriggers?: NotificationTriggers;
  setNotificationTriggers(triggers: NotificationTriggers | undefined): void {
    this.notificationTriggers = triggers;
  }

  // --- Charges ------------------------------------------------------------------------------

  /** Tracking (or Super Admin) raises a charge, from Truck assigned until the invoice, saying how
   *  the carrier is paid for it (now, with the advance while it is open, or with the balance after).
   *  The shipper always approves first: it goes to them (`raised`) — unless their terms pre-approve
   *  the head within its cap, or Tracking approves it on their behalf after a call; then it goes
   *  straight to Super Admin's check (`pending_admin`). */
  async raiseCharge(
    actor: LoadsmartActor,
    loadId: string,
    input: RaiseChargeInput,
  ): Promise<LoadChargeEntity> {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const load = sourcing.load;
      if (!TRACKING_CHARGE_STAGES.includes(load.status)) {
        throw new ConflictError('Charges are raised from Truck assigned until the invoice');
      }
      const remark = input.remark?.trim() || null;
      if (input.head === 'other' && !remark) {
        throw new ValidationError('Add a remark for a charge under "other"');
      }
      const advance = await this.repository.findPartnerPayment(sourcing.id, 'advance');
      const options = paidWithOptions(advance);
      if (!options.includes(input.paidWith)) {
        throw new ValidationError(
          input.paidWith === 'advance'
            ? 'The carrier advance is already approved — pay this charge now or with the balance'
            : 'The carrier advance is not paid yet — pay this charge now or with the advance',
        );
      }
      if (input.proofFileKey) {
        await this.storageService.attachStaffUpload(
          actor.id,
          input.proofFileKey,
          'loads/charge-proof',
          sourcing.tenantId,
        );
      }
      const terms = await this.repository.findTerms(sourcing.tenantId);
      const preapproved = isPreapproved(terms?.preapprovedCharges ?? [], input.head, input.amount);
      const via: ShipperApprovalVia | null = input.approveOnBehalf
        ? 'on_behalf'
        : preapproved
          ? 'preapproved'
          : null;
      const charge = await this.repository.charges.save(
        this.repository.charges.create({
          tenantId: sourcing.tenantId,
          loadId,
          chargeType: input.head,
          amount: String(input.amount),
          note: remark,
          proofFileKey: input.proofFileKey ?? null,
          status: via ? 'pending_admin' : 'raised',
          preapproved,
          paidWith: input.paidWith,
          shipperApprovalVia: via,
          decidedBy: via === 'on_behalf' ? actor.id : null,
          decidedAt: via ? this.now() : null,
          raisedByParty: 'loadsmart',
          raisedBy: actor.id,
        }),
      );
      if (input.proofFileKey) {
        await this.documents.save(
          sourcing.tenantId,
          load,
          { updatedBy: actor.id },
          { userId: actor.id, source: 'console' },
          [{ docType: 'charge_proof', fileKey: input.proofFileKey }],
        );
      }
      await this.step(sourcing, actor.id, `${input.head}_charge_raised`, 'LS_CHARGE_RAISED', {
        chargeId: charge.id,
        amount: charge.amount,
        paidWith: input.paidWith,
        preapproved,
        shipperApprovalVia: via,
      });
      if (via) {
        await this.notifier.notifyPermission(
          [LS_MONEY_APPROVE],
          chargeNeedsAdmin(
            load.code,
            charge,
            input.head,
            (await this.repository.staffNames([actor.id])).get(actor.id) ?? null,
          ),
          actor.id,
        );
        await this.approvalReminders?.schedule('charge', charge.id);
      } else {
        await this.askShipperToApprove(sourcing.tenantId, loadId, charge.id);
      }
      return charge;
    } catch (error) {
      rethrow(error, 'Failed to raise the charge');
    }
  }

  /** LS_N_0078 — a charge the shipper master does not pre-approve waits for the shipper: in app and
   *  on WhatsApp now, again after 6 hours and the next day (each send is dropped by its resolver
   *  once the shipper has decided or queried the charge). Best-effort: the charge is already saved. */
  private async askShipperToApprove(tenantId: string, loadId: string, chargeId: string) {
    if (!this.notificationTriggers) return;
    try {
      const context = { loadId, chargeId };
      await this.notificationTriggers.enqueue('load.charge_to_approve', tenantId, {
        ...context,
        step: 'first',
      });
      for (const step of ['6h', '1d'] as const) {
        await this.notificationTriggers.enqueue(
          'load.charge_to_approve',
          tenantId,
          { ...context, step },
          { delayMs: CHARGE_TO_APPROVE_REMINDER_DELAYS_MS[step] },
        );
      }
    } catch (error) {
      console.warn('Could not queue the charge-to-approve notice', error);
    }
  }

  /** Tracking approves a charge on the shipper's behalf, after speaking to them — it goes to Super
   *  Admin's check, and the shipper is told it was approved for them (and by whom). */
  async approveChargeOnBehalf(
    actorId: string,
    loadId: string,
    chargeId: string,
    input: ChargeOnBehalfInput,
  ): Promise<LoadChargeEntity> {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const charge = await this.repository.findCharge(sourcing.tenantId, loadId, chargeId);
      if (!charge) throw new NotFoundError(`Charge ${chargeId} not found`);
      if (charge.status !== 'raised' && charge.status !== 'queried') {
        throw new ConflictError(
          charge.status === 'pending_admin'
            ? 'The shipper has already approved this charge'
            : `This charge is already ${charge.status}`,
        );
      }
      const note = input.note?.trim() || null;
      const moved = await this.repository.updateChargeIf(chargeId, charge.status, {
        status: 'pending_admin',
        shipperApprovalVia: 'on_behalf',
        decidedBy: actorId,
        decidedAt: this.now(),
        rejectionReason: null,
      });
      if (!moved) throw new ConflictError('The charge changed — reload it');
      await this.step(
        sourcing,
        actorId,
        `${charge.chargeType}_charge_approved_on_behalf`,
        'LS_CHARGE_DECIDED',
        { chargeId, amount: charge.amount, decision: 'approved', onBehalf: true, note },
      );
      await this.notifier.notifyPermission(
        [LS_MONEY_APPROVE],
        chargeNeedsAdmin(
          sourcing.load.code,
          charge,
          charge.chargeType,
          charge.raisedBy
            ? ((await this.repository.staffNames([charge.raisedBy])).get(charge.raisedBy) ?? null)
            : null,
        ),
        actorId,
      );
      await this.approvalReminders?.schedule('charge', chargeId);
      return (await this.repository.findCharge(sourcing.tenantId, loadId, chargeId))!;
    } catch (error) {
      rethrow(error, 'Failed to approve the charge on behalf of the shipper');
    }
  }

  /** Tracking answers the shipper's query — the charge goes back to the shipper to decide, and
   *  the shipper user who asked is told (in-app + push). */
  async replyToChargeQuery(
    actorId: string,
    loadId: string,
    chargeId: string,
    input: ChargeQueryReplyInput,
  ): Promise<LoadChargeEntity> {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const charge = await this.repository.findCharge(sourcing.tenantId, loadId, chargeId);
      if (!charge) throw new NotFoundError(`Charge ${chargeId} not found`);
      if (charge.status !== 'queried')
        throw new ConflictError('The shipper has not queried this charge');
      if (input.attachmentFileKey) {
        await this.storageService.attachStaffUpload(
          actorId,
          input.attachmentFileKey,
          'loads/charge-proof',
          sourcing.tenantId,
        );
      }
      const moved = await this.repository.updateChargeIf(chargeId, 'queried', {
        status: 'raised',
        queryReply: input.reply,
        repliedAt: this.now(),
        repliedBy: actorId,
        replyTag: input.tag ?? null,
        replyFileKey: input.attachmentFileKey ?? null,
      });
      if (!moved) throw new ConflictError('The charge changed — reload it');
      await this.step(
        sourcing,
        actorId,
        `${charge.chargeType}_charge_query_answered`,
        'LS_CHARGE_RAISED',
        {
          chargeId,
          reply: input.reply,
          tag: input.tag ?? null,
        },
      );
      if (charge.queriedBy && this.notificationTriggers) {
        await this.notificationTriggers.enqueue('load.charge_query_answered', sourcing.tenantId, {
          loadId,
          loadCode: sourcing.load?.code,
          chargeId,
          queriedBy: charge.queriedBy,
          chargeLabel: chargeHeadLabel(charge.chargeType),
          amount: `₹${Number(charge.amount).toLocaleString('en-IN')}`,
          reply: input.reply,
        });
      }
      return (await this.repository.findCharge(sourcing.tenantId, loadId, chargeId))!;
    } catch (error) {
      rethrow(error, 'Failed to answer the query');
    }
  }

  /** Super Admin's check, after the shipper's approval (theirs, on their behalf, or pre-approved):
   *  approved, the charge is final — it goes on the invoice and the carrier's pay (with the advance
   *  still waiting, if that is how it is paid); rejected (with a reason), it goes back to
   *  Tracking. */
  async decideChargeAsAdmin(
    actorId: string,
    loadId: string,
    chargeId: string,
    input: ChargeAdminDecisionInput,
  ): Promise<LoadChargeEntity> {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const charge = await this.repository.findCharge(sourcing.tenantId, loadId, chargeId);
      if (!charge) throw new NotFoundError(`Charge ${chargeId} not found`);
      if (charge.status !== 'pending_admin') {
        throw new ConflictError(
          charge.status === 'approved' || charge.status === 'rejected'
            ? `This charge is already ${charge.status}`
            : 'This charge still waits for the shipper',
        );
      }
      const reason = input.reason?.trim() || null;
      if (input.decision === 'rejected' && !reason) {
        throw new ValidationError('Give a reason to reject the charge');
      }
      const moved = await this.repository.updateChargeIf(chargeId, 'pending_admin', {
        status: input.decision,
        adminDecidedBy: actorId,
        adminDecidedAt: this.now(),
        rejectionReason: input.decision === 'rejected' ? reason : charge.rejectionReason,
      });
      if (!moved) throw new ConflictError('The charge changed — reload it');
      await this.step(
        sourcing,
        actorId,
        `${charge.chargeType}_charge_admin_${input.decision}`,
        'LS_CHARGE_DECIDED',
        { chargeId, amount: charge.amount, decision: input.decision, reason },
      );
      const code = sourcing.load.code;
      const head = charge.chargeType.replace(/_/g, ' ');
      await this.notifier.notifyUsers([charge.raisedBy, sourcing.trackingOwnerId], {
        type: `charge.admin_${input.decision}`,
        title: `Charge ${input.decision} — ${code}`,
        body:
          input.decision === 'approved'
            ? `Super Admin approved the ${head} charge of ₹${charge.amount} on ${code}${charge.paidWith === 'now' ? ' — record the payment once you pay the carrier' : ''}.`
            : `Super Admin rejected the ${head} charge of ₹${charge.amount} on ${code}: ${reason}.`,
        loadId,
        metadata: { chargeId, decision: input.decision, reason },
      });
      if (input.decision === 'approved') {
        const withAdvance =
          charge.paidWith === 'advance' ||
          (charge.paidWith === null && LOADING_SIDE_HEADS.includes(charge.chargeType));
        if (withAdvance) await this.attachChargeToWaitingAdvance(loadId, chargeId);
      }
      return (await this.repository.findCharge(sourcing.tenantId, loadId, chargeId))!;
    } catch (error) {
      rethrow(error, 'Failed to decide the charge');
    }
  }

  /** Tracking records paying the carrier for an approved charge paid now: the amount, NEFT, UPI or
   *  RTGS, and the UTR or the payment advice (or both). */
  async recordChargePayment(
    actorId: string,
    loadId: string,
    chargeId: string,
    input: ChargePaymentInput,
  ): Promise<LoadChargeEntity> {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const charge = await this.repository.findCharge(sourcing.tenantId, loadId, chargeId);
      if (!charge) throw new NotFoundError(`Charge ${chargeId} not found`);
      this.assertRecordsPayments(actorId, sourcing);
      if (charge.paidWith !== 'now') {
        throw new ConflictError('Only a charge paid now is paid on its own');
      }
      if (charge.status !== 'approved') {
        throw new ConflictError('The charge is paid once the shipper and Super Admin approve it');
      }
      if (charge.paidAt) throw new ConflictError('This charge is already paid');
      if (!input.utrReference && !input.proofFileKey) {
        throw new ValidationError('Give the UTR or attach the payment advice');
      }
      if (input.proofFileKey) {
        await attachPaymentProof(
          this.storageService,
          this.documents,
          actorId,
          sourcing.tenantId,
          sourcing.load,
          input.proofFileKey,
        );
      }
      const moved = await this.repository.updateChargeIf(chargeId, 'approved', {
        paidAmount: String(input.amount),
        paymentMode: input.mode,
        paymentUtr: input.utrReference ?? null,
        paymentProofFileKey: input.proofFileKey ?? null,
        paidBy: actorId,
        paidAt: this.now(),
      });
      if (!moved) throw new ConflictError('The charge changed — reload it');
      await this.step(sourcing, actorId, `${charge.chargeType}_charge_paid`, 'LS_PARTNER_PAID', {
        chargeId,
        amount: input.amount,
        mode: input.mode,
        utrReference: input.utrReference ?? null,
        proofFileKey: input.proofFileKey ?? null,
      });
      return (await this.repository.findCharge(sourcing.tenantId, loadId, chargeId))!;
    } catch (error) {
      rethrow(error, 'Failed to record the charge payment');
    }
  }

  /** LS_N_0112 — Tracking taps Forward to broker on the paid carrier advance: the broker gets the
   *  payment advice on WhatsApp, once. */
  async forwardAdvanceToBroker(loadId: string): Promise<LsPartnerPaymentEntity> {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const advance = await this.repository.findPartnerPayment(sourcing.id, 'advance');
      if (!advance || advance.status !== 'paid') {
        throw new ConflictError('The carrier advance is not paid yet');
      }
      if (!advance.proofFileKey) {
        throw new ConflictError('Attach the payment advice to the advance before forwarding it');
      }
      const marked = await this.repository.partnerPayments.update(
        { id: advance.id, forwardedToBrokerAt: IsNull() },
        { forwardedToBrokerAt: this.now() },
      );
      if (!marked.affected)
        throw new ConflictError('The advance was already forwarded to the broker');
      await this.notifyParties?.({
        kind: 'partner_paid',
        tenantId: sourcing.tenantId,
        loadId,
        partnerPaymentId: advance.id,
      });
      return (await this.repository.findPartnerPayment(sourcing.id, 'advance'))!;
    } catch (error) {
      rethrow(error, 'Failed to forward the advance to the broker');
    }
  }

  /** LS_N_0112 — Tracking taps Forward to broker on a charge paid now: the same message, with the
   *  charge's name as the payment head. Once per charge. */
  async forwardChargeToBroker(loadId: string, chargeId: string): Promise<LoadChargeEntity> {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const charge = await this.repository.findCharge(sourcing.tenantId, loadId, chargeId);
      if (!charge) throw new NotFoundError(`Charge ${chargeId} not found`);
      if (!charge.paidAt) throw new ConflictError('This charge is not paid yet');
      if (!charge.paymentProofFileKey) {
        throw new ConflictError('Attach the payment advice to the charge before forwarding it');
      }
      const marked = await this.repository.charges.update(
        { id: chargeId, forwardedToBrokerAt: IsNull() },
        { forwardedToBrokerAt: this.now() },
      );
      if (!marked.affected)
        throw new ConflictError('The charge was already forwarded to the broker');
      await this.notifyParties?.({
        kind: 'partner_charge_paid',
        tenantId: sourcing.tenantId,
        loadId,
        chargeId,
        head: chargeHeadLabel(charge.chargeType),
      });
      return (await this.repository.findCharge(sourcing.tenantId, loadId, chargeId))!;
    } catch (error) {
      rethrow(error, 'Failed to forward the charge to the broker');
    }
  }

  /** Charges with the advance travel on it. When Super Admin approves one while the carrier advance
   *  still waits for them (raised or on hold), the advance is re-raised with the charge on it — by
   *  whoever raised the advance; once that advance is approved or paid, the charge goes with the
   *  balance instead. Not raised yet: raising picks up every approved advance charge anyway. */
  async attachChargeToWaitingAdvance(loadId: string, chargeId: string): Promise<void> {
    const sourcing = await this.assertWonLoad(loadId);
    const advance = await this.repository.findPartnerPayment(sourcing.id, 'advance');
    if (advance?.status !== 'raised' && advance?.status !== 'on_hold') return;
    const attached = await this.repository.charges.find({
      where: { loadId, partnerPaymentId: advance.id },
      select: { id: true },
    });
    if (attached.some((charge) => charge.id === chargeId)) return;
    // Re-raised as the member who raised it — never as the shipper whose approval triggered this.
    if (!advance.raisedBy) return;
    await this.raisePartnerAdvance(advance.raisedBy, loadId, {
      chargeIds: [...attached.map((charge) => charge.id), chargeId],
      // Keep an amount Tracking entered by hand (partnerAdvanceWithCharges labels it so).
      amount: advance.lines?.[0]?.label.startsWith('Advance of ')
        ? advance.lines[0].amount
        : undefined,
    });
  }

  private async nextAdvanceNumber(): Promise<string> {
    const sequence = await this.repository.transaction((manager) =>
      this.codeSequenceRepository.next('ls_partner_advance', LOADSMART_SEQUENCE_SCOPE, manager),
    );
    return `ADV-${ADVANCE_NUMBER_OFFSET + sequence}`;
  }

  /** Only the member running the load records what was paid to the carrier — Super Admin
   *  approves, and records only on a load they claimed themselves. */
  private assertRecordsPayments(actorId: string, sourcing: LsSourcingEntity): void {
    if (sourcing.trackingOwnerId === actorId) return;
    throw new AuthorizationError(
      sourcing.trackingOwnerId
        ? 'Only the Tracking member running this load records its payments'
        : 'Claim this load first',
    );
  }

  // --- Ownership -----------------------------------------------------------------------------

  /** "Claim this load as mine": a Tracking member takes a load nobody runs yet. */
  async claimLoad(actorId: string, loadId: string) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const result = await this.repository.sourcings.update(
        { id: sourcing.id, trackingOwnerId: IsNull() },
        { trackingOwnerId: actorId, trackingClaimedAt: this.now() },
      );
      if (!result.affected) {
        throw new ConflictError(
          sourcing.trackingOwnerId === actorId
            ? 'This load is already yours'
            : 'Another Tracking member already runs this load',
        );
      }
      await this.step(sourcing, actorId, 'tracking_owner_claimed', 'LS_TRACKING_ASSIGNED', {
        from: null,
        to: actorId,
        by: 'self_claim',
      });
      return this.repository.findSourcingByLoad(loadId);
    } catch (error) {
      rethrow(error, 'Failed to claim the load');
    }
  }

  /** Super Admin moves a load to another Tracking member by hand. */
  async moveTrackingOwner(actorId: string, sourcingId: string, ownerId: string) {
    try {
      const sourcing = await this.assertSourcing(sourcingId);
      const holders = await this.repository.listStaffWithPermission([LS_TRACKING]);
      if (!holders.some((user) => user.id === ownerId)) {
        throw new ValidationError(`Not on the Tracking team: ${ownerId}`);
      }
      const updated = await this.repository.updateSourcing(sourcing.id, {
        trackingOwnerId: ownerId,
        trackingClaimedAt: this.now(),
      });
      await this.step(sourcing, actorId, 'tracking_owner_moved', 'LS_TRACKING_ASSIGNED', {
        from: sourcing.trackingOwnerId,
        to: ownerId,
        by: 'super_admin',
      });
      await this.notifier.notifyUsers([ownerId], {
        type: 'tracking.assigned',
        title: `A load was assigned to you — ${sourcing.load.code}`,
        body: `Super Admin moved ${sourcing.load.code} to you.`,
        loadId: sourcing.loadId,
      });
      return updated;
    } catch (error) {
      rethrow(error, 'Failed to move the load');
    }
  }

  /** "Mark as unclaimed": the load goes back to New loads. Its owner or Super Admin may do it. */
  async unclaimLoad(actor: PermissionHolder & { id: string }, loadId: string) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      if (!sourcing.trackingOwnerId) throw new ConflictError('Nobody has claimed this load');
      this.assertRunsLoad(actor, sourcing.trackingOwnerId);
      const moved = await this.repository.moveTrackingOwner(
        sourcing.id,
        sourcing.trackingOwnerId,
        null,
        this.now(),
      );
      if (!moved) throw new ConflictError('This load changed hands; reload it');
      await this.step(sourcing, actor.id, 'tracking_owner_released', 'LS_TRACKING_ASSIGNED', {
        from: sourcing.trackingOwnerId,
        to: null,
        by: sourcing.trackingOwnerId === actor.id ? 'self_release' : 'super_admin',
      });
      return this.repository.findSourcingByLoad(loadId);
    } catch (error) {
      rethrow(error, 'Failed to mark the load as unclaimed');
    }
  }

  /** "Reassign": the load's owner (or Super Admin) hands it to another Tracking member, who
   *  sees its whole history. */
  async reassignLoad(actor: PermissionHolder & { id: string }, loadId: string, ownerId: string) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      if (!sourcing.trackingOwnerId)
        throw new ConflictError('Claim the load before reassigning it');
      this.assertRunsLoad(actor, sourcing.trackingOwnerId);
      if (ownerId === sourcing.trackingOwnerId) {
        throw new ConflictError('The load is already with this member');
      }
      const holders = await this.repository.listStaffWithPermission([LS_TRACKING]);
      if (!holders.some((user) => user.id === ownerId)) {
        throw new ValidationError(`Not on the Tracking team: ${ownerId}`);
      }
      const moved = await this.repository.moveTrackingOwner(
        sourcing.id,
        sourcing.trackingOwnerId,
        ownerId,
        this.now(),
      );
      if (!moved) throw new ConflictError('This load changed hands; reload it');
      await this.step(sourcing, actor.id, 'tracking_owner_moved', 'LS_TRACKING_ASSIGNED', {
        from: sourcing.trackingOwnerId,
        to: ownerId,
        by: sourcing.trackingOwnerId === actor.id ? 'reassigned_by_owner' : 'super_admin',
      });
      await this.notifier.notifyUsers([ownerId], {
        type: 'tracking.assigned',
        title: `A load was assigned to you — ${sourcing.load.code}`,
        body: `${sourcing.load.code} was reassigned to you.`,
        loadId: sourcing.loadId,
      });
      return this.repository.findSourcingByLoad(loadId);
    } catch (error) {
      rethrow(error, 'Failed to reassign the load');
    }
  }

  /** Only the member running the load, or Super Admin, may release or hand it on. */
  private assertRunsLoad(actor: PermissionHolder & { id: string }, ownerId: string) {
    if (ownerId !== actor.id && !seesEveryTrackingLoad(actor)) {
      throw new AuthorizationError('Only the member running this load or Super Admin can do this');
    }
  }

  // --- e-LR ---------------------------------------------------------------------------------

  async issueElr(actor: LoadsmartActor, loadId: string, input: ElrInput) {
    const sourcing = await this.assertWonLoad(loadId);
    const issued = await this.elrService.issue(
      sourcing.tenantId,
      actor.id,
      actor.role,
      loadId,
      input,
    );
    // The e-LR is printed for the driver to sign; Loaded still waits for the signed copy
    // (Scope of Work §6). The hook re-checks the papers all the same.
    await this.onElrIssued?.(sourcing.tenantId, actor, loadId);
    return issued;
  }

  async editElr(actor: LoadsmartActor, loadId: string, input: ElrEditInput) {
    const sourcing = await this.assertWonLoad(loadId);
    return this.elrService.edit(sourcing.tenantId, actor.id, actor.role, loadId, input);
  }

  async cancelElr(actorId: string, loadId: string, note: string) {
    const sourcing = await this.assertWonLoad(loadId);
    return this.elrService.cancel(sourcing.tenantId, actorId, loadId, note);
  }

  async elrRevisions(loadId: string) {
    const sourcing = await this.assertWonLoad(loadId);
    return this.elrService.listRevisions(sourcing.tenantId, loadId);
  }

  // --- Carrier advance: Tracking raises → Super Admin decides → Payables pays ----------------

  /** What the advance drawer (and the Raise charge form) needs, worked out by the app: the carrier
   *  freight, the default advance and its 90% cap, the TDS % (194C table — ls-charge-rules), the
   *  approved charges that would go with it, whether the loading slip is approved, and how a new
   *  charge can be paid (now / with the advance / with the balance). */
  async partnerAdvancePreview(loadId: string) {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const load = sourcing.load;
      const partnerTrip = sourcing.partnerRate ? this.partnerTrip(sourcing, load) : null;
      const existing = await this.repository.findPartnerPayment(sourcing.id, 'advance');
      const documents = await this.repository.currentLoadDocuments(sourcing.tenantId, loadId);
      const charges = await this.repository.advanceChargeCandidates(
        sourcing.tenantId,
        loadId,
        LOADING_SIDE_HEADS,
        existing?.id ?? null,
      );
      const tds = await this.carrierTds(sourcing.partnerId);
      const tdsPercent = tds.percent;
      const advancePercent = Math.min(
        Number(sourcing.partner?.advancePercent ?? sourcing.truckerAdvancePercent),
        MAX_ADVANCE_PERCENT,
      );
      // Advance charges the shipper hasn't decided yet: they can't go in this request.
      const waiting = (await this.repository.listCharges(sourcing.tenantId, loadId)).filter(
        (charge) =>
          charge.paidWith === 'advance' &&
          (charge.status === 'raised' || charge.status === 'queried'),
      );
      return {
        loaded: !!load.loadingConfirmedAt,
        loadingSlipApproved: documents.some(
          (doc) => doc.docType === 'loading_slip' && doc.reviewStatus === 'approved',
        ),
        carrierFreight: partnerTrip,
        advancePercent,
        defaultAmount: partnerTrip === null ? null : Math.round(partnerTrip * advancePercent) / 100,
        maxAmount:
          partnerTrip === null ? null : Math.round(partnerTrip * MAX_ADVANCE_PERCENT) / 100,
        maxPercent: MAX_ADVANCE_PERCENT,
        tdsPercent,
        tdsReason: tds.reason,
        charges: charges.map((charge) => ({
          id: charge.id,
          head: charge.chargeType,
          label: chargeHeadLabel(charge.chargeType),
          amount: Number(charge.amount),
          approvedVia: charge.shipperApprovalVia,
        })),
        waitingCharges: waiting.map((charge) => chargeHeadLabel(charge.chargeType)),
        advance: existing,
        chargePaidWithOptions: paidWithOptions(existing),
      };
    } catch (error) {
      rethrow(error, 'Failed to work out the carrier advance');
    }
  }

  /** Tracking raises the carrier's advance once Loaded. A rejected advance can be raised again, and
   *  one still waiting (raised or on hold) can be raised again with a different set of charges —
   *  it goes back to Super Admin with the new amounts. Loading-side charges not sent with the
   *  advance are paid with the balance. */
  async raisePartnerAdvance(
    actorId: string,
    loadId: string,
    input: RaiseAdvanceInput = {},
  ): Promise<LsPartnerPaymentEntity> {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const load = sourcing.load;
      if (!load.loadingConfirmedAt) {
        throw new ConflictError('The carrier advance is raised once Loaded');
      }
      const documents = await this.repository.currentLoadDocuments(sourcing.tenantId, loadId);
      const slipApproved = documents.some(
        (doc) => doc.docType === 'loading_slip' && doc.reviewStatus === 'approved',
      );
      if (!slipApproved) {
        throw new ConflictError('Upload the loading slip before raising the carrier advance');
      }
      const existing = await this.repository.findPartnerPayment(sourcing.id, 'advance');
      const waiting = existing?.status === 'raised' || existing?.status === 'on_hold';
      if (existing && existing.status !== 'rejected' && !(waiting && input.chargeIds?.length)) {
        throw new ConflictError(
          `The carrier advance is already ${existing.status.replace('_', ' ')}`,
        );
      }
      // Approved advance charges not yet sent with an advance (or sent with this one).
      const candidates = await this.repository.advanceChargeCandidates(
        sourcing.tenantId,
        loadId,
        LOADING_SIDE_HEADS,
        existing?.id ?? null,
      );
      const wanted = input.chargeIds ? new Set(input.chargeIds) : null;
      const charges = wanted ? candidates.filter((charge) => wanted.has(charge.id)) : candidates;
      if (wanted && charges.length !== wanted.size) {
        throw new ValidationError(
          'Only approved charges marked "with the advance" that are not already paid can go with it',
        );
      }
      const partnerTrip = this.partnerTrip(sourcing, load);
      const cap = Math.round(partnerTrip * MAX_ADVANCE_PERCENT) / 100;
      if (input.amount !== undefined && input.amount > cap) {
        throw new ValidationError(
          `The advance can be at most ${MAX_ADVANCE_PERCENT}% of the carrier freight (₹${cap})`,
        );
      }
      const advancePercent =
        input.amount !== undefined
          ? Math.round((input.amount / partnerTrip) * 10000) / 100
          : Math.min(
              Number(sourcing.partner?.advancePercent ?? sourcing.truckerAdvancePercent),
              MAX_ADVANCE_PERCENT,
            );
      const tdsPercent = await this.carrierTdsPercent(sourcing.partnerId);
      const amounts = partnerAdvanceWithCharges(
        partnerTrip,
        advancePercent,
        charges.map((charge) => ({ head: charge.chargeType, amount: Number(charge.amount) })),
        tdsPercent,
        input.amount,
      );
      // A re-raise keeps the number it had.
      const paymentNumber = existing?.paymentNumber ?? (await this.nextAdvanceNumber());
      const data = {
        paymentNumber,
        grossAmount: String(amounts.gross),
        tdsAmount: String(amounts.tds),
        deductionAmount: '0',
        netAmount: String(amounts.net),
        lines: amounts.lines,
        status: 'raised' as const,
        requestNote: input.note?.trim() || null,
        raisedBy: actorId,
        raisedAt: this.now(),
        decidedBy: null,
        decidedAt: null,
        decisionReason: null,
      };
      if (existing) {
        await this.repository.partnerPayments.update({ id: existing.id }, data);
      } else {
        await this.repository.partnerPayments.save(
          this.repository.partnerPayments.create({
            sourcingId: sourcing.id,
            loadId,
            partnerId: sourcing.partnerId!,
            paymentType: 'advance',
            ...data,
          }),
        );
      }
      await this.step(sourcing, actorId, 'partner_advance_raised', 'LS_PARTNER_ADVANCE_RAISED', {
        advancePercent,
        tdsPercent,
        edited: input.amount !== undefined,
        gross: amounts.gross,
        tds: amounts.tds,
        net: amounts.net,
      });
      const raised = (await this.repository.findPartnerPayment(sourcing.id, 'advance'))!;
      // Remember which charges travel with this advance; the rest go with the balance.
      await this.repository.charges.update(
        { loadId, partnerPaymentId: raised.id },
        { partnerPaymentId: null },
      );
      if (charges.length) {
        await this.repository.charges.update(
          { id: In(charges.map((charge) => charge.id)) },
          { partnerPaymentId: raised.id },
        );
      }
      // Accounts Payable (and Super Admin, who decides) hear about it the moment it is raised.
      await this.notifier.notifyPermission(
        [LS_PAYABLES, LS_MONEY_APPROVE],
        approvalNotice({
          kind: 'advance',
          type: 'partner_advance.raised',
          loadId,
          loadCode: load.code,
          amount: amounts.net,
          raisedByName: (await this.repository.staffNames([actorId])).get(actorId) ?? null,
          detail: `${paymentNumber}, net of TDS.${input.note?.trim() ? ` Remarks: ${input.note.trim()}` : ''}`,
          refs: { paymentId: raised.id, gross: amounts.gross, net: amounts.net },
        }),
        actorId,
      );
      await this.approvalReminders?.schedule('advance', raised.id);
      return raised;
    } catch (error) {
      rethrow(error, 'Failed to raise the carrier advance');
    }
  }

  /** A load's carrier payments with the UTR and a download link for the payment advice — what
   *  Tracking passes to the broker once Payables has paid. */
  async partnerPaymentsOf(actor: LoadsmartActor, loadId: string) {
    const sourcing = await this.assertWonLoad(loadId);
    const payments = await this.repository.partnerPayments.find({
      where: { sourcingId: sourcing.id },
      order: { paymentType: 'ASC' },
    });
    return Promise.all(
      payments.map(async (payment) => ({
        ...payment,
        proofUrl: payment.proofFileKey
          ? (
              await this.storageService.getByKey(
                { tenantId: sourcing.tenantId, role: actor.role },
                payment.proofFileKey,
              )
            ).downloadUrl
          : null,
      })),
    );
  }

  /** Super Admin's queue (raised, on hold) and Payables' (approved). */
  listPartnerPayments(statuses: PartnerPaymentStatus[]): Promise<LsPartnerPaymentEntity[]> {
    return this.repository.partnerPayments.find({
      where: { status: In(statuses) },
      order: { raisedAt: 'ASC' },
    });
  }

  /** Super Admin approves, holds or rejects the advance — with a reason to hold or reject. */
  async decidePartnerPayment(
    actorId: string,
    paymentId: string,
    input: PartnerPaymentDecisionInput,
  ): Promise<LsPartnerPaymentEntity> {
    try {
      const payment = await this.repository.partnerPayments.findOneBy({ id: paymentId });
      if (!payment) throw new NotFoundError(`Payment ${paymentId} not found`);
      if (payment.status !== 'raised' && payment.status !== 'on_hold') {
        throw new ConflictError(`This payment is already ${payment.status.replace('_', ' ')}`);
      }
      const reason = input.reason?.trim() || null;
      if (input.decision !== 'approved' && !reason) {
        throw new ValidationError('Give a reason to hold or reject the payment');
      }
      const result = await this.repository.partnerPayments.update(
        { id: paymentId, status: payment.status },
        {
          status: input.decision,
          decidedBy: actorId,
          decidedAt: this.now(),
          decisionReason: reason,
        },
      );
      if (!result.affected) throw new ConflictError('The payment changed — reload it');
      const sourcing = await this.assertSourcing(payment.sourcingId);
      await this.step(
        sourcing,
        actorId,
        `partner_${payment.paymentType}_${input.decision}`,
        'LS_PARTNER_PAYMENT_DECIDED',
        { paymentId, decision: input.decision, reason },
      );
      const code = sourcing.load?.code ?? payment.loadId;
      const verb = input.decision.replace('_', ' ');
      const named = payment.paymentNumber ?? payment.paymentType;
      const notice = {
        type: `partner_${payment.paymentType}.${input.decision}`,
        title: `Carrier ${payment.paymentType} ${verb} — ${code}`,
        body: `Super Admin ${verb} ${named} for ${code}${reason ? `: ${reason}` : ''}.`,
        loadId: payment.loadId,
        metadata: { paymentId, decision: input.decision, reason },
      };
      // Whoever raised it, and whoever runs the load now (they record the payment).
      await this.notifier.notifyUsers([payment.raisedBy, sourcing.trackingOwnerId], notice);
      if (input.decision === 'approved') {
        await this.notifier.notifyPermission(
          [LS_PAYABLES],
          { ...notice, title: `Ready to pay: carrier ${payment.paymentType} — ${code}` },
          actorId,
        );
      }
      return (await this.repository.partnerPayments.findOneBy({ id: paymentId }))!;
    } catch (error) {
      rethrow(error, 'Failed to decide the payment');
    }
  }

  /** Tracking (or Payables) records the approved advance as paid: the amount (default the net),
   *  NEFT/UPI/RTGS, and the UTR or the payment advice. It opens In transit for unloading. */
  async payPartnerAdvance(
    actorId: string,
    loadId: string,
    input: PartnerPayInput,
  ): Promise<LsPartnerPaymentEntity> {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      this.assertRecordsPayments(actorId, sourcing);
      const advance = await this.repository.findPartnerPayment(sourcing.id, 'advance');
      if (!advance) throw new ConflictError('Tracking has not raised the carrier advance');
      if (advance.status !== 'approved') {
        throw new ConflictError(
          advance.status === 'paid'
            ? 'The carrier advance is already paid'
            : 'The carrier advance is paid once Super Admin approves it',
        );
      }
      if (input.proofFileKey) {
        await attachPaymentProof(
          this.storageService,
          this.documents,
          actorId,
          sourcing.tenantId,
          sourcing.load,
          input.proofFileKey,
        );
      }
      const paidAmount = input.amount ?? Number(advance.netAmount);
      const paidAt = this.now();
      const result = await this.repository.partnerPayments.update(
        { id: advance.id, status: 'approved' },
        {
          status: 'paid',
          utrReference: input.utrReference ?? null,
          proofFileKey: input.proofFileKey ?? null,
          paidAmount: String(paidAmount),
          paymentMode: input.mode ?? null,
          paidBy: actorId,
          paidAt,
        },
      );
      if (!result.affected) throw new ConflictError('The payment changed — reload it');
      await this.onAdvancePaid?.(sourcing.tenantId, loadId, paidAt);
      await this.step(sourcing, actorId, 'partner_advance_paid', 'LS_PARTNER_PAID', {
        gross: Number(advance.grossAmount),
        tds: Number(advance.tdsAmount),
        net: Number(advance.netAmount),
        paidAmount,
        mode: input.mode ?? null,
        utrReference: input.utrReference ?? null,
        proofFileKey: input.proofFileKey ?? null,
      });
      // LS_N_0112 goes to the broker when Tracking taps Forward to broker (forwardAdvanceToBroker).
      await this.notifier.notifyUsers([advance.raisedBy], {
        type: 'partner_advance.paid',
        title: `Carrier advance paid — ${sourcing.load.code}`,
        body: `The carrier advance for ${sourcing.load.code} is paid ${input.utrReference ? `(UTR ${input.utrReference})` : '(payment advice attached)'}. Tap Forward to broker to send them the payment advice.`,
        loadId,
        metadata: { paymentId: advance.id, utrReference: input.utrReference ?? null },
      });
      return (await this.repository.findPartnerPayment(sourcing.id, 'advance'))!;
    } catch (error) {
      rethrow(error, 'Failed to pay the carrier advance');
    }
  }
}
