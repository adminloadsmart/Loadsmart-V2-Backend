import { RequestHandler, Router } from 'express';
import { asyncHandler } from '../../shared/middleware/async-handler';
import { validate } from '../../shared/middleware/validate.middleware';
import { requirePermission } from '../../shared/middleware/require-permission.middleware';
import { requireTenant } from '../../shared/middleware/require-tenant.middleware';
import {
  DISPATCH_PLANNING_MANAGE,
  LS_APPROVAL,
  LS_CS,
  LS_MONEY_APPROVE,
  LS_PAYABLES,
  LS_PLACEMENT,
  LS_RECEIVABLES,
  LS_SETTINGS_MANAGE,
  LS_TRACKING,
  LS_MASTERS_MANAGE,
  LS_TRUCK_VERIFY_MANUAL,
  LS_DRIVER_VERIFY_MANUAL,
  PAYMENTS_MANAGE,
} from '../../shared/constants/permissions';
import { LoadsmartOpsController, LoadsmartShipperController } from './loadsmart.controller';
import { loadsmartValidators as v } from './loadsmart.validators';

// One key per ops team (each team's own primary key — see db/role-catalog.ts's OPS_TEAM_BUNDLES);
// the Admin team holds all of them.
const ANY_TEAM = [LS_APPROVAL, LS_PLACEMENT, LS_TRACKING, LS_CS, LS_RECEIVABLES, LS_PAYABLES];

/** /v1/loadsmart-ops — the ops console. Each team's routes are gated by its team's permissions
 *  (platform_admin passes every gate). Margin is stripped from every response for teams without
 *  LS_MARGIN_VIEW — see LoadsmartOpsController.out. */
export function createLoadsmartOpsRoutes(c: LoadsmartOpsController): Router {
  const router = Router();
  const team = (...keys: string[]): RequestHandler => requirePermission(...keys);
  const anyTeam = team(...ANY_TEAM);

  // Partners (brokers) are a master: only the Admin team manages them (notes §11 — "no other team
  // needs Masters access"). Placement may list them to add a broker matching missed (§6).
  router.get('/partners', team(LS_PLACEMENT, LS_MASTERS_MANAGE), asyncHandler(c.listPartners));
  router.post(
    '/partners',
    team(LS_MASTERS_MANAGE),
    validate(v.createPartner),
    asyncHandler(c.createPartner),
  );
  router.patch(
    '/partners/:partnerId',
    team(LS_MASTERS_MANAGE),
    validate(v.updatePartner),
    asyncHandler(c.updatePartner),
  );
  router.get('/terms/:tenantId', anyTeam, validate(v.getTerms), asyncHandler(c.getTerms));
  router.put(
    '/terms/:tenantId',
    team(LS_APPROVAL),
    validate(v.saveTerms),
    asyncHandler(c.saveTerms),
  );

  // Brokers — Approval records what each claims; Placement sees who matches a load.
  router.put(
    '/partners/:partnerId/claims',
    team(LS_APPROVAL),
    validate(v.partnerClaims),
    asyncHandler(c.setPartnerClaims),
  );
  router.patch(
    '/partners/:partnerId/profile',
    team(LS_APPROVAL),
    validate(v.partnerProfile),
    asyncHandler(c.updatePartnerProfile),
  );
  router.get(
    '/sourcings/:sourcingId/brokers',
    team(LS_PLACEMENT),
    validate(v.matchBrokers),
    asyncHandler(c.matchBrokers),
  );
  // Placement work queue and load page: the queue, the page, brokers added by hand, bid history,
  // broker calls, extending the bid window and sending the requirement.
  // Placement console v2: the work queue (ADM-PLC-001), its Excel export and the load header.
  router.get(
    '/placement/queue',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.placementQueue),
    asyncHandler(c.placementQueueList),
  );
  router.get(
    '/placement/queue/export',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.placementQueue),
    asyncHandler(c.placementQueueExport),
  );
  router.get(
    '/placement/loads/:sourcingId/brokers',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.sourcing),
    asyncHandler(c.placementBrokersTable),
  );
  router.post(
    '/placement/loads/:sourcingId/calls',
    team(LS_PLACEMENT),
    validate(v.placementCall),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementLogCall),
  );
  router.post(
    '/placement/loads/:sourcingId/brokers/:partnerId/ask-truck',
    team(LS_PLACEMENT),
    validate(v.sourcingBroker),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementAskTruck),
  );
  router.post(
    '/placement/loads/:sourcingId/brokers/:partnerId/verify-truck',
    team(LS_PLACEMENT),
    validate(v.placementVerifyBidTruck),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementVerifyBidTruck),
  );
  router.put(
    '/placement/loads/:sourcingId/min-cut',
    team(LS_PLACEMENT),
    validate(v.placementMinCut),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementMinCut),
  );
  router.post(
    '/placement/loads/:sourcingId/extend-bidding',
    team(LS_PLACEMENT),
    validate(v.placementExtendBidding),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementExtendBidding),
  );
  router.post(
    '/placement/loads/:sourcingId/offer',
    team(LS_PLACEMENT),
    validate(v.placementSendOffer),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementSendOffer),
  );
  router.get(
    '/placement/loads/:sourcingId/shipper-bid',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.sourcing),
    asyncHandler(c.placementShipperBid),
  );
  // Ask the broker on the shipper's Negotiate price (Placement never accepts it for him).
  router.post(
    '/placement/loads/:sourcingId/shipper-bid/ask-broker',
    team(LS_PLACEMENT),
    validate(v.placementAskBroker),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementAskBroker),
  );
  router.post(
    '/placement/loads/:sourcingId/shipper-bid/broker-answer',
    team(LS_PLACEMENT),
    validate(v.placementBrokerAnswer),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementBrokerAnswer),
  );
  router.post(
    '/placement/loads/:sourcingId/shipper-bid/reject-price',
    team(LS_PLACEMENT),
    validate(v.sourcing),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementRejectShipperPrice),
  );
  // Send load memo / Resend memo (the four checks are enforced again here) and Change truck.
  router.post(
    '/placement/loads/:sourcingId/memo',
    team(LS_PLACEMENT),
    validate(v.sourcing),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementSendMemo),
  );
  router.post(
    '/placement/loads/:sourcingId/change-truck',
    team(LS_PLACEMENT),
    validate(v.placementChangeTruck),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementChangeTruck),
  );
  // The owner hands the load to another member, or releases it to New loads.
  router.post(
    '/placement/loads/:sourcingId/reassign',
    team(LS_PLACEMENT),
    validate(v.placementReassign),
    asyncHandler(c.placementReassign),
  );
  router.post(
    '/placement/loads/:sourcingId/shipper-calls',
    team(LS_PLACEMENT),
    validate(v.placementShipperCall),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementShipperCall),
  );
  router.post(
    '/placement/loads/:sourcingId/floor-approvals',
    team(LS_PLACEMENT),
    validate(v.placementFloorRequest),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementFloorRequest),
  );
  // The Approvals queue's below-floor items: Placement sees them, only Super Admin decides.
  router.get(
    '/placement/floor-approvals',
    team(LS_SETTINGS_MANAGE, LS_PLACEMENT),
    validate(v.placementFloorList),
    asyncHandler(c.placementFloorList),
  );
  router.post(
    '/placement/floor-approvals/:approvalId/decision',
    team(LS_SETTINGS_MANAGE),
    validate(v.placementFloorDecision),
    asyncHandler(c.placementFloorDecision),
  );
  router.post(
    '/placement/loads/:sourcingId/truck-cancelled',
    team(LS_PLACEMENT),
    validate(v.placementTruckCancelled),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementTruckCancelled),
  );
  router.get(
    '/placement/loads/:sourcingId/timeline',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.placementTimeline),
    asyncHandler(c.placementTimelineList),
  );
  router.get(
    '/placement/loads/:sourcingId/final-bids',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.sourcing),
    asyncHandler(c.placementFinalBids),
  );
  router.get(
    '/placement/loads/:sourcingId/final-bids/export',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.sourcing),
    asyncHandler(c.placementFinalBidsExport),
  );
  router.get(
    '/placement/loads/:sourcingId/truck-availability',
    team(LS_PLACEMENT),
    validate(v.placementTruckAvailability),
    asyncHandler(c.placementTruckAvailability),
  );
  router.get(
    '/placement/loads/:sourcingId/driver-availability',
    team(LS_PLACEMENT),
    validate(v.placementDriverAvailability),
    asyncHandler(c.placementDriverAvailability),
  );
  router.get(
    '/placement/loads/:sourcingId/checklist',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.sourcing),
    asyncHandler(c.placementChecklist),
  );
  router.get(
    '/placement/loads/:sourcingId/memo/after-acceptance',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.sourcing),
    asyncHandler(c.placementAfterAcceptance),
  );
  router.post(
    '/placement/loads/:sourcingId/remind-broker',
    team(LS_PLACEMENT),
    validate(v.sourcing),
    c.placementOwner('sourcing'),
    asyncHandler(c.placementRemindBroker),
  );
  router.get(
    '/placement/loads/:sourcingId/broker-search',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.placementBrokerSearch),
    asyncHandler(c.placementBrokerSearch),
  );
  router.get(
    '/placement/loads/:sourcingId/header',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.sourcing),
    asyncHandler(c.placementHeader),
  );
  router.get(
    '/placement/loads',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.placementBoard),
    asyncHandler(c.placementBoardList),
  );
  router.get(
    '/placement/loads/:sourcingId',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.sourcing),
    asyncHandler(c.placementPage),
  );
  router.post(
    '/sourcings/:sourcingId/brokers',
    team(LS_PLACEMENT),
    validate(v.addBroker),
    c.placementOwner('sourcing'),
    asyncHandler(c.addBroker),
  );
  router.post(
    '/sourcings/:sourcingId/brokers/bulk',
    team(LS_PLACEMENT),
    validate(v.addBrokers),
    c.placementOwner('sourcing'),
    asyncHandler(c.addBrokers),
  );
  router.delete(
    '/sourcings/:sourcingId/brokers/:partnerId',
    team(LS_PLACEMENT),
    validate(v.sourcingBroker),
    c.placementOwner('sourcing'),
    asyncHandler(c.removeBroker),
  );
  router.get(
    '/sourcings/:sourcingId/brokers/:partnerId/bid-history',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.sourcingBroker),
    asyncHandler(c.bidHistory),
  );
  router.post(
    '/sourcings/:sourcingId/broker-calls',
    team(LS_PLACEMENT),
    validate(v.brokerCall),
    asyncHandler(c.logBrokerCall),
  );
  router.get(
    '/sourcings/:sourcingId/broker-calls',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.sourcing),
    asyncHandler(c.brokerCalls),
  );
  router.post(
    '/sourcings/:sourcingId/bid-window',
    team(LS_PLACEMENT),
    validate(v.extendBidWindow),
    asyncHandler(c.extendBidWindow),
  );
  router.post(
    '/sourcings/:sourcingId/bids/:bidId/ask-truck',
    team(LS_PLACEMENT),
    validate(v.askBrokerForTruck),
    asyncHandler(c.askBrokerForTruck),
  );
  router.post(
    '/sourcings/:sourcingId/requirement',
    team(LS_PLACEMENT),
    validate(v.sendRequirement),
    c.placementOwner('sourcing'),
    asyncHandler(c.sendRequirement),
  );

  // Placement — inbox, owner (claim; Super Admin moves), lost, memo withdrawal.
  router.get(
    '/placement/inbox',
    team(LS_PLACEMENT, LS_SETTINGS_MANAGE),
    validate(v.placementInbox),
    asyncHandler(c.placementInbox),
  );
  router.patch(
    '/sourcings/:sourcingId/owner',
    team(LS_SETTINGS_MANAGE),
    validate(v.moveOwner),
    asyncHandler(c.moveOwner),
  );
  // Tracking attaches the papers it holds (the shipper's copy takes precedence) and records a POD
  // Loadsmart captured itself (no approval step, unlike a driver-app POD).
  router.patch(
    '/loads/:loadId/documents',
    team(LS_TRACKING),
    validate(v.uploadPapers),
    asyncHandler(c.uploadPapers),
  );
  // Tracking's Add document: one file of one type with its fields (Scope of Work §6).
  router.post(
    '/loads/:loadId/documents',
    team(LS_TRACKING),
    validate(v.addDocument),
    asyncHandler(c.addDocument),
  );
  router.patch(
    '/loads/:loadId/pod',
    team(LS_TRACKING),
    validate(v.uploadPod),
    asyncHandler(c.uploadPod),
  );
  // The documents page: view, download and search by load, LR / e-LR number or series.
  router.get('/documents', anyTeam, validate(v.documentsPage), asyncHandler(c.documentsPage));
  // Tracking's call log: every call about a load, with the truck's location and ETA when given.
  router.post(
    '/loads/:loadId/calls',
    team(LS_TRACKING),
    validate(v.logCall),
    asyncHandler(c.logCall),
  );
  router.get('/loads/:loadId/calls', anyTeam, validate(v.listCalls), asyncHandler(c.listCalls));
  // One call log (every team's load_calls + Tracking's older calls) and the load's activity.
  router.get('/loads/:loadId/call-log', anyTeam, validate(v.listCalls), asyncHandler(c.callLog));
  router.get(
    '/loads/:loadId/activity',
    anyTeam,
    validate(v.loadActivity),
    asyncHandler(c.loadActivity),
  );
  // "Claim this load as mine" — Placement takes an unowned sourcing, Tracking an unowned load.
  router.post(
    '/sourcings/:sourcingId/claim',
    team(LS_PLACEMENT),
    validate(v.moveOwnerParams),
    asyncHandler(c.claimPlacement),
  );
  router.post(
    '/loads/:loadId/tracking/claim',
    team(LS_TRACKING),
    validate(v.load),
    asyncHandler(c.claimTracking),
  );
  // After a call with the driver: the ETA (to the loading point, or a revised one to the drop),
  // the truck's location as one Google Places pick, and the address on refresh only.
  router.post(
    '/loads/:loadId/tracking/eta',
    team(LS_TRACKING),
    validate(v.setTrackingEta),
    asyncHandler(c.setTrackingEta),
  );
  router.post(
    '/loads/:loadId/tracking/location',
    team(LS_TRACKING),
    validate(v.updateTrackingLocation),
    asyncHandler(c.updateTrackingLocation),
  );
  router.post(
    '/loads/:loadId/tracking/location/refresh',
    team(LS_TRACKING),
    validate(v.load),
    asyncHandler(c.refreshTrackingAddress),
  );
  // Payables' queue, same model as Tracking's: claim from New loads, release, reassign.
  router.post(
    '/loads/:loadId/payables/claim',
    team(LS_PAYABLES),
    validate(v.load),
    asyncHandler(c.claimPayables),
  );
  router.post(
    '/loads/:loadId/payables/unclaim',
    team(LS_PAYABLES),
    validate(v.load),
    asyncHandler(c.unclaimPayables),
  );
  router.post(
    '/loads/:loadId/payables/reassign',
    team(LS_PAYABLES),
    validate(v.reassignPayables),
    asyncHandler(c.reassignPayables),
  );
  // "Mark as unclaimed" (back to New loads) and "Reassign" — the load's owner or Super Admin.
  router.post(
    '/loads/:loadId/tracking/unclaim',
    team(LS_TRACKING),
    validate(v.load),
    asyncHandler(c.unclaimTracking),
  );
  router.post(
    '/loads/:loadId/tracking/reassign',
    team(LS_TRACKING),
    validate(v.reassignTracking),
    asyncHandler(c.reassignTracking),
  );
  // "Send consent link" on the Tracking load page — the driver's SIM-tracking SMS, again.
  router.post(
    '/loads/:loadId/tracking/sim-consent/resend',
    team(LS_TRACKING),
    validate(v.load),
    asyncHandler(c.resendSimConsent),
  );
  router.post(
    '/sourcings/:sourcingId/lost',
    team(LS_PLACEMENT),
    validate(v.markLost),
    c.placementOwner('sourcing'),
    asyncHandler(c.markLost),
  );
  // Placement marks the truck cancelled before loading (LS_N_0100 to the shipper).
  router.post(
    '/loads/:loadId/truck-cancellation',
    team(LS_PLACEMENT),
    validate(v.cancelTruck),
    asyncHandler(c.cancelTruck),
  );
  router.post(
    '/loads/:loadId/memo/withdraw',
    team(LS_PLACEMENT),
    validate(v.withdrawMemo),
    c.placementOwner('load'),
    asyncHandler(c.withdrawMemo),
  );

  // Approval — the shipper accounts (read-only): list, profile and one route per tab. Loads use
  // GET /all-loads?tenantId=.
  router.get(
    '/shipper-accounts',
    team(LS_APPROVAL),
    validate(v.shipperAccounts),
    asyncHandler(c.shipperAccounts),
  );
  router.get(
    '/shipper-accounts/:tenantId',
    team(LS_APPROVAL),
    validate(v.shipperAccount),
    asyncHandler(c.shipperAccount),
  );
  router.get(
    '/shipper-accounts/:tenantId/loading-points',
    team(LS_APPROVAL),
    validate(v.shipperAccount),
    asyncHandler(c.shipperAccountLoadingPoints),
  );
  router.get(
    '/shipper-accounts/:tenantId/consignees',
    team(LS_APPROVAL),
    validate(v.shipperAccount),
    asyncHandler(c.shipperAccountConsignees),
  );
  router.get(
    '/shipper-accounts/:tenantId/documents',
    team(LS_APPROVAL),
    validate(v.shipperAccount),
    asyncHandler(c.shipperAccountDocuments),
  );
  router.get(
    '/shipper-accounts/:tenantId/invoices',
    team(LS_APPROVAL),
    validate(v.shipperAccount),
    asyncHandler(c.shipperAccountInvoices),
  );
  router.get(
    '/shipper-accounts/:tenantId/tickets',
    team(LS_APPROVAL),
    validate(v.shipperAccount),
    asyncHandler(c.shipperAccountTickets),
  );
  router.put(
    '/shipper-accounts/:tenantId/terms',
    team(LS_APPROVAL),
    validate(v.shipperAccountTerms),
    asyncHandler(c.saveShipperAccountTerms),
  );
  router.get(
    '/shipper-accounts/:tenantId/activity',
    team(LS_APPROVAL),
    validate(v.shipperAccountActivity),
    asyncHandler(c.shipperAccountActivity),
  );

  // Approval — post a load on a shipper's behalf: the shipper list, and the form's pickers read
  // inside the chosen shipper's account.
  router.get(
    '/shippers',
    team(LS_APPROVAL),
    validate(v.listShippers),
    asyncHandler(c.listShippers),
  );
  router.get(
    '/shippers/:tenantId/posting/rules',
    team(LS_APPROVAL),
    asyncHandler(c.shipperPostingRules),
  );
  router.get(
    '/shippers/:tenantId/posting/recent-customers',
    team(LS_APPROVAL),
    validate(v.shipperRecentCustomers),
    asyncHandler(c.shipperRecentCustomers),
  );
  router.get(
    '/shippers/:tenantId/posting/customers',
    team(LS_APPROVAL),
    validate(v.shipperCustomers),
    asyncHandler(c.shipperCustomers),
  );
  router.get(
    '/shippers/:tenantId/posting/customers/:customerId/unloading-points',
    team(LS_APPROVAL),
    validate(v.shipperUnloadingPoints),
    asyncHandler(c.shipperUnloadingPoints),
  );
  router.get(
    '/shippers/:tenantId/posting/loading-points',
    team(LS_APPROVAL),
    validate(v.shipperSearch),
    asyncHandler(c.shipperLoadingPoints),
  );
  router.get(
    '/shippers/:tenantId/posting/commodities',
    team(LS_APPROVAL),
    validate(v.shipperSearch),
    asyncHandler(c.shipperCommodities),
  );
  router.get(
    '/shippers/:tenantId/posting/truck-options',
    team(LS_APPROVAL),
    validate(v.shipperTruckOptions),
    asyncHandler(c.shipperTruckOptions),
  );
  router.post(
    '/shippers/:tenantId/loads',
    team(LS_APPROVAL),
    validate(v.postForShipper),
    asyncHandler(c.postForShipper),
  );

  // Part 1 — posting to loaded.
  router.get('/approval-queue', team(LS_APPROVAL), asyncHandler(c.approvalQueue));
  router.post(
    '/sourcings/:sourcingId/approve',
    team(LS_APPROVAL),
    validate(v.approve),
    asyncHandler(c.approve),
  );
  router.post(
    '/sourcings/:sourcingId/reject',
    team(LS_APPROVAL),
    validate(v.reject),
    asyncHandler(c.reject),
  );
  router.get('/load-board', team(LS_PLACEMENT), asyncHandler(c.loadBoard));
  router.get('/placement-queue', team(LS_PLACEMENT), asyncHandler(c.placementQueue));
  router.get(
    '/sourcings/:sourcingId/placement',
    team(LS_PLACEMENT),
    validate(v.sourcing),
    asyncHandler(c.placement),
  );
  router.post(
    '/sourcings/:sourcingId/partner-bids',
    team(LS_PLACEMENT),
    validate(v.partnerBid),
    asyncHandler(c.partnerBid),
  );
  router.post(
    '/sourcings/:sourcingId/send-bid',
    team(LS_PLACEMENT),
    validate(v.sendBid),
    asyncHandler(c.sendBid),
  );
  // Several broker bids to the shipper at once, each as its own Loadsmart bid.
  router.post(
    '/sourcings/:sourcingId/send-bids',
    team(LS_PLACEMENT),
    validate(v.sendBids),
    asyncHandler(c.sendBids),
  );
  // The shipper countered Loadsmart's bid — Placement takes it to the broker, less the margin.
  router.post(
    '/sourcings/:sourcingId/broker-counter',
    team(LS_PLACEMENT),
    validate(v.counterBroker),
    asyncHandler(c.counterBroker),
  );
  // The shipper countered Loadsmart's bid — Placement answers.
  router.post(
    '/loads/:loadId/bids/:bidId/counter-response',
    team(LS_PLACEMENT),
    validate(v.answerShipperCounter),
    asyncHandler(c.answerShipperCounter),
  );
  // Verify truck & driver: the driver already on file for a licence / mobile, to fill the form.
  router.get(
    '/loads/:loadId/driver/lookup',
    team(LS_PLACEMENT),
    validate(v.lookupDriver),
    asyncHandler(c.lookupDriver),
  );
  router.post(
    '/loads/:loadId/driver',
    team(LS_PLACEMENT),
    validate(v.nameDriver),
    c.placementOwner('load'),
    asyncHandler(c.nameDriver),
  );
  router.post(
    '/loads/:loadId/driver/documents',
    team(LS_PLACEMENT),
    validate(v.updateDriverDocuments),
    c.placementOwner('load'),
    asyncHandler(c.updateDriverDocuments),
  );
  router.post(
    '/loads/:loadId/verifications/rerun',
    team(LS_PLACEMENT),
    validate(v.rerunChecks),
    c.placementOwner('load'),
    asyncHandler(c.rerunChecks),
  );
  router.post(
    '/loads/:loadId/verifications/truck/manual',
    // Placement verifies truck and driver before the memo, so it may mark the RC checked by hand
    // when VAHAN can't be reached; the Admin team still can.
    team(LS_TRUCK_VERIFY_MANUAL, LS_PLACEMENT),
    validate(v.verifyTruckManually),
    c.placementOwner('load'),
    asyncHandler(c.verifyTruckManually),
  );
  router.post(
    '/loads/:loadId/verifications/driver/manual',
    // Placement verifies truck and driver before the memo, so it may mark a licence verified by
    // hand when Sarathi can't confirm it; the Admin team still can.
    team(LS_DRIVER_VERIFY_MANUAL, LS_PLACEMENT),
    validate(v.verifyDriverManually),
    c.placementOwner('load'),
    asyncHandler(c.verifyDriverManually),
  );
  router.post(
    '/loads/:loadId/memo/confirm',
    team(LS_PLACEMENT),
    validate(v.confirmMemo),
    c.placementOwner('load'),
    asyncHandler(c.confirmMemo),
  );
  router.get(
    '/tracking/inbox',
    team(LS_TRACKING),
    validate(v.trackingInbox),
    asyncHandler(c.trackingInbox),
  );
  router.get('/tracking-queue', team(LS_TRACKING), asyncHandler(c.trackingQueue));
  // Tracking's alerts (tracking service): the member's loads; close with a remark.
  router.get(
    '/tracking/alerts',
    team(LS_TRACKING),
    validate(v.trackingAlerts),
    asyncHandler(c.trackingAlerts),
  );
  router.get(
    '/loads/:loadId/tracking/alerts',
    team(LS_TRACKING),
    validate(v.loadTrackingAlerts),
    asyncHandler(c.loadTrackingAlerts),
  );
  router.post(
    '/tracking/alerts/:alertId/close',
    team(LS_TRACKING),
    validate(v.closeTrackingAlert),
    asyncHandler(c.closeTrackingAlert),
  );
  router.put(
    '/loads/:loadId/unloading-details',
    team(LS_TRACKING),
    validate(v.unloadingDetails),
    asyncHandler(c.setUnloadingDetails),
  );
  // Tracking marks the load's stage by hand — the ops twin of the shipper's
  // PATCH /loads/loads/:loadId/status (platform_admin and Super Admin pass LS_TRACKING too).
  router.patch(
    '/loads/:loadId/tracking/status',
    team(LS_TRACKING),
    validate(v.updateLoadStatus),
    asyncHandler(c.updateLoadStatus),
  );
  router.get(
    '/loads/:loadId/documents',
    anyTeam,
    validate(v.listDocuments),
    asyncHandler(c.listDocuments),
  );
  router.post(
    '/loads/:loadId/documents/:documentId/review',
    team(LS_TRACKING),
    validate(v.reviewDocument),
    asyncHandler(c.reviewDocument),
  );
  router.post(
    '/loads/:loadId/pod/decision',
    team(LS_TRACKING),
    validate(v.decidePod),
    asyncHandler(c.decidePod),
  );
  // Tracking — charges with proof, the e-LR, the carrier advance.
  router.post(
    '/loads/:loadId/ls-charges',
    team(LS_TRACKING),
    validate(v.raiseCharge),
    asyncHandler(c.raiseCharge),
  );
  // Tracking approves a charge for the shipper after a call — it goes to Super Admin.
  router.post(
    '/loads/:loadId/ls-charges/:chargeId/approve-on-behalf',
    team(LS_TRACKING),
    validate(v.approveChargeOnBehalf),
    asyncHandler(c.approveChargeOnBehalf),
  );
  // Tracking records paying the carrier for an approved charge paid now.
  router.post(
    '/loads/:loadId/ls-charges/:chargeId/payment',
    team(LS_TRACKING, LS_PAYABLES),
    validate(v.chargePayment),
    asyncHandler(c.recordChargePayment),
  );
  // LS_N_0112 — Tracking forwards a charge paid now to the broker (the payment advice on WhatsApp).
  router.post(
    '/loads/:loadId/ls-charges/:chargeId/forward-to-broker',
    team(LS_TRACKING),
    validate(v.forwardChargeToBroker),
    asyncHandler(c.forwardChargeToBroker),
  );
  // Super Admin's check, after the shipper's approval — approving it emails accounts.
  router.post(
    '/loads/:loadId/ls-charges/:chargeId/admin-decision',
    team(LS_MONEY_APPROVE),
    validate(v.chargeAdminDecision),
    asyncHandler(c.decideChargeAsAdmin),
  );
  router.post(
    '/loads/:loadId/ls-charges/:chargeId/reply',
    team(LS_TRACKING),
    validate(v.replyToChargeQuery),
    asyncHandler(c.replyToChargeQuery),
  );
  // Tracking's Edit load: the loading / unloading point and their contacts only.
  router.patch(
    '/loads/:loadId/details',
    team(LS_TRACKING),
    validate(v.editLoadDetails),
    asyncHandler(c.editLoadDetails),
  );
  // A new truck on a running load (VAHAN checked, no new memo; the shipper is told).
  router.patch(
    '/loads/:loadId/tracking/truck',
    team(LS_TRACKING),
    validate(v.changeTruck),
    asyncHandler(c.changeTruck),
  );
  // A new driver number: SIM consent and the driver app link go to it.
  router.patch(
    '/loads/:loadId/tracking/driver',
    team(LS_TRACKING),
    validate(v.changeDriver),
    asyncHandler(c.changeDriver),
  );
  router.post(
    '/loads/:loadId/tracking/arrival',
    team(LS_TRACKING),
    validate(v.decideArrival),
    asyncHandler(c.decideArrival),
  );
  router.post(
    '/loads/:loadId/elr',
    team(LS_TRACKING),
    validate(v.issueElr),
    asyncHandler(c.issueElr),
  );
  router.patch(
    '/loads/:loadId/elr',
    team(LS_TRACKING),
    validate(v.editElr),
    asyncHandler(c.editElr),
  );
  router.post(
    '/loads/:loadId/elr/cancel',
    team(LS_TRACKING),
    validate(v.cancelElr),
    asyncHandler(c.cancelElr),
  );
  router.get(
    '/loads/:loadId/elr/revisions',
    anyTeam,
    validate(v.load),
    asyncHandler(c.elrRevisions),
  );
  // What the advance drawer shows: default and capped amount, TDS %, charges, loading slip.
  router.get(
    '/loads/:loadId/partner-advance/preview',
    team(LS_TRACKING, LS_MONEY_APPROVE, LS_PAYABLES),
    validate(v.load),
    asyncHandler(c.partnerAdvancePreview),
  );
  router.post(
    '/loads/:loadId/partner-advance/raise',
    team(LS_TRACKING),
    validate(v.raiseAdvance),
    asyncHandler(c.raisePartnerAdvance),
  );
  // Super Admin approves money going out; Payables sees what is approved to pay.
  router.get(
    '/partner-payments',
    team(LS_MONEY_APPROVE, LS_PAYABLES),
    validate(v.partnerPayments),
    asyncHandler(c.partnerPayments),
  );
  router.get(
    '/loads/:loadId/partner-payments',
    team(LS_TRACKING, LS_PAYABLES, LS_MONEY_APPROVE),
    validate(v.load),
    asyncHandler(c.partnerPaymentsOfLoad),
  );
  router.post(
    '/partner-payments/:paymentId/decision',
    team(LS_MONEY_APPROVE),
    validate(v.decidePartnerPayment),
    asyncHandler(c.decidePartnerPayment),
  );
  // Tracking records the approved advance paid (Payables still can).
  router.post(
    '/loads/:loadId/partner-advance/forward-to-broker',
    team(LS_TRACKING),
    validate(v.load),
    asyncHandler(c.forwardAdvanceToBroker),
  );
  router.post(
    '/loads/:loadId/partner-advance',
    team(LS_TRACKING, LS_PAYABLES),
    validate(v.partnerAdvancePayment),
    asyncHandler(c.partnerAdvance),
  );

  // Customer support — claims on loads delivered with issues; Tracking assigns the agent.
  router.get(
    '/claims',
    team(LS_CS, LS_TRACKING),
    validate(v.claimsInbox),
    asyncHandler(c.claimsInbox),
  );
  router.get(
    '/loads/:loadId/claim',
    team(LS_CS, LS_TRACKING),
    validate(v.load),
    asyncHandler(c.getClaim),
  );
  router.post(
    '/loads/:loadId/claim/assign',
    team(LS_TRACKING),
    validate(v.assignClaim),
    asyncHandler(c.assignClaim),
  );
  router.patch(
    '/loads/:loadId/claim',
    team(LS_CS),
    validate(v.updateClaim),
    asyncHandler(c.updateClaim),
  );
  router.post(
    '/loads/:loadId/claim/resolve',
    team(LS_CS),
    validate(v.resolveClaim),
    asyncHandler(c.resolveClaim),
  );

  // Ratings (Payables, once delivered).
  router.post('/loads/:loadId/ratings', team(LS_PAYABLES), validate(v.rate), asyncHandler(c.rate));

  // Receivables — inbox, invoice builder, receipts, unclaimed payments.
  router.get('/receivables/inbox', team(LS_RECEIVABLES), asyncHandler(c.receivablesInbox));
  // The board (one row per load with its status) and one load's receivables page.
  router.get(
    '/receivables/loads',
    team(LS_RECEIVABLES),
    validate(v.receivablesBoard),
    asyncHandler(c.receivablesBoard),
  );
  router.get(
    '/receivables/loads/:loadId',
    team(LS_RECEIVABLES),
    validate(v.load),
    asyncHandler(c.receivableLoad),
  );
  router.post(
    '/receivables/loads/:loadId/receipts',
    team(LS_RECEIVABLES),
    validate(v.recordLoadReceipt),
    asyncHandler(c.recordLoadReceipt),
  );
  router.get(
    '/loads/:loadId/invoice/preview',
    team(LS_RECEIVABLES),
    validate(v.invoicePreview),
    asyncHandler(c.invoicePreview),
  );
  router.post(
    '/loads/:loadId/invoice',
    team(LS_RECEIVABLES),
    validate(v.issueInvoice),
    asyncHandler(c.issueInvoice),
  );
  router.patch(
    '/invoices/:invoiceId/payer-pod',
    team(LS_RECEIVABLES),
    validate(v.payerPod),
    asyncHandler(c.recordPayerPod),
  );
  // B48: redraw an issued invoice from the load's approved charges.
  router.post(
    '/invoices/:invoiceId/recalculate',
    team(LS_RECEIVABLES),
    validate(v.invoice),
    asyncHandler(c.recalculateInvoice),
  );
  // LS_N_0079: Remind shipper on an advance that is due or overdue.
  router.post(
    '/loads/:loadId/advance/remind',
    team(LS_RECEIVABLES),
    validate(v.load),
    asyncHandler(c.remindAdvance),
  );
  // LS_N_0091: Remind shipper on a due or overdue invoice.
  router.post(
    '/invoices/:invoiceId/remind',
    team(LS_RECEIVABLES),
    validate(v.invoice),
    asyncHandler(c.remindShipper),
  );
  router.patch(
    '/invoices/:invoiceId/delivery',
    team(LS_RECEIVABLES),
    validate(v.invoiceDelivery),
    asyncHandler(c.invoiceDelivery),
  );
  router.get(
    '/invoices/:invoiceId/receipts',
    team(LS_RECEIVABLES),
    validate(v.invoice),
    asyncHandler(c.listReceipts),
  );
  router.post(
    '/invoices/:invoiceId/receipts',
    team(LS_RECEIVABLES),
    validate(v.recordReceipt),
    asyncHandler(c.recordReceipt),
  );
  router.get(
    '/unclaimed-payments',
    team(LS_RECEIVABLES),
    validate(v.listUnclaimed),
    asyncHandler(c.listUnclaimed),
  );
  router.post(
    '/unclaimed-payments',
    team(LS_RECEIVABLES),
    validate(v.addUnclaimed),
    asyncHandler(c.addUnclaimed),
  );
  router.patch(
    '/unclaimed-payments/:paymentId',
    team(LS_RECEIVABLES),
    validate(v.updateUnclaimed),
    asyncHandler(c.updateUnclaimed),
  );
  router.post(
    '/unclaimed-payments/:paymentId/match',
    team(LS_RECEIVABLES),
    validate(v.matchUnclaimed),
    asyncHandler(c.matchUnclaimed),
  );

  // Payables — original POD tracker, carrier balance (raised here, approved by Super Admin on
  // /partner-payments/:id/decision, paid here).
  router.get(
    '/original-pods',
    team(LS_PAYABLES),
    validate(v.originalPods),
    asyncHandler(c.originalPods),
  );
  router.patch(
    '/loads/:loadId/original-pod',
    team(LS_PAYABLES),
    validate(v.updateOriginalPod),
    asyncHandler(c.updateOriginalPod),
  );
  router.post(
    '/loads/:loadId/original-pod/calls',
    team(LS_PAYABLES),
    validate(v.originalPodCall),
    asyncHandler(c.logOriginalPodCall),
  );
  router.get(
    '/loads/:loadId/partner-balance',
    team(LS_PAYABLES, LS_MONEY_APPROVE),
    validate(v.load),
    asyncHandler(c.balancePreview),
  );
  // The AP queue and what Payables does on a load. A member acts only on loads they claimed
  // (claim: /loads/:loadId/payables/claim); Super Admin on every load.
  router.get(
    '/payables/loads',
    team(LS_PAYABLES, LS_MONEY_APPROVE),
    validate(v.apQueue),
    asyncHandler(c.apQueue),
  );
  router.get(
    '/payables/loads/:loadId',
    team(LS_PAYABLES, LS_MONEY_APPROVE),
    validate(v.load),
    asyncHandler(c.apLoad),
  );
  router.patch(
    '/balance-requests/:requestId/payments/:paymentId',
    team(LS_PAYABLES),
    validate(v.updateBalancePayment),
    asyncHandler(c.updateBalancePayment),
  );
  router.patch(
    '/loads/:loadId/original-pod/calls/:callId',
    team(LS_PAYABLES),
    validate(v.updateOriginalPodCall),
    asyncHandler(c.updateOriginalPodCall),
  );
  router.put(
    '/loads/:loadId/ap/pod',
    team(LS_PAYABLES),
    validate(v.setPodMethod),
    asyncHandler(c.setPodMethod),
  );
  router.post(
    '/loads/:loadId/ap/pod/received',
    team(LS_PAYABLES),
    validate(v.markPodReceived),
    asyncHandler(c.markPodReceived),
  );
  router.post(
    '/loads/:loadId/ap/pod/lost',
    team(LS_PAYABLES),
    validate(v.markPodLost),
    asyncHandler(c.markPodLost),
  );
  router.delete(
    '/loads/:loadId/ap/pod/lost',
    team(LS_PAYABLES),
    validate(v.load),
    asyncHandler(c.clearPodLost),
  );
  router.post(
    '/loads/:loadId/deductions',
    team(LS_PAYABLES),
    validate(v.addDeduction),
    asyncHandler(c.addDeduction),
  );
  router.patch(
    '/loads/:loadId/deductions/:deductionId',
    team(LS_PAYABLES),
    validate(v.updateDeduction),
    asyncHandler(c.updateDeduction),
  );
  router.delete(
    '/loads/:loadId/deductions/:deductionId',
    team(LS_PAYABLES),
    validate(v.removeDeduction),
    asyncHandler(c.removeDeduction),
  );
  router.post(
    '/loads/:loadId/balance-requests',
    team(LS_PAYABLES),
    validate(v.raiseBalanceRequest),
    asyncHandler(c.raiseBalanceRequest),
  );
  router.post(
    '/balance-requests/:requestId/withdraw',
    team(LS_PAYABLES),
    validate(v.balanceRequest),
    asyncHandler(c.withdrawBalanceRequest),
  );
  router.post(
    '/balance-requests/:requestId/decision',
    team(LS_MONEY_APPROVE),
    validate(v.decideBalanceRequest),
    asyncHandler(c.decideBalanceRequest),
  );
  router.post(
    '/balance-requests/:requestId/payments',
    team(LS_PAYABLES),
    validate(v.recordBalancePayment),
    asyncHandler(c.recordBalancePayment),
  );

  // The member's own in-app inbox (the shared notifications module is tenant-only).
  router.get('/notifications', anyTeam, validate(v.notifications), asyncHandler(c.notifications));
  router.post('/notifications/read-all', anyTeam, asyncHandler(c.readAllNotifications));
  router.post(
    '/notifications/:notificationId/read',
    anyTeam,
    validate(v.notification),
    asyncHandler(c.readNotification),
  );

  // Cross-team views. Every team reads All loads (money as it may see it); Super Admin has the
  // approvals queue and analytics; Tracking and Super Admin the live map.
  router.get('/all-loads', anyTeam, validate(v.allLoads), asyncHandler(c.allLoads));
  router.get('/all-loads/:loadId', anyTeam, validate(v.load), asyncHandler(c.loadPanel));
  router.get(
    '/approvals',
    team(LS_MONEY_APPROVE),
    validate(v.approvals),
    asyncHandler(c.approvals),
  );
  // Charges Tracking raised (with proof), waiting for Super Admin before the shipper sees them.
  router.get(
    '/charge-approvals',
    team(LS_MONEY_APPROVE),
    validate(v.chargeApprovals),
    asyncHandler(c.chargeApprovals),
  );
  // Super Admin cancels a Loadsmart load from the console (until Loaded), at once.
  router.get(
    '/loads/:loadId/cancellation',
    team(LS_MONEY_APPROVE, LS_SETTINGS_MANAGE),
    validate(v.load),
    asyncHandler(c.cancellationOptions),
  );
  router.post(
    '/loads/:loadId/cancel',
    team(LS_MONEY_APPROVE, LS_SETTINGS_MANAGE),
    validate(v.cancelLoad),
    asyncHandler(c.cancelLoad),
  );
  // Requests left from the old flow (a shipper's cancellation used to wait for Super Admin).
  router.get(
    '/cancellation-requests',
    team(LS_MONEY_APPROVE, LS_SETTINGS_MANAGE),
    asyncHandler(c.cancellationRequests),
  );
  router.post(
    '/cancellation-requests/:cancellationId/decision',
    team(LS_MONEY_APPROVE, LS_SETTINGS_MANAGE),
    validate(v.decideCancellation),
    asyncHandler(c.decideCancellation),
  );
  router.get(
    '/analytics',
    team(LS_MONEY_APPROVE, LS_SETTINGS_MANAGE),
    validate(v.analytics),
    asyncHandler(c.analytics),
  );
  router.get(
    '/live-map',
    team(LS_TRACKING, LS_MONEY_APPROVE, LS_SETTINGS_MANAGE),
    validate(v.liveMap),
    asyncHandler(c.liveMap),
  );

  router.get('/loads/:loadId', anyTeam, validate(v.load), asyncHandler(c.loadDetail));
  // Receivables (AR) tickets: a member acts on tickets they claimed; Super Admin on every one.
  router.get('/ar/tickets', team(LS_RECEIVABLES), validate(v.arQueue), asyncHandler(c.arQueue));
  router.get(
    '/ar/tickets/:ticketId',
    team(LS_RECEIVABLES),
    validate(v.ticket),
    asyncHandler(c.arDetail),
  );
  router.get(
    '/ar/tickets/:ticketId/activity',
    team(LS_RECEIVABLES),
    validate(v.ticket),
    asyncHandler(c.arActivity),
  );
  router.post(
    '/ar/tickets/:ticketId/claim',
    team(LS_RECEIVABLES),
    validate(v.ticket),
    asyncHandler(c.arClaim),
  );
  router.post(
    '/ar/tickets/:ticketId/release',
    team(LS_RECEIVABLES),
    validate(v.ticket),
    asyncHandler(c.arRelease),
  );
  router.post(
    '/ar/tickets/:ticketId/reassign',
    team(LS_RECEIVABLES),
    validate(v.arOwner),
    asyncHandler(c.arReassign),
  );
  router.patch(
    '/ar/tickets/:ticketId/owner',
    team(LS_RECEIVABLES, LS_MONEY_APPROVE, LS_SETTINGS_MANAGE),
    validate(v.arMove),
    asyncHandler(c.arMove),
  );
  router.post(
    '/ar/tickets/:ticketId/follow-ups',
    team(LS_RECEIVABLES),
    validate(v.arFollowUp),
    asyncHandler(c.arAddFollowUp),
  );
  router.post(
    '/ar/tickets/:ticketId/advance-requests',
    team(LS_RECEIVABLES),
    validate(v.arAdvanceRequest),
    asyncHandler(c.arAdvanceRequest),
  );
  router.post(
    '/ar/tickets/:ticketId/reminders',
    team(LS_RECEIVABLES),
    validate(v.arReminder),
    asyncHandler(c.arAddReminder),
  );
  router.patch(
    '/ar/tickets/:ticketId/reminders/:reminderId',
    team(LS_RECEIVABLES),
    validate(v.arReminderPatch),
    asyncHandler(c.arUpdateReminder),
  );
  router.put(
    '/ar/tickets/:ticketId/consignee-contact',
    team(LS_RECEIVABLES),
    validate(v.arConsignee),
    asyncHandler(c.arConsignee),
  );
  router.post(
    '/ar/tickets/:ticketId/payments',
    team(LS_RECEIVABLES),
    validate(v.arPayment),
    asyncHandler(c.arRecordPayment),
  );
  router.post(
    '/ar/tickets/:ticketId/close',
    team(LS_RECEIVABLES),
    validate(v.arClose),
    asyncHandler(c.arClose),
  );
  router.post(
    '/ar/tickets/:ticketId/write-off',
    team(LS_RECEIVABLES),
    validate(v.arReason),
    asyncHandler(c.arWriteOff),
  );
  router.post(
    '/ar/tickets/:ticketId/reopen',
    team(LS_RECEIVABLES),
    validate(v.arReason),
    asyncHandler(c.arReopen),
  );
  router.patch(
    '/ar/payments/:paymentId',
    team(LS_RECEIVABLES),
    validate(v.arPaymentEdit),
    asyncHandler(c.arEditPayment),
  );
  router.post(
    '/ar/payments/:paymentId/cheque-cleared',
    team(LS_RECEIVABLES),
    validate(v.arChequeCleared),
    asyncHandler(c.arChequeCleared),
  );
  router.post(
    '/ar/payments/:paymentId/cheque-bounced',
    team(LS_RECEIVABLES),
    validate(v.arChequeBounced),
    asyncHandler(c.arChequeBounced),
  );
  router.post(
    '/ar/tickets/:ticketId/invoice',
    team(LS_RECEIVABLES),
    validate(v.arInvoice),
    asyncHandler(c.arUploadInvoice),
  );
  router.patch(
    '/ar/tickets/:ticketId/invoice/addresses',
    team(LS_RECEIVABLES),
    validate(v.arAddresses),
    asyncHandler(c.arInvoiceAddresses),
  );
  router.post(
    '/ar/tickets/:ticketId/invoice/send',
    team(LS_RECEIVABLES),
    validate(v.ticket),
    asyncHandler(c.arSendInvoice),
  );
  router.post(
    '/ar/tickets/:ticketId/invoice/cancel-and-reissue',
    team(LS_RECEIVABLES),
    validate(v.arReissue),
    asyncHandler(c.arReissueInvoice),
  );
  router.post(
    '/ar/combined-invoices',
    team(LS_RECEIVABLES),
    validate(v.arCombined),
    asyncHandler(c.arCreateCombined),
  );
  router.post(
    '/ar/combined-invoices/:combinedId/send',
    team(LS_RECEIVABLES),
    validate(v.combined),
    asyncHandler(c.arSendCombined),
  );
  router.post(
    '/ar/combined-invoices/:combinedId/payments',
    team(LS_RECEIVABLES),
    validate(v.arCombinedPayment),
    asyncHandler(c.arCombinedPayment),
  );
  router.post(
    '/ar/original-pods/send',
    team(LS_RECEIVABLES),
    validate(v.arPodSend),
    asyncHandler(c.arSendOriginalPod),
  );
  router.patch(
    '/ar/tickets/:ticketId/original-pod',
    team(LS_RECEIVABLES),
    validate(v.arPodDispatch),
    asyncHandler(c.arUpdatePodDispatch),
  );
  router.post(
    '/ar/tickets/:ticketId/original-pod/received',
    team(LS_RECEIVABLES),
    validate(v.arPodReceived),
    asyncHandler(c.arPodReceived),
  );
  router.get('/ar/shippers', team(LS_RECEIVABLES), asyncHandler(c.arShippers));
  router.get(
    '/ar/shippers/:tenantId',
    team(LS_RECEIVABLES),
    validate(v.arShipper),
    asyncHandler(c.arShipper),
  );
  router.patch(
    '/ar/shippers/:tenantId',
    team(LS_RECEIVABLES),
    validate(v.arShipperBilling),
    asyncHandler(c.arShipperBilling),
  );
  router.delete(
    '/ar/tickets/:ticketId/reminders/:reminderId',
    team(LS_RECEIVABLES),
    validate(v.arReminderDelete),
    asyncHandler(c.arDeleteReminder),
  );
  router.get(
    '/ar/combined-invoices/:combinedId',
    team(LS_RECEIVABLES),
    validate(v.combined),
    asyncHandler(c.arCombinedDetail),
  );
  router.delete(
    '/ar/combined-invoices/:combinedId',
    team(LS_RECEIVABLES),
    validate(v.combined),
    asyncHandler(c.arCombinedCancel),
  );
  router.delete(
    '/ar/combined-invoices/:combinedId/tickets/:ticketId',
    team(LS_RECEIVABLES),
    validate(v.arCombinedRemove),
    asyncHandler(c.arCombinedRemove),
  );
  router.put(
    '/ar/combined-invoices/:combinedId/summary',
    team(LS_RECEIVABLES),
    validate(v.arCombinedSummary),
    asyncHandler(c.arCombinedSummary),
  );
  router.post(
    '/ar/invoice-sheets',
    team(LS_RECEIVABLES),
    validate(v.arSheets),
    asyncHandler(c.arInvoiceSheets),
  );
  router.patch(
    '/ar/tickets/:ticketId/invoice/receipt',
    team(LS_RECEIVABLES),
    validate(v.arInvoiceReceipt),
    asyncHandler(c.arInvoiceReceipt),
  );
  router.get('/ar/invoice-tracker', team(LS_RECEIVABLES), asyncHandler(c.arInvoiceTracker));
  router.get('/ar/original-pod-tracker', team(LS_RECEIVABLES), asyncHandler(c.arPodTracker));
  router.get('/ar/search', team(LS_RECEIVABLES), validate(v.arSearch), asyncHandler(c.arSearch));
  router.get(
    '/ar/tickets/:ticketId/invoice-sheet',
    team(LS_RECEIVABLES),
    validate(v.ticket),
    asyncHandler(c.arInvoiceSheet),
  );
  router.get(
    '/ar/combined-invoices/:combinedId/sheet',
    team(LS_RECEIVABLES),
    validate(v.combined),
    asyncHandler(c.arCombinedSheet),
  );

  return router;
}

/** The shipper's Loadsmart routes, mounted on the tenant loads router (/v1/loads). */
export function createLoadsmartShipperRoutes(c: LoadsmartShipperController): Router {
  const router = Router();
  router.use(requireTenant);
  const canDispatch = requirePermission(DISPATCH_PLANNING_MANAGE);
  const canPayments = requirePermission(PAYMENTS_MANAGE);
  // Charges and claims are money, but dispatch decides them — so either key reads them.
  const canSeeChargesAndClaims = requirePermission(PAYMENTS_MANAGE, DISPATCH_PLANNING_MANAGE);

  // Placement console v2 — LS_N_0137 in the app: Not confirmed by me (until the memo is accepted).
  router.post(
    '/loads/:loadId/no-truck',
    canDispatch,
    validate(v.noTruckAnswer),
    asyncHandler(c.answerNoTruck),
  );
  router.get(
    '/loads/:loadId/placement-prompts',
    validate(v.load),
    asyncHandler(c.placementPrompts),
  );
  router.post(
    '/loads/:loadId/call-rate/dispute',
    canDispatch,
    validate(v.load),
    asyncHandler(c.disputeCallRate),
  );
  router.get(
    '/loads/:loadId/charges',
    canSeeChargesAndClaims,
    validate(v.load),
    asyncHandler(c.listCharges),
  );
  router.post(
    '/loads/:loadId/charges/decisions',
    canDispatch,
    validate(v.decideCharges),
    asyncHandler(c.decideCharges),
  );
  router.post(
    '/loads/:loadId/charges/:chargeId/decision',
    canDispatch,
    validate(v.decideCharge),
    asyncHandler(c.decideCharge),
  );
  router.post(
    '/loads/:loadId/charges',
    canDispatch,
    validate(v.addCharge),
    asyncHandler(c.addCharge),
  );
  router.get(
    '/loads/:loadId/claim',
    canSeeChargesAndClaims,
    validate(v.load),
    asyncHandler(c.getClaim),
  );
  router.post(
    '/loads/:loadId/claim',
    canDispatch,
    validate(v.claimValue),
    asyncHandler(c.claimValue),
  );
  // LS_N_0089: the shipper accepts what CS resolved.
  router.post(
    '/loads/:loadId/claim/accept',
    canDispatch,
    validate(v.load),
    asyncHandler(c.acceptResolution),
  );
  // LS_N_0092: the shipper marks the original POD Loadsmart couriered to them received.
  router.post(
    '/loads/:loadId/original-pod/received',
    canDispatch,
    validate(v.load),
    asyncHandler(c.markOriginalPodReceived),
  );
  router.get('/loads/:loadId/invoice', canPayments, validate(v.load), asyncHandler(c.invoice));
  router.post(
    '/loads/:loadId/invoice/generate',
    canPayments,
    validate(v.load),
    asyncHandler(c.generateOwnInvoice),
  );
  router.get('/loads/:loadId/documents-bundle', validate(v.load), asyncHandler(c.documentsBundle));
  router.get('/loads/:loadId/documents-bundle/zip', validate(v.load), asyncHandler(c.documentsZip));
  return router;
}
