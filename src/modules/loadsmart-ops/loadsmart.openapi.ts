import { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { ZodObject } from 'zod';
import { API_VERSION_PREFIX } from '../../shared/constants/api';
import {
  DISPATCH_PLANNING_MANAGE,
  LS_APPROVAL,
  LS_CS,
  LS_MONEY_APPROVE,
  LS_SETTINGS_MANAGE,
  LS_PAYABLES,
  LS_PLACEMENT,
  LS_RECEIVABLES,
  LS_TRACKING,
  LS_MASTERS_MANAGE,
  LS_TRUCK_VERIFY_MANUAL,
  LS_DRIVER_VERIFY_MANUAL,
  PAYMENTS_MANAGE,
} from '../../shared/constants/permissions';
import { TAGS, authenticated, json, permissionGated } from '../../shared/openapi/core';
import { loadsmartValidators as v } from './loadsmart.validators';

/** OpenAPI docs for the Loadsmart ops console (/loadsmart-ops) and the shipper's Loadsmart
 *  routes — table-driven, one row per route in loadsmart.routes.ts. */

const OPS = `${API_VERSION_PREFIX}/loadsmart-ops`;
const LOADS = `${API_VERSION_PREFIX}/loads`;
const ANY_TEAM = [
  LS_APPROVAL,
  LS_PLACEMENT,
  LS_TRACKING,
  LS_CS,
  LS_RECEIVABLES,
  LS_PAYABLES,
  LS_MONEY_APPROVE,
  LS_SETTINGS_MANAGE,
];

type Row = {
  method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  path: string;
  op: string;
  description: string;
  permissions?: string[];
  schema?: ZodObject;
};

const ROWS: Row[] = [
  // Partners and terms
  {
    method: 'get',
    path: `${OPS}/partners`,
    op: 'loadsmart.listPartners',
    permissions: [LS_PLACEMENT, LS_MASTERS_MANAGE],
    description:
      "Loadsmart's partners — fleet owners and brokers. Placement (to add a broker matching missed) and the Admin team.",
  },
  {
    method: 'post',
    path: `${OPS}/partners`,
    op: 'loadsmart.createPartner',
    permissions: [LS_MASTERS_MANAGE],
    schema: v.createPartner,
    description: 'Add a partner (TDS % defaults to 1). Admin team only — partners are a master.',
  },
  {
    method: 'patch',
    path: `${OPS}/partners/{partnerId}`,
    op: 'loadsmart.updatePartner',
    permissions: [LS_MASTERS_MANAGE],
    schema: v.updatePartner,
    description: 'Update a partner. Admin team only — partners are a master.',
  },
  {
    method: 'get',
    path: `${OPS}/terms/{tenantId}`,
    op: 'loadsmart.getTerms',
    permissions: ANY_TEAM,
    schema: v.getTerms,
    description:
      "A shipper's margin and trucker advance % (without terms of its own: the settings' central margin and default carrier advance).",
  },
  {
    method: 'put',
    path: `${OPS}/terms/{tenantId}`,
    op: 'loadsmart.saveTerms',
    permissions: [LS_APPROVAL],
    schema: v.saveTerms,
    description:
      "Set a shipper's trucker advance % and, Admin team only (loadsmart.margin.manage), margin %. Without marginPercent the current margin is kept; sending it without that key is a 403.",
  },
  // Part 1
  {
    method: 'get',
    path: `${OPS}/approval-queue`,
    op: 'loadsmart.approvalQueue',
    permissions: [LS_APPROVAL],
    description: 'Market loads waiting for the Approval team, with anything flagged missing.',
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/approve`,
    op: 'loadsmart.approve',
    permissions: [LS_APPROVAL],
    schema: v.approve,
    description:
      'Post the load on the load board. Partners see the target with the margin taken out. Missing fields must be acknowledged. Overriding marginPercent is Admin team only (403 otherwise).',
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/reject`,
    op: 'loadsmart.reject',
    permissions: [LS_APPROVAL],
    schema: v.reject,
    description: "Don't take the load.",
  },
  {
    method: 'get',
    path: `${OPS}/load-board`,
    op: 'loadsmart.loadBoard',
    permissions: [LS_PLACEMENT],
    description:
      "The load board as partners see it — Loadsmart's rate to them, no shipper or margin.",
  },
  {
    method: 'get',
    path: `${OPS}/placement-queue`,
    op: 'loadsmart.placementQueue',
    permissions: [LS_PLACEMENT],
    description: 'Loads on the board.',
  },
  {
    method: 'get',
    path: `${OPS}/sourcings/{sourcingId}/placement`,
    op: 'loadsmart.placement',
    permissions: [LS_PLACEMENT],
    schema: v.sourcing,
    description:
      "Partner bids ranked (usable truck, then lowest rate) with Loadsmart's price for each, and the partners to call once the load has been on the board 5 minutes.",
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/partner-bids`,
    op: 'loadsmart.recordPartnerBid',
    permissions: [LS_PLACEMENT],
    schema: v.partnerBid,
    description:
      "Record a broker response: response (bid — the default — declined, no_truck, call_back_later), rate (required for a bid), channel (manual_entry, phone, whatsapp, email), note, and vehicleNumber (required for a bid; letters and digits only, checked on VAHAN before the bid is saved — a truck VAHAN fails is refused). Every response goes in the broker's bid history; only a bid becomes (or revises) the broker's live bid. Bids from salespeople are refused.",
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/send-bid`,
    op: 'loadsmart.sendBid',
    permissions: [LS_PLACEMENT],
    schema: v.sendBid,
    description:
      "Send the shipper a bid as Loadsmart's — no partner name, priced at the margin unless shipperPrice (trip total) is given. Under 5% margin needs negotiationNote. Loadsmart can have several bids with the shipper at once: this adds one and leaves the others live; sending the same partner bid again replaces only its own earlier price.",
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/send-bids`,
    op: 'loadsmart.sendBids',
    permissions: [LS_PLACEMENT],
    schema: v.sendBids,
    description:
      "Send several broker bids to the shipper at once, each as its own Loadsmart bid (same rules as send-bid). One that can't go — margin, failed truck — is listed in `failed` with the reason and does not stop the others. Returns { sent: [{ partnerBidId, bidId }], failed: [{ partnerBidId, reason }] }.",
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/driver/lookup`,
    op: 'loadsmart.lookupDriver',
    permissions: [LS_PLACEMENT],
    schema: v.lookupDriver,
    description:
      "The driver already on file for a licence number and/or mobile (drivers are one row per person, across tenants), so Verify truck & driver can fill the form. Returns { driver: { id, fullName, mobile, licenceNumber, dateOfBirth } | null, conflict: string | null } — `conflict` when the licence and mobile belong to two different drivers, or the mobile's driver has another licence on file; naming the driver is refused with the same message.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/driver`,
    op: 'loadsmart.nameDriver',
    permissions: [LS_PLACEMENT],
    schema: v.nameDriver,
    description:
      "The partner's driver, licence (Sarathi) and papers. The memo goes to the shipper as soon as every check passes.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/driver/documents`,
    op: 'loadsmart.updateDriverDocuments',
    permissions: [LS_PLACEMENT],
    schema: v.updateDriverDocuments,
    description:
      "Replace or add the driver's licence photos (front/back) and the RC copy without naming the driver again. They go into the next memo.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/verifications/rerun`,
    op: 'loadsmart.rerunChecks',
    permissions: [LS_PLACEMENT],
    schema: v.rerunChecks,
    description:
      'Run the truck and driver checks again on a Loadsmart load; the memo goes out once both pass.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/verifications/truck/manual`,
    op: 'loadsmart.verifyTruckManually',
    permissions: [LS_TRUCK_VERIFY_MANUAL, LS_PLACEMENT],
    schema: v.verifyTruckManually,
    description:
      "VAHAN couldn't be reached for the truck on a Loadsmart load — Placement (or the Admin team) checks the RC by hand (rcChecked, and papers: the RC, fitness, insurance, PUC and permit expiry dates — all required, any date). The memo goes out once every check passes.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/verifications/driver/manual`,
    op: 'loadsmart.verifyDriverManually',
    permissions: [LS_DRIVER_VERIFY_MANUAL, LS_PLACEMENT],
    schema: v.verifyDriverManually,
    description:
      "Sarathi couldn't confirm the driver's licence on a Loadsmart load (not reachable, or no match) — the Admin team checks it by hand (licenceChecked, and validUntil — required, any date). The memo goes out once every check passes.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/memo/confirm`,
    op: 'loadsmart.confirmMemo',
    permissions: [LS_PLACEMENT],
    schema: v.confirmMemo,
    description:
      'The shipper accepted the memo on a call — Placement marks it confirmed (acceptedVia: call). The load moves to Truck assigned and becomes a Loadsmart load.',
  },
  {
    method: 'get',
    path: `${OPS}/tracking-queue`,
    op: 'loadsmart.trackingQueue',
    permissions: [LS_TRACKING],
    description: 'Loadsmart loads on the road (read-only — the shipper runs the trip).',
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/documents`,
    op: 'loadsmart.listDocuments',
    permissions: ANY_TEAM,
    schema: v.listDocuments,
    description:
      "A Loadsmart load's documents register — current files (history=true: every version) with review status.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/documents`,
    op: 'loadsmart.addDocument',
    permissions: [LS_TRACKING],
    schema: v.addDocument,
    description:
      "Tracking's Add document (Scope of Work §6): `docType` with that type's fields — signed_lr {lrNumber?, defaults to the issued e-LR's}, invoice {invoiceNumber; the first is the load's invoice, any more are added beside it (extracted.additional)}, eway_bill {ewayBillNumber, expiresAt}, loading_slip (needed for the broker advance), weighing_slip {weighingSlipNumber}, loading_photo (added to the set), other {documentName}. `fileKey` from POST /uploads with the matching purpose (trips/lr, loads/invoice, loads/eway-bill, loads/loading-slip, loads/weighing-slip, loads/loading-photo, loads/document). No source field — Tracking's upload counts as approved. Loading papers from Truck assigned until Reached unloading; Others until delivered (409 otherwise). 409 when the shipper's or driver's e-way bill / signed LR is on the load — review that copy. Moves the load to Loaded once a goods invoice and the e-way bill are approved; the signed LR can follow (the truck is released without it) but the load is marked delivered only with it. Returns the documents register.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/documents/{documentId}/review`,
    op: 'loadsmart.reviewDocument',
    permissions: [LS_TRACKING],
    schema: v.reviewDocument,
    description:
      'Tracking approves or rejects (with a reason) a current document on a Loadsmart load. POD documents are decided with the POD.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/pod/decision`,
    op: 'loadsmart.decidePod',
    permissions: [LS_TRACKING],
    schema: v.decidePod,
    description:
      'Tracking decides the POD on a Loadsmart load: accepted with no issue → Delivered; accepted with an issue (shortageOrDamage, issueDetails) → Delivered with issues; rejected (reason) → the driver resubmits.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/partner-advance`,
    op: 'loadsmart.payPartnerAdvance',
    permissions: [LS_TRACKING, LS_PAYABLES],
    schema: v.partnerAdvancePayment,
    description:
      'Tracking (or Payables) records the carrier advance Super Admin approved as paid: the UTR, the payment advice (`proofFileKey`, purpose loads/payment-proof), or both; `amount` actually paid (default: the approved net) and `mode` (neft, upi, rtgs). Opens In transit for unloading, and moves a truck tracking already saw leave.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/partner-advance/forward-to-broker`,
    op: 'loadsmart.forwardAdvanceToBroker',
    permissions: [LS_TRACKING],
    schema: v.load,
    description:
      'Tracking taps Forward to broker on the paid carrier advance (LS_N_0112): the broker gets the payment advice PDF on WhatsApp, once. Needs the advance paid with its payment advice attached.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/ls-charges/{chargeId}/forward-to-broker`,
    op: 'loadsmart.forwardChargeToBroker',
    permissions: [LS_TRACKING],
    schema: v.forwardChargeToBroker,
    description:
      'Tracking taps Forward to broker on a charge paid now (LS_N_0112): the broker gets the payment advice PDF on WhatsApp with the charge name as the payment head, once.',
  },
  {
    method: 'put',
    path: `${OPS}/partners/{partnerId}/claims`,
    op: 'loadsmart.setPartnerClaims',
    permissions: [LS_APPROVAL],
    schema: v.partnerClaims,
    description: 'Approval records the lanes and truck types a broker claims (replaces the lists).',
  },
  {
    method: 'patch',
    path: `${OPS}/partners/{partnerId}/profile`,
    op: 'loadsmart.updatePartnerProfile',
    permissions: [LS_APPROVAL],
    schema: v.partnerProfile,
    description:
      "A broker's advance on loading (changing it needs loadsmart.money.approve), note for Placement and trucker-sales contact.",
  },
  {
    method: 'get',
    path: `${OPS}/sourcings/{sourcingId}/brokers`,
    op: 'loadsmart.matchBrokers',
    permissions: [LS_PLACEMENT],
    schema: v.matchBrokers,
    description:
      "Brokers for a load: matched ones ticked with why (lane, truck type) — and any Placement added by hand (`added`) — loads placed on the lane, rating. Each broker has `whatsapp`: null when the requirement was never sent to them, else { status (`sent` / `not_on_whatsapp` / `failed`), sentAt, deliveredAt, readAt (from WhatsApp's reports), failReason (WhatsApp's raw error), failure ({ label, hint } in Placement's words on a `failed` send, else null), lastReply } — lastReply is the broker's newest answer that came in on WhatsApp: { response (`bid` / `declined` = Reject / `negotiating` = Negotiate or Give rate tapped, rate not sent yet), rate, at } or null.",
  },
  {
    method: 'get',
    path: `${OPS}/placement/queue`,
    op: 'loadsmart.placementQueue',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.placementQueue,
    description:
      'Placement console v2 work queue (ADM-PLC-001). `actionCounts`: reporting_soon_no_bid (reporting within 4 h, no Loadsmart bid at the shipper), waiting_on_you (bids or a shipper price waiting), memo_expiring (within 40 min), unclaimed. `tabCounts`: all_active, to_send, collecting_bids, with_shipper, truck_and_driver, memo_sent, no_broker_matched, memo_accepted, lost — counted over My loads when `view` is given (else over the chips). `view`: new (unclaimed active), mine (claimed by me), all; `viewCounts` counts each. Chips: mine, unclaimed, reportingToday, tenantId (shipper), fromCity / toCity (lane); `q` searches load ID, lane and truck number; `action` filters by one action count. Rows sorted by reporting time, then bidding close; each has lane and truck, own transporters competing, both clocks with countdown tone (normal / amber ≤ 60 min / red ≤ 15 min / passed), shipper price and max buy (or ask for quotes), bid count and best bid with margin and tone, WhatsApp sent / read / to call, Placement status, bucket, next step ({ action, tab, count?, passive? }) and `atRisk` (the red row marker). Money is in trip totals. Paged (default 25).',
  },
  {
    method: 'get',
    path: `${OPS}/placement/queue/export`,
    op: 'loadsmart.placementQueueExport',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.placementQueue,
    description: 'The queue as an Excel file: the tab, chips and search as given, unpaged.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/brokers`,
    op: 'loadsmart.placementBrokersTable',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.sourcing,
    description:
      "The Brokers and bids table (ADM-PLC-010 / 011): one row per broker — fit (lane / en_route), loads placed on the lane, rating, WhatsApp status (not_sent / sent / delivered / read / unread_call / not_opted_in / rejected / failed), the live bid (rate, source whatsapp / call, cuts used and left, locked, kept, rank, truck and Vahan, margin at the shipper price), and the last call. Plus counts (sent, read, bids), whether bidding is open, the shipper price, the margin settings, the minimum cut, and the shipper's own transporters' bids (read only, ranked).",
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/calls`,
    op: 'loadsmart.placementLogCall',
    permissions: [LS_PLACEMENT],
    schema: v.placementCall,
    description:
      "Log a call (ADM-PLC-021 / 022): one drawer for every call on the load. `party` broker / shipper / shipper_sales / trucker_sales / driver (driver only after the memo); `outcome` from that party's list (broker: picked_up, rate_agreed, no_change, not_interested, no_answer, busy, switched_off, wrong_number); `notes` required unless the call was not picked up. Broker only: `rate` (trip total) is saved as his bid with source Call — re-ranks, never a cut, sends him BID-T8 and BID-T5 to the others if he becomes lowest; `truckNumber` is checked on Vahan. `callBackMinutes` 15 / 30 / 60 sets a reminder for the member. Refused once bidding has closed for a rate. Returns { call, bid }.",
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/brokers/{partnerId}/ask-truck`,
    op: 'loadsmart.placementAskTruck',
    permissions: [LS_PLACEMENT],
    schema: v.sourcingBroker,
    description:
      'Ask for truck number (PLC-01) on a bid without one. At most once every 10 minutes per broker (409 with `retryInMs`), only while bidding is open. His answer on the truck form goes on his bid and Vahan checks it.',
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/brokers/{partnerId}/verify-truck`,
    op: 'loadsmart.placementVerifyBidTruck',
    permissions: [LS_PLACEMENT],
    schema: v.placementVerifyBidTruck,
    description:
      "Verify a bid's truck by hand: only when Vahan could not be reached for it (`vahan: pending`). `note` (what was checked) is required. Saves a manual truck check; the bid's truck counts as cleared (`vahan: hand`, Verified by hand) so it can be selected and sent to the shipper. A truck Vahan failed can't be verified here.",
  },
  {
    method: 'put',
    path: `${OPS}/placement/loads/{sourcingId}/min-cut`,
    op: 'loadsmart.placementMinCut',
    permissions: [LS_PLACEMENT],
    schema: v.placementMinCut,
    description:
      "The load's minimum cut, shown to brokers in BID-T5 (`amount` null: the default — ₹500 or 2% of the broker's previous rate, whichever is lower). Not enforced: a smaller cut is still taken.",
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/extend-bidding`,
    op: 'loadsmart.placementExtendBidding',
    permissions: [LS_PLACEMENT],
    schema: v.placementExtendBidding,
    description:
      'Extend bidding (ADM-PLC-024): `minutes` 15 / 30 / 45 / 60, never past the reporting time; `newReportingAt` only when the shipper agreed to a later truck on a call (it moves the latest allowed close with it); `reason` shipper_asked_more_time / few_bids_on_lane / brokers_confirming_trucks / other (Other needs `note`). Every broker who got the rate request gets PLC-03; a new reporting time also sends the shipper LS_N_0139 in app. Returns { closesAt, reportingAt, brokersTold }.',
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/offer`,
    op: 'loadsmart.placementSendOffer',
    permissions: [LS_PLACEMENT],
    schema: v.placementSendOffer,
    description:
      "Send Loadsmart's bid to the shipper (ADM-PLC-011 send bar / 023): `price` is the trip total to the shipper. The broker bid needs a truck number that cleared Vahan (409 `truck_not_cleared`); a broker who isn't P1 needs `notLowestReason` (truck_too_far / broker_denied_on_call / poor_past_service / broker_not_reachable / other + `reasonText`); a price below the margin floor is refused (409 `below_floor` with marginPercent, lowestAllowed and `pending`) until Super Admin approves it. The new bid replaces any Loadsmart bid already with the shipper (its card shows Replaced). The shipper gets LS_N_0067 on WhatsApp and in app. Returns { bidId, price, brokerRate, marginPercent, rank }.",
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/shipper-bid`,
    op: 'loadsmart.placementShipperBid',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.sourcing,
    description:
      "The Shipper bid tab (ADM-PLC-012): every Loadsmart bid to this shipper, newest first — version, price, truck, status (sent / negotiate / accepted / rejected / replaced / expired), margin, and `priceAsked` (his Negotiate price, its margin, the lowest the floor allows, and Placement's answer); `callRate` (agreed on a call: price, at, status confirmed_by_default / confirmed / disputed); the load's floor approvals; the margin settings.",
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/shipper-bid/ask-broker`,
    op: 'loadsmart.placementAskBroker',
    permissions: [LS_PLACEMENT],
    schema: v.placementAskBroker,
    description:
      "Ask the broker, on the shipper's Negotiate price: offers the broker behind Loadsmart's bid a lower `rate` (trip total; default the shipper's price less the central margin, rounded down to ₹100) on WhatsApp (PLC-05, Accept / Decline). Must be below his bid. Placement never accepts the shipper's price for him: once the broker agrees, Send to shipper sends the revised bid and only the shipper's own Accept moves the load on. Returns { rate, currentRate, shipperPrice, sentAt, whatsapp }.",
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/shipper-bid/broker-answer`,
    op: 'loadsmart.placementBrokerAnswer',
    permissions: [LS_PLACEMENT],
    schema: v.placementBrokerAnswer,
    description:
      "The broker's answer to Ask the broker, recorded after a call (`agreed`). Agreed moves his bid to the offered rate (in his history); declined leaves it. His PLC-05 tap on WhatsApp records the same by itself. 409 when no offer waits on him.",
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/shipper-bid/reject-price`,
    op: 'loadsmart.placementRejectShipperPrice',
    permissions: [LS_PLACEMENT],
    schema: v.sourcing,
    description:
      "Reject on the shipper's Negotiate price: his ask is answered no and Loadsmart's bid closes; the load goes back to Collecting bids. Owner or Super Admin only.",
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/memo`,
    op: 'loadsmart.placementSendMemo',
    permissions: [LS_PLACEMENT],
    schema: v.sourcing,
    description:
      'Send load memo (and Resend memo after it expired): LS_N_0069, a new version expiring in 1 hour. Refused (409, `reason: checklist`) until the rate is agreed, the truck is cleared on Vahan, the DL is verified on Sarathi and the driver name and mobile are in. On a Loadsmart load the memo never goes by itself, except a new version of one already out after a truck or driver change (same expiry).',
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/change-truck`,
    op: 'loadsmart.placementChangeTruck',
    permissions: [LS_PLACEMENT],
    schema: v.placementChangeTruck,
    description:
      'Change truck: same broker, same rate, a reason (Other with a note), the new truck number (Vahan runs at once) and keepDriver. With a memo out, a new version goes to the shipper with the same expiry, or the memo is withdrawn until the new driver or a cleared truck is in. Returns `{ memo, checks }`.',
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/reassign`,
    op: 'loadsmart.placementReassign',
    permissions: [LS_PLACEMENT],
    schema: v.placementReassign,
    description:
      'Reassign (ADM-PLC-031): the owner hands the load to another Placement member (alerted), or `ownerId: null` marks it unclaimed (back to New loads). Reason required; Other needs a note. Super Admin uses PATCH /sourcings/{sourcingId}/owner (Move load).',
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/shipper-calls`,
    op: 'loadsmart.placementShipperCall',
    permissions: [LS_PLACEMENT],
    schema: v.placementShipperCall,
    description:
      "Log shipper call (ADM-PLC-021, shipper): `outcome` revised_rate (with `rate`, a trip total — counts as his acceptance at once: Truck and driver, LS_N_0107 to the broker, LS_N_0137 to the shipper on WhatsApp and in app; below the floor needs Super Admin first, kind call_rate) / accepted_our_bid (accepted for him at the bid price) / rejected_our_bid / no_change / no_answer. `notes` required unless not picked up. Saved in the load's call log either way.",
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/floor-approvals`,
    op: 'loadsmart.placementFloorRequest',
    permissions: [LS_PLACEMENT],
    schema: v.placementFloorRequest,
    description:
      'Send to Super Admin (ADM-PLC-028): a price below the floor with a note. `kind` send_bid (with `partnerBidId`) / shipper_price / call_rate (both read the broker bid behind the Loadsmart bid with the shipper). The load shows Floor approval pending; Super Admin is alerted. A request for the same price already waiting comes back as is. 409 when the price is not below the floor.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/floor-approvals`,
    op: 'loadsmart.placementFloorList',
    permissions: [LS_SETTINGS_MANAGE, LS_PLACEMENT],
    schema: v.placementFloorList,
    description:
      "The Approvals queue's below-floor items (newest first; filter by `status`): load, shipper, kind, price, broker rate, margin, lowest the floor allows, the note, who asked and who decided.",
  },
  {
    method: 'post',
    path: `${OPS}/placement/floor-approvals/{approvalId}/decision`,
    op: 'loadsmart.placementFloorDecision',
    permissions: [LS_SETTINGS_MANAGE],
    schema: v.placementFloorDecision,
    description:
      'Super Admin approves or rejects a below-floor price. The load goes back to where it was and Placement is alerted either way; an approved price can be sent, accepted or recorded once.',
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/truck-cancelled`,
    op: 'loadsmart.placementTruckCancelled',
    permissions: [LS_PLACEMENT],
    schema: v.placementTruckCancelled,
    description:
      'Truck cancelled (ADM-PLC-029): after the memo is accepted, before Loaded. `reason` truck_broke_down / driver_refused / broker_gave_truck_elsewhere / truck_cant_reach / other (+ `note`); `next` new_truck (the same broker sends another truck — Truck and driver, then a new memo version) or reopen (back to Created — To send, the broker bids open again). The shipper gets LS_N_0100 in app, the driver LS_N_0133, Tracking is alerted and the trip stops.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/timeline`,
    op: 'loadsmart.placementTimeline',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.placementTimeline,
    description:
      'The Timeline tab (ADM-PLC-015): everything on the load, newest first — calls (with what was said), WhatsApp messages out (template, status, delivered / read) and replies in, bids and cuts, shipper actions, system checks and status changes. Each entry: id, at, category (calls / whatsapp / bids / shipper / system), kind, title, detail, `by` ({ id, name } or "auto"), data. `filter` narrows to one category; `counts` per category.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/final-bids`,
    op: 'loadsmart.placementFinalBids',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.sourcing,
    description:
      'Bids after acceptance (ADM-PLC-017): one row per broker — final rate, rank, truck, margin at the sold price, last call, outcome (won / closed_message_sent / rejected / call_only / not_chosen / no_bid); `summary` placed with, sold price, broker rate, margin, placed by; `readOnly` once the memo is accepted.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/final-bids/export`,
    op: 'loadsmart.placementFinalBidsExport',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.sourcing,
    description: 'Export bids: the same rows and summary as an Excel file.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/truck-availability`,
    op: 'loadsmart.placementTruckAvailability',
    permissions: [LS_PLACEMENT],
    schema: v.placementTruckAvailability,
    description:
      'Log a call: whether the truck number a broker gave is free. 409 `vehicleInUse` when the truck is on another live trip in any account.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/driver-availability`,
    op: 'loadsmart.placementDriverAvailability',
    permissions: [LS_PLACEMENT],
    schema: v.placementDriverAvailability,
    description:
      'Enter driver: whether the `mobile` or `licenceNumber` typed is free. 409 `driver_in_use` when that driver is on another live trip in any account.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/checklist`,
    op: 'loadsmart.placementChecklist',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.sourcing,
    description:
      'The load memo readiness checklist (ADM-PLC-013): `items` rate_agreed, truck_cleared (Vahan, or verified by hand), dl_verified (Sarathi, or verified by hand), driver_entered; `canSendMemo` only when all four are true. Also the truck and driver checks, the blockers (a genuine failure — an expired paper, DL expired / suspended, the wrong class — blocks the memo and cannot be verified by hand), whether each may be verified by hand, and `callRateDisputed`.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/memo/after-acceptance`,
    op: 'loadsmart.placementAfterAcceptance',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.sourcing,
    description:
      'On acceptance (Load memo tab): what happens once the shipper accepts the memo. `items` (key, text, done) — broker_confirmed, others_closed (only when other brokers bid), shipper_told, driver_trip, load_moved, bidding_closed; `done` only when it really happened (the message was sent, or the driver got the trip on the driver app). A failed or unsent message stays not done.',
  },
  {
    method: 'post',
    path: `${OPS}/placement/loads/{sourcingId}/remind-broker`,
    op: 'loadsmart.placementRemindBroker',
    permissions: [LS_PLACEMENT],
    schema: v.sourcing,
    description:
      'Remind broker: sends LS_N_0107 (driver details) to the broker again, while the load waits on Truck and driver with no driver in. The system also reminds him once 15 minutes after the award and alerts Placement at 30.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/broker-search`,
    op: 'loadsmart.placementBrokerSearch',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.placementBrokerSearch,
    description:
      'Add broker search (ADM-PLC-025): approved brokers by name, person, city, lane or phone (25 at most). Each with fit (lane_claimed / state_lane / other), WhatsApp opt-in, loads placed, rating and `onLoad` (already on this load — shown, not tickable). `biddingOpen` false: adding is not available. Add them with POST /sourcings/{sourcingId}/brokers/bulk, then send with POST /sourcings/{sourcingId}/requirement.',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}/header`,
    op: 'loadsmart.placementHeader',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.sourcing,
    description:
      "The load page header (all tabs): load ID, Placement status, shipper, owner, who posted it and when; both clocks with tone; competing own transporters; the requirement (full pickup and drop addresses, distance, truck, goods, tonnes, packaging, terms — advance %, who pays the balance, credit days); the stepper (send_requirement → accepted, each with state done / current / to_come / failed, a one-line summary and `viewable`); the pricing strip (sourcing: shipper price, target buy, max buy, best broker bid, best own-transporter bid — from Bid with shipper on: broker rate, Loadsmart's bid, margin, max buy); the margin settings the load was posted under; and `actions` this user may take (claim, extendBidding, contacts, markLost, moveLoad — Super Admin, truckCancelled — after memo acceptance, before Loaded).",
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads`,
    op: 'loadsmart.placementBoard',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.placementBoard,
    description:
      'Placement Work Queue: tiles (loads worked = owned by you, placed, not placed, memo confirmed), a count per tab (all, without_bids, with_bids, placed, mine, pickup_today, memo_sent, memo_confirmed) and one row per load — load and LR, shipper, goods, route, reporting time, truck type, expected price, brokers matched, active bids, memo state (not_sent / sent / expired / accepted). Filter by tab, shipper, or search load, LR, shipper, route or truck. Paged (default 10).',
  },
  {
    method: 'get',
    path: `${OPS}/placement/loads/{sourcingId}`,
    op: 'loadsmart.placementPage',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.sourcing,
    description:
      "Placement's load page: the queue row, Load requirements (pickup, drop, full pickup and drop addresses, truck and length, goods and weight, report by, shipper balance terms), Pricing guidance (expected price, shipper price, market rate = median carrier trip amount on the lane over 90 days, rate ceiling = the highest carrier rate that keeps Settings' margin floor), the bid window (hours, closes at, closed), when the requirement went out, the rate handoff (broker, chosen rate, price to the shipper), the latest bid per broker (with `channel` — how its latest rate came in: whatsapp / manual_entry / phone / email — and `updatedAt`), the call list, the memo (state, truck, driver, licence) and team contacts.",
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/brokers`,
    op: 'loadsmart.addBroker',
    permissions: [LS_PLACEMENT],
    schema: v.addBroker,
    description: "Add broker: puts an active broker on this load's matched list by hand.",
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/brokers/bulk`,
    op: 'loadsmart.addBrokers',
    permissions: [LS_PLACEMENT],
    schema: v.addBrokers,
    description:
      "Add brokers: puts several broker-master brokers on this load's matched list at once. Each broker is added on its own, so one already on the list or no longer approved is reported under `failed` without blocking the rest.",
  },
  {
    method: 'delete',
    path: `${OPS}/sourcings/{sourcingId}/brokers/{partnerId}`,
    op: 'loadsmart.removeBroker',
    permissions: [LS_PLACEMENT],
    schema: v.sourcingBroker,
    description: "Takes a broker added by hand off the load's list.",
  },
  {
    method: 'get',
    path: `${OPS}/sourcings/{sourcingId}/brokers/{partnerId}/bid-history`,
    op: 'loadsmart.bidHistory',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.sourcingBroker,
    description:
      'Broker bid history: every response the broker gave on the load (bid, declined, no_truck, call_back_later), with rate, channel and note, newest first.',
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/broker-calls`,
    op: 'loadsmart.logBrokerCall',
    permissions: [LS_PLACEMENT],
    schema: v.brokerCall,
    description:
      'Log broker call: outcome (connected = "Picked up", no_answer, busy, switched_off, wrong_number, not_interested, call_back_later), quoted rate, remarks.',
  },
  {
    method: 'get',
    path: `${OPS}/sourcings/{sourcingId}/broker-calls`,
    op: 'loadsmart.brokerCalls',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.sourcing,
    description: 'Broker call history, grouped by broker, newest first.',
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/bid-window`,
    op: 'loadsmart.extendBidWindow',
    permissions: [LS_PLACEMENT],
    schema: v.extendBidWindow,
    description:
      'Extend bid window: 1–24 more hours (with a reason) on a market load still taking bids. It applies to every bidder. Bidding normally closes 1 hour before the truck reporting time, and an extension never takes it past reporting: 409 once it already runs to reporting, or reporting has passed.',
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/bids/{bidId}/ask-truck`,
    op: 'loadsmart.askBrokerForTruck',
    permissions: [LS_PLACEMENT],
    schema: v.askBrokerForTruck,
    description:
      'Ask for truck number (PLC-01): sends the broker behind a live bid with no truck number a WhatsApp message (plc_01_truck_no_needed, with the truck form) showing the route, reporting time and his rate. His submit saves the truck on the bid and VAHAN runs. At most every 10 minutes per bid; 409 when the bid already has a truck, was actioned, was asked a moment ago, or the message could not be sent. Returns { askedAt }.',
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/requirement`,
    op: 'loadsmart.sendRequirement',
    permissions: [LS_PLACEMENT],
    schema: v.sendRequirement,
    description:
      "Send Requirement (spec step 4): sends the load's WhatsApp requirement from Loadsmart's business number to the brokers Placement picked: when the shipper asked for quotes, LS_N_0105, the rate request (full From and To addresses, truck type, reporting time and when bidding closes — 1 h before reporting; a Give rate form and Reject, no rate); when the shipper set a target price, LS_N_0105_RATE_OFFER with the partner rate (Accept / Negotiate / Reject). Without partnerIds, the load's matched brokers and any added by hand. Nothing goes to brokers when the load is posted. Each broker's outcome is saved: `sent`, `not_on_whatsapp` (no message — call them) or `failed` (with the reason); delivered and read times follow from WhatsApp. A broker already sent to is skipped (`already_sent`), so sending again reaches only the new ones; a failed one is tried again. Returns { sentAt, sentCount, recipients[] }; each recipient has partnerId, name, phone, status, failReason, failure ({ label, hint } on `failed`, else null), sentAt, deliveredAt, readAt (for `already_sent`: when it first went and what WhatsApp reported since). Later receipts and replies: GET .../sourcings/{sourcingId}/brokers (`whatsapp`).",
  },
  {
    method: 'get',
    path: `${OPS}/placement/inbox`,
    op: 'loadsmart.placementInbox',
    permissions: [LS_PLACEMENT, LS_SETTINGS_MANAGE],
    schema: v.placementInbox,
    description:
      "Placement's loads by bucket: price due, offer with shipper, truck and driver due, memo sent.",
  },
  {
    method: 'patch',
    path: `${OPS}/sourcings/{sourcingId}/owner`,
    op: 'loadsmart.moveOwner',
    permissions: [LS_SETTINGS_MANAGE],
    schema: v.moveOwner,
    description:
      "Move a load to another team member: Placement's owner by default, or Tracking's / Payables' with `team: 'tracking'` / `'payables'` (Payables accepts `ownerId: null` to release). Placement (Move load, ADM-PLC-030, Super Admin only) needs `reason` (balancing_workload / member_on_leave / shipper_relationship / other — Other needs `note`); `ownerId: null` sends the load back to unclaimed. The new owner gets an alert; the timeline event `load.moved` keeps old and new owner, reason and who moved it.",
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/lost`,
    op: 'loadsmart.markLost',
    permissions: [LS_PLACEMENT],
    schema: v.markLost,
    description: 'Mark a load lost with a reason code from settings, a note and the rates heard.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/truck-cancellation`,
    op: 'loadsmart.cancelTruck',
    permissions: [LS_PLACEMENT],
    schema: v.cancelTruck,
    description:
      'Mark the truck cancelled before loading: back to Bids received (new_truck) or Created (reopen).',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/memo/withdraw`,
    op: 'loadsmart.withdrawMemo',
    permissions: [LS_PLACEMENT],
    schema: v.withdrawMemo,
    description: 'Withdraw an open memo with a reason.',
  },
  {
    method: 'get',
    path: `${OPS}/shipper-accounts`,
    op: 'loadsmart.shipperAccounts',
    permissions: [LS_APPROVAL],
    schema: v.shipperAccounts,
    description:
      "Approval's Shippers master: every shipper with status, contact, loads in the last 30 days and last load. Filter by status, search by name or city.",
  },
  {
    method: 'get',
    path: `${OPS}/shipper-accounts/{tenantId}`,
    op: 'loadsmart.shipperAccount',
    permissions: [LS_APPROVAL],
    schema: v.shipperAccount,
    description:
      "One shipper's profile: header, KPIs, company, Loadsmart terms (no margin) and the counts on each tab.",
  },
  {
    method: 'get',
    path: `${OPS}/shipper-accounts/{tenantId}/loading-points`,
    op: 'loadsmart.shipperAccountLoadingPoints',
    permissions: [LS_APPROVAL],
    schema: v.shipperAccount,
    description: "A shipper's loading points for the Shippers master.",
  },
  {
    method: 'get',
    path: `${OPS}/shipper-accounts/{tenantId}/consignees`,
    op: 'loadsmart.shipperAccountConsignees',
    permissions: [LS_APPROVAL],
    schema: v.shipperAccount,
    description: "A shipper's consignees for the Shippers master.",
  },
  {
    method: 'get',
    path: `${OPS}/shipper-accounts/{tenantId}/documents`,
    op: 'loadsmart.shipperAccountDocuments',
    permissions: [LS_APPROVAL],
    schema: v.shipperAccount,
    description: "A shipper's documents for the Shippers master.",
  },
  {
    method: 'get',
    path: `${OPS}/shipper-accounts/{tenantId}/invoices`,
    op: 'loadsmart.shipperAccountInvoices',
    permissions: [LS_APPROVAL],
    schema: v.shipperAccount,
    description: "A shipper's invoices for the Shippers master.",
  },
  {
    method: 'get',
    path: `${OPS}/shipper-accounts/{tenantId}/tickets`,
    op: 'loadsmart.shipperAccountTickets',
    permissions: [LS_APPROVAL],
    schema: v.shipperAccount,
    description: "A shipper's tickets for the Shippers master.",
  },
  {
    method: 'get',
    path: `${OPS}/shipper-accounts/{tenantId}/activity`,
    op: 'loadsmart.shipperAccountActivity',
    permissions: [LS_APPROVAL],
    schema: v.shipperAccountActivity,
    description: "What happened on a shipper's account, newest first, with who did it.",
  },
  {
    method: 'put',
    path: `${OPS}/shipper-accounts/{tenantId}/terms`,
    op: 'loadsmart.saveShipperAccountTerms',
    permissions: [LS_APPROVAL],
    schema: v.shipperAccountTerms,
    description:
      "Edit a shipper's operations terms: advance, who pays the balance, credit days, POD type, physical LR, preapproved charges, billing rules and GST treatment (reverse_charge / forward_charge, null: Settings' default — prefilled on the shipper's invoices). Margin and the trucker advance are kept.",
  },
  {
    method: 'get',
    path: `${OPS}/shippers`,
    op: 'loadsmart.listShippers',
    permissions: [LS_APPROVAL],
    schema: v.listShippers,
    description:
      "Approval's shipper list for posting a load on their behalf: name, city, whether they are approved (only an approved shipper can have loads posted) and their latest load. Search by name or city.",
  },
  {
    method: 'get',
    path: `${OPS}/shippers/{tenantId}/posting/recent-customers`,
    op: 'loadsmart.shipperRecentCustomers',
    permissions: [LS_APPROVAL],
    schema: v.shipperRecentCustomers,
    description:
      "The shipper's recent customers — the posting form's quick picks, read inside the shipper's account.",
  },
  {
    method: 'get',
    path: `${OPS}/shippers/{tenantId}/posting/customers`,
    op: 'loadsmart.shipperCustomers',
    permissions: [LS_APPROVAL],
    schema: v.shipperCustomers,
    description: "Search the shipper's customers by name or code.",
  },
  {
    method: 'get',
    path: `${OPS}/shippers/{tenantId}/posting/customers/{customerId}/unloading-points`,
    op: 'loadsmart.shipperUnloadingPoints',
    permissions: [LS_APPROVAL],
    schema: v.shipperUnloadingPoints,
    description: "A customer's saved unloading points (the drop list).",
  },
  {
    method: 'get',
    path: `${OPS}/shippers/{tenantId}/posting/loading-points`,
    op: 'loadsmart.shipperLoadingPoints',
    permissions: [LS_APPROVAL],
    schema: v.shipperSearch,
    description:
      "The shipper's loading points (the pickup list; also the drop list when there is no customer).",
  },
  {
    method: 'get',
    path: `${OPS}/shippers/{tenantId}/posting/commodities`,
    op: 'loadsmart.shipperCommodities',
    permissions: [LS_APPROVAL],
    schema: v.shipperSearch,
    description: "The shipper's commodity master, with each one's usual packaging.",
  },
  {
    method: 'get',
    path: `${OPS}/shippers/{tenantId}/posting/truck-options`,
    op: 'loadsmart.shipperTruckOptions',
    permissions: [LS_APPROVAL],
    schema: v.shipperTruckOptions,
    description:
      'The truck-type picker: body (Open, Closed, Single / Multi / Triple axle), then tonnes, then length — each step narrowed by the earlier picks.',
  },
  {
    method: 'get',
    path: `${OPS}/shippers/{tenantId}/posting/rules`,
    op: 'loadsmart.shipperPostingRules',
    permissions: [LS_APPROVAL],
    schema: v.shipperRecentCustomers,
    description: 'The posting timing rules from Settings (earliest reporting time, memo expiry).',
  },
  {
    method: 'post',
    path: `${OPS}/shippers/{tenantId}/loads`,
    op: 'loadsmart.postForShipper',
    permissions: [LS_APPROVAL],
    schema: v.postForShipper,
    description:
      'Approval posts a load for a shipper (market fleet), recording who asked, on which channel, and the proof.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/ls-charges`,
    op: 'loadsmart.raiseCharge',
    permissions: [LS_TRACKING],
    schema: v.raiseCharge,
    description:
      "Tracking (or Super Admin) raises a charge from Truck assigned until the invoice: head, amount, optional remark and proof, and `paidWith` — `now`, `advance` (only while the carrier advance is not approved yet) or `balance` (only after); see GET /loads/{loadId}/partner-advance/preview `chargePaidWithOptions`. The shipper always approves first: the charge goes to them (`raised`). With `approveOnBehalf` (Tracking spoke to the shipper), or a head the shipper's terms pre-approve within its cap, it is shipper-approved at once (`pending_admin`, `shipperApprovalVia` on_behalf / preapproved) and goes to Super Admin's check.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/ls-charges/{chargeId}/reply`,
    op: 'loadsmart.replyToChargeQuery',
    permissions: [LS_TRACKING],
    schema: v.replyToChargeQuery,
    description:
      "Tracking answers the shipper's query on a charge; it goes back to the shipper to decide.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/elr`,
    op: 'loadsmart.issueElr',
    permissions: [LS_TRACKING],
    schema: v.issueElr,
    description:
      'Issue the e-LR (one series across Loadsmart, LSLR-nnnnnn) from the invoice, at the loading point.',
  },
  {
    method: 'patch',
    path: `${OPS}/loads/{loadId}/elr`,
    op: 'loadsmart.editElr',
    permissions: [LS_TRACKING],
    schema: v.editElr,
    description:
      'Edit the e-LR with a reason (driver replaced, wrong details, relief driver, transhipment): a new PDF under the same number.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/elr/cancel`,
    op: 'loadsmart.cancelElr',
    permissions: [LS_TRACKING],
    schema: v.cancelElr,
    description: 'Cancel the e-LR. Its number is never reused.',
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/elr/revisions`,
    op: 'loadsmart.elrRevisions',
    permissions: [LS_APPROVAL, LS_PLACEMENT, LS_TRACKING, LS_CS, LS_RECEIVABLES, LS_PAYABLES],
    schema: v.load,
    description: "The e-LR's history: issued, edited (with reason), cancelled.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/partner-advance/raise`,
    op: 'loadsmart.raisePartnerAdvance',
    permissions: [LS_TRACKING],
    schema: v.raiseAdvance,
    description:
      "Tracking raises the carrier advance once Loaded and the loading slip is approved: the broker's advance % (or the default) of the carrier freight — or `amount` entered by hand, at most 90% — plus approved charges paid with the advance, less TDS (194C, worked out by the app: declaration on file 0%, individual/HUF PAN 1%, company/firm 2%, no PAN or not Aadhaar-linked 20%). `chargeIds` picks which of those charges go with it (default: all not yet sent). A rejected advance, or one still waiting (raised / on hold), can be raised again. Payables and Super Admin get an in-app notice.",
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/partner-advance/preview`,
    op: 'loadsmart.partnerAdvancePreview',
    permissions: [LS_TRACKING, LS_MONEY_APPROVE, LS_PAYABLES],
    schema: v.load,
    description:
      'What the advance drawer shows, worked out by the app: `loaded`, `loadingSlipApproved`, `carrierFreight`, `advancePercent`, `defaultAmount`, `maxAmount` (90%), `tdsPercent`, the approved `charges` that would go with it, the current `advance` (if raised), and `chargePaidWithOptions` for the Raise charge form.',
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/call-log`,
    op: 'loadsmart.callLog',
    permissions: [LS_APPROVAL, LS_PLACEMENT, LS_TRACKING, LS_CS, LS_RECEIVABLES, LS_PAYABLES],
    schema: v.listCalls,
    description:
      "One call log for the load, latest first: every team's calls (log them on POST /loads/{loadId}/load-calls with `team` and `parties` — driver, shipper, broker (the carrier), shipper_sales, trucker_sales) and Tracking's older calls (POST /loads/{loadId}/calls). Each item: id, source (load_calls / ls_call_logs), at, team, calledBy, parties, outcome, notes, price, reminderAt.",
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/activity`,
    op: 'loadsmart.loadActivity',
    permissions: [LS_APPROVAL, LS_PLACEMENT, LS_TRACKING, LS_CS, LS_RECEIVABLES, LS_PAYABLES],
    schema: v.loadActivity,
    description:
      "The load's activity, newest first and paged (`page`, `limit` up to 200): claims, reassigns, releases, stage moves, location and ETA entries, edits, truck and driver changes, document uploads and reviews, charges and their approvals, advances and payments, alerts closed. Each item: id, at, action, step (for Loadsmart steps), from, to, metadata, actor (id, name).",
  },
  {
    method: 'get',
    path: `${OPS}/tracking/alerts`,
    op: 'loadsmart.trackingAlerts',
    permissions: [LS_TRACKING],
    schema: v.trackingAlerts,
    description:
      "Tracking's alerts from the tracking service on the member's loads (Super Admin: every load): Delayed (DELAY-GPS / DELAY-SIM, as soon as the ETA passes the promised time), EWAY-EXPIRY (the e-way bill expires before the ETA), CONSENT-SIM (no SIM consent 2 h after it was asked), halts, deviation, no data… `status` (comma-separated, default open,acknowledged), `limit` (default 100). Each item: id, ruleId, severity, status, title, payload, repeatCount, openedAt, closedAt, closeRemark, and the load (id, code, lrNumber, status, vehicleNumber, trackingOwnerId).",
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/tracking/alerts`,
    op: 'loadsmart.loadTrackingAlerts',
    permissions: [LS_TRACKING],
    schema: v.loadTrackingAlerts,
    description: "One load's alerts, same shape as GET /tracking/alerts.",
  },
  {
    method: 'post',
    path: `${OPS}/tracking/alerts/{alertId}/close`,
    op: 'loadsmart.closeTrackingAlert',
    permissions: [LS_TRACKING],
    schema: v.closeTrackingAlert,
    description:
      "Tracking closes an alert with a `remark` (what the call found) — closed in the tracking service as the member, and logged on the load's activity.",
  },

  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/ls-charges/{chargeId}/approve-on-behalf`,
    op: 'loadsmart.approveChargeOnBehalf',
    permissions: [LS_TRACKING],
    schema: v.approveChargeOnBehalf,
    description:
      "Tracking approves a charge waiting for the shipper (raised or queried) on the shipper's behalf after a call, with an optional note: it goes to Super Admin's check (`pending_admin`, `shipperApprovalVia` on_behalf).",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/ls-charges/{chargeId}/payment`,
    op: 'loadsmart.recordChargePayment',
    permissions: [LS_TRACKING, LS_PAYABLES],
    schema: v.chargePayment,
    description:
      'Tracking records paying the carrier for an approved charge paid now (`paidWith` now): `amount`, `mode` (neft, upi, rtgs), and the UTR, the payment advice (purpose loads/payment-proof) or both. Charges paid with the advance or the balance are paid with those.',
  },
  {
    method: 'get',
    path: `${OPS}/partner-payments`,
    op: 'loadsmart.partnerPayments',
    permissions: [LS_MONEY_APPROVE, LS_PAYABLES],
    schema: v.partnerPayments,
    description:
      "Carrier payments by status (default: raised and on hold — Super Admin's queue; approved — Payables').",
  },
  {
    method: 'post',
    path: `${OPS}/partner-payments/{paymentId}/decision`,
    op: 'loadsmart.decidePartnerPayment',
    permissions: [LS_MONEY_APPROVE],
    schema: v.decidePartnerPayment,
    description:
      'Super Admin approves, holds or rejects a carrier payment (a reason to hold or reject).',
  },
  // Delivery and money
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/ratings`,
    op: 'loadsmart.rate',
    permissions: [LS_PAYABLES],
    schema: v.rate,
    description: 'Rate the shipper and the carrier (1–5).',
  },
  {
    method: 'get',
    path: `${OPS}/claims`,
    op: 'loadsmart.claimsInbox',
    permissions: [LS_CS, LS_TRACKING],
    schema: v.claimsInbox,
    description:
      'Open claims on loads delivered with issues, oldest first, with age and agent; unassigned ones flagged (mine=true: assigned to me).',
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/claim`,
    op: 'loadsmart.getClaim',
    permissions: [LS_CS, LS_TRACKING],
    schema: v.load,
    description:
      'A claim with its evidence (POD, damage photos, what CS added), credit notes and the load.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/claim/assign`,
    op: 'loadsmart.assignClaim',
    permissions: [LS_TRACKING],
    schema: v.assignClaim,
    description:
      'Tracking assigns the claim to a Customer support member (must hold loadsmart.cs).',
  },
  {
    method: 'patch',
    path: `${OPS}/loads/{loadId}/claim`,
    op: 'loadsmart.updateClaim',
    permissions: [LS_CS],
    schema: v.updateClaim,
    description:
      "CS works the claim: assessment, agreed amount, who bears it (carrier, split with the carrier's share, or Loadsmart), the shipper's debit note, evidence files (purpose loads/claim-evidence).",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/claim/resolve`,
    op: 'loadsmart.resolveClaim',
    permissions: [LS_CS],
    schema: v.resolveClaim,
    description:
      "Mark the claim resolved (LS_N_0089; agreed amount and who bears it required; the note is the resolution summary the shipper reads). Replaces the old direct close: nothing posts yet. The shipper gets an Accept the resolution card, reminded at 24 and 72 hours, and their accept (POST /loads/{loadId}/claim/accept) closes it: Loadsmart's credit note to the shipper (LSCN-nnnn), the carrier's share comes off its balance, and the load moves to Delivered without issues (or settles where it is if already billed).",
  },
  {
    method: 'get',
    path: `${OPS}/receivables/inbox`,
    op: 'loadsmart.receivablesInbox',
    permissions: [LS_RECEIVABLES],
    description:
      'To invoice (late after the target days; held for shippers billed on the original POD), overdue, short or excess, not yet received, unclaimed payments, total open and ageing (not due, 1–15, 16–30, 31–45, over 45 days).',
  },
  {
    method: 'get',
    path: `${OPS}/receivables/loads`,
    op: 'loadsmart.receivablesBoard',
    permissions: [LS_RECEIVABLES],
    schema: v.receivablesBoard,
    description:
      "The Receivables board: every Loadsmart load from the truck loaded to the shipper's money closing, one row each — load and LR, shipper and route, invoice, amount (invoice total, else freight + approved charges), who pays the balance (shipper or consignee), balance due date and status (advance_due, advance_paid, pod_image_in, invoice_generated, awaiting_original_pod, pod_in_transit, pod_received_by_payer, invoice_paid_closed, short_excess) — with a count per status. Filter by status (repeatable), shipper, or search load, LR, shipper, consignee, invoice or POD docket.",
  },
  {
    method: 'get',
    path: `${OPS}/receivables/loads/{loadId}`,
    op: 'loadsmart.receivableLoad',
    permissions: [LS_RECEIVABLES],
    schema: v.load,
    description:
      "One load's receivables page: the freight invoice (freight, approved loading charges, GST treatment prefilled (the invoice's, else the shipper's terms, else Settings — with gstTreatmentSource), `gst` (CGST + SGST or IGST rows and the place of supply), invoice total, advance received and remaining, balance remaining and due date, what still blocks Generate invoice), the shipper's agreement (advance payer, %, where the % comes from — terms, the load, or Settings — expected advance, credit days, balance trigger image/original, balance payer), the charges, the receipt history (advances, the shipper's reported balance until it is matched, and balance receipts — each with utrReference, proofFileKey (the payment advice; open it through storage by file key), verificationStatus (null/pending = reported, not yet checked; rejected), rejectionReason, source `shipper` or `receivables`, and loadPaymentId to verify it with), payments the shipper reported, and delivery / POD (image, review, the original at Loadsmart and on to the payer).",
  },
  {
    method: 'post',
    path: `${OPS}/receivables/loads/{loadId}/receipts`,
    op: 'loadsmart.recordLoadReceipt',
    permissions: [LS_RECEIVABLES],
    schema: v.recordLoadReceipt,
    description:
      "Record receipt: `advance` — the shipper's advance, from the truck loaded until the invoice is out (it comes off the invoice); refused once received in full or when no advance is agreed. `balance` — money against the invoice (as POST /invoices/{id}/receipts; paidThrough defaults to company_account). The UTR is required, except with loadPaymentId; proofFileKey is the payment advice uploaded for loads/payment-proof, filed on the load. loadPaymentId confirms a payment the shipper reported in the app: its UTR and payment advice carry over to the receipt when none are given. Returns the load's receivables page.",
  },
  {
    method: 'patch',
    path: `${OPS}/invoices/{invoiceId}/payer-pod`,
    op: 'loadsmart.recordPayerPod',
    permissions: [LS_RECEIVABLES],
    schema: v.payerPod,
    description:
      "The original POD sent on from Loadsmart to whoever pays the balance (shippers billed on the original): in_transit with courier and docket, then received. Returns the load's receivables page.",
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/invoice/preview`,
    op: 'loadsmart.invoicePreview',
    permissions: [LS_RECEIVABLES],
    schema: v.invoicePreview,
    description:
      "The invoice as it would be issued now — freight, approved charges with billing instructions applied, GST (CGST + SGST inside Loadsmart's state, IGST outside, as ready-to-show `gst.rows` with the place of supply), the GST treatment (query gstTreatment, else the shipper's terms, else Settings — `gstTreatmentSource` says which), advance received, balance due — and what still stops it.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/invoice`,
    op: 'loadsmart.issueInvoice',
    permissions: [LS_RECEIVABLES],
    schema: v.issueInvoice,
    description:
      "gstTreatment (reverse_charge / forward_charge) overrides the shipper's terms and Settings for this invoice; the PDF shows the place of supply and CGST + SGST or IGST; the balance payer is taken from the shipper's terms. sendWhatsapp (optional) also sends the shipper's users the invoice and POD as one PDF on WhatsApp (LS_N_0090); the in-app card and email always go. Issue the invoice (LSI-nnnn, PDF) once the POD image is approved, no charge is waiting (on the shipper or Super Admin), and — for shippers billed on the original — the original POD is in. Delivered (with or without issues) → Invoice generated.",
  },
  {
    method: 'post',
    path: `${OPS}/invoices/{invoiceId}/recalculate`,
    op: 'loadsmart.recalculateInvoice',
    permissions: [LS_RECEIVABLES],
    schema: v.invoice,
    description:
      "Bring an issued invoice in line with the load's approved charges (a charge approved after the invoice went out). Same invoice number, GST treatment and advance; lines, totals and the PDF are redrawn and the open amount re-reconciled. No change when it already matches; refused once settled or while a charge is still undecided.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/advance/remind`,
    op: 'loadsmart.remindAdvance',
    permissions: [LS_RECEIVABLES],
    schema: v.load,
    description:
      "Remind shipper (LS_N_0079) on the shipper's advance: the shipper's users get an in-app card (P1 once past the due date, titled \"Advance overdue by N days\") and the WhatsApp Advance due message with a Record payment button. The first one goes out by itself when Payables records the carrier advance paid; after that only on this tap. Due = the loading date plus the shipper's advance days. 409 when nothing is owed: the invoice is out, no advance is agreed, or the advance is in or reported and waiting to be matched.",
  },
  {
    method: 'post',
    path: `${OPS}/invoices/{invoiceId}/remind`,
    op: 'loadsmart.remindShipper',
    permissions: [LS_RECEIVABLES],
    schema: v.invoice,
    description:
      'Remind shipper (LS_N_0091) on a due or overdue invoice: the shipper\'s users get an in-app card (P1 once overdue, titled "Invoice X is N days overdue") and a WhatsApp message with the invoice and POD as one PDF and a Record payment button. Sent on every tap, never automatically; the WhatsApp copy is skipped when the PDF cannot be built (whatsappSent false). 409 once the invoice is settled.',
  },
  {
    method: 'patch',
    path: `${OPS}/invoices/{invoiceId}/delivery`,
    op: 'loadsmart.invoiceDelivery',
    permissions: [LS_RECEIVABLES],
    schema: v.invoiceDelivery,
    description:
      "Record how the invoice went (app, email, WhatsApp, courier — nothing is sent from here) and when the shipper received it; the due date is receipt + credit days. An invoice is issued as received in the shipper's app that day (its due date set then); a later receipt date recorded here moves the due date. Recorded once: 409 once a send by email, WhatsApp or courier is on the invoice, when `app` is sent again for an invoice already sent in the app, and once the invoice is settled.",
  },
  {
    method: 'get',
    path: `${OPS}/invoices/{invoiceId}/receipts`,
    op: 'loadsmart.listReceipts',
    permissions: [LS_RECEIVABLES],
    schema: v.invoice,
    description:
      'Receipts, credit notes and the payments the shipper reported in the app on an invoice.',
  },
  {
    method: 'post',
    path: `${OPS}/invoices/{invoiceId}/receipts`,
    op: 'loadsmart.recordReceipt',
    permissions: [LS_RECEIVABLES],
    schema: v.recordReceipt,
    description:
      'Record money received (matched by hand against the bank statement): amount, date, paid through, UTR, TDS cut, and a reason for any shortfall. Reconciles the invoice (paid, short paid, partly paid with a follow-up, excess), moves the load to Payment, and closes it once the carrier is paid too. loadPaymentId verifies a payment the shipper reported.',
  },
  {
    method: 'get',
    path: `${OPS}/unclaimed-payments`,
    op: 'loadsmart.listUnclaimed',
    permissions: [LS_RECEIVABLES],
    schema: v.listUnclaimed,
    description:
      'Money in the bank that matches no customer or invoice (default: unclaimed and under review).',
  },
  {
    method: 'post',
    path: `${OPS}/unclaimed-payments`,
    op: 'loadsmart.addUnclaimed',
    permissions: [LS_RECEIVABLES],
    schema: v.addUnclaimed,
    description: 'Log an unclaimed payment: amount, payer, mode, UTR, remitter bank.',
  },
  {
    method: 'patch',
    path: `${OPS}/unclaimed-payments/{paymentId}`,
    op: 'loadsmart.updateUnclaimed',
    permissions: [LS_RECEIVABLES],
    schema: v.updateUnclaimed,
    description: 'Add a remark, and optionally mark it under review or refunded to the payer.',
  },
  {
    method: 'post',
    path: `${OPS}/unclaimed-payments/{paymentId}/match`,
    op: 'loadsmart.matchUnclaimed',
    permissions: [LS_RECEIVABLES],
    schema: v.matchUnclaimed,
    description: 'Match an unclaimed payment to an invoice — it becomes a receipt on it.',
  },
  {
    method: 'get',
    path: `${OPS}/original-pods`,
    op: 'loadsmart.originalPods',
    permissions: [LS_PAYABLES],
    schema: v.originalPods,
    description:
      'The original POD tracker: every delivered load until its original is filed at Mohali — days since delivery, status, holder, last call, penalty (filters: status, pastDue, shipperNeedsOriginal).',
  },
  {
    method: 'patch',
    path: `${OPS}/loads/{loadId}/original-pod`,
    op: 'loadsmart.updateOriginalPod',
    permissions: [LS_PAYABLES],
    schema: v.updateOriginalPod,
    description:
      'Update the original POD: dispatched (courier and docket), received and filed (freezes the late penalty and unlocks the carrier balance), not contactable, not traceable (an indemnity bond is required).',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/original-pod/calls`,
    op: 'loadsmart.logOriginalPodCall',
    permissions: [LS_PAYABLES],
    schema: v.originalPodCall,
    description: 'Log a follow-up call on the original POD.',
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/partner-balance`,
    op: 'loadsmart.balancePreview',
    permissions: [LS_PAYABLES, LS_MONEY_APPROVE],
    schema: v.load,
    description:
      'The carrier balance: before TDS, already requested, available, TDS rate, the bank account from the master, deductions, every request with its transfers, and `holds` — why a request is blocked (original POD not received or lost, advance unpaid, claim open, shipper unpaid on a Delivered with issues load, no bank account, another request pending, nothing left).',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/balance-requests`,
    op: 'loadsmart.raiseBalanceRequest',
    permissions: [LS_PAYABLES],
    schema: v.raiseBalanceRequest,
    description:
      'Raises a balance request for Super Admin: `amount` (whole rupees, at most the available balance; omitted asks for all of it) and a `note`. BR number, TDS and net are worked out. One pending request at a time; a rejected one is fixed and raised again.',
  },
  {
    method: 'post',
    path: `${OPS}/balance-requests/{requestId}/withdraw`,
    op: 'loadsmart.withdrawBalanceRequest',
    permissions: [LS_PAYABLES],
    schema: v.balanceRequest,
    description:
      "Withdraws a pending request: it leaves Super Admin's queue and deductions unlock.",
  },
  {
    method: 'post',
    path: `${OPS}/balance-requests/{requestId}/decision`,
    op: 'loadsmart.decideBalanceRequest',
    permissions: [LS_MONEY_APPROVE],
    schema: v.decideBalanceRequest,
    description:
      'Super Admin approves, or rejects with a required `reason` (the request goes back to the AP member).',
  },
  {
    method: 'post',
    path: `${OPS}/balance-requests/{requestId}/payments`,
    op: 'loadsmart.recordBalancePayment',
    permissions: [LS_PAYABLES],
    schema: v.recordBalancePayment,
    description:
      'Records one transfer that has gone through: `amount` (not more than what is left), `utrReference`, `mode` (neft, rtgs, upi), `paidOn` (back dating allowed), and the payment advice `proofFileKey` (required). The request is paid when its transfers equal its net; the load when every live request is paid and nothing is left.',
  },
  // Cross-team views
  {
    method: 'get',
    path: `${OPS}/all-loads`,
    op: 'loadsmart.allLoads',
    permissions: ANY_TEAM,
    schema: v.allLoads,
    description:
      'All loads (L01): every Loadsmart load whichever team holds it — shipper, route, loading time, truck, movement, money, team holding it — with counts per team. Filters: status, tenantId, team, q (code, vehicle or driver mobile). Money is shown as the caller may see it: Placement and Super Admin both sides and the margin; Tracking and Payables carrier money; Receivables and Approval shipper money; CS none. A cancelled load carries `cancelledBy` (shipper | loadsmart) for its "Cancelled by shipper" / "Cancelled by Loadsmart" tag.',
  },
  {
    method: 'get',
    path: `${OPS}/all-loads/{loadId}`,
    op: 'loadsmart.loadPanel',
    permissions: ANY_TEAM,
    schema: v.load,
    description:
      "A load's panel: stage milestones, money on both sides (as the caller may see it), shipper and carrier advance status, goods and e-way bill, people with phone numbers, latest events, and the team holding it. On a cancelled load, `cancellation` says who cancelled it (`by`: shipper | loadsmart, `label`: \"Cancelled by shipper\" / \"Cancelled by Loadsmart\"), when, from which stage, the reason code and note. Tracking's page (Scope of Work §4): `load.pickup` / `load.drop` (label, full address to copy, coordinates, mapsUrl), reportingAt, deliverByAt, appointment {id, date, slot}, truckType; `preapprovedCharges` [{head, label, maxAmount}] from the shipper's terms; each milestone's `trigger`; `people.loadingContacts` / `people.unloadingContacts` (the one set on the load first, then the point's own people; never masked); `goods.ewayBillAtRisk` against the drop ETA. Tracking fields: `position` is the newest of the device (tracking service, no address — use refresh), the hand-entered location (`source` manual, with setBy) and the last call; `eta` is the tracking service's, else Tracking's revised drop ETA, else the last call; `etaToLoading` is Tracking's entry until the truck reaches the loading point; `publicLink` is the load's public tracking link from the tracking service's share-links ({PUBLIC_TRACKING_BASE_URL}/track/{token}), null when tracking can't give one.",
  },
  {
    method: 'get',
    path: `${OPS}/approvals`,
    op: 'loadsmart.approvals',
    permissions: [LS_MONEY_APPROVE],
    schema: v.approvals,
    description:
      'Super Admin approvals (S01): carrier advances and balances waiting (raised or on hold), load cancellations waiting, each worked out line by line with pay-to bank details, why it is here, how long it has waited and the load; plus `pendingCharges` (charges Tracking raised, waiting for Super Admin — GET /charge-approvals lists them with proof, load and shipper). Filter with `type` (advance, balance, cancellation, charge; repeat for several) — groups not asked for come back empty. Decide on POST /partner-payments/{paymentId}/decision.',
  },
  {
    method: 'get',
    path: `${OPS}/charge-approvals`,
    op: 'loadsmart.chargeApprovals',
    permissions: [LS_MONEY_APPROVE],
    schema: v.chargeApprovals,
    description:
      "Charges Loadsmart raised (POST /loads/{loadId}/ls-charges), for Super Admin to check once the shipper approved them (theirs, on their behalf, or pre-approved). Default `status`: pending_admin (waiting), oldest first; pass other statuses (raised, queried, approved, rejected) for history, and `loadId` for one load. Each item: type and label, amount, note, status, `paidWith`, how long it has waited, who raised it, the proof file (`proof.url`), the load, the shipper, `approvals` (shipper: status waiting/queried/approved/rejected, via shipper/on_behalf/preapproved, by, at; admin: status not_yet/waiting/approved/rejected, by, at) and, once decided, Super Admin's decision. Paged (`page`, `limit` up to 200). Decide on POST /loads/{loadId}/ls-charges/{chargeId}/admin-decision.",
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/cancellation`,
    op: 'loadsmart.cancellationOptions',
    permissions: [LS_MONEY_APPROVE, LS_SETTINGS_MANAGE],
    schema: v.load,
    description:
      "The console's cancel form for a Loadsmart load: `canCancel` and `blocker` (only before Loaded), the latest cancellation, and the shipper's active `reasonCodes` (code, label).",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/cancel`,
    op: 'loadsmart.cancelLoad',
    permissions: [LS_MONEY_APPROVE, LS_SETTINGS_MANAGE],
    schema: v.cancelLoad,
    description:
      'Super Admin cancels a Loadsmart load (any time before Loaded) with a reason code and optional note. Takes effect at once: the load moves to Cancelled, open bids are rejected, an open memo withdrawn, the sourcing closed, and the brokers, transporters and driver are told on WhatsApp. The load panel then shows `cancellation.label` "Cancelled by Loadsmart".',
  },
  {
    method: 'get',
    path: `${OPS}/cancellation-requests`,
    op: 'loadsmart.cancellationRequests',
    permissions: [LS_MONEY_APPROVE, LS_SETTINGS_MANAGE],
    description:
      "Requests left from the old flow, when a shipper's cancellation of a load Loadsmart had won waited for Super Admin — reason code, the stage it was at, the truck on it, how long it has waited. New cancellations take effect at once and never land here.",
  },
  {
    method: 'post',
    path: `${OPS}/cancellation-requests/{cancellationId}/decision`,
    op: 'loadsmart.decideCancellation',
    permissions: [LS_MONEY_APPROVE, LS_SETTINGS_MANAGE],
    schema: v.decideCancellation,
    description:
      'Approve (the load moves to Cancelled: open bids rejected, the memo withdrawn, the sourcing closed) or reject with a note (the load carries on). Refused if the load was Loaded while the request waited.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/bids/{bidId}/counter-response`,
    op: 'loadsmart.answerShipperCounter',
    permissions: [LS_PLACEMENT],
    schema: v.answerShipperCounter,
    description:
      "Placement answers the shipper's counter on Loadsmart's bid. Accepted: the counter becomes Loadsmart's price — the margin rules apply again (a note under the minimum, never at a loss). With brokerRate (trip total), the broker's bid first moves to that rate — the broker agreed to come down. Declined: the bid stays at its price. Either way the offer made to the broker is cleared.",
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/broker-counter`,
    op: 'loadsmart.counterBroker',
    permissions: [LS_PLACEMENT],
    schema: v.counterBroker,
    description:
      "Placement takes the shipper's counter on one of Loadsmart's bids (bidId) to the broker behind it: rate is the trip total offered to the broker, by default the counter less Loadsmart's margin (₹7,800 at 5% → ₹7,410); it must stay under the counter. Saved on the broker's bid until the counter is answered. Returns the counter view (an entry of shipperCounters on the Placement page). The WhatsApp to the broker is the notifications team's (hook marked in the service).",
  },
  {
    method: 'get',
    path: `${OPS}/analytics`,
    op: 'loadsmart.analytics',
    permissions: [LS_MONEY_APPROVE, LS_SETTINGS_MANAGE],
    schema: v.analytics,
    description:
      'Analytics (S02) for [from, to) against the period before: posted, placed (% of posted), billed, gross margin vs the central margin, hours to place, on time; loads posted per day; funnel; median hours per team step and per stage; margin by lane; money position (receivables by age, days to collect, paid to carriers); top shippers.',
  },
  {
    method: 'get',
    path: `${OPS}/live-map`,
    op: 'loadsmart.liveMap',
    permissions: [LS_TRACKING, LS_MONEY_APPROVE, LS_SETTINGS_MANAGE],
    schema: v.liveMap,
    description:
      "Live map (T07): every live Loadsmart load (truck assigned to reached unloading) with its last position and ETA from the tracking service, and a status — moving, no signal (2 h), needs action (papers or POD waiting, no unloading details, running late). 'At a stop' needs a halt flag from tracking. Find by code, vehicle or driver mobile.",
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}`,
    op: 'loadsmart.loadDetail',
    permissions: ANY_TEAM,
    schema: v.load,
    description:
      'Everything Loadsmart holds on a load — sourcing, partner bids and payments, charges, claim, invoice, ratings.',
  },
  // Shipper side
  {
    method: 'get',
    path: `${LOADS}/loads/{loadId}/placement-prompts`,
    op: 'loadsmart.placementPrompts',
    permissions: [],
    schema: v.load,
    description:
      "The load page's Loadsmart prompts (trip totals): `callRate` — the rate agreed on a call (LS_N_0137) with `disputedAt`, `memoAccepted` and `canDispute` — and `noTruck` ({ reportingAt, closesAt }) while the No truck yet prompt (LS_N_0138) waits for an answer; null otherwise.",
  },
  {
    method: 'post',
    path: `${LOADS}/loads/{loadId}/no-truck`,
    op: 'loadsmart.answerNoTruck',
    permissions: [DISPATCH_PLANNING_MANAGE],
    schema: v.noTruckAnswer,
    description:
      'LS_N_0138 in the app — No truck confirmed yet: `answer` placed_elsewhere (Loadsmart stops working the load; `outcome` stopped / already_closed) or still_need_it with `reportingAt` (bidding reopens until 1 h before it and brokers get PLC-04; `outcome` reopened / already_closed). 422 when the new time leaves no bidding window.',
  },
  {
    method: 'post',
    path: `${LOADS}/loads/{loadId}/call-rate/dispute`,
    op: 'loadsmart.disputeCallRate',
    permissions: [DISPATCH_PLANNING_MANAGE],
    schema: v.load,
    description:
      'LS_N_0137 in the app — Not confirmed by me on a rate Loadsmart recorded after a call. `outcome`: disputed (Placement is alerted and will call) / already_disputed / confirmed_by_memo (the memo is accepted: nothing changes) / no_call_rate.',
  },
  {
    method: 'get',
    path: `${LOADS}/loads/{loadId}/charges`,
    op: 'loads.listCharges',
    schema: v.load,
    permissions: [PAYMENTS_MANAGE, DISPATCH_PLANNING_MANAGE],
    description:
      'Charges on a Loadsmart load, each with `paidWith` (advance: loading-side charges; balance: the rest) and a `proofUrl`.',
  },
  {
    method: 'post',
    path: `${LOADS}/loads/{loadId}/charges/decisions`,
    op: 'loads.decideCharges',
    permissions: [DISPATCH_PLANNING_MANAGE],
    schema: v.decideCharges,
    description:
      'Approve, reject or query several charges Loadsmart raised in one go ("Approve charges of ₹4,850"). Applied in order; the first that fails stops the rest.',
  },
  {
    method: 'post',
    path: `${LOADS}/loads/{loadId}/charges/{chargeId}/decision`,
    op: 'loads.decideCharge',
    permissions: [DISPATCH_PLANNING_MANAGE],
    schema: v.decideCharge,
    description:
      "Approve, reject or query (with a reason) a charge Loadsmart raised. Loadsmart's Tracking answers a query and the charge comes back for a decision.",
  },
  {
    method: 'post',
    path: `${LOADS}/loads/{loadId}/charges`,
    op: 'loads.addCharge',
    permissions: [DISPATCH_PLANNING_MANAGE],
    schema: v.addCharge,
    description:
      'Add a loading (at the loading point), unloading (at the drop) or detention (during the trip) charge. It counts as approved and goes on the invoice.',
  },
  {
    method: 'put',
    path: `${OPS}/loads/{loadId}/unloading-details`,
    op: 'loadsmart.setUnloadingDetails',
    permissions: [LS_TRACKING],
    schema: v.unloadingDetails,
    description:
      "Tracking adds a Loadsmart load's unloading details — the receiver or the appointment (ID, date, slot).",
  },
  {
    method: 'patch',
    path: `${OPS}/loads/{loadId}/tracking/status`,
    op: 'loadsmart.updateLoadStatus',
    permissions: [LS_TRACKING],
    schema: v.updateLoadStatus,
    description:
      "Tracking marks a Loadsmart load's stage by hand after a call (in transit to loading, reached loading, in transit to unloading, reached unloading) — the shipper's PATCH /loads/loads/{loadId}/status, from the ops console. `note` (optional) records what the call confirmed in the load's activity. In transit to unloading is refused (409, missing: carrier advance payment) until the carrier advance is paid. Delivered is never marked here: only by recording the POD outcome.",
  },
  {
    method: 'get',
    path: `${LOADS}/loads/{loadId}/claim`,
    op: 'loads.getClaim',
    schema: v.load,
    permissions: [PAYMENTS_MANAGE, DISPATCH_PLANNING_MANAGE],
    description: 'The claim on a Loadsmart load delivered with issues.',
  },
  {
    method: 'post',
    path: `${LOADS}/loads/{loadId}/claim`,
    op: 'loads.addClaimValue',
    permissions: [DISPATCH_PLANNING_MANAGE],
    schema: v.claimValue,
    description:
      "Add the amount the shipper claims. Loadsmart's Customer support agrees the amount and issues a credit note.",
  },
  {
    method: 'post',
    path: `${LOADS}/loads/{loadId}/claim/accept`,
    op: 'loads.acceptClaimResolution',
    permissions: [DISPATCH_PLANNING_MANAGE],
    schema: v.load,
    description:
      "Accept what Customer support resolved (LS_N_0089): the claim closes, the credit note goes on the shipper's invoice and the carrier's share comes off its balance. 409 unless CS has marked the claim resolved.",
  },
  {
    method: 'post',
    path: `${LOADS}/loads/{loadId}/original-pod/received`,
    op: 'loads.markOriginalPodReceived',
    permissions: [DISPATCH_PLANNING_MANAGE],
    schema: v.load,
    description:
      "The shipper marks the original POD Loadsmart couriered to them received (LS_N_0092, the card's Mark received): the original POD shows Received by shipper. 409 unless Payables has marked it sent and it is still in transit.",
  },
  {
    method: 'post',
    path: `${LOADS}/loads/{loadId}/invoice/generate`,
    op: 'loads.generateLoadsmartInvoice',
    schema: v.load,
    permissions: [PAYMENTS_MANAGE],
    description:
      "The shipper's own \"Generate invoice\" on a delivered Loadsmart load: issues Loadsmart's invoice with the same checks as Receivables (POD approved, no charge waiting, the shipper's GSTIN on file) and moves the load Delivered → Invoice generated, so the shipper can pay it.",
  },
  {
    method: 'get',
    path: `${LOADS}/loads/{loadId}/invoice`,
    op: 'loads.getLoadsmartInvoice',
    schema: v.load,
    permissions: [PAYMENTS_MANAGE],
    description:
      "Loadsmart's invoice and its PDF, with `gst` (CGST + SGST inside Loadsmart's state or IGST outside it, as ready-to-show `gst.rows`, with `gst.placeOfSupply` and `gst.reverseCharge`; null only for an old invoice whose shipper GSTIN is gone), `gstTreatment` (reverse_charge / forward_charge), `payTo` (Loadsmart's bank account and UPI from Settings), `openAmount`, `dueDate` and `creditDays`. Report a payment with POST /loads/{loadId}/payments/balance (with the UTR); Receivables matches it against the bank.",
  },
  {
    method: 'get',
    path: `${LOADS}/loads/{loadId}/documents-bundle`,
    op: 'loads.documentsBundle',
    schema: v.load,
    description:
      "Every document on the load with download URLs (one gone from storage has downloadUrl null), the load memo and the payments. Includes the register's papers with no load column: load memo PDF, loading and damage photos, stamped invoice, payment and charge proofs, driver papers.",
  },
  {
    method: 'get',
    path: `${LOADS}/loads/{loadId}/documents-bundle/zip`,
    op: 'loads.documentsZip',
    schema: v.load,
    description:
      'Download all: every file in the documents bundle as one zip (`LOAD-XXXX-documents.zip`, application/zip). A file that could not be fetched is listed in missing.txt inside the zip.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/ls-charges/{chargeId}/admin-decision`,
    op: 'loadsmart.decideChargeAsAdmin',
    permissions: [LS_MONEY_APPROVE],
    schema: v.chargeAdminDecision,
    description:
      "Super Admin's check on a charge the shipper approved (status pending_admin): approved is final — it goes on the invoice and the carrier's pay (joining a carrier advance still waiting when paid with the advance), rejected needs a reason and goes back to Tracking.",
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/partner-payments`,
    op: 'loadsmart.partnerPaymentsOfLoad',
    permissions: [LS_TRACKING, LS_PAYABLES, LS_MONEY_APPROVE],
    schema: v.load,
    description:
      "The load's carrier advance and balance: status, amounts, line items, decision reason, UTR and a `proofUrl` for the payment advice — what Tracking passes to the broker.",
  },
  {
    method: 'get',
    path: `${OPS}/notifications`,
    op: 'loadsmart.notifications',
    permissions: ANY_TEAM,
    schema: v.notifications,
    description:
      "The team member's own in-app notices (advance raised / decided / paid, charges waiting for Super Admin, e-way bill at risk, load assigned), with the unread count.",
  },
  {
    method: 'post',
    path: `${OPS}/notifications/read-all`,
    op: 'loadsmart.readAllNotifications',
    permissions: ANY_TEAM,
    description: "Marks all of the member's notices read.",
  },
  {
    method: 'post',
    path: `${OPS}/notifications/{notificationId}/read`,
    op: 'loadsmart.readNotification',
    permissions: ANY_TEAM,
    schema: v.notification,
    description: 'Marks one notice read.',
  },
  {
    method: 'post',
    path: `${OPS}/sourcings/{sourcingId}/claim`,
    op: 'loadsmart.claimPlacement',
    permissions: [LS_PLACEMENT],
    schema: v.moveOwnerParams,
    description:
      'Claim: a Placement member takes a load nobody owns (event `load.claimed`). 409 "Claimed by <name>" when another member got it first, or "This load is already yours".',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/tracking/claim`,
    op: 'loadsmart.claimTracking',
    permissions: [LS_TRACKING],
    schema: v.load,
    description:
      '"Claim this load as mine": a Tracking member takes a load nobody runs yet. 409 when owned.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/tracking/unclaim`,
    op: 'loadsmart.unclaimTracking',
    permissions: [LS_TRACKING],
    schema: v.load,
    description:
      '"Mark as unclaimed": the load goes back to New loads. Only its owner or Super Admin; 403 otherwise, 409 when nobody owns it.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/tracking/reassign`,
    op: 'loadsmart.reassignTracking',
    permissions: [LS_TRACKING],
    schema: v.reassignTracking,
    description:
      "Hands a claimed load to another Tracking member (notified in-app). Only its owner or Super Admin; 400 when the new owner isn't on the Tracking team.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/payables/claim`,
    op: 'loadsmart.claimPayables',
    permissions: [LS_PAYABLES],
    schema: v.load,
    description:
      '"Claim this load as mine": a Payables member takes a load nobody runs yet; one atomic update, the first claim wins. 409 when owned.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/payables/unclaim`,
    op: 'loadsmart.unclaimPayables',
    permissions: [LS_PAYABLES],
    schema: v.load,
    description:
      '"Mark as unclaimed": the load goes back to Payables\' New loads. Only its owner or Super Admin; 403 otherwise, 409 when nobody owns it.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/payables/reassign`,
    op: 'loadsmart.reassignPayables',
    permissions: [LS_PAYABLES],
    schema: v.reassignPayables,
    description:
      "Hands a claimed load to another Payables member. Only its owner or Super Admin; 400 when the new owner isn't on the Payables team.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/tracking/eta`,
    op: 'loadsmart.setTrackingEta',
    permissions: [LS_TRACKING],
    schema: v.setTrackingEta,
    description:
      "Tracking's ETA after a call with the driver. `target` loading is open at Truck assigned / In transit for loading; unloading until the truck reaches the drop (it is also the revised ETA of a FASTag-only load). Saved on the load with who and when, logged in the activity, and shown on the shipper portal; the tracking service's own ETA wins once the truck moves. 409 past the stage; 400 when not in the future.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/tracking/location`,
    op: 'loadsmart.updateTrackingLocation',
    permissions: [LS_TRACKING],
    schema: v.updateTrackingLocation,
    description:
      'Update location: one Google Places pick (placeId from GET /places/search, with its sessionToken). Saved on the load as { lat, lng, label, placeId, setBy, setAt }, logged in the activity, and plotted on the shipper map. 409 outside Truck assigned to Reached unloading; 400 when the place has no coordinates.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/tracking/location/refresh`,
    op: 'loadsmart.refreshTrackingAddress',
    permissions: [LS_TRACKING],
    schema: v.load,
    description:
      'The refresh icon: the latest position with its address — the device position (address looked up now) when newer than the hand-entered location, else the entered place. `source` tracking | manual; null when nothing is known.',
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/tracking/sim-consent/resend`,
    op: 'loadsmart.resendSimConsent',
    permissions: [LS_TRACKING],
    schema: v.load,
    description:
      "Sends the driver the SIM-tracking consent SMS again, through the tracking service. Returns tracking's consent summary (applicable, status, canResend, resendBlockedReason, sentAt, suggestion). 409 when tracking refuses — not a SIM load, a valid consent already on file, or the trip isn't being tracked; 503 when tracking can't be reached or SIM isn't configured there.",
  },
  {
    method: 'get',
    path: `${OPS}/tracking/inbox`,
    op: 'loadsmart.trackingInbox',
    permissions: [LS_TRACKING],
    schema: v.trackingInbox,
    description:
      "Tracking's desk: Loadsmart-run loads from Truck assigned to the Delivered buckets. `view` = new (unclaimed) | mine | alerts (mine with an open tracking alert), `stage` = one of the eight My loads filters (`mine` / `unclaimed` are older names for the views). A Tracking member sees New loads and their own; Super Admin sees all, and their `mine` is every claimed load, or one member's with `ownerId`. Counts: new, mine, undelivered (mine not yet delivered), alerts, stages (per stage, my loads). Each row adds lrNumber / reference, paymentStatus (payment_requested | payment_approved | payment_done for the advance), location (destination, deliverByAt, appointment, timing on_time | delayed), trackingTag (gps_active | sim_active | consent_pending | fastag_only | no_tracking), openAlerts and nextAction. Carrier money only, no margin.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/calls`,
    op: 'loadsmart.logCall',
    permissions: [LS_TRACKING],
    schema: v.logCall,
    description:
      "Logs a call about the load. It can carry the truck's current location and its ETA to the loading (or unloading) point; with SIM/GPS tracking on and no location given, the tracking service's fresh position is used.",
  },
  {
    method: 'get',
    path: `${OPS}/loads/{loadId}/calls`,
    op: 'loadsmart.listCalls',
    permissions: ANY_TEAM,
    schema: v.listCalls,
    description: "The load's call log, newest first.",
  },
  {
    method: 'patch',
    path: `${OPS}/loads/{loadId}/documents`,
    op: 'loadsmart.uploadPapers',
    permissions: [LS_TRACKING],
    schema: v.uploadPapers,
    description:
      "Tracking attaches the invoice, e-way bill (with `ewayBillExpiresAt`) and signed LR when the shipper hasn't. A copy the shipper or driver already uploaded is never replaced (409 — review it instead). Tracking's own copies are approved as they are attached and show to the shipper as `referenceOnly` until the shipper uploads its own.",
  },
  {
    method: 'patch',
    path: `${OPS}/loads/{loadId}/details`,
    op: 'loadsmart.editLoadDetails',
    permissions: [LS_TRACKING],
    schema: v.editLoadDetails,
    description:
      "Tracking's Edit load (Scope of Work change 23): only the loading point and its contact, and the unloading point and its contact. Points: the pickup / drop area (address line, locality, PIN, coordinates), or another pickup / drop (`pickup`, `drop`: a saved point or a `newAddress`, as on Post a load) in the same city and state — the same stage limits as the shipper's edit after a truck is awarded. `loadingContact` {name, phone} until the truck reaches the loading point; `unloadingContact` {name, phone} until it reaches the drop (an appointment on the load stays). The reporting time, deliver-by, rate, route and truck requirement are refused (400). The truck and the driver's number have their own actions. Returns { posting, contacts }.",
  },
  {
    method: 'patch',
    path: `${OPS}/loads/{loadId}/tracking/truck`,
    op: 'loadsmart.changeTruck',
    permissions: [LS_TRACKING],
    schema: v.changeTruck,
    description:
      "Change truck on a running Loadsmart load, from Truck assigned until Loaded. The truck must be free (409 when on another active trip) and is checked on VAHAN: a failed check is refused (409, reason vahan_failed, failures); VAHAN unreachable doesn't stop it (truckVerified null; run again later). No new load memo: the shipper's users see the new truck on the load; the broker's won bid shows it. The tracking service moves the trip to the new truck by itself. Returns { vehicleNumber, previousVehicleNumber, vahan, truckVerified }.",
  },
  {
    method: 'patch',
    path: `${OPS}/loads/{loadId}/tracking/driver`,
    op: 'loadsmart.changeDriver',
    permissions: [LS_TRACKING],
    schema: v.changeDriver,
    description:
      "Change the driver's number (and the name, when it is another driver), from Truck assigned until Reached unloading. The load is linked to the driver's app account when the number has exactly one, and its tracking source is worked out again. The SIM consent request goes to the new number (tracking ends the old one's) and the new number gets the trip with the driver app link (LS_N_0128, WhatsApp when not on the app). Returns { driver, trackingSource, simConsent: { requested, consent | reason } } — requested false when the load isn't on SIM or tracking can't be reached.",
  },
  {
    method: 'post',
    path: `${OPS}/loads/{loadId}/tracking/arrival`,
    op: 'loadsmart.decideArrival',
    permissions: [LS_TRACKING],
    schema: v.decideArrival,
    description:
      "LS_N_0074: Tracking answers a shipper's Not reached. `confirm` keeps the load at Reached loading point; `revert` puts it back to In transit to loading. Either clears Arrival disputed. 409 when the arrival is not disputed.",
  },
  {
    method: 'patch',
    path: `${OPS}/loads/{loadId}/pod`,
    op: 'loadsmart.uploadPod',
    permissions: [LS_TRACKING],
    schema: v.uploadPod,
    description:
      'Records a POD Loadsmart captured itself in one call (front, optional back) with the outcome: delivered_ok, or delivered_with_issues with an issueType (damage, shortage, pilferage), a remark and optional `issuePhotoKeys` (purpose trips/pod, up to 20; filed as damage_photo documents). With issues, the claim opens for CS and AP / AR pick the load up. No approval step; a driver-app POD still waits for POST /pod/decision.',
  },
  {
    method: 'get',
    path: `${OPS}/documents`,
    op: 'loadsmart.documentsPage',
    permissions: ANY_TEAM,
    schema: v.documentsPage,
    description:
      'Documents of every Loadsmart load, each with a view/download link. Search `q` by load code, LR / e-LR or invoice number; `series` by e-LR prefix (e.g. LSLR).',
  },
  {
    method: 'get',
    path: `${OPS}/ar/tickets`,
    op: 'loadsmart.arQueue',
    permissions: [LS_RECEIVABLES],
    schema: v.arQueue,
    description:
      'The Receivables queue: scope mine/unclaimed/everyone (Everyone is read-only), stage and attention filters, flags, search; counts included.',
  },
  {
    method: 'get',
    path: `${OPS}/ar/tickets/{ticketId}`,
    op: 'loadsmart.arDetail',
    permissions: [LS_RECEIVABLES],
    schema: v.ticket,
    description:
      'One ticket page: money, invoice, payments, follow-ups, reminders, consignee contact, original POD.',
  },
  {
    method: 'get',
    path: `${OPS}/ar/tickets/{ticketId}/activity`,
    op: 'loadsmart.arActivity',
    permissions: [LS_RECEIVABLES],
    schema: v.ticket,
    description: "The ticket's append-only activity trail.",
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/claim`,
    op: 'loadsmart.arClaim',
    permissions: [LS_RECEIVABLES],
    schema: v.ticket,
    description:
      'Claim an unowned ticket; one atomic update, the first claim wins (409 otherwise).',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/release`,
    op: 'loadsmart.arRelease',
    permissions: [LS_RECEIVABLES],
    schema: v.ticket,
    description: 'Back to Unclaimed. Owner or Super Admin.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/reassign`,
    op: 'loadsmart.arReassign',
    permissions: [LS_RECEIVABLES],
    schema: v.arOwner,
    description: 'Hand the ticket to another Receivables member. Owner or Super Admin.',
  },
  {
    method: 'patch',
    path: `${OPS}/ar/tickets/{ticketId}/owner`,
    op: 'loadsmart.arMove',
    permissions: [LS_RECEIVABLES, LS_MONEY_APPROVE, LS_SETTINGS_MANAGE],
    schema: v.arMove,
    description: 'Super Admin moves a ticket to any member, or to Unclaimed (null).',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/follow-ups`,
    op: 'loadsmart.arAddFollowUp',
    permissions: [LS_RECEIVABLES],
    schema: v.arFollowUp,
    description: 'Log a call or email follow-up on the ticket.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/advance-requests`,
    op: 'loadsmart.arAdvanceRequest',
    permissions: [LS_RECEIVABLES],
    schema: v.arAdvanceRequest,
    description: 'Log that the advance was asked for.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/reminders`,
    op: 'loadsmart.arAddReminder',
    permissions: [LS_RECEIVABLES],
    schema: v.arReminder,
    description: 'Set a reminder on the ticket.',
  },
  {
    method: 'patch',
    path: `${OPS}/ar/tickets/{ticketId}/reminders/{reminderId}`,
    op: 'loadsmart.arUpdateReminder',
    permissions: [LS_RECEIVABLES],
    schema: v.arReminderPatch,
    description: 'Change a reminder or mark it done.',
  },
  {
    method: 'put',
    path: `${OPS}/ar/tickets/{ticketId}/consignee-contact`,
    op: 'loadsmart.arConsignee',
    permissions: [LS_RECEIVABLES],
    schema: v.arConsignee,
    description: 'Who pays the balance when it is the consignee.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/payments`,
    op: 'loadsmart.arRecordPayment',
    permissions: [LS_RECEIVABLES],
    schema: v.arPayment,
    description:
      'Record a payment: back-dated date, UTR (duplicate warning needs confirmDifferentUtr) or cheque, TDS, deductions; closes exact/excess, short can be kept open or written off.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/close`,
    op: 'loadsmart.arClose',
    permissions: [LS_RECEIVABLES],
    schema: v.arClose,
    description: 'Close as paid, short or excess (remark required unless paid).',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/write-off`,
    op: 'loadsmart.arWriteOff',
    permissions: [LS_RECEIVABLES],
    schema: v.arReason,
    description: 'Write off what is still short, with a reason.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/reopen`,
    op: 'loadsmart.arReopen',
    permissions: [LS_RECEIVABLES],
    schema: v.arReason,
    description: 'Reopen a closed ticket with a reason; kept in its history.',
  },
  {
    method: 'patch',
    path: `${OPS}/ar/payments/{paymentId}`,
    op: 'loadsmart.arEditPayment',
    permissions: [LS_RECEIVABLES],
    schema: v.arPaymentEdit,
    description:
      'Edit a payment; a reason is required and every change goes to its edit history. Amounts of a combined payment are locked.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/payments/{paymentId}/cheque-cleared`,
    op: 'loadsmart.arChequeCleared',
    permissions: [LS_RECEIVABLES],
    schema: v.arChequeCleared,
    description: 'A cheque counts only once cleared.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/payments/{paymentId}/cheque-bounced`,
    op: 'loadsmart.arChequeBounced',
    permissions: [LS_RECEIVABLES],
    schema: v.arChequeBounced,
    description: 'A bounced cheque never counts; the ticket stays open.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/invoice`,
    op: 'loadsmart.arUploadInvoice',
    permissions: [LS_RECEIVABLES],
    schema: v.arInvoice,
    description:
      'Step 2: upload the Zoho invoice PDF with its number (4-20 letters/digits, / or -, unique).',
  },
  {
    method: 'patch',
    path: `${OPS}/ar/tickets/{ticketId}/invoice/addresses`,
    op: 'loadsmart.arInvoiceAddresses',
    permissions: [LS_RECEIVABLES],
    schema: v.arAddresses,
    description: 'Bill to / Ship to for this invoice only.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/invoice/send`,
    op: 'loadsmart.arSendInvoice',
    permissions: [LS_RECEIVABLES],
    schema: v.ticket,
    description: 'Step 3: send (recorded, not emailed). The receipt date is today (IST).',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/invoice/cancel-and-reissue`,
    op: 'loadsmart.arReissueInvoice',
    permissions: [LS_RECEIVABLES],
    schema: v.arReissue,
    description: 'Cancel the invoice (reason) and issue a new draft with a new number.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/combined-invoices`,
    op: 'loadsmart.arCreateCombined',
    permissions: [LS_RECEIVABLES],
    schema: v.arCombined,
    description:
      'Combine two or more balance tickets of a weekly-billed shipper, each with its own Zoho invoice.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/combined-invoices/{combinedId}/send`,
    op: 'loadsmart.arSendCombined',
    permissions: [LS_RECEIVABLES],
    schema: v.combined,
    description: 'Send the combined invoice.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/combined-invoices/{combinedId}/payments`,
    op: 'loadsmart.arCombinedPayment',
    permissions: [LS_RECEIVABLES],
    schema: v.arCombinedPayment,
    description:
      'One payment across the combined invoice; TDS and deduction are split in proportion.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/original-pods/send`,
    op: 'loadsmart.arSendOriginalPod',
    permissions: [LS_RECEIVABLES],
    schema: v.arPodSend,
    description: 'Send the original POD of one or many loads to the shipper.',
  },
  {
    method: 'patch',
    path: `${OPS}/ar/tickets/{ticketId}/original-pod`,
    op: 'loadsmart.arUpdatePodDispatch',
    permissions: [LS_RECEIVABLES],
    schema: v.arPodDispatch,
    description: 'Correct courier details until the shipper has it.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/tickets/{ticketId}/original-pod/received`,
    op: 'loadsmart.arPodReceived',
    permissions: [LS_RECEIVABLES],
    schema: v.arPodReceived,
    description: 'The shipper received the original POD (back-dated date); starts the due clock.',
  },
  {
    method: 'get',
    path: `${OPS}/ar/shippers`,
    op: 'loadsmart.arShippers',
    permissions: [LS_RECEIVABLES],
    description: 'Shippers with outstanding, overdue and open tickets.',
  },
  {
    method: 'get',
    path: `${OPS}/ar/shippers/{tenantId}`,
    op: 'loadsmart.arShipper',
    permissions: [LS_RECEIVABLES],
    schema: v.arShipper,
    description: 'One shipper page.',
  },
  {
    method: 'patch',
    path: `${OPS}/ar/shippers/{tenantId}`,
    op: 'loadsmart.arShipperBilling',
    permissions: [LS_RECEIVABLES],
    schema: v.arShipperBilling,
    description: 'Billing terms Receivables keeps for a shipper.',
  },
  {
    method: 'delete',
    path: `${OPS}/ar/tickets/{ticketId}/reminders/{reminderId}`,
    op: 'loadsmart.arDeleteReminder',
    permissions: [LS_RECEIVABLES],
    schema: v.arReminderDelete,
    description: 'Delete a reminder.',
  },
  {
    method: 'get',
    path: `${OPS}/ar/combined-invoices/{combinedId}`,
    op: 'loadsmart.arCombinedDetail',
    permissions: [LS_RECEIVABLES],
    schema: v.combined,
    description: 'One combined invoice with its loads.',
  },
  {
    method: 'delete',
    path: `${OPS}/ar/combined-invoices/{combinedId}`,
    op: 'loadsmart.arCombinedCancel',
    permissions: [LS_RECEIVABLES],
    schema: v.combined,
    description: 'Cancel a draft combined invoice.',
  },
  {
    method: 'delete',
    path: `${OPS}/ar/combined-invoices/{combinedId}/tickets/{ticketId}`,
    op: 'loadsmart.arCombinedRemove',
    permissions: [LS_RECEIVABLES],
    schema: v.arCombinedRemove,
    description: 'Take a load out of a draft combined invoice.',
  },
  {
    method: 'put',
    path: `${OPS}/ar/combined-invoices/{combinedId}/summary`,
    op: 'loadsmart.arCombinedSummary',
    permissions: [LS_RECEIVABLES],
    schema: v.arCombinedSummary,
    description: 'Attach the summary sheet to a draft.',
  },
  {
    method: 'patch',
    path: `${OPS}/ar/tickets/{ticketId}/invoice/receipt`,
    op: 'loadsmart.arInvoiceReceipt',
    permissions: [LS_RECEIVABLES],
    schema: v.arInvoiceReceipt,
    description: 'The day the shipper received the invoice.',
  },
  {
    method: 'post',
    path: `${OPS}/ar/invoice-sheets`,
    op: 'loadsmart.arInvoiceSheets',
    permissions: [LS_RECEIVABLES],
    schema: v.arSheets,
    description: 'The invoice working sheet for several loads, as Excel.',
  },
  {
    method: 'get',
    path: `${OPS}/ar/invoice-tracker`,
    op: 'loadsmart.arInvoiceTracker',
    permissions: [LS_RECEIVABLES],
    description: 'Ready to invoice, invoice sent, combined invoices.',
  },
  {
    method: 'get',
    path: `${OPS}/ar/original-pod-tracker`,
    op: 'loadsmart.arPodTracker',
    permissions: [LS_RECEIVABLES],
    description: 'Original POD sent to shippers.',
  },
  {
    method: 'get',
    path: `${OPS}/ar/search`,
    op: 'loadsmart.arSearch',
    permissions: [LS_RECEIVABLES],
    schema: v.arSearch,
    description: 'Search across load, LR, shipper, invoice no., UTR, cheque no., AWB, owner.',
  },
  {
    method: 'get',
    path: `${OPS}/ar/tickets/{ticketId}/invoice-sheet`,
    op: 'loadsmart.arInvoiceSheet',
    permissions: [LS_RECEIVABLES],
    schema: v.ticket,
    description: 'Step 1: the invoice sheet (xlsx) for accounts.',
  },
  {
    method: 'get',
    path: `${OPS}/ar/combined-invoices/{combinedId}/sheet`,
    op: 'loadsmart.arCombinedSheet',
    permissions: [LS_RECEIVABLES],
    schema: v.combined,
    description: 'The combined invoice summary sheet (xlsx).',
  },
  {
    method: 'get',
    path: `${OPS}/payables/loads/{loadId}`,
    op: 'loadsmart.apLoad',
    permissions: [LS_PAYABLES, LS_MONEY_APPROVE],
    schema: v.load,
    description:
      'The Payables load page: queue fields, balance and requests, carrier, delivery, documents, calls and activity.',
  },
  {
    method: 'patch',
    path: `${OPS}/balance-requests/{requestId}/payments/{paymentId}`,
    op: 'loadsmart.updateBalancePayment',
    permissions: [LS_PAYABLES],
    schema: v.updateBalancePayment,
    description:
      'Correct a recorded balance transfer; the amount is fixed once the carrier is fully paid.',
  },
  {
    method: 'patch',
    path: `${OPS}/loads/{loadId}/original-pod/calls/{callId}`,
    op: 'loadsmart.updateOriginalPodCall',
    permissions: [LS_PAYABLES],
    schema: v.updateOriginalPodCall,
    description: 'Correct a logged original POD call.',
  },
];

export function registerLoadsmartOpenApi(registry: OpenAPIRegistry): void {
  for (const row of ROWS) {
    const shape = row.schema?.shape as
      { params?: ZodObject; query?: ZodObject; body?: ZodObject } | undefined;
    registry.registerPath({
      method: row.method,
      path: row.path,
      tags: [TAGS.LOADS],
      operationId: row.op,
      ...(row.permissions
        ? permissionGated(row.permissions, row.description)
        : authenticated(row.description)),
      request: {
        ...(shape?.params ? { params: shape.params } : {}),
        ...(shape?.query ? { query: shape.query } : {}),
        ...(shape?.body ? { body: json(shape.body) } : {}),
      },
      responses: { 200: { description: 'OK' } },
    });
  }
}
