import type { LoadChange } from '../loads/load-posting/utils/load-changes';
import type { PlacementBidSource, PositionedBid } from './placement-bidding';
import type { LoadingArrivalService } from '../loads/arrival/loading-arrival.service';
import type { PlacesService } from '../places/places.service';
import type { ChargeReplyTag, PaymentMode } from '../loads/money/charge.types';
import type {
  BrokerResponse,
  BrokerResponseChannel,
  WhatsappFailure,
} from './placement-board-rules';
import type { LaneMatchService } from '../lane-matching';
import type { BalancePayer, GstTreatment } from './receivables-rules';
import type { LoadPostingService } from '../loads/load-posting/load-posting.service';
import type { LoadPostingLookupService } from '../loads/load-posting/load-posting-lookup.service';
import type { LoadDocumentService } from '../loads/documents/load-document.service';
import type { SettingsReader } from '../settings/settings.types';
import type { AuditService } from '../audit/audit.service';
import type { StorageService } from '../storage/storage.service';
import type { LoadActivityService } from '../loads/activity/load-activity.service';
import type { LoadBidService } from '../loads/bids/load-bid.service';
import type { LoadMemoService } from '../loads/memo/load-memo.service';
import type { TruckCancellationService } from '../loads/sourcing/truck-cancellation.service';
import type { LoadPaymentService } from '../loads/payments/load-payment.service';
import type { LoadRepository } from '../loads/core/load.repository';
import type { LoadService } from '../loads/core/load.service';
import type { LoadStageService } from '../loads/core/load-stage.service';
import type { LoadPostingHooks } from '../loads/load-posting/utils/load-posting.interface';
import type { LoadStageHook } from '../loads/utils/load.interface';
import type { LoadStatus } from '../loads/utils/loads.types';
import type { PostAddress, TruckPick } from '../loads/load-posting/utils/load-posting.types';
import type { LoadVerificationService } from '../loads/verification/load-verification.service';
import type { LsPartnerBidEntity } from './entities/ls-partner-bid.entity';
import type { LsSourcingEntity } from './entities/ls-sourcing.entity';
import type { ElrService } from '../loads/elr/elr.service';
import type { BillingInstruction } from './billing-rules';
import type { TrackingClient } from '../../adapters/tracking.client';
import type { LoadCancelService } from '../loads/sourcing/load-cancel.service';
import type {
  ChargeType,
  PartnerStatus,
  PartnerType,
  PodType,
  RequirementSendStatus,
} from './loadsmart.types';
import { LoadPartyNotifier } from '../loads/utils/load-party-notifier.interface';
import type {
  LoadEventNotifier,
  NotificationTriggers,
} from '../notifications/notifications.interface';

/** Loadsmart ops shapes — service inputs, views and amounts (value sets live in loadsmart.types.ts). */

/** Route params of the ops console endpoints (`:partnerId`, `:sourcingId`, `:tenantId`, …). */
export type LoadsmartRouteParams = Record<string, string>;

export interface PartnerPaymentAmounts {
  gross: number;
  tds: number;
  deductions: number;
  net: number;
}

export interface InvoiceAmounts {
  freight: number;
  charges: number;
  claimCredit: number;
  taxable: number;
  gstPercent: number;
  gst: number;
  total: number;
  advanceReceived: number;
  balanceDue: number;
}

export interface BundleDocument {
  type: string;
  label: string;
  fileKey: string;
  downloadUrl: string | null;
  /** Loadsmart's own copy of a paper the shipper hasn't uploaded — the shipper's takes over. */
  referenceOnly?: boolean;
}

/** The loading papers Tracking attaches itself (the shipper's copy always takes precedence). */
/** Tracking's Add document (Scope of Work §6): one file of one type, with that type's fields. */
export type TrackingDocumentInput =
  | { docType: 'signed_lr'; fileKey: string; lrNumber?: string }
  | { docType: 'invoice'; fileKey: string; invoiceNumber: string }
  | { docType: 'eway_bill'; fileKey: string; ewayBillNumber: string; expiresAt: Date }
  | { docType: 'loading_slip'; fileKey: string }
  | { docType: 'weighing_slip'; fileKey: string; weighingSlipNumber: string }
  | { docType: 'loading_photo'; fileKey: string }
  | { docType: 'other'; fileKey: string; documentName: string };

export interface PapersInput {
  invoiceNumber?: string;
  invoiceFileKey?: string;
  ewayBillNumber?: string;
  ewayBillFileKey?: string;
  /** The validity date printed on the e-way bill. */
  ewayBillExpiresAt?: Date;
  elrNumber?: string;
  elrFileKey?: string;
}

/** A POD Loadsmart's own team captured: no approval step, so the outcome is given with it. */
export interface ConsolePodInput {
  podFileKey: string;
  podBackFileKey?: string;
  outcome: 'delivered_ok' | 'delivered_with_issues';
  /** Required with `delivered_with_issues`. */
  issueType?: 'damage' | 'shortage' | 'pilferage';
  remark?: string;
  receiverName?: string;
  quantityReceived?: number;
  numberOfTonnesShort?: number;
  /** Photos of the damage, shortage or pilferage (purpose trips/pod) — as many as needed. */
  issuePhotoKeys?: string[];
}

export interface DocumentsPageQuery {
  /** Load code, LR / e-LR number or invoice number. */
  q?: string;
  /** An e-LR series prefix, e.g. LSLR. */
  series?: string;
  docType?: string;
  from?: Date;
  to?: Date;
  includeHistory?: boolean;
  page?: number;
  limit?: number;
}

export interface PartnerInput {
  name: string;
  phone: string;
  partnerType: PartnerType;
  status?: PartnerStatus;
  tdsPercent?: number;
  /** A no-TDS declaration is on file — the carrier advance takes 0% TDS. */
  tdsDeclarationOnFile?: boolean;
  bankAccountNumber?: string;
  bankIfsc?: string;
  upiId?: string;
}

/** A partner as a bid shows it. */
export interface PartnerSummary {
  id: string;
  name: string;
  partnerType: PartnerType;
}

/** A partner on Placement's call list. */
export interface PartnerContact {
  id: string;
  name: string;
  phone: string;
}

export interface PartnerBidView {
  id: string;
  partner: PartnerSummary;
  rate: string;
  vehicleNumber: string | null;
  truckVerified: boolean | null;
  status: LsPartnerBidEntity['status'];
  /** `rate` and `shipperPrice` are in the load's own basis (per tonne on a per-tonne load). */
  shipperPrice: number;
  /** The same as trip totals — what the broker quoted, and Loadsmart's trip price to the shipper. */
  tripRate: number;
  shipperTripPrice: number;
  /** Loadsmart's actual price with the shipper for this broker bid (trip total), while one is
   *  live; null when it isn't with the shipper. */
  sentTripPrice: number | null;
  /** How the bid's latest rate came in (the broker's own WhatsApp reply, or Placement's entry);
   *  null when not known. */
  channel: BrokerResponseChannel | null;
  createdAt: string;
  /** Last change to the bid — a revised rate, a truck, or its status. */
  updatedAt: string;
  /** Placement console v2, on a bid just saved: where the rate came from, cuts used and left,
   *  and whether the bid is now locked. */
  source?: PlacementBidSource;
  cutsUsed?: number;
  cutsLeft?: number;
  locked?: boolean;
}

/** BID-T6: how far a broker's live bid can be reduced. */
export interface PartnerReductionLimit {
  /** The highest new rate taken: his last rate less the minimum step, for the whole trip. */
  maxAllowed: number;
  /** All 3 reductions are used. */
  locked: boolean;
}

/** What a saved broker bid changed, for the messages that follow it. */
export interface PartnerBidChange {
  /** False when only the truck was added: the rate isn't confirmed to the broker again. */
  rateChanged: boolean;
}

/** BID-T4's values: the broker's saved bid and the reductions left on it. */
export interface BrokerBidConfirmation {
  /** The total for the trip, in rupees. */
  bid: number;
  cutsLeft: number;
}

/** Placement console v2's ranking and messages around a saved bid (LsPlacementBiddingService). */
export interface PlacementBidHook {
  /** The ranks on the load now — taken just before a bid is saved. */
  positions(sourcingId: string): Promise<PositionedBid[]>;
  /** After the bid is saved: re-rank, BID-T5 to who needs it, BID-T8 for a call rate, and the
   *  new-lowest alert. */
  afterBid(
    sourcingId: string,
    partnerId: string,
    source: PlacementBidSource,
    before: PositionedBid[],
    change: PartnerBidChange,
  ): Promise<void>;
}

/** The broker's latest answer that came in on WhatsApp (their own tap or typed reply). */
export interface BrokerWhatsappReply {
  /** `bid` (a rate), `declined` (Reject), `negotiating` (Negotiate / Give rate tapped, rate not
   *  sent yet), or another logged response marked as WhatsApp. */
  response: BrokerResponse;
  rate: number | null;
  at: string;
}

/** The load's WhatsApp requirement to one broker (ls_requirement_recipients), for Placement. */
export interface BrokerWhatsappActivity {
  /** `sent`; `not_on_whatsapp` (nothing went — call them); `failed` (see failReason). */
  status: RequirementSendStatus;
  /** When it was last sent (or tried). */
  sentAt: string;
  /** Receipts from WhatsApp; `delivered` is often skipped and comes with `read`. */
  deliveredAt: string | null;
  readAt: string | null;
  /** WhatsApp's raw error, for the tech team. */
  failReason: string | null;
  /** On a `failed` send: what went wrong in Placement's words (pill label + what to do). */
  failure: WhatsappFailure | null;
  lastReply: BrokerWhatsappReply | null;
}

export interface PlacementView {
  sourcing: LsSourcingEntity;
  bids: PartnerBidView[];
  /** "Calls partners who haven't bid in 5 minutes" — empty until the load has been on the board
   *  for 5 minutes. */
  callList: PartnerContact[];
}

export interface LoadBoardRoute {
  from: string | null;
  to: string | null;
}

/** Partners see only Loadsmart's rate to them — never the shipper, the target or the margin. */
export interface LoadBoardRow {
  sourcingId: string;
  loadCode: string;
  partnerRate: string | null;
  pickupAt: string | null;
  route: LoadBoardRoute;
  truckTypeId: string | null;
  weightTonnes: string | null;
}

/** Who is acting on the ops console — platform staff (role decides e.g. "no bids from sales"). */
export interface LoadsmartActor {
  id: string;
  role: string;
}

/** The sourcing fields a timeline/audit step needs (LsServiceBase.step). */
export type SourcingRef = Pick<LsSourcingEntity, 'id' | 'tenantId' | 'loadId'>;

/** A shipper's margin and trucker advance (PUT /terms/:tenantId). marginPercent is Admin-team
 *  only (LS_MARGIN_MANAGE); omitted, the shipper's current margin is kept. */
export interface CommercialTermsInput {
  marginPercent?: number;
  truckerAdvancePercent: number;
  preapprovedCharges?: { head: string; maxAmount?: number | null }[];
  /** Null: the settings' default. */
  creditDays?: number | null;
  podType?: PodType;
  billingInstructions?: BillingInstruction[];
  billingNote?: string | null;
  /** The shipper's advance to Loadsmart, % of freight + approved loading charges. Null: the
   *  load's own advance %, else the settings' default. */
  shipperAdvancePercent?: number | null;
  balancePayer?: BalancePayer;
  shipperAdvanceDays?: number | null;
  physicalLr?: boolean;
  physicalLrNote?: string | null;
  /** How this shipper's invoices carry GST. Null: Settings' default. */
  gstTreatment?: GstTreatment | null;
}

/** Approval team posts the load on the board, optionally changing the terms. */
export interface ApproveSourcingInput {
  marginPercent?: number;
  truckerAdvancePercent?: number;
  /** Required when the posting has missing fields. */
  acknowledgeMissing?: boolean;
}

/** Placement records a partner's rate and truck. */
export interface PartnerBidInput {
  partnerId: string;
  /** The total freight for the trip — never per tonne. Required for a bid; optional for a
   *  decline / no truck / call back. */
  rate?: number;
  vehicleNumber?: string;
  /** What the broker said (default `bid`). Only a bid becomes the broker's live bid. */
  response?: BrokerResponse;
  /** How it came in (default `manual_entry`). */
  channel?: BrokerResponseChannel;
  note?: string;
}

/** A load just posted on the load board, as partners may see it — Loadsmart's margin taken
 *  out, never the shipper's name. */
export interface LoadBoardOffer {
  sourcingId: string;
  tenantId: string;
  loadId: string;
  loadCode: string;
  /** The partner target rate; null when the shipper asked for quotes. */
  partnerRate: string | null;
  pickupLabel: string;
  dropLabel: string;
  truckLabel: string;
  /** Load weight in tonnes, as posted (null when not given). */
  weightTonnes: string | null;
  pickupAt: Date | null;
  /** The posting's full pickup and drop addresses — LS_N_0105 sends them complete (user, 27 Nov). */
  pickupAddress: PostAddress | null;
  dropAddress: PostAddress | null;
  /** The truck-type picker choice behind the posting, when there is one. */
  truckPick: TruckPick | null;
  /** When brokers' bidding closes (1 h before reporting plus Placement's extensions). */
  biddingClosesAt: Date | null;
  /** LS_N_0105 v2: the goods, how they are packed, ODC, the delivery time and the shipper's note. */
  goods: string | null;
  packaging: string | null;
  isOdc: boolean;
  deliverByAt: Date | null;
  note: string | null;
  /** The brokers on the load's lane (lane-matching) — the only ones the offer goes to. */
  partners: BoardPartner[];
}

/** The fields that rank a broker's bid in Placement's table. */
export interface RankablePartnerBid {
  rate: string;
  vehicleNumber: string | null;
  truckVerified: boolean | null;
  createdAt: Date;
}

/** A partner a board offer goes to. */
export interface BoardPartner {
  id: string;
  name: string;
  phone: string;
}

/** Records a driver Placement named on a load into the partner's broker's drivers (Masters →
 *  Drivers, brokers module). Skips partners that aren't brokers. Never throws. */
export type BrokerDriverRecorder = (driver: {
  partnerId: string;
  actorId: string | null;
  fullName: string;
  mobile: string;
  licenceNumber: string;
  dateOfBirth: string | null;
  licenceFrontFileKey: string | null;
  licenceBackFileKey: string | null;
}) => Promise<void>;

/** Tells partners about a load on the board (WhatsApp, from the messaging module). Must not
 *  throw — the load is already posted. */
export interface LoadBoardNotifier {
  postedToBoard(offer: LoadBoardOffer): Promise<void>;
  /** Sends the offer to each of `offer.partners` and says, per partner, whether it went. */
  sendRequirement(offer: LoadBoardOffer): Promise<RequirementSendResult[]>;
  /** PLC-01: asks a broker for the truck number on his rate. */
  askForTruck(request: BrokerTruckRequest): Promise<RequirementSendResult>;
  /** PLC-02: Placement's rate offer on a broker's bid. */
  sendRateOffer(request: BrokerRateOffer): Promise<RequirementSendResult>;
  /** PLC-03: the rate deadline moved — tells each of `change.offer.partners`. */
  rateDeadlineExtended(change: RateDeadlineChange): Promise<RequirementSendResult[]>;
}

/** PLC-01: the broker's bid has no truck yet. */
export interface BrokerTruckRequest {
  tenantId: string;
  loadId: string;
  loadCode: string;
  partner: BoardPartner;
  fromArea: string;
  toArea: string;
  reportingAt: Date | null;
  /** The broker's rate, a trip total. */
  rate: number;
}

/** PLC-02: Placement's offer (trip total) on the broker's own bid (trip total). */
export interface BrokerRateOffer {
  tenantId: string;
  loadId: string;
  loadCode: string;
  partner: BoardPartner;
  fromArea: string;
  toArea: string;
  truckLabel: string;
  bid: number;
  offer: number;
}

/** PLC-03: bidding was extended from `oldCloseAt` to `newCloseAt`. */
export interface RateDeadlineChange {
  offer: LoadBoardOffer;
  oldCloseAt: Date;
  newCloseAt: Date;
}

/**
 * Placement console v2's WhatsApp to brokers after the rate request (modules/messaging implements
 * it). No shipper name, price or load ID in any of them — the load travels in the message's
 * metadata. Each never throws: a send that fails comes back `failed`.
 */
export interface PlacementBrokerMessenger {
  /** BID-T5 — "Someone has bid lower": his bid, position in words, the minimum step and cuts
   *  left; Reduce bid (the rate form) and No, keep my bid. */
  /** BID-T4: the broker's bid or reduction is saved. */
  bidReceived(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: BrokerBidConfirmation,
  ): Promise<void>;
  positionUpdate(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: { bid: number; position: string; minStep: number; cutsLeft: number },
  ): Promise<RequirementSendResult>;
  /** BID-T8-CALL — the rate Placement logged after a call with him. */
  callRateLogged(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: { rate: number },
  ): Promise<RequirementSendResult>;
  /** PLC-05 — "Ask the broker": Placement offers him a lower rate for the load (the shipper's
   *  price less Loadsmart's margin — the shipper's price is never shown); Accept / Decline. */
  counterToBroker(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: { rate: number; currentRate: number },
  ): Promise<RequirementSendResult>;
  /** PLC-01 — "Add truck number" for his bid, with his rate (trip total). */
  askTruckNumber(
    offer: LoadBoardOffer,
    partner: BoardPartner,
    values: { rate: number },
  ): Promise<RequirementSendResult>;
  /** PLC-03 — bidding extended: the new close beside the old one (and the reporting time); Give or
   *  update rate. */
  biddingExtended(
    offer: LoadBoardOffer,
    partners: BoardPartner[],
    values: { previousCloseAt: Date },
  ): Promise<RequirementSendResult[]>;
  /** PLC-04 — the load changed (reporting time, address or truck type) or bidding reopened. */
  loadUpdated(
    offer: LoadBoardOffer,
    partners: BoardPartner[],
    changes: LoadChange[],
  ): Promise<RequirementSendResult[]>;
}

/** One partner's WhatsApp offer: queued to go (`sent`) or refused before sending (`failed`). */
export interface RequirementSendResult {
  partnerId: string;
  status: 'sent' | 'failed';
  messageLogId: string | null;
  failReason: string | null;
}

/** Placement sends one partner bid to the shipper as Loadsmart's. */
/** Placement takes the shipper's counter to the broker: the broker's rate is the trip total
 *  (defaults to the counter less Loadsmart's margin). */
export interface BrokerCounterInput {
  /** Loadsmart's bid the shipper countered — Loadsmart can have several with the shipper. */
  bidId: string;
  rate?: number;
  note?: string;
}

/** The shipper's counter waiting on Loadsmart's bid, as Placement sees it. Amounts are trip
 *  totals. */
export interface ShipperCounterView {
  bidId: string;
  loadId: string;
  /** The broker bid behind Loadsmart's bid. */
  partnerBidId: string;
  /** The shipper's counter, and Loadsmart's price it answers. */
  rate: number;
  bidPrice: number;
  note: string | null;
  at: string | null;
  marginPercent: number;
  /** The counter less Loadsmart's margin — what the broker is offered by default. */
  suggestedBrokerRate: number;
  /** The broker behind Loadsmart's bid and their rate now. */
  broker: { id: string; name: string; phone: string } | null;
  brokerRate: number | null;
  /** Placement's offer to the broker, once sent. */
  sentToBroker: { rate: number; at: string } | null;
}

export interface SendBidInput {
  partnerBidId: string;
  /** Loadsmart's trip total to the shipper. */
  shipperPrice?: number;
  /** Required under MIN_MARGIN_PERCENT. */
  negotiationNote?: string;
}

/** A bank/UPI payment reference. */
export interface UtrInput {
  utrReference: string;
}

/** What Payables records when it pays a carrier: the UTR, the payment advice, or both. */
export interface PartnerPayInput {
  utrReference?: string;
  /** Uploaded by the member recording it, for purpose loads/payment-proof. */
  proofFileKey?: string;
  /** What was actually paid; defaults to the approved net amount. */
  amount?: number;
  mode?: PaymentMode;
}

/** Tracking records paying the carrier for an approved charge paid now. */
export interface ChargePaymentInput {
  amount: number;
  mode: PaymentMode;
  utrReference?: string;
  /** Uploaded by the Tracking member for purpose loads/payment-proof. */
  proofFileKey?: string;
}

/** Super Admin's manual amount/deduction, raised in place of the computed balance and its
 *  holds. */
export interface RaiseBalanceOverride {
  amount: number;
  deduction: number;
}

/** The shipper's decision on a charge Loadsmart raised. */
export interface ChargeDecisionInput {
  /** `queried`: the shipper asks Loadsmart about it; Tracking's answer brings it back. */
  decision: 'approved' | 'rejected' | 'queried';
  /** Required when rejecting or querying. */
  reason?: string;
  /** With a question only: a photo or document, uploaded for purpose loads/charge-proof. */
  attachmentFileKey?: string;
}

/** Tracking's answer to the shipper's question on a charge. */
export interface ChargeQueryReplyInput {
  reply: string;
  tag?: ChargeReplyTag;
  /** Proof sent with the answer, uploaded by the Tracking member for purpose loads/charge-proof. */
  attachmentFileKey?: string;
}

/** A loading, unloading or detention charge entered by the shipper. */
export interface AddChargeInput {
  chargeType: ChargeType;
  amount: number;
  note?: string;
}

/** The shipper's claim value on a load delivered with issues. */
export interface ClaimValueInput {
  claimValue: number;
  note?: string;
  /** The shipper's debit note for the claim, uploaded for purpose loads/debit-note. */
  debitNoteFileKey?: string;
}

/** The POD team's 1–5 scores for shipper and partner. */
export interface RateLoadInput {
  shipperScore: number;
  partnerScore: number;
  note?: string;
}

/** When a charge type can be added, and what to say otherwise. */
export interface ChargeStageRule {
  statuses: readonly LoadStatus[];
  message: string;
}

/** A document key on the load, before its download URL is resolved. */
export interface LoadDocumentKey {
  type: string;
  label: string;
  key: string | null;
}

/** What the partner's balance is worked out from. */
export interface PartnerBalanceInput {
  partnerTrip: number;
  approvedCharges: number;
  advanceGross: number;
  claimRecovery: number;
  tdsPercent: number;
}

/** What the shipper's invoice is worked out from. */
export interface InvoiceAmountsInput {
  freight: number;
  approvedCharges: number;
  claimCredit: number;
  gstPercent: number;
  advanceReceived: number;
}

/** A pickup/drop pin as the posting stores it. */
export interface PostingPin {
  latitude: number | null;
  longitude: number | null;
}

/** The posting fields the Approval team checks before posting the load. */
export interface SourcingPostingFields {
  customerId: string | null;
  rate: string | null;
  pickupAt: Date | null;
  weightTonnes: string | null;
  truckTypeId: string | null;
  pickupAddress: PostingPin | null;
  dropAddress: PostingPin | null;
}

/** What the Loadsmart ops module needs from the rest of the app (createLoadsmartOpsModule). */
export interface LoadsmartOpsModuleDeps {
  /** LS_N_0074 — Not reached, e-LR requests and the papers form (the loads module). */
  loadingArrivalService: LoadingArrivalService;
  auditService: AuditService;
  storageService: StorageService;
  loadActivityService: LoadActivityService;
  loadRepository: LoadRepository;
  loadService: LoadService;
  loadStageService: LoadStageService;
  loadBidService: LoadBidService;
  loadMemoService: LoadMemoService;
  /** Placement marks the truck cancelled on a Loadsmart load (LS_N_0100). */
  truckCancellationService: TruckCancellationService;
  loadVerificationService: LoadVerificationService;
  loadPaymentService: LoadPaymentService;
  postingHooks: LoadPostingHooks;
  stageHooks: LoadStageHook[];
  settings: SettingsReader;
  loadDocumentService: LoadDocumentService;
  loadPostingService: LoadPostingService;
  loadPostingLookupService: LoadPostingLookupService;
  elrService: ElrService;
  /** Tracking's Update location: a Google Places pick turned into a point. */
  placesService: Pick<PlacesService, 'getDetails'>;
  /** The live map reads each trip's last position and ETA from the tracking service. */
  trackingClient: TrackingClient;
  /** Super Admin approves or rejects a shipper's cancellation of a load Loadsmart has won. */
  loadCancelService: LoadCancelService;
  /** Tells the partner on WhatsApp about payments and the original POD (modules/messaging). */
  partyNotifier?: LoadPartyNotifier;
  /** Load events for the shipper's in-app cards and WhatsApp notices (LS_N_0102). */
  onLoadEvent?: LoadEventNotifier;
  /** Notifications to shipper users (e.g. Tracking answered a question on a charge). */
  notificationTriggers?: NotificationTriggers;
  /** Which of Loadsmart's brokers run a load's lane (modules/lane-matching). */
  brokerMatcher?: BrokerMatcher;
}

/** Loadsmart's brokers on a load's lane, best first (LaneMatchService.matchBrokers). */
export type BrokerMatcher = Pick<
  LaneMatchService,
  'matchBrokers' | 'matchBrokersMany' | 'partnerForBroker'
>;
