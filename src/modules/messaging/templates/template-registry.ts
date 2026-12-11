import {
  MessageIntent,
  MessageRecipientKind,
  OfferAction,
  OutboundMessageKind,
} from '../messaging.types';

/**
 * The load-flow WhatsApp templates of today's tasks 7 and 8, keyed by their id in the load-flow
 * notification catalog (LS_N_…; "Load flow notifications" sheet). Wording, tokens and buttons are
 * the catalog's. Each key maps to its approved MSG91 template name through env
 * (MSG91_WHATSAPP_TEMPLATE_<KEY>).
 *
 * In MSG91 these templates are created with {{var1}}, {{var2}}… (no underscore, unlike the older
 * notification templates' {{var_1}}) in the order of `variables` below; one marked
 * `catalogParameterNames` uses the catalog tokens themselves ({{from_area}}…). The send must use
 * the same names (msg91ParameterNamesOf) or Meta rejects it: "Parameter name is missing".
 * msg91BodyOf gives the body to create. All are Utility templates; at most 3 buttons; a body never
 * starts or ends with a variable (MSG91 / Meta reject those).
 */

/** A template button. A quick reply with `action` is acted on when tapped (the reply router reads
 *  the tapped message and this title); one without is shown but not handled yet; `url` buttons
 *  open a link. A URL button with `urlVariable` has a dynamic link: the template's URL ends in
 *  {{1}} and the send fills it with that variable's value (load_uuid → the load's id). One
 *  without `urlVariable` has a static link and is sent with no button parameter. A `flow` button
 *  opens a WhatsApp Flow form (published in WhatsApp Manager); its submit comes back as a
 *  flow_reply on the tapped message, routed by `action`.
 */
export interface TemplateButton {
  title: string;
  action?: OfferAction;
  url?: boolean;
  urlVariable?: string;
  flow?: boolean;
}

export interface TemplateDefinition {
  audience: MessageRecipientKind[];
  intent: MessageIntent;
  category: 'UTILITY' | 'MARKETING';
  /** What a reply to this template answers (drives the reply router). */
  kind: OutboundMessageKind;
  /** Catalog tokens in template order: {{var1}} = variables[0], and so on. */
  variables: readonly string[];
  /** The approved MSG91 template names its placeholders after these tokens ({{from_area}})
   *  instead of {{var1}}, {{var2}}… */
  catalogParameterNames?: boolean;
  /** The catalog wording, with {{token}} placeholders. */
  body: string;
  buttons?: readonly TemplateButton[];
  headerDocument?: boolean;
  /** The template's header is an image (LS_N_0126's _img version). */
  headerImage?: boolean;
  /** A shipper message that may go on WhatsApp before the load memo (an exception to the "no
   *  WhatsApp to the shipper before the memo" rule). Only LS_N_0104 (user, 2 Dec), LS_N_0067 and
   *  LS_N_0103 (user, 8 Dec: they override the 23 Nov hold). The memo (LS_N_0069) is otherwise the
   *  shipper's first WhatsApp. */
  sendsBeforeMemo?: boolean;
  /** The approved template to send instead while this one isn't approved yet: no MSG91 name for
   *  it, or MSG91 / Meta answers that the template isn't available (a v2 waiting on approval). The
   *  fallback's variables must be a subset of this one's. */
  fallbackTemplateKey?: string;
}

const BROKER: MessageRecipientKind[] = ['partner'];
/** LS_N_0126's variables, the same in its three versions. */
const PAYMENT_RECORDED_VARIABLES = ['lr_no', 'shipper_name', 'vehicle_no', 'amount', 'utr'];
/** LS_N_0126's body; only the last line differs between the versions. */
function paymentRecordedBody(lastLine: string): string {
  return (
    '💸 *Payment recorded*\n\n' +
    '🧾 LR: *{{lr_no}}*\n' +
    '🏢 By: {{shipper_name}}\n' +
    '🚛 Truck: {{vehicle_no}}\n' +
    '💰 Amount: *₹{{amount}}*\n' +
    '🔢 UTR: {{utr}}\n\n' +
    lastLine
  );
}
const TRANSPORTER: MessageRecipientKind[] = ['transporter'];
const OFFER_REPLIES = [
  { title: 'Accept', action: 'accept' },
  { title: 'Negotiate', action: 'negotiate' },
  { title: 'Reject', action: 'reject' },
] as const satisfies readonly TemplateButton[];
// LS_N_0120 (load-flow spec §13): Accept opens ls_truck_form (the truck number); Reject stays a
// quick reply.
const TRUCK_NEEDED_BUTTONS = [
  { title: 'Accept', action: 'accept', flow: true },
  { title: 'Reject', action: 'reject' },
] as const satisfies readonly TemplateButton[];
// Set-price load requests: a template takes one Flow button, so only Accept opens a form.
const SET_PRICE_BUTTONS = [
  { title: 'Accept', action: 'accept', flow: true },
  { title: 'Negotiate', action: 'negotiate' },
  { title: 'Reject', action: 'reject' },
] as const satisfies readonly TemplateButton[];
// LS_N_0105 (load-flow spec §13): Give rate opens ls_rate_form; Reject stays a quick reply.
const RATE_REQUEST_BUTTONS = [
  { title: 'Give rate', action: 'give_rate', flow: true },
  { title: 'Reject', action: 'reject' },
] as const satisfies readonly TemplateButton[];

export const TEMPLATE_REGISTRY = {
  // ---- Task 7: requirement, quotes, indent, memo
  // LS_N_0105 — rate request for an ask-for-quotes load (load-flow spec §13; MSG91
  // ls_n_0105_rate_request_lane, named parameters). It replaced LS_N_0106. No rate, no shipper
  // name and no load id in the text; the reply is matched by the tapped message.
  LS_N_0105: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['from_address', 'to_address', 'truck_type', 'reporting_time', 'close_time'],
    catalogParameterNames: true,
    body:
      '📋 *Rate request for your lane*\n\n' +
      'As per your lane preferences with Loadsmart, here are the load details:\n\n' +
      '📍 From: {{from_address}}\n' +
      '🟢 To: {{to_address}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '⏳ Bidding closes: *{{close_time}}*\n\n' +
      'Tap Give rate to send your rate.',
    buttons: RATE_REQUEST_BUTTONS,
  },
  // v2 (artifact 28 Nov): adds goods, ODC, the delivery time or slot and the shipper's note. MSG91
  // ls_n_0105_rate_request_lane_v2 — sent first; while it isn't approved the send goes out as v1
  // (spec C21).
  LS_N_0105_V2: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: [
      'from_address',
      'to_address',
      'truck_type',
      'commodity',
      'packaging',
      'odc',
      'reporting_time',
      'delivery_slot',
      'close_time',
      'note',
    ],
    catalogParameterNames: true,
    body:
      '📋 *Rate request for your lane*\n\n' +
      'As per your lane preferences with Loadsmart, here are the load details:\n\n' +
      '📍 From: {{from_address}}\n' +
      '🟢 To: {{to_address}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '📦 Goods: {{commodity}}, {{packaging}}\n' +
      '📏 ODC: *{{odc}}*\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '⏰ Delivery: {{delivery_slot}}\n' +
      '⏳ Bidding closes: *{{close_time}}*\n' +
      '📝 Note: {{note}}\n\n' +
      'Tap Give rate to send your rate.',
    buttons: RATE_REQUEST_BUTTONS,
    fallbackTemplateKey: 'LS_N_0105',
  },
  // BID-T1 (artifact 28 Nov) — rate request to the shipper's own transporters on an ask-for-quotes
  // market load. v1 `bid_t1_rate_request_own` is the approved one; v2 adds goods, ODC and the
  // shipper's note. Give rate opens ls_rate_form; Reject stays a quick reply. Replaces
  // LS_N_0119_QUOTE. ⚠️ v1's exact approved wording is not in the artifact: it is v2 without the
  // goods, ODC and note lines — check it against MSG91.
  BID_T1: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: [
      'shipper_name',
      'load_ref',
      'from_address',
      'to_address',
      'truck_type',
      'reporting_time',
      'delivery_slot',
      'close_time',
    ],
    catalogParameterNames: true,
    body:
      '📋 *Rate request from {{shipper_name}}*\n\n' +
      'Your customer has asked for your rate on this load. Ref: {{load_ref}}\n\n' +
      '📍 From: {{from_address}}\n' +
      '🟢 To: {{to_address}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '⏰ Delivery: {{delivery_slot}}\n' +
      '⏳ Bidding closes: *{{close_time}}*\n\n' +
      'Tap Give rate to send your rate.',
    buttons: RATE_REQUEST_BUTTONS,
  },
  BID_T1_V2: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: [
      'shipper_name',
      'load_ref',
      'from_address',
      'to_address',
      'truck_type',
      'commodity',
      'packaging',
      'odc',
      'reporting_time',
      'delivery_slot',
      'close_time',
      'note',
    ],
    catalogParameterNames: true,
    body:
      '📋 *Rate request from {{shipper_name}}*\n\n' +
      'Your customer has asked for your rate on this load. Ref: {{load_ref}}\n\n' +
      '📍 From: {{from_address}}\n' +
      '🟢 To: {{to_address}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '📦 Goods: {{commodity}}, {{packaging}}\n' +
      '📏 ODC: *{{odc}}*\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '⏰ Delivery: {{delivery_slot}}\n' +
      '⏳ Bidding closes: *{{close_time}}*\n' +
      '📝 Note: {{note}}\n\n' +
      'Tap Give rate to send your rate.',
    buttons: RATE_REQUEST_BUTTONS,
    fallbackTemplateKey: 'BID_T1',
  },
  // BID-T8 — the shipper's Nudge on a transporter who has not answered a rate request: a factual
  // deadline reminder (up to 3, 10 minutes apart, until bidding closes). Goes as a session message
  // when he replied in the last 24 h, else as this template. Same buttons as BID-T1.
  BID_T8: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['load_ref', 'origin', 'destination', 'close_time'],
    catalogParameterNames: true,
    body:
      '⏰ *Rate request open · Ref {{load_ref}}*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🗓️ Bidding closes: *{{close_time}}*\n\n' +
      'Your rate for this load is still pending.',
    buttons: RATE_REQUEST_BUTTONS,
  },
  // BID-T4 — a bid or a reduction was saved: the confirmation to its bidder. A session message
  // when his 24-hour window is open (it follows his form), else this template. It never states a
  // position. At 0 reductions left `reductions_left` carries "Your bid is now locked." (MSG91
  // bid_t4_bid_received, named parameters).
  BID_T4: {
    audience: [...TRANSPORTER, ...BROKER],
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['origin', 'destination', 'bid', 'reductions_left'],
    catalogParameterNames: true,
    body:
      '📊 *Your bid is in*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '💰 Your bid: ₹{{bid}}\n' +
      '🔁 Reductions left: {{reductions_left}}\n\n' +
      "If someone bids lower, we'll tell you your position.",
  },
  // The rate offer for a load with a target price (Accept / Negotiate / Reject) — kept by user
  // decision 27 Nov 2026 (load-flow spec C20); MSG91 ls_n_0105, named parameters.
  LS_N_0105_RATE_OFFER: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['from_area', 'to_area', 'truck_type', 'weight', 'reporting_time', 'rate'],
    catalogParameterNames: true,
    body: 'New load from Loadsmart: {{from_area}} to {{to_area}}, {{truck_type}}, {{weight}} t, reporting {{reporting_time}}. Rate ₹{{rate}}. Are you interested?',
    buttons: OFFER_REPLIES,
  },
  // A market load with a set price, to the shipper's own transporters (MSG91
  // transporter_load_request_v2; replaces LS_N_0119). Accept opens ls_truck_form: the truck number
  // is the bid at that price. Negotiate sends the price form (TRANSPORTER_PRICE_FORM).
  TRANSPORTER_LOAD_REQUEST: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: [
      'load_label',
      'shipper_name',
      'origin',
      'destination',
      'truck_type',
      'commodity',
      'packaging',
      'odc',
      'reporting_time',
      'agreed_freight',
      'note',
    ],
    catalogParameterNames: true,
    body:
      '🚛 *Truck needed · {{load_label}}*\n\n' +
      '🏢 {{shipper_name}} needs a truck at your agreed freight.\n\n' +
      '📍 From: {{origin}}\n' +
      '🟢 To: {{destination}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '📦 Goods: {{commodity}}, {{packaging}}\n' +
      '📏 ODC: *{{odc}}*\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '💰 Agreed freight: *₹{{agreed_freight}}*\n' +
      '📝 Note: {{note}}\n\n' +
      'Accept and send your truck number, ask for a different rate, or reject.',
    buttons: SET_PRICE_BUTTONS,
  },
  // The same for a Loadsmart load with a set price, to brokers (MSG91 broker_load_request): the
  // rate is the partner rate (Loadsmart's margin taken out). Negotiate is a phone call.
  BROKER_LOAD_REQUEST: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: [
      'from_address',
      'to_address',
      'truck_type',
      'commodity',
      'packaging',
      'odc',
      'reporting_time',
      'agreed_rate',
      'note',
    ],
    catalogParameterNames: true,
    body:
      '🚛 *Truck needed at agreed rate*\n\n' +
      '📍 From: {{from_address}}\n' +
      '🟢 To: {{to_address}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '📦 Goods: {{commodity}}, {{packaging}}\n' +
      '📏 ODC: *{{odc}}*\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '💰 Agreed rate: *₹{{agreed_rate}}*\n' +
      '📝 Note: {{note}}\n\n' +
      'Accept and send your truck number, ask for a different rate, or reject.',
    buttons: SET_PRICE_BUTTONS,
  },
  // Not an MSG91 template: the form message sent after Negotiate on TRANSPORTER_LOAD_REQUEST
  // (ls_price_form). Logged under this key so the submit routes as the transporter's price.
  TRANSPORTER_PRICE_FORM: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'rate_request',
    variables: [],
    body: 'Send your price for this load.',
  },
  LS_N_0119: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['shipper_name', 'origin', 'destination', 'truck_type', 'reporting_time', 'price'],
    body: 'New load from {{shipper_name}}: {{origin}} to {{destination}}, {{truck_type}}, reporting {{reporting_time}}. Price ₹{{price}}. Are you interested?',
    buttons: OFFER_REPLIES,
  },
  // LS_N_0120 — truck needed at the agreed freight (an indent; the word is never shown). MSG91
  // ls_n_0120_truck_needed_agreed (v1, approved), named parameters. Accept opens ls_truck_form;
  // its submit (the truck number) is the acceptance. Load-flow spec §13.
  LS_N_0120: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: [
      'load_label',
      'shipper_name',
      'origin',
      'destination',
      'truck_type',
      'reporting_time',
      'agreed_freight',
    ],
    catalogParameterNames: true,
    body:
      '🚛 *Truck needed · {{load_label}}*\n\n' +
      '🏢 {{shipper_name}} needs a truck at your agreed freight.\n\n' +
      '📍 From: {{origin}}\n' +
      '🟢 To: {{destination}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '💰 Agreed freight: *₹{{agreed_freight}}*\n\n' +
      'Accept and send your truck number, or reject.',
    buttons: TRUCK_NEEDED_BUTTONS,
  },
  // v2 (artifact 28 Nov): adds goods, ODC and the shipper's note. MSG91
  // ls_n_0120_truck_needed_agreed_v2 — sent first; while it isn't approved the send falls back to
  // v1 (user, 30 Nov; spec C21).
  LS_N_0120_V2: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: [
      'load_label',
      'shipper_name',
      'origin',
      'destination',
      'truck_type',
      'commodity',
      'packaging',
      'odc',
      'reporting_time',
      'agreed_freight',
      'note',
    ],
    catalogParameterNames: true,
    body:
      '🚛 *Truck needed · {{load_label}}*\n\n' +
      '🏢 {{shipper_name}} needs a truck at your agreed freight.\n\n' +
      '📍 From: {{origin}}\n' +
      '🟢 To: {{destination}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '📦 Goods: {{commodity}}, {{packaging}}\n' +
      '📏 ODC: *{{odc}}*\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '💰 Agreed freight: *₹{{agreed_freight}}*\n' +
      '📝 Note: {{note}}\n\n' +
      'Accept and send your truck number, or reject.',
    buttons: TRUCK_NEEDED_BUTTONS,
    fallbackTemplateKey: 'LS_N_0120',
  },
  // ---- Shipper, before the memo
  // LS_N_0067 — Loadsmart's bid (MSG91 ls_n_0067_loadsmart_bid, named parameters). Accept and
  // Reject are quick replies; Negotiate opens ls_price_form (screen PRICE), whose submit is the
  // shipper's counter. Sent before the memo (user, 8 Dec: overrides the 23 Nov hold).
  LS_N_0067: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    sendsBeforeMemo: true,
    variables: ['origin', 'destination', 'vehicle_no', 'truck_type', 'reporting_time', 'price'],
    catalogParameterNames: true,
    body:
      "🚚 *Loadsmart's bid for your load*\n\n" +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: *{{vehicle_no}}* ({{truck_type}})\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '💰 Rate: *₹{{price}}*\n\n' +
      "Accept it and we'll send the load memo.",
    buttons: [
      { title: 'Accept', action: 'accept' },
      { title: 'Negotiate', action: 'negotiate', flow: true },
      { title: 'Reject', action: 'reject' },
    ],
  },
  // LS_N_0067 v2 (Placement console spec, 30 Nov 2026): Loadsmart's bid with the truck number and
  // truck type, never the broker; Counter became Negotiate. Sent on WhatsApp and in app, before
  // the memo (the spec overrides the 23 Nov hold). Until its MSG91 name is set, the approved v1
  // goes out (its quick reply "Counter" still means Negotiate).
  LS_N_0067_V2: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['origin', 'destination', 'vehicle_no', 'truck_type', 'reporting_time', 'price'],
    catalogParameterNames: true,
    sendsBeforeMemo: true,
    fallbackTemplateKey: 'LS_N_0067',
    body:
      "🚛 *Loadsmart's bid for your load*\n\n" +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: *{{vehicle_no}}* · {{truck_type}}\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '💰 Price: *₹{{price}}*\n\n' +
      'Accept it, or tap Negotiate to tell us the price you want.',
    buttons: [
      { title: 'Accept', action: 'accept' },
      { title: 'Negotiate', action: 'negotiate' },
      { title: 'Reject', action: 'reject' },
    ],
  },
  // LS_N_0137 — "Rate agreed on call" (new, Placement console spec): Placement recorded the rate
  // agreed with the shipper on a call. No reply means confirmed; Not confirmed by me works until he
  // accepts the memo. WhatsApp and app, before the memo.
  LS_N_0137: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['origin', 'destination', 'vehicle_no', 'price'],
    catalogParameterNames: true,
    sendsBeforeMemo: true,
    body:
      '📞 *Rate agreed on call*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n' +
      '💰 Revised rate: *₹{{price}}*\n\n' +
      'As discussed on call, this is the revised rate. If it is not what you agreed, tap Not confirmed by me.',
    buttons: [{ title: 'Not confirmed by me', action: 'not_confirmed' }],
  },
  // LS_N_0138 — "No truck confirmed yet" (new, Placement console spec): 15 minutes before bidding
  // closes on a Loadsmart load with no memo accepted. Placed elsewhere ends Loadsmart's work on it;
  // Still need it opens a form for the new reporting time (ls_new_reporting_form) and reopens
  // bidding. WhatsApp and app, before the memo.
  LS_N_0138: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['origin', 'destination', 'reporting_time', 'close_time'],
    catalogParameterNames: true,
    sendsBeforeMemo: true,
    body:
      '⏳ *No truck confirmed yet*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '⏳ Bidding closes: *{{close_time}}*\n\n' +
      'No truck is confirmed for this load yet. Has it been placed elsewhere, or do you still need it?',
    buttons: [
      { title: 'Placed elsewhere', action: 'placed_elsewhere' },
      { title: 'Still need it', flow: true },
    ],
  },
  // LS_N_0103 — bids received on an own-transporter route (MSG91 ls_n_0103_bids_received, named
  // parameters). Real time. Compare bids is a quick reply: it opens the list of bids (session
  // list, then the bid with Accept / Counter / Reject). Sent as a template only outside the
  // 24-hour window; inside it the session message with the button goes instead.
  LS_N_0103: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    sendsBeforeMemo: true,
    variables: ['origin', 'destination', 'bid_count', 'best_rate'],
    catalogParameterNames: true,
    body:
      '📥 *Bids received*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🔢 Bids: *{{bid_count}}*\n' +
      '💰 Lowest: *₹{{best_rate}}*\n\n' +
      'Compare them and pick one right here.',
    buttons: [{ title: 'Compare bids', action: 'compare_bids' }],
  },
  // BID-S1 — bidding closes in 15 minutes (shipper; once per load, only with a live bid and no
  // bid accepted). Compare bids is the same quick reply as LS_N_0103. No MSG91 name yet (the
  // artifact has none): the send is logged as suppressed until the template name is set.
  BID_S1: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    sendsBeforeMemo: true,
    variables: ['origin', 'destination', 'bid_count', 'best_rate', 'close_time'],
    catalogParameterNames: true,
    body:
      '⏳ *Bidding closes in 15 minutes*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🔢 Bids: *{{bid_count}}*\n' +
      '💰 Lowest: *₹{{best_rate}}*\n' +
      '🗓️ Bidding closes: *{{close_time}}*\n\n' +
      'Compare the bids and pick one right here.',
    buttons: [{ title: 'Compare bids', action: 'compare_bids' }],
  },
  // BID-S2 — bidding closed with no bid accepted (shipper; at close, and once more 20 minutes
  // later). Transporters are not messaged at close. Nothing is sent when there was no bid.
  BID_S2: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    sendsBeforeMemo: true,
    variables: ['origin', 'destination', 'bid_count', 'best_rate', 'reporting_time'],
    catalogParameterNames: true,
    body:
      '⏰ *Bidding has closed*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🔢 Bids: *{{bid_count}}*\n' +
      '💰 Lowest: *₹{{best_rate}}*\n' +
      '🗓️ Reporting: *{{reporting_time}}*\n\n' +
      'Pick a bid now so the truck can reach on time.',
    buttons: [{ title: 'Compare bids', action: 'compare_bids' }],
  },
  // NEG-01 — the shipper's counter offer to the transporter whose bid it is (MSG91
  // neg_01_counter_offer; form ls_price_form). Accept offer accepts the bid at the offer; Send my
  // price opens the one-field price form, and his price goes back to the shipper as NEG-02.
  NEG_01: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['shipper_name', 'origin', 'destination', 'bid', 'counter'],
    catalogParameterNames: true,
    body:
      '🤝 *Counter offer from {{shipper_name}}*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '💰 Your price: ₹{{bid}}\n' +
      '🤝 Their offer: *₹{{counter}}*\n\n' +
      'Accept their offer or send your price.',
    buttons: [
      { title: 'Accept offer', action: 'accept_offer' },
      { title: 'Send my price', action: 'negotiate', flow: true },
    ],
  },
  // NEG-02 — the transporter's own price after a counter, to the shipper (MSG91
  // neg_02_transporter_replied; form ls_price_form). Accept = accept the bid at his price,
  // Counter = the next offer (NEG-01 again), Reject = the bid leaves his list (NEG-03).
  NEG_02: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    sendsBeforeMemo: true,
    variables: ['transporter_name', 'origin', 'destination', 'counter', 'price'],
    catalogParameterNames: true,
    body:
      '🤝 *{{transporter_name}} replied to your offer*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🤝 Your offer: ₹{{counter}}\n' +
      '💰 Their price: *₹{{price}}*\n\n' +
      'Accept, counter again or reject.',
    buttons: [
      { title: 'Accept', action: 'accept' },
      { title: 'Counter', action: 'negotiate', flow: true },
      { title: 'Reject', action: 'reject' },
    ],
  },
  // NEG-03 — rate not accepted (MSG91 neg_03_rate_not_accepted), to the own transporter whose
  // bid or price the shipper turned down. No buttons. Once per rejected bid.
  NEG_03: {
    audience: TRANSPORTER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['origin', 'destination', 'bid', 'buyer_name'],
    catalogParameterNames: true,
    body:
      '❌ *Rate not accepted*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '💰 Your rate: ₹{{bid}}\n\n' +
      '{{buyer_name}} has not accepted this rate. Thank you for bidding.',
  },
  // PLC-01 — Placement asks the broker for the truck number on his rate (MSG91
  // plc_01_truck_no_needed). Add truck number opens ls_truck_form; its submit saves the truck on
  // his bid and VAHAN runs at once.
  PLC_01: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['from_area', 'to_area', 'reporting_time', 'rate'],
    catalogParameterNames: true,
    body:
      '🚛 *Truck number needed to confirm*\n\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '💰 Your rate: ₹{{rate}}\n\n' +
      'Please share the truck number so we can confirm this load with you.',
    buttons: [{ title: 'Add truck number', flow: true }],
  },
  // PLC-02 — Placement's rate offer to a broker (MSG91 plc_02_loadsmart_rate_offer; the artifact
  // marks it dropped 30 Nov — built on the user's request, 8 Dec). Accept = his bid moves to the
  // offer; Negotiate opens ls_price_form (his price becomes his bid); Reject keeps his earlier rate.
  PLC_02: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['from_area', 'to_area', 'truck_type', 'bid', 'offer'],
    catalogParameterNames: true,
    body:
      '🤝 *Rate offer from Loadsmart*\n\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '💰 Your rate: ₹{{bid}}\n' +
      '🤝 Our offer: ₹{{offer}}\n\n' +
      'Accept our offer, send your price, or reject.',
    buttons: [
      { title: 'Accept', action: 'accept_offer' },
      { title: 'Negotiate', action: 'negotiate', flow: true },
      { title: 'Reject', action: 'reject_offer' },
    ],
  },
  // PLC-03 — Placement extended the rate deadline: every broker who got the rate request. The
  // artifact gives no MSG91 name yet. Give or update rate opens ls_rate_form.
  PLC_03: {
    audience: BROKER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: [
      'from_area',
      'to_area',
      'truck_type',
      'reporting_time',
      'newclosetime',
      'oldclosetime',
    ],
    catalogParameterNames: true,
    body:
      '⏰ *Rate deadline extended*\n\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '⏰ Rates now close: {{newclosetime}} (was {{oldclosetime}})\n\n' +
      'You can give or update your rate until then.',
    buttons: [{ title: 'Give or update rate', flow: true }],
  },
  // LS_N_0069 — the load memo to accept (load-flow spec §13; MSG91 ls_n_0069_load_memo, named
  // parameters). The memo PDF rides as the document header. Accept / Reject are quick replies; a
  // tap on an older version is answered "A newer memo has been sent" (ShipperReplyActions).
  LS_N_0069: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: [
      'origin',
      'destination',
      'vehicle_no',
      'driver_name',
      'driver_phone',
      'dl_no',
      'price',
      'expiry_time',
    ],
    catalogParameterNames: true,
    body:
      '📄 *Your load memo is ready*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n' +
      '👤 Driver: {{driver_name}}\n' +
      '📞 Mobile: {{driver_phone}}\n' +
      '🪪 DL: {{dl_no}} (photo in the memo above)\n' +
      '💰 Rate: *₹{{price}}*\n\n' +
      '⏰ Accept by *{{expiry_time}}* to confirm the truck.',
    headerDocument: true,
    buttons: [
      { title: 'Accept memo', action: 'accept' },
      { title: 'Reject memo', action: 'reject' },
    ],
  },
  // LS_N_0069 v2 (Placement console spec, 30 Nov 2026): the DL number only — "photo in the memo
  // above" is gone, and the memo PDF never carries the DL photo. Same variables; the approved v1
  // goes out until v2 has its MSG91 name.
  LS_N_0069_V2: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: [
      'origin',
      'destination',
      'vehicle_no',
      'driver_name',
      'driver_phone',
      'dl_no',
      'price',
      'expiry_time',
    ],
    catalogParameterNames: true,
    fallbackTemplateKey: 'LS_N_0069',
    body:
      '📄 *Your load memo is ready*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n' +
      '👤 Driver: {{driver_name}}\n' +
      '📞 Mobile: {{driver_phone}}\n' +
      '🪪 DL: {{dl_no}}\n' +
      '💰 Rate: *₹{{price}}*\n\n' +
      '⏰ Accept by *{{expiry_time}}* to confirm the truck.',
    headerDocument: true,
    buttons: [
      { title: 'Accept memo', action: 'accept' },
      { title: 'Reject memo', action: 'reject' },
    ],
  },
  // MEMO-02 — the shipper rejected the memo: the broker (Loadsmart load) or transporter whose truck
  // was on it is told (MSG91 memo_02_load_not_available, named parameters). Information only.
  // LS_N_0100 — Placement marked the truck cancelled on a Loadsmart load: every shipper user (MSG91
  // ls_n_0100_truck_cancelled, named parameters; replaces the old ls_n_0100). Once per
  // cancellation; no button (View load is in the app). The last sentence is fixed: when the load
  // goes back to Created the sheet's "We're finding a new truck." is only in the app card.
  LS_N_0100: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['load_ref', 'vehicle_no'],
    catalogParameterNames: true,
    body:
      '❌ *Truck cancelled*\n\n' +
      '📦 Load: {{load_ref}}\n' +
      '🚛 Truck: {{vehicle_no}}\n\n' +
      "The transporter cancelled this truck. We're arranging another and will send a new load memo.",
  },
  // LS_N_0104 — the contracted transporter rejected the indent; the load is open to others (MSG91
  // ls_n_0104_indent_rejected, named parameters, no button). Replaces the old ls_n_0104. The
  // artifact sends it on WhatsApp ("P2 Action", WhatsApp + in app; user, 2 Dec): an action, and
  // allowed before the memo, since an indent is rejected before any memo exists.
  LS_N_0104: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    sendsBeforeMemo: true,
    variables: ['origin', 'destination', 'transporter_name'],
    catalogParameterNames: true,
    body:
      '❌ *Indent rejected*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🚚 Transporter: {{transporter_name}}\n\n' +
      "It's now open to other transporters. We'll message you as bids come in.",
  },
  // LS_N_0070 — the memo expired unanswered (MSG91 ls_n_0070_memo_timed_out, named parameters).
  // I still want the truck asks the truck's broker / transporter (MEMO-01) whether it is free.
  // LS_N_0080 — the load entered In-transit for unloading: every shipper user (MSG91
  // ls_n_0080_goods_on_the_way, named parameters; replaces the old ls_n_0080). Track truck →
  // https://loadsmart.in/track/{{1}}, {{1}} = the tracking code (a placeholder until Tracking
  // supplies it; user, 3 Dec). `action`: the artifact sends it on WhatsApp, and the shipper rule
  // keeps updates in the app only.
  LS_N_0080: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'vehicle_no', 'origin', 'eta'],
    catalogParameterNames: true,
    body:
      '🚚 *Your goods are on the way*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '📍 From: {{origin}}\n' +
      '⏰ ETA: {{eta}}\n\n' +
      '🔗 Track it live below, no login needed.',
    buttons: [{ title: 'Track truck', url: true, urlVariable: 'tracking_code' }],
  },
  // LS_N_0090 — Receivables issued the invoice and ticked WhatsApp: every shipper user gets the
  // invoice and the POD as one PDF (the document header, "Invoice {{invoice_no}}.pdf"; MSG91
  // ls_n_0090_invoice_ready, named parameters; replaces the old ls_n_0090 — it must not be sent).
  // No button: the PDF is the message. `action` like LS_N_0080: the artifact sends it on WhatsApp.
  LS_N_0090: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'invoice_no', 'amount', 'due_date'],
    catalogParameterNames: true,
    body:
      '🧾 *Invoice ready*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '🧾 Invoice: {{invoice_no}}\n' +
      '💰 Amount: ₹{{amount}}\n' +
      '⏰ Due on: {{due_date}}\n\n' +
      'The invoice and the POD are attached as one PDF.',
    headerDocument: true,
  },
  // LS_N_0091 — Receivables tapped Remind shipper on a due or overdue invoice: every shipper user
  // gets the payment reminder with the invoice and POD as one PDF header ("Invoice {{invoice_no}}.pdf";
  // MSG91 ls_n_0091_payment_reminder, named parameters; replaces the old ls_n_0091 — it must not be
  // sent). Record payment opens ls_payment_form (amount, UTR, proof). Sent only on that tap.
  LS_N_0091: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'invoice_no', 'amount', 'due_date'],
    catalogParameterNames: true,
    body:
      '🔔 *Payment reminder*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '🧾 Invoice: {{invoice_no}}\n' +
      '💰 Amount: ₹{{amount}}\n' +
      '⏰ Due on: {{due_date}}\n\n' +
      "The invoice and POD are attached. If you've paid, share the UTR so we can match it.",
    headerDocument: true,
    buttons: [{ title: 'Record payment', flow: true }],
  },
  // LS_N_0079 — Payables recorded the carrier advance paid on a Loadsmart load: every shipper user
  // is asked to pay Loadsmart's advance (MSG91 ls_n_0079_advance_due, named parameters; replaces
  // the old ls_n_0079 — it must not be sent). Record payment opens ls_payment_form (amount, UTR,
  // proof). Sent on creation and on each Remind shipper tap.
  LS_N_0079: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'amount', 'due_date'],
    catalogParameterNames: true,
    body:
      '💰 *Advance due*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '💰 Amount: ₹{{amount}}\n' +
      '⏰ Due by: {{due_date}}\n\n' +
      'After paying, share the UTR so we can match it.',
    buttons: [{ title: 'Record payment', flow: true }],
  },
  // LS_N_0081 — In-transit for unloading with no unloading contact or appointment: every shipper
  // user is asked for the receiver (MSG91 ls_n_0081_add_receiver, named parameters; replaces the
  // old ls_n_0081). Add contact opens ls_receiver_form (receiver_name, receiver_phone); its submit
  // saves the receiver on the load. Sent again 4 h before the ETA while still missing.
  LS_N_0081: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'vehicle_no', 'destination'],
    catalogParameterNames: true,
    body:
      "👤 *Add the receiver's contact*\n\n" +
      '🧾 LR: {{lr_no}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '📍 Going to: {{destination}}\n\n' +
      "Add the receiver's name and number so we can keep them updated.",
    buttons: [{ title: 'Add contact', flow: true }],
  },
  // LS_N_0084 — the e-way bill ends before the truck reaches the destination: every shipper user,
  // 12 h and 4 h before expiry (MSG91 ls_n_0084_ewb_expiring, named parameters; replaces the old
  // ls_n_0084). Submitted with {{destination}} (user, 3 Dec) — its place in the body is assumed.
  // `action`: the artifact sends it on WhatsApp, and the shipper rule keeps updates in the app.
  LS_N_0084: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'vehicle_no', 'ewb_expiry', 'destination', 'eta'],
    catalogParameterNames: true,
    body:
      '⚠️ *E-way bill ends before delivery*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '📄 E-way bill ends: {{ewb_expiry}}\n' +
      '⏰ Reaches {{destination}}: {{eta}}\n\n' +
      'Please extend it to avoid a fine.',
  },
  // LS_N_0078 — Tracking added a charge the shipper master does not pre-approve: every shipper user
  // on the account, at once, after 6 hours and the next day while it is still pending. MSG91
  // ls_n_0078_charge_to_approve, named parameters (replaces the old ls_n_0078). Approve charge
  // approves it for the shipper (Super Admin's check follows); Raise query asks for the question.
  LS_N_0078: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['load_ref', 'charge_head', 'amount', 'remark'],
    catalogParameterNames: true,
    body:
      '🧾 *Charge to approve*\n\n' +
      '📦 Load: {{load_ref}}\n' +
      '🏷️ Head: {{charge_head}}\n' +
      '💰 Amount: ₹{{amount}}\n' +
      '📝 Reason: {{remark}}\n\n' +
      'Please approve it or raise a query.',
    buttons: [
      { title: 'Approve charge', action: 'accept' },
      { title: 'Raise query', action: 'raise_query' },
    ],
  },
  LS_N_0070: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['origin', 'destination', 'vehicle_no'],
    catalogParameterNames: true,
    body:
      '⌛ *Truck confirmation timed out*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n\n' +
      "You did not confirm this truck in time. Still want it? Tap below and we'll check it is free.",
    buttons: [{ title: 'I still want the truck', action: 'accept' }],
  },
  // MEMO-01 — the shipper still wants the truck on an expired memo: is it still free? (MSG91
  // memo_01_truck_still_available, named parameters.) Yes reissues the memo; Not available
  // releases the truck. The word memo is never shown.
  MEMO_01: {
    audience: [...BROKER, ...TRANSPORTER],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['shipper_name', 'origin', 'destination', 'vehicle_no', 'rate'],
    catalogParameterNames: true,
    body:
      '🚛 *Is your truck still available?*\n\n' +
      '🏢 {{shipper_name}} still wants this truck\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n' +
      '💰 Agreed rate: *₹{{rate}}*\n\n' +
      "Confirm and we'll place it with them again.",
    buttons: [
      { title: 'Yes, truck available', action: 'accept' },
      { title: 'Not available', action: 'reject' },
    ],
  },
  MEMO_02: {
    audience: [...BROKER, ...TRANSPORTER],
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['origin', 'destination', 'vehicle_no'],
    catalogParameterNames: true,
    body:
      '❌ *Load no longer available*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n\n' +
      'Sorry, this load is no longer available. The customer has cancelled it for your truck, so you do not need to send it.',
  },
  // LS_N_0118 — the shipper cancelled the load: brokers / transporters with a bid or the assigned
  // truck are told (MSG91 ls_n_0118_load_cancelled_supply, named parameters). Replaces the old
  // ls_n_0118 and the free-text notice. No load ID in the text; it travels in the message log only.
  LS_N_0118: {
    audience: [...BROKER, ...TRANSPORTER],
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['from_area', 'to_area', 'vehicle_no'],
    catalogParameterNames: true,
    body:
      '❌ *Load cancelled by the customer*\n\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n\n' +
      "Please don't send the truck to the loading point.",
  },

  // ---- Task 8: confirmations, papers approved, payment advice, POD, balance on hold
  // LS_N_0107 — vehicle confirmed at the agreed rate, to the broker behind Loadsmart's bid (MSG91
  // ls_n_0107_rate_accepted_broker, v2). Send driver details opens ls_driver_form (driver name,
  // mobile, DL front and back photos); its submit goes to Placement's review until the DL OCR is
  // built. A form reminder follows after 15 minutes.
  LS_N_0107: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['from_area', 'to_area', 'vehicle_no', 'rate'],
    catalogParameterNames: true,
    body:
      '✅ *Vehicle confirmed*\n\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '💰 Agreed rate: ₹{{rate}}\n\n' +
      'This is the rate for your loading slip. Tap Send driver details to add the driver and DL.',
    buttons: [{ title: 'Send driver details', flow: true }],
  },
  // LS_N_0107 v2 (Placement console spec, 30 Nov 2026): "Kindly share the driver details for us to
  // confirm this truck at ₹X", with the truck; Send driver details opens the driver form
  // (ls_driver_details_form: name, mobile, DL front and back photos). The approved v1 (a typed
  // reply) goes out until v2 has its MSG91 name. Reminder 15 minutes after.
  LS_N_0107_V2: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['from_area', 'to_area', 'vehicle_no', 'rate'],
    catalogParameterNames: true,
    fallbackTemplateKey: 'LS_N_0107',
    body:
      '🚛 *Driver details needed*\n\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n\n' +
      'Kindly share the driver details for us to confirm this truck at *₹{{rate}}*.',
    buttons: [{ title: 'Send driver details', flow: true }],
  },
  // LS_N_0108 — the truck failed its VAHAN check (MSG91 ls_n_0108_truck_check_failed, named
  // parameters) — to the broker on a Loadsmart load, else the transporter. Send new truck opens
  // ls_truck_form; its submit replaces the truck and VAHAN runs again. Replaces the old ls_n_0108.
  LS_N_0108: {
    audience: [...BROKER, ...TRANSPORTER],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['from_area', 'to_area', 'vehicle_no', 'check_issue'],
    catalogParameterNames: true,
    body:
      "⚠️ *Truck can't be used*\n\n" +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n' +
      '📝 Reason: {{check_issue}}\n\n' +
      'Tap Send new truck to replace it.',
    buttons: [{ title: 'Send new truck', flow: true }],
  },
  // LS_N_0108B — the driver failed Sarathi, or the licence class doesn't fit the truck (MSG91
  // ls_n_0108b_driver_check_failed). Send new driver opens ls_driver_form; its submit goes to the
  // team's review for now (no DL OCR yet — user, 1 Dec 2026).
  LS_N_0108B: {
    audience: [...BROKER, ...TRANSPORTER],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['from_area', 'to_area', 'vehicle_no', 'driver_name', 'check_issue'],
    catalogParameterNames: true,
    body:
      "⚠️ *Driver can't be used*\n\n" +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n' +
      '👤 Driver: {{driver_name}}\n' +
      '📝 Reason: {{check_issue}}\n\n' +
      'Tap Send new driver to replace the driver.',
    buttons: [{ title: 'Send new driver', flow: true }],
  },
  // LS_N_0121 — the shipper accepted the transporter's rate, or the indent was accepted (MSG91
  // ls_n_0121_rate_accepted_transporter, named parameters). Send details opens
  // ls_truck_driver_form; its submit (DISPATCH_FORM_FIELDS) goes to VAHAN and Sarathi at once.
  // The DL photos are kept as media ids until they can be downloaded. Details typed as a reply
  // are still taken. Replaces the old ls_n_0121.
  LS_N_0121: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['shipper_name', 'origin', 'destination', 'vehicle_no', 'rate'],
    catalogParameterNames: true,
    body:
      '✅ *Your rate is accepted*\n\n' +
      '🏢 By: {{shipper_name}}\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '💰 Rate: ₹{{rate}}\n\n' +
      'Tap Send details to add the truck and driver details.',
    buttons: [{ title: 'Send details', flow: true }],
  },
  // BID-T9 — the truck / driver details still pending after LS_N_0121: automatically 30 minutes
  // after it, and on the shipper's Remind (at most every 10 minutes). Same form as LS_N_0121.
  BID_T9: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['shipper_name', 'origin', 'destination', 'vehicle_no', 'missing_items'],
    catalogParameterNames: true,
    body:
      '⏰ *Truck and driver details pending*\n\n' +
      '🏢 {{shipper_name}}\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '📄 Still needed: {{missing_items}}\n\n' +
      'Tap Send details to add them.',
    buttons: [{ title: 'Send details', flow: true }],
  },
  // LS_N_0111 — the Loadsmart load is Loaded and has no loading slip: the broker is asked for a
  // photo of it, and again after 2 h (MSG91 ls_n_0111_send_loading_slip, named parameters; replaces
  // the old ls_n_0111 — it must not be sent). No button: the photo reply lands in the load's chat
  // thread and Tracking attaches it. The load id is in the message metadata only, not the text.
  LS_N_0111: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'from_area', 'to_area', 'vehicle_no'],
    catalogParameterNames: true,
    body:
      '📄 *Send the loading slip*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: {{vehicle_no}} is loaded\n\n' +
      'Send a photo of the loading slip here to get your advance.',
  },
  LS_N_0110: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['from_area', 'to_area', 'vehicle_no', 'reporting_time', 'driver_name'],
    catalogParameterNames: true,
    // No load ID in the text (brokers know a load by route and truck). Track truck →
    // https://loadsmart.in/track/{{1}}, {{1}} = the tracking code.
    body:
      '✅ *Confirmed, send the truck*\n\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '⏰ Report by: {{reporting_time}}\n\n' +
      'Driver {{driver_name}} has the loading point.',
    buttons: [{ title: 'Track truck', url: true, urlVariable: 'tracking_code' }],
  },
  // LS_N_0110 v2 (Placement console spec, 30 Nov 2026): carries the agreed rate — the broker's
  // written proof for his loading slip — and no load ID (no load ID in any broker message). Sent
  // only once the shipper accepts the memo; a new memo version sends it again. The approved v1
  // goes out until v2 has its MSG91 name.
  LS_N_0110_V2: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['from_area', 'to_area', 'vehicle_no', 'rate', 'reporting_time', 'driver_name'],
    catalogParameterNames: true,
    fallbackTemplateKey: 'LS_N_0110',
    body:
      '✅ *Vehicle confirmed, send the truck*\n\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: *{{vehicle_no}}*\n' +
      '💰 Agreed rate: *₹{{rate}}*\n' +
      '⏰ Report by: *{{reporting_time}}*\n\n' +
      'This is the rate for your loading slip. Driver {{driver_name}} has the loading point.',
    buttons: [{ title: 'Track truck', url: true, urlVariable: 'tracking_code' }],
  },
  // LS_N_0113 — the load entered In-transit for unloading: the broker (Loadsmart load) or the
  // transporter (own transporter, indent) with the truck gets the live link, once (MSG91
  // ls_n_0113_truck_on_the_way, named parameters; replaces the old ls_n_0113). Track truck →
  // https://loadsmart.in/track/{{1}}, {{1}} = the tracking code (a placeholder for now, D-0080b).
  LS_N_0113: {
    audience: [...BROKER, ...TRANSPORTER],
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'vehicle_no', 'to_area'],
    catalogParameterNames: true,
    body:
      '🚚 *Truck on the way*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '📍 Going to: {{to_area}}\n\n' +
      '🔗 Track it live below, no login needed.',
    buttons: [{ title: 'Track truck', url: true, urlVariable: 'tracking_code' }],
  },
  // LS_N_0123 — the shipper accepted the memo; the winning own transporter / indent transporter
  // sends the truck (MSG91 ls_n_0123_confirmed_send_truck_transporter, named parameters). Replaces
  // the old ls_n_0123. Track truck → https://loadsmart.in/track/{{1}}, {{1}} = the tracking code.
  LS_N_0123: {
    audience: TRANSPORTER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['shipper_name', 'origin', 'destination', 'vehicle_no', 'reporting_time'],
    catalogParameterNames: true,
    body:
      '✅ *Confirmed, send the truck*\n\n' +
      '🏢 By: {{shipper_name}}\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '⏰ Report by: {{reporting_time}}\n\n' +
      '🔗 Track the trip with the link below.',
    buttons: [{ title: 'Track truck', url: true, urlVariable: 'tracking_code' }],
  },
  // LS_N_0128 — New trip, to the driver when the memo is accepted (own fleet: when the load is
  // posted). MSG91 ls_n_0128_new_trip_driver, named parameters; replaces the old ls_n_0128. Only
  // when the driver isn't on the driver app (the app gets the push); goes even without consent.
  // Get directions → google.com/maps/dir/?api=1&destination={{1}} (the loading point);
  // Get driver app → play.google.com/store/apps/details?id={{1}} (the app's package id).
  // LS_N_0133 — the load or its truck was cancelled: the driver who was on it (MSG91
  // ls_n_0133_trip_cancelled, named parameters; replaces the old ls_n_0133). Only when the driver
  // isn't on the driver app (the app gets the push).
  LS_N_0133: {
    audience: ['driver'],
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['vehicle_no', 'origin'],
    catalogParameterNames: true,
    body:
      '❌ *Trip cancelled*\n\n' +
      '🚛 Truck: *{{vehicle_no}}*\n' +
      '📍 From: {{origin}}\n\n' +
      "Please don't go to the loading point.",
  },
  // LS_N_0132 — the truck reached the unloading point: the driver is asked for the POD, on arrival
  // and again after 3 h without one (MSG91 ls_n_0132_send_pod_driver, named parameters; replaces
  // the old ls_n_0132). Only when the driver isn't on the driver app (the app gets the push); a
  // photo reply is taken as the POD.
  LS_N_0132: {
    audience: ['driver'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'vehicle_no'],
    catalogParameterNames: true,
    body:
      '📷 *Send the POD*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '🚛 Truck: {{vehicle_no}}\n\n' +
      'After unloading, send photos of the POD here, front and back.',
  },
  // LS_N_0131 — where the driver unloads, who receives and the slot: on entering In-transit for
  // unloading and on every change (MSG91 ls_n_0131_delivery_point, named parameters; replaces the
  // old ls_n_0131). Get directions → https://www.google.com/maps/dir/?api=1&destination={{1}}.
  // Only when the driver isn't on the driver app (the app gets the push).
  LS_N_0131: {
    audience: ['driver'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: [
      'lr_no',
      'vehicle_no',
      'unloading_point',
      'receiver_name',
      'receiver_phone',
      'slot',
    ],
    catalogParameterNames: true,
    body:
      '📍 *Delivery point*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '🏭 Deliver at: {{unloading_point}}\n' +
      '👤 Receiver: {{receiver_name}}\n' +
      '📞 Mobile: {{receiver_phone}}\n' +
      '⏰ Slot: {{slot}}\n\n' +
      'Tap Get directions to open it in Google Maps.',
    buttons: [{ title: 'Get directions', url: true, urlVariable: 'directions_destination' }],
  },
  LS_N_0128: {
    audience: ['driver'],
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['vehicle_no', 'loading_point', 'reporting_time', 'loading_contact'],
    catalogParameterNames: true,
    body:
      '🚚 *New trip*\n\n' +
      '🚛 Truck: *{{vehicle_no}}*\n' +
      '📍 Report at: {{loading_point}}\n' +
      '⏰ By: *{{reporting_time}}*\n' +
      '📞 Loading contact: {{loading_contact}}\n\n' +
      'Tap Get directions to open the loading point in Google Maps.',
    buttons: [
      { title: 'Get directions', url: true, urlVariable: 'directions_destination' },
      { title: 'Get driver app', url: true, urlVariable: 'driver_app_id' },
    ],
  },
  // LS_N_0074 — a Loadsmart load's truck reached the loading point (10 minutes in the geofence, or
  // marked reached): every shipper user, once (MSG91 ls_n_0074_reached_loading, named parameters;
  // replaces the old ls_n_0074 — it must not be sent). Upload papers opens ls_papers_form
  // (1208938151700050, screen INVOICE); Not reached disputes the arrival.
  LS_N_0074: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['vehicle_no', 'loading_point'],
    catalogParameterNames: true,
    body:
      '📍 *Truck reached the loading point*\n\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '🏭 At: {{loading_point}}\n\n' +
      '📄 Next, send the goods invoice, e-way bill and LR, or ask us for an e-LR.',
    buttons: [
      { title: 'Not reached', action: 'not_reached' },
      { title: 'Upload papers', flow: true },
    ],
  },
  // LS_N_0076 — Tracking issued the e-LR on a Loadsmart load (or edited it): every shipper user gets
  // the e-LR PDF as the header (MSG91 ls_n_0076_elr_ready, named parameters; replaces the old
  // ls_n_0076 — it must not be sent). No button: the PDF is attached. Once per e-LR revision.
  LS_N_0076: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'vehicle_no'],
    catalogParameterNames: true,
    body:
      '📄 *Your e-LR is ready*\n\n' +
      '🧾 e-LR: {{lr_no}}\n' +
      '🚛 Truck: {{vehicle_no}}\n\n' +
      'The e-LR is attached. Print it and give it to the driver before the truck leaves.',
    headerDocument: true,
  },
  // LS_N_0130 — Tracking approved the loading papers on a Loadsmart load (MSG91
  // ls_n_0130_papers_approved, named parameters; replaces the old ls_n_0130 — it must not be sent).
  // Get directions → https://www.google.com/maps/dir/?api=1&destination={{1}}. Only when the driver
  // isn't on the driver app (the app gets the push).
  LS_N_0130: {
    audience: ['driver'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['vehicle_no', 'destination'],
    catalogParameterNames: true,
    body:
      '✅ *Papers approved*\n\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '📍 Go to: {{destination}}\n\n' +
      'You can leave now. Tap Get directions to open the route in Google Maps.',
    buttons: [{ title: 'Get directions', url: true, urlVariable: 'directions_destination' }],
  },
  // LS_N_0112 — Loadsmart paid its partner (advance, charge or balance): the broker gets the payment
  // advice PDF as the header, one per payment (MSG91 ls_n_0112_payment_sent_broker, named
  // parameters; replaces the old ls_n_0112 — it must not be sent). No button, no load id in the text.
  LS_N_0112: {
    audience: BROKER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: [
      'lr_no',
      'from_area',
      'to_area',
      'vehicle_no',
      'payment_head',
      'net_amount',
      'tds_amount',
      'utr',
    ],
    catalogParameterNames: true,
    body:
      '💸 *Payment sent*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '🏷️ {{payment_head}}: ₹{{net_amount}}\n' +
      '🧾 TDS: ₹{{tds_amount}}\n' +
      '🔢 UTR: {{utr}}\n\n' +
      'The payment advice from Loadsmart is attached.',
    headerDocument: true,
  },
  // LS_N_0126 — the shipper recorded the advance or the final payment to its own transporter
  // (indent too). Three approved versions, picked by the proof the shipper attached (named
  // parameters; they replace the old ls_n_0126): none → ls_n_0126_payment_recorded_transporter,
  // a PDF → _pdf (document header), a photo or screenshot → _img (image header).
  LS_N_0126: {
    audience: TRANSPORTER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: PAYMENT_RECORDED_VARIABLES,
    catalogParameterNames: true,
    body: paymentRecordedBody('Please check it in your bank account.'),
  },
  LS_N_0126_PDF: {
    audience: TRANSPORTER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: PAYMENT_RECORDED_VARIABLES,
    catalogParameterNames: true,
    body: paymentRecordedBody('The payment proof is attached.'),
    headerDocument: true,
  },
  LS_N_0126_IMG: {
    audience: TRANSPORTER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: PAYMENT_RECORDED_VARIABLES,
    catalogParameterNames: true,
    body: paymentRecordedBody('The payment proof is attached.'),
    headerImage: true,
  },
  // LS_N_0129 — Tracking (or the shipper) rejected a paper the driver sent, or the POD (MSG91
  // ls_n_0129_photo_not_accepted, named parameters; replaces the old ls_n_0129). Only when the
  // driver isn't on the driver app (the app gets the push). The driver's photo reply to it is the
  // new version (VALUE_ASKED_BY_TEMPLATE: a slip).
  LS_N_0129: {
    audience: ['driver'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['vehicle_no', 'doc_type', 'reject_reason'],
    catalogParameterNames: true,
    body:
      '📷 *Photo not accepted*\n\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '📄 Document: *{{doc_type}}*\n' +
      '📝 Reason: {{reject_reason}}\n\n' +
      'Please send it again here.',
  },
  // LS_N_0115 — new template ls_n_0115_send_original_pod (replaces the old ls_n_0115; seeded by
  // LoadFlowTemplateIds). No load ID in the text: brokers know a load by its route and truck.
  LS_N_0115: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'from_area', 'to_area', 'vehicle_no', 'pod_due_date'],
    body:
      '📬 *Send the original POD*\n\n' +
      '🧾 LR: *{{lr_no}}*\n' +
      '📍 {{from_area}} → {{to_area}}, delivered\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '📍 Send to: Loadsmart, Mohali\n' +
      '⏰ By: {{pod_due_date}}\n\n' +
      'After that, ₹100 a day comes off your balance.',
    buttons: [{ title: 'Sent by courier' }, { title: 'Bringing it' }],
  },
  // LS_N_0116 — new template ls_n_0116_pod_late_penalty (replaces the old ls_n_0116; seeded by
  // LoadFlowTemplateIds). No load ID in the text; it travels in the message metadata only.
  LS_N_0116: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'from_area', 'to_area', 'vehicle_no', 'penalty_amount'],
    body:
      '⚠️ *Original POD is late*\n\n' +
      '🧾 LR: *{{lr_no}}*\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '💰 Penalty so far: ₹{{penalty_amount}}\n\n' +
      '₹100 a day now comes off your balance. Please send it today.',
    buttons: [{ title: 'Sent by courier' }],
  },
  // LS_N_0117 — new template ls_n_0117_original_pod_received (replaces the old ls_n_0117; seeded by
  // LoadFlowTemplateIds). No load ID in the text; it travels in the message metadata only.
  LS_N_0117: {
    audience: BROKER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'from_area', 'to_area', 'vehicle_no'],
    body:
      '✅ *Original POD received*\n\n' +
      '🧾 LR: *{{lr_no}}*\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: {{vehicle_no}}\n\n' +
      'Your balance payment is in process.',
  },
  // LS_N_0124 — the shipper's side uploaded the POD (own transporter, indent). MSG91
  // ls_n_0124_pod_received_transporter, named parameters; replaces the old ls_n_0124.
  LS_N_0124: {
    audience: TRANSPORTER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'shipper_name', 'vehicle_no', 'origin', 'destination'],
    catalogParameterNames: true,
    body:
      '✅ *POD received*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '🏢 By: {{shipper_name}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '📍 {{origin}} → {{destination}}\n\n' +
      'Thank you.',
  },
  // LS_N_0125 — the shipper settled the delivery issue, with any deduction (own transporter,
  // indent). MSG91 ls_n_0125_issue_settled_transporter, named parameters; replaces the old one.
  LS_N_0125: {
    audience: TRANSPORTER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'shipper_name', 'vehicle_no', 'issue_type', 'deduction_amount'],
    catalogParameterNames: true,
    body:
      '✅ *Delivery issue settled*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '🏢 By: {{shipper_name}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '🔎 Issue: {{issue_type}}\n' +
      '💰 Deduction: ₹{{deduction_amount}}\n\n' +
      'Contact them with any questions.',
  },
  LS_N_0122: {
    audience: TRANSPORTER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['shipper_name', 'origin', 'destination'],
    catalogParameterNames: true,
    body:
      '📭 *Truck requirement closed*\n\n' +
      '🏢 {{shipper_name}}\n' +
      '📍 {{origin}} → {{destination}}\n\n' +
      'The truck requirement for this load has been closed. Thank you.',
  },
  LS_N_0109: {
    audience: BROKER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['from_area', 'to_area'],
    catalogParameterNames: true,
    body:
      '📭 *Truck requirement closed*\n\n' +
      '📍 {{from_area}} → {{to_area}}\n\n' +
      'The truck requirement for this load has been closed. Thank you.',
  },
  LS_N_0092: {
    audience: ['shipper_user'],
    intent: 'action',
    category: 'UTILITY',
    kind: 'template',
    variables: ['lr_no', 'courier_name', 'docket_no'],
    catalogParameterNames: true,
    body:
      '📬 *Original POD on its way*\n\n' +
      '🧾 LR: {{lr_no}}\n' +
      '🚚 Courier: {{courier_name}}\n' +
      '🔢 Docket: {{docket_no}}\n\n' +
      'Tap Mark received once you have it.',
    // Not handled on WhatsApp yet: a tap gets "the team will check". Mark received works in the app.
    buttons: [{ title: 'Mark received' }],
  },
  LS_N_0114: {
    audience: BROKER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    // No load ID in the text: brokers know a load by its route and truck. The load id travels in
    // the message metadata only.
    variables: ['lr_no', 'from_area', 'to_area', 'vehicle_no', 'issue_type'],
    body:
      '⚠️ *Issue noted on delivery*\n\n' +
      '🧾 LR: *{{lr_no}}*\n' +
      '📍 {{from_area}} → {{to_area}}\n' +
      '🚛 Truck: {{vehicle_no}}\n' +
      '🔎 Issue: {{issue_type}}\n\n' +
      "Your balance is on hold until it's settled. Our team will call you.",
  },

  // ---- Placement console v2 (spec 30 Nov 2026): broker messages after the rate request. No rate
  // but the broker's own, no shipper name and no load id; the load travels in the metadata.
  // BID-T5 — after a new or lower bid, to every bidder but the lowest who hasn't locked or kept
  // his bid: brokers (Placement console v2) and own transporters (load-flow spec §13). Reduce bid
  // opens the form (ls_price_form = BID-T6, `max_allowed` handed in); No, keep my bid → BID-T7.
  // The live copy, user decision 9 Dec (spec C2). MSG91 bid_t5_position_update.
  BID_T5: {
    audience: [...BROKER, ...TRANSPORTER],
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['origin', 'destination', 'bid', 'position', 'min_step'],
    catalogParameterNames: true,
    body:
      '📉 *Someone has bid lower*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '💰 Your bid: ₹{{bid}}\n' +
      '🏅 Your position: {{position}}\n\n' +
      'Someone has given a lower bid than you. Do you want to reduce your bid (by at least ₹{{min_step}}) to get to the lowest position?',
    buttons: [
      { title: 'Reduce bid', action: 'give_rate', flow: true },
      { title: 'No, keep my bid', action: 'keep_bid' },
    ],
  },
  // BID-T8-CALL — the rate Placement logged after a call with the broker (Placement console v2,
  // spec Q8 / criterion 9; BID-T7 stays the "keep my bid" answer). Not a cut; his written proof is
  // LS_N_0110 after the memo. Its own key: BID_T8 is the own-transporter nudge (MSG91
  // bid_t8_rate_request_open). No MSG91 name yet — the send is logged as not configured.
  BID_T8_CALL: {
    audience: BROKER,
    intent: 'update',
    category: 'UTILITY',
    kind: 'template',
    variables: ['origin', 'destination', 'rate'],
    catalogParameterNames: true,
    body:
      '📞 *Rate noted from our call*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '💰 Your rate: *₹{{rate}}*\n\n' +
      'We have noted this rate for the load. We will confirm once the load is placed.',
  },
  // PLC-04 — the shipper changed the load while bidding is open, or bidding reopened (Still need it
  // on LS_N_0138). Bids are not marked stale.
  PLC_04: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: [
      'from_address',
      'to_address',
      'truck_type',
      'reporting_time',
      'close_time',
      'changed_fields',
    ],
    catalogParameterNames: true,
    body:
      '🔄 *Load details updated*\n\n' +
      '📍 From: {{from_address}}\n' +
      '🟢 To: {{to_address}}\n' +
      '🚛 Truck: {{truck_type}}\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '⏳ Bidding closes: *{{close_time}}*\n' +
      '✏️ Changed: {{changed_fields}}\n\n' +
      'Your rate stays as it is. Tap below if you want to update it.',
    buttons: [{ title: 'Give or update rate', action: 'give_rate', flow: true }],
  },
  // PLC-05 — "Ask the broker": the shipper asked a lower price, so Placement offers the broker
  // behind Loadsmart's bid a lower rate (the shipper's price less the margin). Never the shipper's
  // price. Accept moves his bid to this rate; Decline keeps his bid as it is.
  PLC_05: {
    audience: BROKER,
    intent: 'action',
    category: 'UTILITY',
    kind: 'offer',
    variables: ['origin', 'destination', 'reporting_time', 'current_rate', 'rate'],
    catalogParameterNames: true,
    body:
      '🤝 *Can you do this rate?*\n\n' +
      '📍 {{origin}} → {{destination}}\n' +
      '🗓️ Reporting: {{reporting_time}}\n' +
      '💰 Your bid: ₹{{current_rate}}\n' +
      '✅ Our offer: *₹{{rate}}*\n\n' +
      'The load is yours at this rate. Tap Accept to take it, or Decline to keep your bid.',
    buttons: [
      { title: 'Accept', action: 'accept' },
      { title: 'Decline', action: 'reject' },
    ],
  },
} as const satisfies Record<string, TemplateDefinition>;

export type TemplateKey = keyof typeof TEMPLATE_REGISTRY;

export function getTemplateDefinition(templateKey: TemplateKey): TemplateDefinition {
  return TEMPLATE_REGISTRY[templateKey];
}

export function isTemplateKey(value: string | null | undefined): value is TemplateKey {
  return Boolean(value) && Object.prototype.hasOwnProperty.call(TEMPLATE_REGISTRY, value as string);
}

/** Body variables in template order; a missing value is a programming error, not a send failure. */
export function orderTemplateVariables(
  templateKey: TemplateKey,
  values: Record<string, string>,
): string[] {
  return getTemplateDefinition(templateKey).variables.map((variableName) => {
    const value = values[variableName];
    if (value === undefined || value === '') {
      throw new Error(`Template ${templateKey} needs variable "${variableName}"`);
    }
    return value;
  });
}

/** The quick-reply actions a template offers, in button order. */
export function offerActionsOf(templateKey: TemplateKey): OfferAction[] {
  return (getTemplateDefinition(templateKey).buttons ?? []).flatMap((button) =>
    button.action ? [button.action] : [],
  );
}

/** The dynamic part of each URL button that has one, by its 1-based place in the template; a
 *  button whose value is missing is left out (its template URL is then expected to be static). */
export function urlButtonsOf(
  templateKey: TemplateKey,
  values: Record<string, string>,
): { position: number; value: string }[] {
  return (getTemplateDefinition(templateKey).buttons ?? []).flatMap((button, index) =>
    button.url && button.urlVariable && values[button.urlVariable]
      ? [{ position: index + 1, value: values[button.urlVariable] }]
      : [],
  );
}

/** The 1-based places of a template's WhatsApp Flow buttons (sent as button_<n> subtype flow). */
export function flowButtonsOf(templateKey: TemplateKey): { position: number }[] {
  return (getTemplateDefinition(templateKey).buttons ?? []).flatMap(
    (button: TemplateButton, index) => (button.flow ? [{ position: index + 1 }] : []),
  );
}

/** The action of a tapped quick-reply button, from its text (MSG91 returns the button text). */
export function actionOfButtonTitle(
  templateKey: TemplateKey,
  title: string | null,
): OfferAction | null {
  if (!title) return null;
  const wanted = title.trim().toLowerCase();
  const buttonsOf = (key: TemplateKey) => getTemplateDefinition(key).buttons ?? [];
  const button =
    buttonsOf(templateKey).find((candidate) => candidate.title.toLowerCase() === wanted) ??
    // A rate offer sent before 27 Nov is logged as LS_N_0105 (the key was renamed then): its
    // Accept / Negotiate taps still resolve.
    (templateKey === 'LS_N_0105'
      ? buttonsOf('LS_N_0105_RATE_OFFER').find(
          (candidate) => candidate.title.toLowerCase() === wanted,
        )
      : undefined);
  return button?.action ?? null;
}

/** The message text as sent, for the sent-log (message_log.rendered_text). */
export function renderTemplateBody(
  templateKey: TemplateKey,
  values: Record<string, string>,
): string {
  return getTemplateDefinition(templateKey).body.replace(
    /\{\{(\w+)\}\}/g,
    (_match, token: string) => values[token] ?? `{{${token}}}`,
  );
}

/** The approved template's placeholder names in `variables` order: var1, var2…, or the catalog
 *  tokens for a template marked `catalogParameterNames`. */
export function msg91ParameterNamesOf(templateKey: TemplateKey): string[] {
  const { variables, catalogParameterNames } = getTemplateDefinition(templateKey);
  return variables.map((token, index) => (catalogParameterNames ? token : `var${index + 1}`));
}

/** The body as it must be created in MSG91: catalog tokens replaced by the template's placeholder
 *  names (msg91ParameterNamesOf) — what MSG91 fills from body_<name>. */
export function msg91BodyOf(templateKey: TemplateKey): string {
  const { body, variables } = getTemplateDefinition(templateKey);
  const names = msg91ParameterNamesOf(templateKey);
  return body.replace(
    /\{\{(\w+)\}\}/g,
    (_match, token: string) => `{{${names[variables.indexOf(token)]}}}`,
  );
}
