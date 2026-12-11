import type { APPROVAL_KINDS } from './approval-notice.constants';

export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

/** What the bell notification of an approval is built from. */
export interface ApprovalNoticeInput {
  kind: ApprovalKind;
  /** The notification type the ops inbox keeps (a reminder adds `.reminder`). */
  type: string;
  loadId: string;
  loadCode: string;
  /** Rupees: the advance or balance net, the price below the floor, or the charge. */
  amount: string | number;
  /** Who raised it; null when unknown. */
  raisedByName: string | null;
  /** Extra detail after the first sentence (a remark, the margin). */
  detail?: string;
  /** Ids the screen opens it by (paymentId, requestId, approvalId, chargeId…). */
  refs: Record<string, unknown>;
  reminder?: boolean;
}

/** One approval still waiting, as the reminder sweep sees it. */
export interface PendingApproval {
  kind: ApprovalKind;
  /** The request's own id — a reminder goes once per kind and id. */
  refId: string;
  type: string;
  loadId: string;
  amount: string | number;
  raisedBy: string | null;
  detail?: string;
  refs: Record<string, unknown>;
  /** Who decides it. */
  permissionKeys: string[];
}

/** What a service calls the moment something is raised for Super Admin. */
export interface ApprovalReminderScheduler {
  /** Queues the one reminder, for APPROVAL_REMINDER_AFTER_MS from now. Never throws. */
  schedule(kind: ApprovalKind, refId: string): Promise<void>;
}

/** The delayed job: the request to look at again when its time is up. */
export interface ApprovalReminderJob {
  kind: ApprovalKind;
  refId: string;
}
