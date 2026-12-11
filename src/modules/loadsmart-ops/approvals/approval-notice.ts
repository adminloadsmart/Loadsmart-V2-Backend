import type { StaffNotice } from '../ls-staff-notifier';
import { APPROVAL_LABELS, APPROVAL_REMINDER_TYPE_SUFFIX } from './approval-notice.constants';
import type { ApprovalNoticeInput } from './approval-notice.interface';

const rupees = (amount: string | number): string =>
  `₹${Number(amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * The bell notification for something waiting for Super Admin: the load, what it is, how much and
 * who raised it. `metadata.kind` and the ids tell the console which page to open.
 */
export function approvalNotice(input: ApprovalNoticeInput): StaffNotice {
  const label = APPROVAL_LABELS[input.kind];
  const who = input.raisedByName ? ` raised by ${input.raisedByName}` : '';
  const sentence = `${label} of ${rupees(input.amount)} on ${input.loadCode}${who} is waiting for Super Admin.`;
  return {
    type: input.reminder ? `${input.type}${APPROVAL_REMINDER_TYPE_SUFFIX}` : input.type,
    title: `${input.reminder ? 'Still waiting: ' : ''}${label} to approve — ${input.loadCode}`,
    body: input.detail ? `${sentence} ${input.detail}` : sentence,
    loadId: input.loadId,
    metadata: {
      ...input.refs,
      kind: input.kind,
      amount: Number(input.amount),
      raisedBy: input.raisedByName,
      ...(input.reminder ? { reminder: true } : {}),
    },
  };
}
