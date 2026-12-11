import { DataSource } from 'typeorm';
import {
  LS_MONEY_APPROVE,
  LS_PAYABLES,
  LS_SETTINGS_MANAGE,
} from '../../../shared/constants/permissions';
import type { JobQueue } from '../../../jobs/queue-registry';
import { LoadEntity } from '../../loads/entities/load.entity';
import { LsFloorApprovalEntity } from '../entities/ls-floor-approval.entity';
import { LsStaffNotifier } from '../ls-staff-notifier';
import { LoadsmartRepository } from '../loadsmart.repository';
import { approvalNotice } from './approval-notice';
import {
  APPROVAL_REMINDER_AFTER_MS,
  APPROVAL_REMINDER_JOB,
  approvalReminderJobId,
} from './approval-notice.constants';
import type {
  ApprovalKind,
  ApprovalReminderJob,
  ApprovalReminderScheduler,
  PendingApproval,
} from './approval-notice.interface';

/**
 * One reminder (in the bell) for a request still waiting for Super Admin 30 minutes after it was
 * raised: a carrier advance, a carrier balance, a price below the margin floor or a charge the
 * shipper approved. A delayed job is queued when the request is raised (one per request); when it
 * fires, the request is looked at again and the reminder goes only if it is still waiting. It goes
 * to the same people as the first notification. Never throws.
 */
export class LsApprovalReminderService implements ApprovalReminderScheduler {
  constructor(
    private readonly repository: LoadsmartRepository,
    private readonly dataSource: DataSource,
    private readonly staffNotifier: LsStaffNotifier,
    private readonly queue: JobQueue,
  ) {}

  async schedule(kind: ApprovalKind, refId: string): Promise<void> {
    try {
      const job: ApprovalReminderJob = { kind, refId };
      await this.queue.enqueue(APPROVAL_REMINDER_JOB, job, {
        delay: APPROVAL_REMINDER_AFTER_MS,
        jobId: approvalReminderJobId(kind, refId),
      });
    } catch (error) {
      console.warn(`Approval reminder for ${kind} ${refId} was not queued`, error);
    }
  }

  /** The job: reminds Super Admin when the request is still waiting. */
  async remind(job: ApprovalReminderJob): Promise<void> {
    try {
      const approval = await this.pending(job.kind, job.refId);
      if (!approval) return;
      const [names, loads] = await Promise.all([
        this.repository.staffNames(approval.raisedBy ? [approval.raisedBy] : []),
        this.dataSource.getRepository(LoadEntity).findOne({
          where: { id: approval.loadId },
          select: { id: true, code: true },
        }),
      ]);
      await this.staffNotifier.notifyPermission(
        approval.permissionKeys,
        approvalNotice({
          kind: approval.kind,
          type: approval.type,
          loadId: approval.loadId,
          loadCode: loads?.code ?? approval.loadId,
          amount: approval.amount,
          raisedByName: approval.raisedBy ? (names.get(approval.raisedBy) ?? null) : null,
          ...(approval.detail ? { detail: approval.detail } : {}),
          refs: approval.refs,
          reminder: true,
        }),
      );
    } catch (error) {
      console.warn(`Approval reminder for ${job.kind} ${job.refId} failed`, error);
    }
  }

  /** The request as it stands now, or null once it has been decided (or withdrawn). */
  private async pending(kind: ApprovalKind, refId: string): Promise<PendingApproval | null> {
    switch (kind) {
      case 'advance': {
        const payment = await this.repository.partnerPayments.findOneBy({ id: refId });
        if (!payment || payment.status !== 'raised') return null;
        return {
          kind,
          refId,
          type: 'partner_advance.raised',
          loadId: payment.loadId,
          amount: payment.netAmount,
          raisedBy: payment.raisedBy,
          refs: { paymentId: payment.id },
          permissionKeys: [LS_PAYABLES, LS_MONEY_APPROVE],
        };
      }
      case 'balance': {
        const request = await this.repository.balanceRequests.findOneBy({ id: refId });
        if (!request || request.status !== 'pending') return null;
        return {
          kind,
          refId,
          type: 'balance_request.raised',
          loadId: request.loadId,
          amount: request.netAmount,
          raisedBy: request.raisedBy,
          refs: { requestId: request.id },
          permissionKeys: [LS_MONEY_APPROVE],
        };
      }
      case 'low_margin': {
        const approval = await this.dataSource
          .getRepository(LsFloorApprovalEntity)
          .findOneBy({ id: refId });
        if (!approval || approval.status !== 'pending') return null;
        return {
          kind,
          refId,
          type: 'placement.floor_approval_requested',
          loadId: approval.loadId,
          amount: approval.price,
          raisedBy: approval.requestedBy,
          refs: { sourcingId: approval.sourcingId, approvalId: approval.id },
          permissionKeys: [LS_SETTINGS_MANAGE],
        };
      }
      case 'charge': {
        const charge = await this.repository.charges.findOneBy({ id: refId });
        if (!charge || charge.status !== 'pending_admin') return null;
        return {
          kind,
          refId,
          type: 'charge.pending_admin',
          loadId: charge.loadId,
          amount: charge.amount,
          raisedBy: charge.raisedBy,
          refs: { chargeId: charge.id },
          permissionKeys: [LS_MONEY_APPROVE],
        };
      }
    }
  }
}
