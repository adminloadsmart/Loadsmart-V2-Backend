/** What waits for Super Admin's approval: Tracking's carrier advance, Payables' carrier balance,
 *  a price Placement set below the margin floor, and a charge the shipper has approved. */
export const APPROVAL_KINDS = ['advance', 'balance', 'low_margin', 'charge'] as const;

/** A request still waiting after this long gets one reminder (user, 11 Dec). */
export const APPROVAL_REMINDER_AFTER_MS = 30 * 60 * 1000;

/** What the bell says for each kind. */
export const APPROVAL_LABELS: Record<(typeof APPROVAL_KINDS)[number], string> = {
  advance: 'Carrier advance',
  balance: 'Carrier balance',
  low_margin: 'Price below the margin floor',
  charge: 'Charge',
};

/** The queue and job of the delayed reminder. */
export const APPROVAL_REMINDERS_QUEUE = 'approval-reminders';
export const APPROVAL_REMINDER_JOB = 'approval.remind';

/** A reminder's job id: one per request, so raising twice never queues two. */
export const approvalReminderJobId = (kind: string, refId: string): string =>
  `approval-reminder-${kind}-${refId}`;

/** Every reminder notification type ends with this. */
export const APPROVAL_REMINDER_TYPE_SUFFIX = '.reminder';
