/**
 * Placement's Timeline in plain words: every step, WhatsApp message and reply as one short
 * sentence anyone on the team can read ("Loadsmart's bid of ₹50,000 sent to the shipper"),
 * never a template code, a step key or an id. The full WhatsApp text stays in the entry's data for
 * "View message". Pure — no database.
 */

export interface TimelineText {
  title: string;
  detail: string | null;
}

type Meta = Record<string, unknown>;

/** Names the sentences need: brokers by partner id, staff by user id. */
export interface TimelineNames {
  partner(id: unknown): string | null;
  staff(id: unknown): string | null;
}

const text = (title: string, detail: string | null = null): TimelineText => ({ title, detail });

/** ₹47,500 — or null when there is no amount. */
export function inr(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? `₹${Math.round(amount).toLocaleString('en-IN')}` : null;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const listLength = (value: unknown) => (Array.isArray(value) ? value.length : 0);

/** "bids_received" → "bids received". */
const words = (value: unknown) =>
  String(value ?? '')
    .replace(/[._]/g, ' ')
    .trim();

const sentence = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The fallback: the key as words ("Bidding closed"). */
export function titleOfKey(key: string): string {
  return sentence(words(key).toLowerCase());
}

function brokerOf(meta: Meta, names: TimelineNames, key = 'partnerId'): string {
  return (
    (typeof meta.partnerName === 'string' ? meta.partnerName : null) ??
    names.partner(meta[key]) ??
    'The broker'
  );
}

const joined = (...parts: (string | null | false | undefined)[]) =>
  parts.filter(Boolean).join(' · ') || null;

/** A Placement step (LOADSMART_STEP). Null hides one already said by another entry. */
const STEPS: Record<string, (meta: Meta, names: TimelineNames) => TimelineText | null> = {
  posted_on_load_board: (m) =>
    text(
      'Load posted for Placement',
      m.brokersOnLane !== undefined
        ? `${plural(Number(m.brokersOnLane), 'broker')} on this lane`
        : null,
    ),
  'load.claimed': (m, n) =>
    m.from
      ? text(`Load moved from ${n.staff(m.from) ?? 'a member'} to ${n.staff(m.to) ?? 'a member'}`)
      : text(`Claimed by ${n.staff(m.to) ?? 'a member'}`),
  'load.moved': (m, n) =>
    text(
      `Load moved from ${n.staff(m.from) ?? 'a member'} to ${n.staff(m.to) ?? 'a member'}`,
      typeof m.reason === 'string' ? words(m.reason) : null,
    ),
  'load.unclaimed_alert': () => text('Reminder: nobody has claimed this load yet'),
  requirement_sent: (m) =>
    text(
      `Rate request sent to ${plural(listLength(m.sent), 'broker')} on WhatsApp`,
      joined(
        listLength(m.failed) > 0 && `${listLength(m.failed)} not sent`,
        listLength(m.notOnWhatsapp) > 0 && `${listLength(m.notOnWhatsapp)} not on WhatsApp`,
      ),
    ),
  'rate_request.unread_30': (m) =>
    text(
      `${plural(listLength(m.partnerIds), 'broker')} haven't read the rate request in 30 minutes — call them`,
    ),
  partner_bid: (m, n) =>
    text(
      `${brokerOf(m, n)} bid ${inr(m.tripRate ?? m.rate) ?? ''}${m.source === 'call' ? ' on a call' : ' on WhatsApp'}`,
      joined(
        typeof m.vehicleNumber === 'string' && `Truck ${m.vehicleNumber}`,
        m.locked === true && 'Locked after 3 cuts',
      ),
    ),
  partner_response: (m, n) =>
    text(
      m.response === 'declined'
        ? `${brokerOf(m, n)} declined the rate request`
        : `${brokerOf(m, n)} replied to the rate request`,
    ),
  'rank.changed': (m, n) =>
    text(`${n.partner(m.lowest) ?? 'A broker'} is now the lowest at ${inr(m.rate) ?? '—'}`),
  'truck_number.asked': (m, n) => text(`Asked ${brokerOf(m, n)} for the truck number`),
  'truck.verified_by_hand': (m, n) =>
    text(
      `Truck ${String(m.truckNumber ?? '')} verified by hand (${brokerOf(m, n)})`,
      typeof m.note === 'string' ? m.note : null,
    ),
  'min_cut.set': (m) =>
    text(m.to === null ? 'Minimum cut set back to the default' : `Minimum cut set to ${inr(m.to)}`),
  broker_added: (m, n) => text(`${brokerOf(m, n)} added to the brokers`),
  broker_removed: (m, n) => text(`${brokerOf(m, n)} removed from the brokers`),
  'broker.counter_asked': (m, n) =>
    text(
      `Asked ${brokerOf(m, n)} to come down to ${inr(m.rate)} (his bid ${inr(m.currentRate)})`,
      joined(
        m.shipperPrice !== undefined && `Shipper asked ${inr(m.shipperPrice)}`,
        m.whatsapp === 'failed' && 'WhatsApp not sent — call him',
      ),
    ),
  'broker.counter_agreed': (m, n) =>
    text(
      `${brokerOf(m, n)} agreed to ${inr(m.rate)}`,
      m.channel === 'whatsapp' ? 'On WhatsApp' : 'On a call',
    ),
  'broker.counter_declined': (m, n) =>
    text(
      `${brokerOf(m, n)} declined ${inr(m.rate)}`,
      m.channel === 'whatsapp' ? 'On WhatsApp' : 'On a call',
    ),
  'offer.sent': (m, n) =>
    text(
      `Loadsmart's bid of ${inr(m.price)} sent to the shipper`,
      joined(
        `${brokerOf(m, n)} at ${inr(m.brokerRate) ?? '—'}`,
        typeof m.marginPercent === 'number' && `margin ${m.marginPercent}%`,
      ),
    ),
  // Said by "offer.sent".
  bid_sent_to_shipper: () => null,
  // Said by the shipper's ask itself (BID_COUNTERED).
  shipper_countered: () => null,
  'offer.accepted': (m) => text(`Shipper's price of ${inr(m.price)} accepted`),
  'offer.call_agreed': (m) =>
    text(`Rate agreed with the shipper on a call: ${inr(m.rate ?? m.price) ?? '—'}`),
  'offer.disputed': () => text("Shipper says he didn't agree the rate on the call"),
  'offer.price_declined': (m) => text(`Shipper's price of ${inr(m.asked)} declined`),
  'offer.rejected': () => text("Shipper rejected Loadsmart's bid"),
  bid_won: (m, n) =>
    text(
      `${brokerOf(m, n)} gets the load at ${inr(m.partnerRate)}`,
      m.shipperPrice !== undefined ? `Shipper pays ${inr(m.shipperPrice)}` : null,
    ),
  'floor.requested': (m) =>
    text(
      `${inr(m.price) ?? 'A price'} sent to Super Admin — below the margin floor`,
      typeof m.note === 'string' ? m.note : null,
    ),
  'floor.decided': (m) =>
    text(
      `Super Admin ${m.status === 'approved' || m.approved === true ? 'approved' : 'turned down'} ${inr(m.price) ?? 'the price'}`,
      typeof m.note === 'string' ? m.note : null,
    ),
  'bidding.closed': () => text('Bidding closed'),
  'bidding.extended': () => text('Bidding extended'),
  bid_window_extended: () => text('Bidding extended'),
  'bidding.reopened': () => text('Bidding reopened'),
  'reporting.changed': () => text('Reporting time changed'),
  'no_truck.prompted': () => text('Asked the shipper: no truck yet — does he still need it?'),
  'no_truck.answered': (m) =>
    text(
      m.answer === 'still_need_it'
        ? 'Shipper still needs the truck'
        : 'Shipper placed the load elsewhere',
    ),
  'driver_details.reminded': () => text('Reminded the broker to send the truck and driver details'),
  driver_named: () => text('Driver details entered'),
  'memo.sent': () => text('Load memo sent'),
  memo_rejected: () => text('Load memo rejected'),
  'truck.changed': (m) =>
    text(
      `Truck changed${typeof m.vehicleNumber === 'string' ? ` to ${m.vehicleNumber}` : ''}`,
      typeof m.reason === 'string' ? words(m.reason) : null,
    ),
  'truck.cancelled': (m) =>
    text('Truck cancelled', typeof m.reason === 'string' ? words(m.reason) : null),
  'load.lost': (m) =>
    text('Load marked lost', typeof m.reason === 'string' ? words(m.reason) : null),
  'load.edited': () => text('Load details changed by the shipper'),
};

/** Load module actions (not Placement steps). Null hides one already said by a Placement step. */
const ACTIONS: Record<
  string,
  (meta: Meta, from: string | null, to: string | null) => TimelineText | null
> = {
  LOAD_CREATED: () => text('Load created'),
  STATUS_CHANGED: (_m, from, to) =>
    text(`Load status changed to ${words(to)}`, from ? `Was ${words(from)}` : null),
  // Loadsmart's own bid is said by "offer.sent".
  BID_RECORDED: (m) =>
    m.loadsmart === true ? null : text(`Bid of ${inr(m.rate) ?? '—'} recorded`),
  BID_ACCEPTED: (m) =>
    text(
      `Shipper accepted the bid of ${inr(m.rate) ?? '—'}`,
      typeof m.vehicleNumber === 'string' ? `Truck ${m.vehicleNumber}` : null,
    ),
  BID_COUNTERED: (m) =>
    text(
      `Shipper asked for ${inr(m.counterRate) ?? '—'}`,
      m.bidRate !== undefined ? `Our bid was ${inr(m.bidRate)}` : null,
    ),
  BID_COUNTER_ANSWERED: (m) =>
    text(
      `Shipper's price of ${inr(m.rate) ?? '—'} ${m.accepted === true ? 'accepted' : 'declined'}`,
    ),
  BID_REJECTED: (m) => text('Bid rejected', typeof m.reason === 'string' ? words(m.reason) : null),
  DRIVER_NAMED: () => text('Driver details entered'),
  MEMO_SENT: () => text('Load memo sent'),
  MEMO_ACCEPTED: () => text('Load memo accepted'),
  MEMO_WITHDRAWN: () => text('Load memo withdrawn'),
  MEMO_REJECTED: () => text('Load memo rejected'),
  MEMO_RESEND_REQUESTED: () => text('A new load memo was asked for'),
  MEMO_TRUCK_UNAVAILABLE: () => text('Broker says the truck is not available'),
  CHECKS_RERUN: () => text('Truck and driver checks run again'),
  TRUCK_VERIFIED_MANUALLY: () => text('Truck verified by hand'),
  DRIVER_VERIFIED_MANUALLY: () => text("Driver's licence verified by hand"),
  TRUCK_CANCELLED: () => text('Truck cancelled'),
  LOAD_CANCELLED: () => text('Load cancelled'),
  LOAD_CANCEL_REQUESTED: () => text('Shipper asked to cancel the load'),
  LOAD_CANCEL_REJECTED: () => text('Cancel request turned down'),
  LOAD_EDITED: () => text('Load details changed'),
  CALL_LOGGED: () => text('Call logged'),
};

/** One load activity row as a sentence; null when another entry already says it. */
export function activityText(
  action: string,
  step: string | null,
  meta: Meta | null,
  fromValue: string | null,
  toValue: string | null,
  names: TimelineNames,
): TimelineText | null {
  const m = meta ?? {};
  if (action === 'LOADSMART_STEP') {
    const key = step ?? '';
    const build = STEPS[key];
    return build ? build(m, names) : text(titleOfKey(key || 'Placement step'));
  }
  const build = ACTIONS[action];
  return build ? build(m, fromValue, toValue) : text(titleOfKey(action));
}

/** What each WhatsApp message did, for the person it went to. */
const MESSAGES: Record<string, (to: string) => string> = {
  LS_N_0105: (to) => `Rate request sent to ${to}`,
  BID_T5: (to) => `Told ${to} someone bid lower`,
  BID_T8: (to) => `Sent ${to} the rate noted on the call`,
  PLC_01: (to) => `Asked ${to} for the truck number`,
  PLC_03: (to) => `Told ${to} bidding was extended`,
  PLC_04: (to) => `Told ${to} the load details changed`,
  PLC_05: (to) => `Asked ${to} to take a lower rate`,
  LS_N_0067: (to) => `Loadsmart's bid sent to ${to}`,
  LS_N_0068: (to) => `Told ${to} the bid is accepted, load memo next`,
  LS_N_0069: (to) => `Load memo sent to ${to}`,
  LS_N_0070: (to) => `Told ${to} the load memo timed out`,
  LS_N_0107: (to) => `Told ${to} the load is theirs and asked for the truck and driver details`,
  LS_N_0108: (to) => `Told ${to} the truck failed the Vahan check`,
  LS_N_0110: (to) => `Sent ${to} the rate confirmation`,
  LS_N_0119: (to) => `New load sent to ${to}`,
  LS_N_0120: (to) => `Load offered to ${to}`,
  LS_N_0120_V2: (to) => `Load offered to ${to}`,
  BROKER_LOAD_REQUEST: (to) => `Load offered to ${to}`,
  TRANSPORTER_LOAD_REQUEST: (to) => `Load offered to ${to}`,
  LS_N_0137: (to) => `Told ${to} the rate agreed on the call`,
  LS_N_0138: (to) => `Asked ${to}: no truck yet — does he still need it?`,
  MEMO_01: (to) => `Asked ${to} if the truck is still free`,
};

/** The message's own heading ("*Load updated*" → "Load updated"), for a message we have no
 *  sentence for. */
function headingOf(rendered: string | null): string | null {
  if (!rendered) return null;
  const bold = /\*([^*\n]{3,80})\*/.exec(rendered)?.[1];
  const line = bold ?? rendered.split('\n').find((row) => row.trim()) ?? '';
  const clean = line.replace(/[^\p{L}\p{N}\s₹.,:?!'’()/-]/gu, '').trim();
  if (!clean) return null;
  return clean.length > 70 ? `${clean.slice(0, 67)}…` : clean;
}

/** One WhatsApp message as a sentence — what it did, not whether the provider sent it. */
export function messageText(
  templateKey: string | null,
  recipient: string,
  rendered: string | null,
): TimelineText {
  const build = templateKey ? MESSAGES[templateKey] : undefined;
  const heading = headingOf(rendered);
  const title = build
    ? build(recipient)
    : heading
      ? `WhatsApp to ${recipient}: ${heading}`
      : `WhatsApp to ${recipient}`;
  return text(title);
}

const CALL_OUTCOME_WORDS: Record<string, string> = {
  picked_up: 'picked up',
  rate_agreed: 'rate agreed',
  no_change: 'no change in rate',
  not_interested: 'not interested',
  no_answer: 'no answer',
  busy: 'busy',
  switched_off: 'switched off',
  wrong_number: 'wrong number',
  revised_rate: 'agreed a revised rate',
  accepted_our_bid: 'accepted our bid',
  rejected_our_bid: 'rejected our bid',
};

/** "Call with Doon Valley Transport: rate agreed" and what was said. */
export function callText(
  who: string,
  outcome: string,
  rate: string | null,
  truckNumber: string | null,
  note: string | null,
): TimelineText {
  return text(
    `Call with ${who}: ${CALL_OUTCOME_WORDS[outcome] ?? words(outcome)}`,
    joined(rate !== null && `Rate ${inr(rate)}`, truckNumber && `Truck ${truckNumber}`, note),
  );
}
