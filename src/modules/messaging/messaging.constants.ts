import { DeliveryStatusEvent, MessageLogStatus, MessageRecipientKind } from './messaging.types';

/** WhatsApp interactive-message limits (Meta; checked live 13 Nov — a list with 11 rows → 131009). */
export const WHATSAPP_INTERACTIVE_LIMITS = {
  replyButtonsMax: 3,
  buttonTitleMaxChars: 20,
  buttonIdMaxChars: 256,
  listRowsMax: 10,
  listRowTitleMaxChars: 24,
  listRowIdMaxChars: 200,
  listRowDescriptionMaxChars: 72,
  listButtonTextMaxChars: 20,
  headerMaxChars: 60,
  footerMaxChars: 60,
  bodyMaxChars: 1024,
} as const;

/**
 * Forward-only rank of delivery statuses: a late `sent` never overwrites `read`, and `read`
 * implies `delivered` (Meta often skips `delivered` — 0 of 26 live). `failed` / `deleted` are
 * terminal and handled separately.
 */
export const DELIVERY_STATUS_RANK: Record<
  Exclude<DeliveryStatusEvent, 'failed' | 'deleted'>,
  number
> = {
  sent: 1,
  delivered: 2,
  read: 3,
};

/** Our ids inside interactive messages: `action:loadRef:recipientRef` and `load:loadRef`. */
export const BUTTON_ID_SEPARATOR = ':';
export const LIST_ROW_ID_PREFIX = 'load:';
/** LS_N_0103 Compare bids: a row of the bids list carries `bid:<bidId>`. */
export const BID_ROW_ID_PREFIX = 'bid:';

/** A load display code inside typed text ("LOAD-1008"); its digits are never a rate. */
export const LOAD_CODE_IN_TEXT_PATTERN = /\bLOAD-\d+\b/gi;
/** A message that is only a load code — the user naming a row of their "Choose load" list. */
export const BARE_LOAD_CODE_PATTERN = /^\s*(LOAD-\d+)\s*$/i;

/** A typed rate outside this range is not treated as a rate (avoids "10 baje" → ₹10). */
export const TYPED_RATE_RANGE = { min: 1_000, max: 1_000_000 } as const;
export const RATE_SUFFIX_MULTIPLIER = 1_000; // "45k", "45 hazar"

/** The template whose Give rate form (WhatsApp Flow ls_rate_form) is taken on WhatsApp, and the
 *  fields the form returns on submit (load-flow spec §5). */
export const RATE_REQUEST_TEMPLATE_KEY = 'LS_N_0105';
/** Every message whose Give rate button opens ls_rate_form: LS_N_0105 (v1, v2) to brokers,
 *  BID-T1 (v1, v2) / BID-T8 to the shipper's own transporters, and Placement console v2's Reduce
 *  bid (BID-T5) and Give or update rate (PLC-03 / PLC-04). */
export const RATE_FORM_TEMPLATE_KEYS: readonly string[] = [
  RATE_REQUEST_TEMPLATE_KEY,
  'LS_N_0105_V2',
  'BID_T1',
  'BID_T1_V2',
  'BID_T8',
  'BID_T5',
  'PLC_03',
  'PLC_04',
];
/** LS_N_0070: its I still want the truck asks for a new memo (ShipperReplyActions). */
export const MEMO_TIMED_OUT_TEMPLATE_KEY = 'LS_N_0070';
/** MEMO-01: its Yes / Not available answer whether the truck is still free, not a bid. */
export const TRUCK_CHECK_TEMPLATE_KEY = 'MEMO_01';
/** LS_N_0067: Negotiate opens ls_price_form (screen PRICE); its submit is the shipper's counter to
 *  Loadsmart's bid. The price is read from `price` (or `rate`). */
export const PRICE_FORM_TEMPLATE_KEYS: readonly string[] = [
  'LS_N_0067',
  'NEG_01',
  'NEG_02',
  'PLC_02',
  'TRANSPORTER_PRICE_FORM',
];
export const PRICE_FORM_FIELDS = ['price', 'rate'] as const;
/** BID-T5: its Reduce bid opens ls_price_form (BID-T6); the submit is a reduction of his own bid,
 *  not the shipper's counter, so it is routed apart from PRICE_FORM_TEMPLATE_KEYS. */
export const REDUCE_BID_TEMPLATE_KEY = 'BID_T5';
/** BID-T4: the confirmation after a saved bid or reduction. */
export const BID_RECEIVED_TEMPLATE_KEY = 'BID_T4';
export const RATE_FORM_FIELDS = { rate: 'rate', truckNumber: 'truck_no' } as const;

/** The templates whose Accept opens the truck form (WhatsApp Flow ls_truck_form): LS_N_0120 v1
 *  and v2. Its submit (the truck number) is the indent's acceptance (load-flow spec §13). */
export const TRUCK_FORM_TEMPLATE_KEYS: readonly string[] = ['LS_N_0120', 'LS_N_0120_V2', 'PLC_01'];
/** Set-price load requests: Accept opens ls_truck_form, and the submit is a bid at that price. */
export const SET_PRICE_REQUEST_TEMPLATE_KEYS: readonly string[] = [
  'TRANSPORTER_LOAD_REQUEST',
  'BROKER_LOAD_REQUEST',
];
/** The published ls_price_form (load-flow spec §5), for sending it outside a template. */
export const PRICE_FORM_FLOW = {
  flowId: '1675735774247339',
  screen: 'PRICE',
  buttonText: 'Send price',
} as const;
/** LS_N_0107: Send driver details opens ls_driver_form (driver name, mobile, DL photos). Until the
 *  DL OCR is built its submit goes to Placement, who enters the DL number and date of birth. */
export const DRIVER_FORM_TEMPLATE_KEYS: readonly string[] = ['LS_N_0107'];
export const TRUCK_FORM_FIELDS = { truckNumber: 'truck_no' } as const;
/** LS_N_0121 and its reminder BID-T9: Send details opens ls_truck_driver_form — the truck (only
 *  when missing), the driver's name and mobile, the DL number and date of birth (Sarathi checks
 *  them at once) and the DL front and back photos (for manual verification). */
export const DISPATCH_FORM_TEMPLATE_KEYS: readonly string[] = ['LS_N_0121', 'BID_T9'];
export const DISPATCH_FORM_FIELDS = {
  truckNumber: 'truck_no',
  driverName: 'driver_name',
  driverMobile: 'driver_phone',
  licenceNumber: 'dl_number',
  dateOfBirth: 'dl_dob',
  dlFront: 'dl_front',
  dlBack: 'dl_back',
} as const;
/** LS_N_0138 Still need it opens ls_new_reporting_form: the new reporting date (YYYY-MM-DD) and
 *  time (HH:mm, India time). */
export const NO_TRUCK_TEMPLATE_KEY = 'LS_N_0138';
export const NEW_REPORTING_FORM_FIELDS = {
  date: 'reporting_date',
  time: 'reporting_time',
} as const;

export const INDIAN_TRUCK_NUMBER_PATTERN = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/;
export const INDIAN_MOBILE_PATTERN = /^[6-9]\d{9}$/;
export const INDIAN_MOBILE_DIGITS = 10;

/** 24-h customer service window: session messages only inside it, templates outside. */
export const CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export const MESSAGING_QUEUES = {
  outbound: 'whatsapp-outbound',
  inbound: 'whatsapp-inbound',
  schedules: 'whatsapp-schedules',
} as const;

/** Under Meta's 80 msg/s default throughput. */
export const OUTBOUND_SEND_RATE_PER_SECOND = 50;

/** Inbound processing: one sender at a time, in arrival order (finding G2). */
export const INBOUND_SENDER_LOCK_PREFIX = 'whatsapp:sender-lock:';
export const INBOUND_SENDER_LOCK_TTL_MS = 30_000;
export const INBOUND_SENDER_BATCH_SIZE = 50;
export const INBOUND_JOB_NAMES = {
  processSender: 'process-sender',
  applyStatus: 'apply-status',
} as const;
/** A busy sender lock is retried quickly; many attempts so a burst never drops a message. */
export const INBOUND_JOB_RETRY = { attempts: 20, backoffMs: 1_000 } as const;
export const INBOUND_WORKER_CONCURRENCY = 5;
/** Lock key prefix that serialises delivery statuses per message_log row. */
export const STATUS_LOCK_PREFIX = 'status:';

/** Which recipient-load stages accept each kind of typed / attached value. */
export const STAGES_ACCEPTING_VALUE = {
  // A new rate also revises a bid whose truck number is still to come.
  rate: ['awaiting_rate', 'offered', 'awaiting_truck'],
  truck: ['awaiting_truck'],
  dispatch: ['awaiting_dispatch'],
  slip: ['awaiting_slip'],
  // A question is taken by its own path (right after the ask), not by a load's stage.
  question: [],
} as const;

/** A typed value waiting for a "Load chunein" pick expires after this (finding G4). */
export const LOAD_PICK_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * A value sent without a swipe goes to the load we last asked for it ("LOAD-1008: Send the truck
 * number") when that ask is this recent and no other waiting load was asked for it in that time.
 */
export const LAST_ASK_WINDOW_MS = 4 * 60 * 60 * 1000;

/** A tap (or list pick) on a message whose WAMID hasn't come yet: MSG91 returns only a request
 *  id on send, and its delivery report with the WAMID can reach us after the user's tap (seen
 *  20 Nov: the report came ~6 min late). The tap waits up to `windowMs` from when we stored it,
 *  looked at again every `retryMs`, before it is given up with a reply. */
export const TAPPED_MESSAGE_WAIT = { windowMs: 5 * 60 * 1000, retryMs: 30 * 1000 } as const;

/** Which typed value each prompt asks for (a message_log row's `kind`). */
export const VALUE_ASKED_BY_PROMPT = {
  rate_request: 'rate',
  // The shipper's counter price is read as a typed rate.
  price_request: 'rate',
  dispatch_request: 'dispatch',
  slip_request: 'slip',
} as const;

/** MSG91 message types we can't read but answer with "we can only read text and photos". Others
 *  of type 'other' (reactions, system events, deleted messages) get no reply. */
export const UNREADABLE_REPLIED_TYPES = [
  'audio',
  'voice',
  'video',
  'location',
  'contacts',
  'sticker',
] as const;

/** Load-flow templates that themselves ask for a value — "Reply with the truck number, driver
 *  name…" after the award (LS_N_0107 to the broker, LS_N_0121 to the transporter). Offers
 *  (LS_N_0105, LS_N_0119…) are not asks. */
export const VALUE_ASKED_BY_TEMPLATE = {
  LS_N_0107: 'dispatch',
  LS_N_0121: 'dispatch',
  BID_T9: 'dispatch',
  // The driver's photo (or PDF) reply to "Photo not accepted" is the rejected document's next
  // version (a slip: any attachment).
  LS_N_0129: 'slip',
  // The broker's photo reply to "Send the loading slip" is the loading slip.
  LS_N_0111: 'slip',
} as const;

/** LS_N_0129 — a driver's photo reply isn't matched to loads in these stages (nothing can be
 *  asked for again any more). */
export const DRIVER_PHOTO_CLOSED_STATUSES = [
  'created',
  'bids_received',
  'closed',
  'cancelled',
] as const;

/** LS_N_0129 — the file name a driver's WhatsApp photo is stored under when it came without one. */
export const DRIVER_PHOTO_FALLBACK_NAME = 'whatsapp-photo';

/** LS_N_0126 — a payment proof stored as a PDF goes as the _pdf version (else _img). */
export const PDF_FILE_PATTERN = /\.pdf$/i;

/** LS_N_0129 — not in the template: which rejected document the message asked for, so a reply to
 *  it replaces that one (message_log.variables). */
export const DOCUMENT_ID_VARIABLE = 'document_id';

/** LS_N_0129's {{doc_type}} per load document type (the driver app names them per language). */
export const DRIVER_DOCUMENT_NAMES: Record<string, string> = {
  invoice: 'Goods invoice',
  eway_bill: 'E-way bill',
  signed_lr: 'Signed LR',
  loading_photo: 'Loading photo',
  weighing_slip: 'Weighing slip',
  pod_front: 'POD',
  pod_back: 'POD back',
  stamped_invoice: 'Stamped invoice',
  damage_photo: 'Damage photo',
};

/** Key in message_log.variables marking a load info text that also asks for a value
 *  ("Done. Send the truck number if you have it."). */
export const ASKS_FOR_VARIABLE = 'asksFor';

/** Inbound resolutions that count as the recipient's decision on an offer (changed-answer guard). */
export const DECISIVE_RESOLUTIONS = [
  'accepted',
  'negotiating',
  'rejected',
  'bid_recorded',
] as const;

/** A recipient's answer to an offer that decides its next stage (Part 5 stage memory). */
export const OFFER_ANSWER_RESOLUTIONS = ['accepted', 'negotiating', 'rejected'] as const;

/** How far back an unanswered indent stays answerable on WhatsApp (an indent has no 4-h window). */
/** load_route_changes.reason when the contracted transporter rejects an indent on WhatsApp. */
export const INDENT_REJECTED_ON_WHATSAPP_REASON = 'Rejected by the transporter on WhatsApp';

export const INDENT_OFFER_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/** Max length of a "Load chunein" row description (Meta list rows: 72 chars). */
export const LANE_LABEL_MAX_LENGTH = 72;

export const OUTBOUND_JOB_NAME = 'send';
export const OUTBOUND_JOB_RETRY = { attempts: 5, backoffMs: 2_000 } as const;

/** Why a message was not sent (stored in message_log.suppressed_reason). */
export const SUPPRESSED_REASONS = {
  windowClosedNoTemplate: 'window_closed_no_template',
  templateNotConfigured: 'template_not_configured',
  noOptIn: 'no_opt_in',
  providerNotConfigured: 'provider_not_configured',
  /** Channel rules (channel-policy.ts). */
  updateAppOnly: 'update_app_only',
  beforeLoadMemo: 'before_load_memo',
  driverUsesApp: 'driver_uses_app',
  receiverSmsOnly: 'receiver_sms_only',
  supplySideWhatsappOnly: 'supply_side_whatsapp_only',
} as const;

/** Session prompts that must become a template once the 24-h window has closed (finding G1). */
export const PROMPT_FALLBACK_TEMPLATES = {
  rate_request: null,
  price_request: null,
  dispatch_request: null,
  slip_request: null,
  price_form: null,
} as const;

export const LOAD_PICKER_LABELS = {
  buttonText: 'Choose load',
  sectionTitle: 'Your open loads',
} as const;

/** A delivery report with an unknown request id is matched to the latest message to that number
 *  sent this long before the report (plan note 17). */
export const STATUS_MATCH_WINDOW_MS = 30 * 60 * 1000;

/** The URL set in the MSG91 panel (with `?token=MSG91_WEBHOOK_TOKEN`). Mounted in publicRouters,
 *  so the full path is POST /v1/webhooks/msg91/whatsapp. */
export const MSG91_WHATSAPP_WEBHOOK_PATH = '/webhooks/msg91/whatsapp';

/** Only a wrong token gets a 4xx (MSG91 pauses a webhook that answers 4XX). */
export const WEBHOOK_RESPONSE_STATUS = { ok: 200, unauthorized: 401 } as const;

/** Window of the outbound BullMQ limiter (OUTBOUND_SEND_RATE_PER_SECOND per window). */
export const OUTBOUND_LIMITER_WINDOW_MS = 1_000;

/** `actor` on message_log rows we send on our own. */
export const MESSAGING_ACTORS = {
  loadBoard: 'system:load-board',
  loadPosting: 'system:load-posting',
  notifications: 'system:notifications',
  replyRouter: 'whatsapp:reply-router',
  loadNotices: 'system:load-notices',
  templateFallback: 'system:template-fallback',
} as const;

/** WhatsApp (Meta) failures that mean the template itself can't be used: it doesn't exist /
 *  isn't approved (132001), is paused (132015) or disabled (132016). A template with a
 *  fallbackTemplateKey (a v2 waiting on approval) is then sent as its fallback (spec C21). */
export const TEMPLATE_UNAVAILABLE_ERROR_CODES: readonly string[] = ['132001', '132015', '132016'];

/** MSG91's answer to a send whose template it can't use, matched on its text: it names the
 *  template and says it isn't there or isn't approved. ⚠️ Inferred — check against the first real
 *  rejection and tighten. */
export const TEMPLATE_UNAVAILABLE_TEXT_PATTERN =
  /template[^"]{0,80}(not found|not exist|does not exist|doesn't exist|not approved|pending|rejected|paused|disabled|inactive|invalid)|(132001|132015|132016)/i;

/** A WhatsApp report that means the offer reached the transporter (load_recipients → sent). */
export const REACHED_DELIVERY_STATUSES: readonly MessageLogStatus[] = ['sent', 'delivered', 'read'];

/** Loads a transporter can still answer on WhatsApp (market + indent postings, not yet assigned). */
export const WHATSAPP_ANSWERABLE_LOAD_STATUSES = ['created', 'bids_received'] as const;
export const WHATSAPP_ANSWERABLE_POSTING_TYPES = ['market_fleet', 'indent'] as const;

/** How Loadsmart appears in the shipper's message log instead of a partner's name. */
export const LOADSMART_DISPLAY_NAME = 'Loadsmart';
/** Who the shipper may see messages to: their own team, their receivers, their drivers and (not
 *  on Loadsmart loads) their own transporters. Loadsmart's partners are never shown. */
export const SHIPPER_VISIBLE_RECIPIENT_KINDS: readonly MessageRecipientKind[] = [
  'shipper_user',
  'receiver',
  'driver',
  'transporter',
];

/** {{shipper_name}} when the shipper's organisation has no name on file. */
export const SHIPPER_NAME_FALLBACK = 'your customer';
/** A template variable can't be empty (MSG91 / Meta reject an empty parameter). */
export const TEMPLATE_VALUE_NOT_GIVEN = '-';
/** LS_N_0118's {{vehicle_no}} for a bidder whose bid names no truck yet (user, 3 Dec). */
export const LOAD_CANCELLED_NO_TRUCK = 'Not assigned';
/** {{issue_type}} on LS_N_0114 and LS_N_0125: the delivery issue noted on the POD. */
export const ISSUE_TYPE_LABELS: Readonly<Record<string, string>> = {
  shortage: 'Shortage',
  damage: 'Damage',
  wet: 'Wet goods',
  both: 'Shortage and damage',
  pilferage: 'Pilferage',
};

/** LS_N_0123's Track truck link ends in the trip's tracking code (loadsmart.in/track/{code}).
 *  The tracking team will supply the code; until then a fixed value keeps the button valid. */
export const TRACKING_CODE_PENDING = 'pending';

/** {{odc}} and {{note}} on the v2 transporter templates (load-flow spec, BID-T1 / LS_N_0120). */
export const ODC_YES_TEXT = 'Yes, over-dimensional cargo';
export const ODC_NO_TEXT = 'No';
export const NOTE_NONE_TEXT = 'None';
/** Offer values (rupees, reporting time) are written the Indian way, in India time. */
export const INDIAN_NUMBER_LOCALE = 'en-IN';
export const REPORTING_TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
};

// ---- Load notices on WhatsApp (catalog LS_N_0069, 0107–0130): memo, confirmations, papers,
// payments and the original POD.

/** The daily original POD follow-up (LS_N_0115 reminders, LS_N_0116 penalty), 10:00 IST. */
export const ORIGINAL_POD_FOLLOW_UP_JOB = 'original-pod-follow-ups';
export const ORIGINAL_POD_FOLLOW_UP_CRON = '0 10 * * *';
export const ORIGINAL_POD_FOLLOW_UP_TIME_ZONE = 'Asia/Kolkata';
/** LS_N_0115 reminders, in days before the original POD is due: the catalog's "day 10, day 18
 *  and day 20" for a 20-day due date, kept relative to the settings' due days. */
export const ORIGINAL_POD_REMINDER_DAYS_BEFORE_DUE = [10, 2, 0] as const;
/** LS_N_0116: the day after the due date, then every 7 days until the original is received. */
export const ORIGINAL_POD_PENALTY_REPEAT_DAYS = 7;
/** Original POD tracker statuses the partner is still chased in (not sent yet, not reachable). */
export const ORIGINAL_POD_CHASED_STATUSES = ['yet_to_dispatch', 'not_contactable'] as const;
/** A follow-up already sent within this window is not sent again (one per day, even if the job
 *  re-runs). */
export const FOLLOW_UP_DEDUPE_WINDOW_MS = 20 * 60 * 60 * 1000;

/** {{payment_head}} on LS_N_0112, per Loadsmart partner payment type. */
export const PARTNER_PAYMENT_HEADS = { advance: 'Advance', balance: 'Balance' } as const;

/** {{pod_due_date}}: "25 Nov", India time. */
export const DUE_DATE_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Kolkata',
};

/** The load stage a memo waits at for the shipper's acceptance (accepting it moves the load to
 *  Truck assigned). */
export const MEMO_WAITING_LOAD_STATUS = 'bids_received';

/** A load bid still open for the shipper to accept. */
export const LIVE_BID_STATUS = 'received';
/** {{truck_type}} when the posting names no truck length. */
export const TRUCK_LABEL_FALLBACK = 'Truck';
/** LS_N_0103: the first bid at once, then at most one roll-up per this interval. */
export const BIDS_ROLLUP_INTERVAL_MS = 30 * 60 * 1000;
/** The delayed roll-up job on the whatsapp-schedules queue, one per load (jobId prefix + load id;
 *  BullMQ job ids must not contain ':'). */
export const BIDS_ROLLUP_JOB = 'bids-received-rollup';
export const BIDS_ROLLUP_JOB_ID_PREFIX = 'bids-rollup-';
/** LS_N_0069 again to the shipper when this much of the load memo's time is left (catalog: "P1
 *  when 20 minutes are left"). */
/** The extra variable LS_N_0069 / MEMO-02 messages carry (not in the template): the memo version
 *  they are for — a tap on an older version is answered "A newer memo has been sent". */
export const MEMO_ID_VARIABLE = 'memo_id';
/** A stored (non-template) variable naming the bid a message is about: on LS_N_0067 the Loadsmart
 *  bid it was for (a tap on an older one is told the bid was updated); on NEG-01 / NEG-02 / NEG-03
 *  the bid a tap acts on. */
export const BID_ID_VARIABLE = 'bid_id';
/** A stored variable saying which BID-S2 send this was (`close` or `reminder`). */
export const BIDDING_STEP_VARIABLE = 'bidding_step';
/** The extra variable LS_N_0084 carries (not in the template): the bill's expiry and the check
 *  ('12h' / '4h') — a retried check isn't sent twice. */
export const EWB_CHECK_VARIABLE = 'ewb_check';
/** The extra variables LS_N_0078 carries (not in the template): the charge it asks about (a tap
 *  decides that charge) and which send this is ('first' / '6h' / '1d') — each goes once. */
/** The longest question a charge takes (load_charges.query_reason is 500 characters). */
export const CHARGE_QUERY_MAX_LENGTH = 500;
/** The extra variable LS_N_0100 carries (not in the template): the cancellation it is for. */
export const CANCELLATION_ID_VARIABLE = 'cancellation_id';
export const CHARGE_ID_VARIABLE = 'charge_id';
/** LS_N_0078's Approve charge approves the charge the message was sent for (ShipperReplyActions). */
export const CHARGE_APPROVAL_TEMPLATE_KEY = 'LS_N_0078';
export const CHARGE_STEP_VARIABLE = 'charge_step';

export const MEMO_REMINDER_BEFORE_EXPIRY_MS = 20 * 60 * 1000;
/** NEG-01: the counter offer is sent again once if the transporter hasn't answered by then. */
export const COUNTER_OFFER_REMINDER_AFTER_MS = 15 * 60 * 1000;

/** The delayed memo reminder on the whatsapp-schedules queue, one per memo version. */
/** LS_N_0107: the form reminder if the broker hasn't sent the driver details after this long. */
export const DRIVER_FORM_REMINDER_AFTER_MS = 15 * 60 * 1000;

export const MEMO_REMINDER_JOB = 'memo-expiry-reminder';
export const MEMO_REMINDER_JOB_ID_PREFIX = 'memo-reminder-';

/** BID-T9: the details reminder 30 minutes after LS_N_0121, and the shipper's Remind no more
 *  often than every 10 minutes. */
export const DETAILS_REMINDER_AFTER_MS = 30 * 60 * 1000;
export const DETAILS_REMIND_MIN_GAP_MS = 10 * 60 * 1000;
export const DETAILS_REMINDER_JOB = 'details-reminder';
/** LS_N_0132 / LS_N_0081 delayed asks (whatsapp-schedules queue); job id = prefix + kind + load. */
export const LOAD_NOTICE_REMINDER_JOB = 'load-notice-reminder';
export const LOAD_NOTICE_REMINDER_JOB_ID_PREFIX = 'load-notice-reminder-';
/** LS_N_0132 — the driver is asked again this long after arrival if there is still no POD. */
export const SEND_POD_REMINDER_AFTER_MS = 3 * 60 * 60 * 1000;
/** LS_N_0111 — the broker is asked for the loading slip again this long after the truck is loaded. */
export const LOADING_SLIP_REMINDER_AFTER_MS = 2 * 60 * 60 * 1000;
/** LS_N_0081 — the shipper is asked again this long before the ETA (else the deliver-by time). */
export const ADD_RECEIVER_REMINDER_BEFORE_MS = 4 * 60 * 60 * 1000;
export const DETAILS_REMINDER_JOB_ID_PREFIX = 'details-reminder-';
/** {{vehicle_no}} before the transporter has named a truck (LS_N_0121, BID-T9). */
export const VEHICLE_TO_BE_ADDED = 'to be added';
/** BID-T9's {{missing_items}}, in the order the memo needs them. */
export const DISPATCH_ITEM_LABELS = {
  truck: 'truck number',
  driverName: 'driver name',
  driverMobile: 'driver mobile',
  dlFront: 'DL front photo',
  dlBack: 'DL back photo',
} as const;

/** LS_N_0108 / 0108B: the failed truck or driver, stored with the message (not in the template). */
export const FAILED_ITEM_VARIABLE = 'failed_item';
/** LS_N_0108 for a truck refused before the sender held the load (not in the template): what
 *  Send new truck repeats — 'truck' (the truck number alone), 'set_price' (Accept on a set-price
 *  request) or the rate that was bid. */
export const BID_RETRY_VARIABLE = 'bid_retry';
export const BID_RETRY = { truck: 'truck', setPrice: 'set_price' } as const;
/** LS_N_0108: Send new truck opens ls_truck_form; its submit replaces the truck on the load. */
export const TRUCK_REPLACEMENT_TEMPLATE_KEY = 'LS_N_0108';
/** LS_N_0081: Add contact opens ls_receiver_form; its submit saves the receiver on the load. */
export const RECEIVER_FORM_TEMPLATE_KEY = 'LS_N_0081';

/** LS_N_0091: Record payment opens ls_payment_form; its submit is the shipper's reported payment. */
export const PAYMENT_FORM_TEMPLATE_KEY = 'LS_N_0091';
/** LS_N_0079: the same form on Advance due; its submit is the shipper's reported advance. */
export const ADVANCE_FORM_TEMPLATE_KEY = 'LS_N_0079';
/** Every template whose button opens ls_payment_form. */
export const PAYMENT_FORM_TEMPLATE_KEYS: readonly string[] = [
  PAYMENT_FORM_TEMPLATE_KEY,
  ADVANCE_FORM_TEMPLATE_KEY,
];
/** ls_payment_form's fields (WhatsApp Flow, screen PAYMENT). The proof is a photo or PDF. */
export const PAYMENT_FORM_FIELDS = {
  amount: 'amount',
  utr: 'utr',
  proof: 'payment_proof',
} as const;

/** LS_N_0074: Upload papers opens ls_papers_form (1208938151700050, screen INVOICE); its submit
 *  puts the papers on the load and, when ticked, asks for an e-LR. */
export const PAPERS_FORM_TEMPLATE_KEY = 'LS_N_0074';
/** ls_papers_form's fields (WhatsApp Flow). Each paper is a PDF or photo; the tick is a boolean
 *  or a list holding the option. Field names are the form's — change them here if Meta's differ. */
export const PAPERS_FORM_FIELDS = {
  invoice: 'goods_invoice',
  ewayBill: 'eway_bill',
  lr: 'lr',
  elr: 'issue_elr',
} as const;

/** Where a Flow form's answer carries the `flow_token` we sent in its button (our message_log
 *  id; Meta's default is "unused"). */
export const FLOW_TOKEN_FIELD = 'flow_token';

/** A message_log id as it comes back in `flow_token`: checked before it is looked up. */
export const MESSAGE_LOG_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The templates whose button opens a WhatsApp Flow form we handle (rate, truck, new truck,
 *  receiver). A form answer with no `replyMsgId` is matched to the newest of these sent to the
 *  sender (LAST_ASK_WINDOW_MS). */
export const FLOW_FORM_TEMPLATE_KEYS: readonly string[] = [
  ...RATE_FORM_TEMPLATE_KEYS,
  ...PRICE_FORM_TEMPLATE_KEYS,
  REDUCE_BID_TEMPLATE_KEY,
  ...TRUCK_FORM_TEMPLATE_KEYS,
  ...SET_PRICE_REQUEST_TEMPLATE_KEYS,
  ...DRIVER_FORM_TEMPLATE_KEYS,
  TRUCK_REPLACEMENT_TEMPLATE_KEY,
  RECEIVER_FORM_TEMPLATE_KEY,
  ...PAYMENT_FORM_TEMPLATE_KEYS,
  PAPERS_FORM_TEMPLATE_KEY,
];
/** ls_receiver_form's fields (WhatsApp Flow, screen RECEIVER). */
export const RECEIVER_FORM_FIELDS = { name: 'receiver_name', phone: 'receiver_phone' } as const;

/** LS_N_0104: the rejecting transporter, stored with the message (not in the template). */
export const TRANSPORTER_ID_VARIABLE = 'transporter_id';

/** MEMO-01 again when the broker / transporter hasn't answered whether the truck is free. */
export const TRUCK_CHECK_REMINDER_AFTER_MS = 30 * 60 * 1000;
export const TRUCK_CHECK_REMINDER_JOB = 'truck-check-reminder';
export const TRUCK_CHECK_REMINDER_JOB_ID_PREFIX = 'truck-check-reminder-';
/** MEMO-01's {{shipper_name}} on a Loadsmart load: the broker never sees who the shipper is. */
export const LOADSMART_CUSTOMER_LABEL = 'The customer';
/** The Loadsmart sourcing status once Loadsmart's bid won the load (its partner is on the truck). */
export const LOADSMART_WON_SOURCING_STATUS = 'won';
