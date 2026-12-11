/**
 * Placement console v2 (spec 30 Nov 2026, "Placement states and queue buckets"): Placement's own
 * status on a Loadsmart load, separate from the 13 load stages. Each status maps to one queue
 * bucket and one next-step button. Pure — unit-tested in placement-status.test.ts.
 */

export const PLACEMENT_STATUSES = [
  'to_send',
  'no_broker_matched',
  'collecting_bids',
  'with_shipper',
  'shipper_negotiating',
  'floor_approval_pending',
  'truck_and_driver',
  'memo_sent',
  'memo_expired',
  'memo_accepted',
  'lost',
  'cancelled',
] as const;
export type PlacementStatus = (typeof PLACEMENT_STATUSES)[number];

/** Statuses Placement is still working: everything before the memo is accepted, lost or cancelled. */
export const ACTIVE_PLACEMENT_STATUSES: readonly PlacementStatus[] = PLACEMENT_STATUSES.filter(
  (status) => !['memo_accepted', 'lost', 'cancelled'].includes(status),
);

export function isActivePlacementStatus(status: PlacementStatus): boolean {
  return ACTIVE_PLACEMENT_STATUSES.includes(status);
}

/** Bidding closed before any broker bid came in: nothing left to work unless bidding is extended,
 *  so the load leaves the active lists and counts (its status tab still lists it). */
export function biddingLapsed(
  status: PlacementStatus,
  biddingClosesAt: Date | null,
  bidCount: number,
  now: Date,
): boolean {
  return (
    ['to_send', 'no_broker_matched', 'collecting_bids'].includes(status) &&
    bidCount === 0 &&
    biddingClosesAt !== null &&
    biddingClosesAt <= now
  );
}

/** The queue's three views (handover doc §3.1, §6.1): New loads (nobody has claimed them), My loads
 *  (claimed by me, with the status filters) and All loads (everyone's, read for members). */
export const QUEUE_VIEWS = ['new', 'mine', 'all'] as const;
export type QueueView = (typeof QUEUE_VIEWS)[number];

/** The queue's status tabs, in work order ("All active" first). */
export const QUEUE_TABS = [
  'all_active',
  'to_send',
  'collecting_bids',
  'with_shipper',
  'truck_and_driver',
  'memo_sent',
  'no_broker_matched',
  'memo_accepted',
  'lost',
] as const;
export type QueueTab = (typeof QUEUE_TABS)[number];

/** The one bucket each status sits in. */
export type QueueBucket = Exclude<QueueTab, 'all_active'>;

const BUCKET_OF: Record<PlacementStatus, QueueBucket> = {
  to_send: 'to_send',
  no_broker_matched: 'no_broker_matched',
  collecting_bids: 'collecting_bids',
  with_shipper: 'with_shipper',
  shipper_negotiating: 'with_shipper',
  floor_approval_pending: 'with_shipper',
  truck_and_driver: 'truck_and_driver',
  memo_sent: 'memo_sent',
  memo_expired: 'memo_sent',
  memo_accepted: 'memo_accepted',
  lost: 'lost',
  cancelled: 'lost',
};

export function bucketOf(status: PlacementStatus): QueueBucket {
  return BUCKET_OF[status];
}

/** The load page's tabs — where a next-step button lands. */
export const LOAD_PAGE_TABS = [
  'brokers_and_bids',
  'shipper_bid',
  'truck_and_driver',
  'load_memo',
  'timeline',
] as const;
export type LoadPageTab = (typeof LOAD_PAGE_TABS)[number];

export const NEXT_STEP_ACTIONS = [
  'send_rate_request',
  'search_brokers',
  'send_to_shipper',
  'call_brokers',
  'review_bids',
  'call_shipper',
  'await_approval',
  'remind_broker',
  'enter_driver',
  'send_memo',
  'await_shipper',
] as const;
export type NextStepAction = (typeof NEXT_STEP_ACTIONS)[number];

export interface NextStep {
  action: NextStepAction;
  tab: LoadPageTab;
  /** Brokers to call, for `call_brokers`. */
  count?: number;
  /** A waiting state: shown on the row, nothing to press. */
  passive?: boolean;
}

export interface NextStepFacts {
  /** A broker bid with a Vahan-cleared truck exists. */
  clearedBidExists: boolean;
  /** Brokers on the call list (not opted in, or rate request unread 30 min). */
  toCall: number;
  /** The broker has sent the driver details (or Placement entered them). */
  driverEntered: boolean;
}

/** "Each status maps to one queue bucket and one next-step button." Null: nothing to do (the load
 *  is with Tracking, or closed). */
export function nextStep(status: PlacementStatus, facts: NextStepFacts): NextStep | null {
  switch (status) {
    case 'to_send':
      return { action: 'send_rate_request', tab: 'brokers_and_bids' };
    case 'no_broker_matched':
      return { action: 'search_brokers', tab: 'brokers_and_bids' };
    case 'collecting_bids':
      if (facts.clearedBidExists) return { action: 'send_to_shipper', tab: 'brokers_and_bids' };
      if (facts.toCall > 0) {
        return { action: 'call_brokers', tab: 'brokers_and_bids', count: facts.toCall };
      }
      return { action: 'review_bids', tab: 'brokers_and_bids' };
    case 'with_shipper':
    case 'shipper_negotiating':
      return { action: 'call_shipper', tab: 'shipper_bid' };
    case 'floor_approval_pending':
      return { action: 'await_approval', tab: 'shipper_bid', passive: true };
    case 'truck_and_driver':
      // "Send load memo" once the driver is in; until then "Enter driver".
      return facts.driverEntered
        ? { action: 'send_memo', tab: 'truck_and_driver' }
        : { action: 'enter_driver', tab: 'truck_and_driver' };
    case 'memo_sent':
      return { action: 'call_shipper', tab: 'load_memo' };
    case 'memo_expired':
      return { action: 'await_shipper', tab: 'load_memo', passive: true };
    default:
      return null;
  }
}

/** Every move the spec allows. A move not listed here is a bug in the caller. */
const TRANSITIONS: Record<PlacementStatus, readonly PlacementStatus[]> = {
  to_send: ['no_broker_matched', 'collecting_bids', 'lost', 'cancelled'],
  no_broker_matched: ['to_send', 'collecting_bids', 'lost', 'cancelled'],
  collecting_bids: [
    'collecting_bids',
    'with_shipper',
    'floor_approval_pending',
    'truck_and_driver',
    'lost',
    'cancelled',
  ],
  with_shipper: [
    'with_shipper',
    'shipper_negotiating',
    'floor_approval_pending',
    'truck_and_driver',
    'collecting_bids',
    'lost',
    'cancelled',
  ],
  shipper_negotiating: [
    'with_shipper',
    'floor_approval_pending',
    'truck_and_driver',
    'collecting_bids',
    'lost',
    'cancelled',
  ],
  floor_approval_pending: [
    'with_shipper',
    'shipper_negotiating',
    'truck_and_driver',
    'collecting_bids',
    'lost',
    'cancelled',
  ],
  truck_and_driver: ['memo_sent', 'collecting_bids', 'lost', 'cancelled'],
  memo_sent: [
    'memo_sent',
    'memo_accepted',
    'memo_expired',
    'truck_and_driver',
    'collecting_bids',
    'lost',
    'cancelled',
  ],
  memo_expired: ['memo_sent', 'memo_accepted', 'collecting_bids', 'lost', 'cancelled'],
  // Truck cancelled after acceptance: the same broker sends another truck, or back to Created.
  memo_accepted: ['truck_and_driver', 'to_send', 'cancelled'],
  lost: [],
  cancelled: [],
};

export function canMovePlacement(from: PlacementStatus, to: PlacementStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * The status the queue shows. Until the memo flow writes its own statuses (phase 3), the memo's
 * live state is laid over a load waiting on truck and driver; a status the memo flow already wrote
 * is left as is.
 */
export function effectivePlacementStatus(
  stored: PlacementStatus,
  memo: 'not_sent' | 'sent' | 'expired' | 'accepted',
): PlacementStatus {
  if (stored === 'lost' || stored === 'cancelled') return stored;
  if (memo === 'accepted') return 'memo_accepted';
  if (stored === 'truck_and_driver' || stored === 'memo_sent' || stored === 'memo_expired') {
    if (memo === 'sent') return 'memo_sent';
    if (memo === 'expired') return 'memo_expired';
  }
  return stored;
}

// --- Clocks --------------------------------------------------------------------------------------

export const COUNTDOWN_AMBER_MS = 60 * 60 * 1000;
export const COUNTDOWN_RED_MS = 15 * 60 * 1000;

export type CountdownTone = 'normal' | 'amber' | 'red' | 'passed';

/** "Amber at 60 minutes left, red at 15 minutes left. Applies to both clocks." */
export function countdownTone(at: Date | null, now: Date): CountdownTone | null {
  if (!at) return null;
  const left = at.getTime() - now.getTime();
  if (left <= 0) return 'passed';
  if (left <= COUNTDOWN_RED_MS) return 'red';
  if (left <= COUNTDOWN_AMBER_MS) return 'amber';
  return 'normal';
}

// --- Action strip --------------------------------------------------------------------------------

export const ACTION_COUNTS = [
  'reporting_soon_no_bid',
  'waiting_on_you',
  'memo_expiring',
  'unclaimed',
] as const;
export type ActionCount = (typeof ACTION_COUNTS)[number];

const REPORTING_SOON_MS = 4 * 60 * 60 * 1000;
const MEMO_EXPIRING_MS = 40 * 60 * 1000;

/** Statuses where no Loadsmart bid is with the shipper. */
const NO_BID_AT_SHIPPER: readonly PlacementStatus[] = [
  'to_send',
  'no_broker_matched',
  'collecting_bids',
  'floor_approval_pending',
];

export interface ActionFacts {
  status: PlacementStatus;
  ownerId: string | null;
  reportingAt: Date | null;
  /** A broker bid whose truck cleared Vahan — one Placement can send to the shipper now. */
  clearedBidExists: boolean;
  /** The open memo's expiry, while one is out. */
  memoExpiresAt: Date | null;
}

/** "Four action counts … They count things a member must act on, not activity." Which of the four
 *  a load counts towards (none, for a load that's done). */
export function actionCountsOf(facts: ActionFacts, now: Date): ActionCount[] {
  if (!isActivePlacementStatus(facts.status)) return [];
  const counts: ActionCount[] = [];
  if (
    facts.reportingAt &&
    facts.reportingAt.getTime() - now.getTime() <= REPORTING_SOON_MS &&
    NO_BID_AT_SHIPPER.includes(facts.status)
  ) {
    counts.push('reporting_soon_no_bid');
  }
  if (
    (facts.status === 'collecting_bids' && facts.clearedBidExists) ||
    facts.status === 'shipper_negotiating'
  ) {
    counts.push('waiting_on_you');
  }
  if (
    facts.status === 'memo_sent' &&
    facts.memoExpiresAt &&
    facts.memoExpiresAt.getTime() - now.getTime() <= MEMO_EXPIRING_MS
  ) {
    counts.push('memo_expiring');
  }
  if (!facts.ownerId) counts.push('unclaimed');
  return counts;
}

/** "A red marker on the row edge when reporting is within 4 h and no Loadsmart bid is with the
 *  shipper." */
export function atRisk(facts: ActionFacts, now: Date): boolean {
  return actionCountsOf(facts, now).includes('reporting_soon_no_bid');
}

/** "Default sort: reporting time, soonest first. Ties by bidding close." Loads with no reporting
 *  time go last. */
export function compareQueueRows(
  a: { reportingAt: Date | null; biddingClosesAt: Date | null },
  b: { reportingAt: Date | null; biddingClosesAt: Date | null },
): number {
  const time = (date: Date | null) => date?.getTime() ?? Number.POSITIVE_INFINITY;
  return (
    time(a.reportingAt) - time(b.reportingAt) || time(a.biddingClosesAt) - time(b.biddingClosesAt)
  );
}

// --- Ownership -----------------------------------------------------------------------------------

/** "Move load" reasons (ADM-PLC-030). Other needs a note. */
export const MOVE_LOAD_REASONS = [
  'balancing_workload',
  'member_on_leave',
  'shipper_relationship',
  'other',
] as const;
export type MoveLoadReason = (typeof MOVE_LOAD_REASONS)[number];

// --- Stepper -------------------------------------------------------------------------------------

/** "Send requirement → Collect bids → Bid with shipper → Truck and driver → Load memo → Accepted." */
export const PLACEMENT_STEPS = [
  'send_requirement',
  'collect_bids',
  'bid_with_shipper',
  'truck_and_driver',
  'load_memo',
  'accepted',
] as const;
export type PlacementStep = (typeof PLACEMENT_STEPS)[number];

export type StepState = 'done' | 'current' | 'to_come' | 'failed';

const STEP_OF: Record<PlacementStatus, number> = {
  to_send: 0,
  no_broker_matched: 0,
  collecting_bids: 1,
  with_shipper: 2,
  shipper_negotiating: 2,
  floor_approval_pending: 2,
  truck_and_driver: 3,
  memo_sent: 4,
  memo_expired: 4,
  memo_accepted: 5,
  lost: -1,
  cancelled: -1,
};

/** Where each step stands. A lost or cancelled load shows a cross on the step it stopped at
 *  (`stoppedAt`: the status it had before, when known; else the first step not done). The
 *  accepted step is done, not current, once the memo is accepted. */
export function stepStates(
  status: PlacementStatus,
  stoppedAt: PlacementStatus | null = null,
): StepState[] {
  if (status === 'lost' || status === 'cancelled') {
    const at = stoppedAt && STEP_OF[stoppedAt] >= 0 ? STEP_OF[stoppedAt] : 0;
    return PLACEMENT_STEPS.map((_, index) =>
      index < at ? 'done' : index === at ? 'failed' : 'to_come',
    );
  }
  const current = STEP_OF[status];
  return PLACEMENT_STEPS.map((_, index) => {
    if (index < current) return 'done';
    if (index === current) return status === 'memo_accepted' ? 'done' : 'current';
    return 'to_come';
  });
}
