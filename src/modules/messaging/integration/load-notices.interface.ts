import type { TemplateHeaderImage } from '../providers/whatsapp-provider.interface';
import type { NewTripDetails } from '../../loads/utils/new-trip.interface';
import { LoadBidEntity } from '../../loads/bids/load-bid.entity';
import type {
  MemoResendRequestResult,
  TruckAvailabilityResult,
} from '../../loads/utils/load-memo.interface';
import { LoadEntity } from '../../loads/entities/load.entity';
import { LoadPaymentEntity } from '../../loads/entities/load-payment.entity';
import { LoadChargeEntity } from '../../loads/money/load-charge.entity';
import { LoadMemoEntity } from '../../loads/memo/load-memo.entity';
import { AcceptMemoInput } from '../../loads/utils/load-memo.interface';
import type { UnloadingDetailsInput } from '../../loads/utils/load.interface';
import { LsPartnerPaymentEntity } from '../../loadsmart-ops/entities/ls-partner-payment.entity';
import { InboundResolution } from '../messaging.types';
import type { OutboundRecipient } from '../outbound/outbound-message.service';
import { TemplateKey } from '../templates/template-registry';

/**
 * The shapes behind the load-flow WhatsApp notices (load-party-whatsapp.ts, load-notice-store.ts)
 * and the shipper's WhatsApp answers (shipper-reply-actions.ts): what they read, and the ports
 * the load services satisfy.
 */

// ---- Load notices

/** Someone a load notice goes to. */
export interface NoticeContact {
  id: string;
  name: string | null;
  phone: string;
}

/** A partner who bid on Loadsmart's sourcing of a load, with the truck on its latest bid that
 *  names one (LS_N_0118 quotes it). */
export interface PartnerBidderContact extends NoticeContact {
  vehicleNumber: string | null;
}

/** One LS_N_0118 recipient and the truck number its message quotes. */
export interface LoadCancelledTarget {
  recipient: OutboundRecipient;
  vehicleNo: string;
}

/** A load with the places and times its notices quote. */
export interface NoticeLoad {
  load: LoadEntity;
  /** Pickup area ("Gurugram 122001") — {{origin}} / {{from_area}}. */
  origin: string;
  /** Drop city — {{destination}} / {{to_area}}. */
  destination: string;
  /** "lat,lng" of the drop point, else its address — the Get directions link. */
  destinationQuery: string;
  /** When the truck must report at pickup. */
  reportingAt: Date | null;
  /** The posting's deliver-by time — LS_N_0081's reminder falls back to it with no ETA. */
  deliverByAt: Date | null;
  /** "32 ft" ({{truck_type}}). */
  truckLabel: string;
}

/** LS_N_0128 "New trip": the load's driver and where and when they report. */
export interface NewTripNotice {
  load: LoadEntity;
  driverPhone: string | null;
  driverName: string | null;
  trip: NewTripDetails;
}

/** A load's live bids as the shipper sees them: how many, and the lowest rate. */
export interface LiveBidSummary {
  count: number;
  bestRate: string | null;
}

/** The last time a template went to a recipient for a load, and what it said. */
export interface LastSent {
  createdAt: Date;
  variables: Record<string, unknown> | null;
}

/** The partner Loadsmart put on a load it won, with the rate agreed with them. */
export interface LoadPartner {
  contact: NoticeContact;
  partnerRate: string | null;
}

/** An original POD still awaited from the partner. */
export interface AwaitedOriginalPod {
  tenantId: string;
  loadId: string;
  deliveredOn: string;
}

export interface LoadNoticeStore {
  findLoad(tenantId: string, loadId: string): Promise<NoticeLoad | null>;
  findTransporter(tenantId: string, transporterId: string): Promise<NoticeContact | null>;
  findLoadPartner(loadId: string): Promise<LoadPartner | null>;
  /** A broker by id — also one who hasn't won the load. */
  findPartner(partnerId: string): Promise<NoticeContact | null>;
  findUser(userId: string): Promise<(NoticeContact & { tenantId: string | null }) | null>;
  /** Every user on the shipper account with a phone number — LS_N_0069 goes to each of them. */
  listAccountUsersWithPhone(tenantId: string): Promise<NoticeContact[]>;
  /** What the memo still needs from the transporter (BID-T9 {{missing_items}}), in order. */
  missingDispatchItems(tenantId: string, load: LoadEntity): Promise<string[]>;
  /** The load has a current (not superseded) loading slip on it, of any review status. */
  hasLoadingSlip(tenantId: string, loadId: string): Promise<boolean>;
  /** When this template last went to this recipient on the load, or null. */
  lastSentAt(
    loadId: string,
    templateKey: TemplateKey,
    recipientRefId: string,
  ): Promise<Date | null>;
  /** The load's newest memo version, or null. */
  latestMemoId(tenantId: string, loadId: string): Promise<string | null>;
  shipperName(tenantId: string): Promise<string | null>;
  findBid(tenantId: string, bidId: string): Promise<LoadBidEntity | null>;
  findMemo(tenantId: string, memoId: string): Promise<LoadMemoEntity | null>;
  findPartnerPayment(partnerPaymentId: string): Promise<LsPartnerPaymentEntity | null>;
  findLoadPayment(tenantId: string, paymentId: string): Promise<LoadPaymentEntity | null>;
  findLoadCharge(tenantId: string, chargeId: string): Promise<LoadChargeEntity | null>;
  /** The driver with this number is signed in on the driver app (a live session with a push token). */
  driverHasApp(phone: string): Promise<boolean>;
  /** LS_N_0128 — the load's driver (number from the load, else the linked driver's) and where and
   *  when they report; null when the load doesn't exist. */
  findNewTrip(tenantId: string, loadId: string): Promise<NewTripNotice | null>;
  /** A WhatsApp with this template already went (or is queued) to this recipient for this load,
   *  since `since` when given. Suppressed rows don't count. */
  hasSent(
    loadId: string,
    templateKey: TemplateKey,
    recipientRefId: string,
    since?: Date,
  ): Promise<boolean>;
  /** Original PODs the partner is still being chased for. */
  listAwaitedOriginalPods(): Promise<AwaitedOriginalPod[]>;
  /** The partner wrote back about this load (a tap or a message) since `since`. */
  partnerRepliedSince(loadId: string, partnerId: string, since: Date): Promise<boolean>;
  liveBidSummary(tenantId: string, loadId: string): Promise<LiveBidSummary>;
  /** The variables of every message of this template sent to this recipient on this load. */
  sentVariables(
    loadId: string,
    templateKey: TemplateKey,
    recipientRefId: string,
  ): Promise<Record<string, unknown>[]>;
  lastSent(
    loadId: string,
    templateKey: TemplateKey,
    recipientRefId: string,
  ): Promise<LastSent | null>;
  /** The shipper's transporters who bid on the load. */
  listTransporterBidders(tenantId: string, loadId: string): Promise<NoticeContact[]>;
  /** The partners who bid on Loadsmart's sourcing of the load. */
  listPartnerBidders(loadId: string): Promise<PartnerBidderContact[]>;
  /** The load's received bids (expiry not yet applied), for BID-T5's positions. */
  listReceivedBids(tenantId: string, loadId: string): Promise<LoadBidEntity[]>;
  /** Every transporter who got the requirement (posting recipients, including those who rejected
   *  or never replied) plus any who bid: the audience of LS_N_0122. */
  listTransporterRequirementRecipients(tenantId: string, loadId: string): Promise<NoticeContact[]>;
  /** Every broker Placement sent the requirement to, plus any who bid: the audience of
   *  LS_N_0109. */
  listPartnerRequirementRecipients(loadId: string): Promise<NoticeContact[]>;
}

/** Who a load-flow notice can go to on the offer side: the shipper's transporters and
 *  Loadsmart's partners (brokers). */
export type NoticeRecipientKind = 'transporter' | 'partner';

/** A signed link to a stored file (the payment proof), fetchable by MSG91 / Meta. */
export type FileLinker = (fileKey: string) => Promise<string>;

/** One load whose bids roll up for the shipper (LS_N_0103). */
export interface BidsRollupJob {
  tenantId: string;
  loadId: string;
}

/** Queues the roll-up for later — one pending per load. */
export type RollupScheduler = (job: BidsRollupJob, delayMs: number) => Promise<void>;

/** One load memo version to remind the shipper about before it expires (LS_N_0069). */
export interface MemoReminderJob {
  tenantId: string;
  loadId: string;
  memoId: string;
}

/** Queues the memo reminder for later — one per memo version. */
export type MemoReminderScheduler = (job: MemoReminderJob, delayMs: number) => Promise<void>;

export interface NoticeSendOptions {
  /** Send only if this template never went to this recipient for this load. */
  once?: boolean;
  headerDocument?: { link: string; filename: string };
  headerImage?: TemplateHeaderImage;
  driverHasApp?: boolean;
  /** Values handed to the template's Flow form when it opens (BID-T5's `max_allowed`). */
  flowData?: Record<string, string>;
}

// ---- The shipper's answers (Loadsmart's bid, the load memo)

/** A shipper user who posted loads. */
export interface ShipperUser {
  id: string;
  tenantId: string | null;
}

/** A load the shipper user may answer on WhatsApp. */
export interface ShipperLoad {
  tenantId: string;
  loadId: string;
  loadCode: string;
  vehicleNumber: string | null;
  driverName: string | null;
}

/** The bid behind a tapped LS_N_0067 message. */
export interface TappedBid {
  bidId: string;
  status: string;
  rejectionReason: string | null;
}

/** LS_N_0138 answers — LsPlacementBiddingService satisfies this. */
export interface NoTruckGateway {
  placedElsewhere(
    tenantId: string,
    loadId: string,
    userId: string,
  ): Promise<'stopped' | 'already_closed'>;
  stillNeedIt(
    tenantId: string,
    loadId: string,
    userId: string,
    reportingAt: Date,
  ): Promise<{ outcome: 'reopened'; reportingAt: Date } | { outcome: 'already_closed' }>;
}

/** LS_N_0137 Not confirmed by me — LsPlacementOfferService satisfies this. */
export interface CallRateGateway {
  disputeCallRate(
    tenantId: string,
    loadId: string,
    userId: string,
  ): Promise<'disputed' | 'already_disputed' | 'confirmed_by_memo' | 'no_call_rate'>;
}

/** Loadsmart's live bid on a load, as the shipper answers it. */
export interface LiveLoadsmartBid {
  id: string;
  rate: string;
}

/** A live bid on the load, for the Compare bids list. */
export interface LiveBidSummaryRow {
  id: string;
  rate: string;
  vehicleNumber: string | null;
  source: 'transporter' | 'loadsmart' | string;
  /** The bidding transporter's name; null on Loadsmart's bid. */
  bidderName: string | null;
}

export interface ShipperLoadStore {
  /** The template a sent message used, or null. */
  templateKeyOfMessage(messageLogId: string): Promise<string | null>;
  /** The load's live bids, lowest rate first. */
  listLiveBids(tenantId: string, loadId: string): Promise<LiveBidSummaryRow[]>;
  findUser(userId: string): Promise<ShipperUser | null>;
  findUsersByPhone(phones: string[]): Promise<ShipperUser[]>;
  /** Loads on this user's shipper account that wait at Bids received with the memo not yet
   *  accepted — LS_N_0069 goes to every user on the account. */
  findLoadsAwaitingMemo(user: ShipperUser): Promise<ShipperLoad[]>;
  /** Market loads this user posted, not awarded yet, with a live bid from Loadsmart. */
  findLoadsWithLoadsmartBid(user: ShipperUser): Promise<ShipperLoad[]>;
  findLoad(user: ShipperUser, loadId: string | null, loadRef: string): Promise<ShipperLoad | null>;
  findLiveLoadsmartBid(tenantId: string, loadId: string): Promise<LiveLoadsmartBid | null>;
  /** The user's latest answer (Accept / Counter / Reject) on this load. */
  latestAnswer(loadId: string, userId: string): Promise<InboundResolution | null>;
  /** The bid a sent message names (its stored `bid_id` — on LS_N_0067 Loadsmart's bid, on NEG-02
   *  the transporter's) and where it stands, or null. */
  bidOfMessage(messageLogId: string): Promise<TappedBid | null>;
  /** The memo version a sent LS_N_0069 message was for (its memo_id), or null. */
  /** The memo a message was sent for (`memo_id` in its variables) and its template, or null. */
  memoOfMessage(
    messageLogId: string,
  ): Promise<{ memoId: string; templateKey: string | null } | null>;
  /** The charge a sent LS_N_0078 message asked about (its `charge_id`), or null. */
  chargeOfMessage(messageLogId: string): Promise<string | null>;
  /** The charge on the LS_N_0078 message this user last tapped Raise query on, or null. */
  chargeBeingQueried(loadId: string, userId: string): Promise<string | null>;
}

/** LsShipperService satisfies this: the shipper's decision on a charge Loadsmart raised. */
export interface ShipperChargeGateway {
  decideCharge(
    tenantId: string,
    actorId: string,
    loadId: string,
    chargeId: string,
    input: { decision: 'approved' } | { decision: 'queried'; reason: string },
  ): Promise<unknown>;
}

/** LoadMemoService satisfies this. */
export interface MemoGateway {
  getCurrent(
    tenantId: string,
    loadId: string,
  ): Promise<{ id: string; status: string; vehicleNumber: string }>;
  accept(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: AcceptMemoInput,
  ): Promise<unknown>;
  reject(tenantId: string, actorId: string | null, loadId: string): Promise<unknown>;
  /** LS_N_0070 I still want the truck. */
  requestNewMemo(
    tenantId: string,
    actorId: string,
    loadId: string,
    memoId: string,
  ): Promise<MemoResendRequestResult>;
}

/** LS_N_0108 Send new truck (LoadMemoService.replaceTruckFromWhatsapp). */
export interface TruckReplacementGateway {
  replaceTruckFromWhatsapp(
    tenantId: string,
    loadId: string,
    vehicleNumber: string,
  ): Promise<unknown>;
}

/** LS_N_0081's receiver form: saves the receiver on the load (LoadService.setUnloadingDetails). */
export interface ReceiverContactGateway {
  setUnloadingDetails(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: UnloadingDetailsInput,
  ): Promise<unknown>;
}

/** LS_N_0091 — records what the shipper paid on Loadsmart's invoice, as the in-app Record payment
 *  does: the balance payment is reported (pending), and Receivables matches it. */
export interface PaymentReportGateway {
  reportInvoicePayment(input: {
    tenantId: string;
    /** The shipper user who submitted the form. */
    actorId: string;
    loadId: string;
    utrReference: string;
    /** Rupees the shipper says they paid. */
    amount: number;
    proof: { bytes: Uint8Array; mimeType: string; fileName: string } | null;
  }): Promise<{ amountDue: number | null }>;
  /** LS_N_0079 — the same form on Advance due: the shipper's advance, matched by Receivables. */
  reportAdvancePayment(input: {
    tenantId: string;
    actorId: string;
    loadId: string;
    utrReference: string;
    amount: number;
    proof: { bytes: Uint8Array; mimeType: string; fileName: string } | null;
  }): Promise<void>;
}

/** LS_N_0074 — the shipper's Not reached tap and papers form, as in the app (loads module). */
export interface LoadingArrivalGateway {
  disputeArrival(
    tenantId: string,
    userId: string,
    loadId: string,
    via: 'whatsapp' | 'web',
  ): Promise<{ already: boolean }>;
  submitPapers(input: {
    tenantId: string;
    loadId: string;
    userId: string;
    files: Partial<
      Record<
        'invoice' | 'ewayBill' | 'lr',
        { bytes: Uint8Array; mimeType: string; fileName: string }
      >
    >;
    requestElr: boolean;
    via: 'whatsapp' | 'web';
  }): Promise<
    | { status: 'saved'; saved: string[]; elrRequested: boolean }
    | { status: 'missing'; missing: string[] }
    | { status: 'unsupported_file'; paper: string }
    | { status: 'not_open' }
  >;
}

/** BID-T9's automatic reminder after LS_N_0121 — one per load. */
export interface DetailsReminderJob {
  tenantId: string;
  loadId: string;
}

export type DetailsReminderScheduler = (job: DetailsReminderJob, delayMs: number) => Promise<void>;

/** The delayed WhatsApp asks on a load: LS_N_0132 Send the POD (3 h after arrival) and LS_N_0081
 *  Add the receiver (4 h before the ETA). One job per load and kind. */
export type LoadNoticeReminderKind =
  'send_pod' | 'add_receiver' | 'counter_offer' | 'driver_form' | 'send_loading_slip';

export interface LoadNoticeReminderJob {
  tenantId: string;
  loadId: string;
  kind: LoadNoticeReminderKind;
  /** NEG-01 reminders: the countered bid and when it was countered (a newer counter replaces it). */
  bidId?: string;
  counteredAtMs?: number;
}

export type LoadNoticeReminderScheduler = (
  job: LoadNoticeReminderJob,
  delayMs: number,
) => Promise<void>;

/** Tracking's projected arrival at the drop; null when it has none (LS_N_0080's {{eta}}). */
export type TripEtaLookup = (tenantId: string, loadId: string) => Promise<Date | null>;

/** The token of the load's public tracking link (…/track/{token}) — the value of every Track
 *  truck button. Null when tracking can't give one. */
export type TrackingCodeLookup = (tenantId: string, loadId: string) => Promise<string | null>;

/** LS_N_0081's in-app reminder (load.add_receiver_reminder), raised when the WhatsApp one goes. */
export type ReceiverReminderHook = (tenantId: string, loadId: string) => Promise<void>;

/** MEMO-01 answers from the truck's broker / transporter (LoadMemoService). */
export interface TruckAvailabilityGateway {
  answerTruckAvailability(
    tenantId: string,
    loadId: string,
    memoId: string,
    available: boolean,
  ): Promise<TruckAvailabilityResult>;
}

/** LoadBidService satisfies this — the shipper's own bid actions, as in the app. */
export interface ShipperBidGateway {
  acceptBid(tenantId: string, actorId: string, loadId: string, bidId: string): Promise<unknown>;
  counterBid(
    tenantId: string,
    actorId: string,
    loadId: string,
    bidId: string,
    input: { rate: number },
  ): Promise<unknown>;
  rejectBid(tenantId: string, actorId: string, loadId: string, bidId: string): Promise<unknown>;
}
