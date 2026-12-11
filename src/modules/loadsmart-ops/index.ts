import { DataSource } from 'typeorm';
import { APPROVAL_REMINDERS_QUEUE } from './approvals/approval-notice.constants';
import { createApprovalReminderWorker } from './approvals/approval-reminder.worker';
import { LsApprovalReminderService } from './approvals/approval-reminder.service';
import { CodeSequenceRepository } from '../loads/code-sequence/code-sequence.repository';
import { LoadMemoRepository } from '../loads/memo/load-memo.repository';
import { LoadPaymentRepository } from '../loads/payments/load-payment.repository';
import { LoadsmartRepository } from './loadsmart.repository';
import { LsSourcingService } from './ls-sourcing.service';
import { LsSettlementService } from './ls-settlement.service';
import { LsShipperService } from './ls-shipper.service';
import { LsPlacementService } from './ls-placement.service';
import { LsShipperDirectoryService } from './ls-shipper-directory.service';
import { LsApprovalService } from './ls-approval.service';
import { LsTrackingService } from './ls-tracking.service';
import { LsStaffNotifier } from './ls-staff-notifier';
import { LsCallLogService } from './ls-call-log.service';
import { LsTrackingLocationService } from './ls-tracking-location.service';
import { LsTrackingEditService } from './ls-tracking-edit.service';
import {
  createDriverAccountMatcher,
  createTrackingSourceResolver,
} from '../loads/core/tracking-source.hook';
import { env } from '../../config/env';
import { LS_PLACEMENT, LS_SETTINGS_MANAGE, LS_TRACKING } from '../../shared/constants/permissions';
import { LsCsService } from './ls-cs.service';
import { createJobQueue } from '../../jobs/queue-registry';
import { LsPlacementTimelineService } from './ls-placement-timeline.service';
import { LsPlacementMemoService } from './ls-placement-memo.service';
import { LsPlacementOfferService } from './ls-placement-offer.service';
import { LsPlacementBiddingService } from './ls-placement-bidding.service';
import {
  createPlacementTimersWorker,
  PLACEMENT_TIMERS_QUEUE,
  schedulePlacementTimers,
} from './workers/placement-timers.worker';
import { LsPlacementQueueService } from './ls-placement-queue.service';
import { LsPlacementBoardService } from './ls-placement-board.service';
import { LsReceivablesService } from './ls-receivables.service';
import { LsPayablesService } from './ls-payables.service';
import { LsArService } from './ls-ar.service';
import { LsArPaymentsService } from './ls-ar-payments.service';
import { LsArInvoicingService } from './ls-ar-invoicing.service';
import { LsConsoleService } from './ls-console.service';
import { ConsoleRepository } from './console.repository';
import { LoadsmartOpsController, LoadsmartShipperController } from './loadsmart.controller';
import { createLoadsmartOpsRoutes, createLoadsmartShipperRoutes } from './loadsmart.routes';
import { LoadsmartOpsModuleDeps } from './loadsmart.interface';
import type { BlacklistChecks } from '../blacklist/blacklist.types';

/** Loadsmart loads — the ops console and the shipper's side. Built after the loads module; it
 *  hooks into posting (opens a sourcing per market load), bids (Loadsmart's bid accepted), stage
 *  moves (a claim when delivered with issues; lost when another truck is assigned) and the
 *  shipper's balance payment (the invoice's balance). */
export function createLoadsmartOpsModule(dataSource: DataSource, deps: LoadsmartOpsModuleDeps) {
  const repository = new LoadsmartRepository(dataSource);
  const sourcing = new LsSourcingService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    deps.loadService,
    deps.loadStageService,
    deps.loadBidService,
    deps.loadMemoService,
    deps.loadVerificationService,
    deps.settings,
    deps.loadDocumentService,
  );
  const settlement = new LsSettlementService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    deps.loadRepository,
    deps.loadService,
    deps.loadStageService,
    deps.loadDocumentService,
    deps.storageService,
  );
  const staffNotifier = new LsStaffNotifier(repository);
  // The one reminder for a request still waiting for Super Admin after 30 minutes.
  const approvalReminders = new LsApprovalReminderService(
    repository,
    dataSource,
    staffNotifier,
    createJobQueue(APPROVAL_REMINDERS_QUEUE),
  );
  const loadPaymentRepository = new LoadPaymentRepository(dataSource);
  const codeSequenceRepository = new CodeSequenceRepository(dataSource);
  const shipper = new LsShipperService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    deps.loadRepository,
    loadPaymentRepository,
    new LoadMemoRepository(dataSource),
    deps.storageService,
    deps.settings,
    staffNotifier,
    deps.loadDocumentService,
  );

  // Placement (brokers, claim and move, inbox, lost, memo) and Approval (post for a shipper).
  const placement = new LsPlacementService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    deps.loadMemoService,
    deps.truckCancellationService,
    deps.settings,
  );
  placement.setStaffNotifier(staffNotifier);
  const approval = new LsApprovalService(
    dataSource,
    deps.loadPostingService,
    deps.loadPostingLookupService,
    deps.storageService,
    deps.loadActivityService,
    deps.auditService,
  );

  // Tracking (charges, e-LR, carrier advance) and the advance's approval and payment.
  const tracking = new LsTrackingService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    deps.storageService,
    deps.loadDocumentService,
    deps.elrService,
    staffNotifier,
    codeSequenceRepository,
  );
  tracking.setNotificationTriggers(deps.notificationTriggers);
  // Issuing the e-LR can be the last paper in — the load then moves to Loaded.
  tracking.setElrIssuedHook((tenantId, actor, loadId) =>
    settlement.moveIfPapersApproved(tenantId, actor, loadId),
  );
  // The advance paid opens In transit for unloading, and releases a truck that already left.
  tracking.setAdvancePaidHook(async (tenantId, loadId, paidAt) => {
    await deps.loadRepository.update(tenantId, loadId, { partnerAdvancePaidAt: paidAt });
    await deps.loadService.resumeHeldDeparture(tenantId, loadId);
    // LS_N_0079 — the shipper now owes Loadsmart its advance.
    await receivables.notifyAdvanceDue(tenantId, loadId);
  });
  // The shipper's approval is final: an approved loading-side charge joins a waiting carrier advance.
  shipper.setLoadingChargeApprovedHook((loadId, chargeId) =>
    tracking.attachChargeToWaitingAdvance(loadId, chargeId),
  );

  const callLog = new LsCallLogService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    deps.trackingClient,
  );

  // Delivery and money: CS claims, Receivables, Payables.
  const receivables = new LsReceivablesService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    dataSource,
    deps.loadRepository,
    deps.loadStageService,
    loadPaymentRepository,
    codeSequenceRepository,
    deps.storageService,
    deps.settings,
    deps.loadDocumentService,
  );
  const cs = new LsCsService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    dataSource,
    deps.loadRepository,
    deps.loadStageService,
    codeSequenceRepository,
    deps.storageService,
    deps.loadDocumentService,
    receivables,
  );
  const payables = new LsPayablesService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    deps.loadRepository,
    deps.loadStageService,
    deps.settings,
    deps.storageService,
    deps.loadDocumentService,
    staffNotifier,
    codeSequenceRepository,
  );
  // Receivables tickets (handover §9): queue, payments, invoicing. Payables is told when the
  // shipper's balance is settled, which lifts the Delivered-with-issues hold.
  const arService = new LsArService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    receivables,
    deps.loadRepository,
    deps.storageService,
    codeSequenceRepository,
    staffNotifier,
  );
  const arPayments = new LsArPaymentsService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    receivables,
    deps.loadRepository,
    deps.storageService,
  );
  arPayments.setShipperSettledHook((sourcingId) => payables.refreshApStatus(sourcingId));
  const arInvoicing = new LsArInvoicingService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    receivables,
    deps.loadRepository,
    deps.storageService,
    codeSequenceRepository,
  );
  receivables.setNotificationTriggers(deps.notificationTriggers);
  cs.setNotificationTriggers(deps.notificationTriggers);
  shipper.setClaimAcceptor((tenantId, actorId, loadId) => cs.accept(tenantId, actorId, loadId));
  shipper.setOriginalPodReceiver((tenantId, actorId, loadId) =>
    receivables.markOwnOriginalPodReceived(tenantId, actorId, loadId),
  );
  if (deps.partyNotifier) {
    tracking.setPartyNotifier(deps.partyNotifier);
    payables.setPartyNotifier(deps.partyNotifier);
    receivables.setPartyNotifier(deps.partyNotifier);
  }

  // Cross-team read views: All loads, Super Admin approvals, analytics, live map.
  const consoleRepository = new ConsoleRepository(dataSource);
  // Tracking's ETA, location and address refresh, and the load's public tracking link.
  const trackingLocation = new LsTrackingLocationService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    deps.loadRepository,
    deps.placesService,
    deps.trackingClient,
  );
  // Tracking's Edit load, Change truck and Change driver's number (Scope of Work §4).
  const trackingEdit = new LsTrackingEditService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    deps.loadRepository,
    deps.loadService,
    deps.loadPostingService,
    deps.loadMemoService,
    deps.loadVerificationService,
    deps.trackingClient,
    createDriverAccountMatcher(dataSource),
    createTrackingSourceResolver(dataSource),
  );
  trackingEdit.setArrivalService(deps.loadingArrivalService);
  // LS_N_0074 — Tracking's console is told (the staff inbox is the ticket): a disputed arrival,
  // papers to review, and an e-LR to issue.
  deps.loadingArrivalService.setStaffNotifier({
    arrivalDisputed: async (load) => {
      await staffNotifier.notifyPermission([LS_TRACKING], {
        type: 'tracking.arrival_disputed',
        title: `${load.code}: shipper says the truck has not reached`,
        body: `The shipper tapped Not reached for ${load.vehicleNumber ?? 'the truck'}. Call the driver, then confirm or revert the arrival.`,
        loadId: load.id,
      });
    },
    papersToReview: async (load, papers) => {
      await staffNotifier.notifyPermission([LS_TRACKING], {
        type: 'tracking.papers_to_review',
        title: `${load.code}: papers to review`,
        body: `The shipper sent the ${papers.join(', ')}. Check them.`,
        loadId: load.id,
      });
    },
    elrRequested: async (load) => {
      await staffNotifier.notifyPermission([LS_TRACKING], {
        type: 'tracking.issue_elr',
        title: `${load.code}: issue the e-LR`,
        body: 'The shipper asked Loadsmart to issue the e-LR instead of uploading an LR.',
        loadId: load.id,
      });
    },
  });
  if (deps.partyNotifier) trackingEdit.setPartyNotifier(deps.partyNotifier);
  if (deps.onLoadEvent) trackingEdit.setLoadEventNotifier(deps.onLoadEvent);
  const consoleViews = new LsConsoleService(
    dataSource,
    repository,
    consoleRepository,
    deps.loadActivityService,
    loadPaymentRepository,
    deps.trackingClient,
    deps.settings,
    deps.loadCancelService,
  );
  consoleViews.setStorage(deps.storageService);
  // A cancelled Loadsmart load: the people running it on the console are told who cancelled it.
  deps.loadCancelService.setCancelledHook(async (load, by, cancellation) => {
    const found = await repository.sourcings.findOne({
      where: { loadId: load.id },
      select: { id: true, placementOwnerId: true, trackingOwnerId: true },
    });
    if (!found) return; // not a Loadsmart load
    const who = by === 'shipper' ? 'the shipper' : 'Loadsmart';
    const notice = {
      type: 'load.cancelled',
      title: `Cancelled by ${by === 'shipper' ? 'shipper' : 'Loadsmart'} — ${load.code}`,
      body: `${load.code} was cancelled by ${who} at ${cancellation.fromStage.replace(/_/g, ' ')} (reason: ${cancellation.reasonCode}). The brokers, transporters and driver have been told.`,
      loadId: load.id,
      metadata: { cancellationId: cancellation.id, cancelledBy: by, sourcingId: found.id },
    };
    const owners = await staffNotifier.notifyUsers(
      [found.placementOwnerId, found.trackingOwnerId].filter(
        (id) => id !== cancellation.cancelledBy,
      ),
      notice,
    );
    if (!owners && by === 'shipper') await staffNotifier.notifyPermission([LS_PLACEMENT], notice);
  });

  // Hooks into the loads module: a market post (or a rejected indent) opens a sourcing, which lands
  // in Placement's queue unclaimed — a member claims it.
  deps.postingHooks.onMarketLoadsPosted = async (loads) => {
    await sourcing.createForLoads(loads);
  };
  // Edited before any bid: the sourcing re-checks what the posting is missing.
  deps.postingHooks.onMarketLoadsEdited = async (loads) => {
    await sourcing.refreshForEditedLoads(loads);
  };
  // Placement console v2: brokers who got the rate request hear about the change (PLC-04).
  deps.postingHooks.onMarketLoadsChanged = async (loads, changes) => {
    await placementBidding.onLoadsEdited(loads, changes);
  };
  // Placement console v2 (placementOffer, built below — the hooks run after the module is built):
  // the shipper's answers on Loadsmart's bid move Placement's status and alert the owner.
  deps.loadBidService.setLoadsmartBidAcceptedHook(async (bid, load, actorId) => {
    await sourcing.onLoadsmartBidAccepted(bid, load, actorId);
    await placementOffer.onShipperAccepted(bid, load, actorId);
  });
  // LS_N_0069 Reject memo on Loadsmart's bid: the sourcing goes back to bidding and Placement is
  // told on the console (the load's Placement owner, else everyone on Placement).
  deps.loadBidService.setLoadsmartAwardReleasedHook(async (bid, load, actorId, cause) => {
    const released = await sourcing.onLoadsmartAwardReleased(bid, load, actorId);
    if (!released) return;
    const truck = bid.vehicleNumber ?? 'on the load';
    const notice =
      cause === 'truck_unavailable'
        ? {
            type: 'load.memo_truck_unavailable',
            title: `Truck no longer available — ${load.code}`,
            body: `The partner said truck ${truck} is no longer free after the load memo expired. Pick another bid.`,
            loadId: load.id,
            metadata: { bidId: bid.id, sourcingId: released.id },
          }
        : {
            type: 'load.memo_rejected',
            title: `Memo rejected — ${load.code}`,
            body: `The shipper rejected the load memo for truck ${truck}. The partner was told the load is no longer available; pick another bid.`,
            loadId: load.id,
            metadata: { bidId: bid.id, sourcingId: released.id },
          };
    const owners = await staffNotifier.notifyUsers([released.placementOwnerId], notice);
    if (!owners) await staffNotifier.notifyPermission([LS_PLACEMENT], notice);
  });
  // LS_N_0070 "I still want the truck" on a Loadsmart load: Placement's console task, beside the
  // MEMO-01 the partner gets.
  // LS_N_0108 Send new truck on a Loadsmart load: the won bid row shows the new truck.
  deps.loadMemoService.setTruckReplacedHook(sourcing.onTruckReplaced);
  deps.loadMemoService.setResendRequestedHook(async (load, memo) => {
    const found = await repository.findSourcingByLoad(load.id);
    const notice = {
      type: 'load.memo_resend_requested',
      title: `New memo requested — ${load.code}`,
      body: `The load memo for truck ${memo.vehicleNumber ?? 'on the load'} expired and the shipper still wants the truck. The partner has been asked if it is still free.`,
      loadId: load.id,
      metadata: { memoId: memo.id, sourcingId: found?.id ?? null },
    };
    const owners = await staffNotifier.notifyUsers([found?.placementOwnerId], notice);
    if (!owners) await staffNotifier.notifyPermission([LS_PLACEMENT], notice);
  });
  deps.loadBidService.setLoadsmartBidEventHooks({
    // Negotiate (the shipper's price) — Shipper negotiating.
    countered: async (bid, load) => {
      await sourcing.onLoadsmartBidCountered(bid, load);
      await placementOffer.onShipperNegotiated(bid, load);
    },
    rejected: async (bid, load) => {
      await sourcing.onLoadsmartBidRejected(bid, load);
      await placementOffer.onShipperRejected(bid, load);
    },
  });
  deps.loadPaymentService.setLoadsmartBilling({ balanceDueOf: receivables.balanceDueOf });
  deps.stageHooks.push(settlement.onStageEntered, async (load, to) => {
    if (load.route === 'loadsmart' && (to === 'delivered_ok' || to === 'delivered_with_issues')) {
      await payables.openTracker(load);
    }
    // Receivables tickets: advance once the truck is Loaded, balance once the POD is in.
    if (
      load.route === 'loadsmart' &&
      (to === 'loaded' || to === 'delivered_ok' || to === 'delivered_with_issues')
    ) {
      await arService.ensureTicketsForLoad(load.id);
    }
    if (to === 'truck_assigned' && load.route !== 'loadsmart') {
      await sourcing.markLostIfAssignedElsewhere(load);
    }
    // The load was cancelled (by the shipper, or Loadsmart's admin): Loadsmart's side closes too.
    if (to === 'cancelled') await sourcing.markCancelled(load);
  });

  // The e-way bill alert (shipper's LS_N_0025) also reaches Super Admin and the load's Tracking owner.
  const notifyEwayBillAtRisk = async (
    _tenantId: string,
    context: { loadId: string; expiresAt: string; etaAt?: string | null; code?: string },
  ) => {
    const sourcing = await repository.findSourcingByLoad(context.loadId);
    if (!sourcing) return; // not a Loadsmart load
    const code = sourcing.load?.code ?? context.code ?? context.loadId;
    const notice = {
      type: 'eway_bill.at_risk',
      title: `E-way bill may expire before delivery — ${code}`,
      body: context.etaAt
        ? `The ETA of ${code} is past its e-way bill's expiry (${context.expiresAt}).`
        : `${code} has no live ETA and its e-way bill expires at ${context.expiresAt}.`,
      loadId: context.loadId,
      metadata: { expiresAt: context.expiresAt, etaAt: context.etaAt ?? null },
    };
    await staffNotifier.notifyPermission([LS_SETTINGS_MANAGE], notice);
    await staffNotifier.notifyUsers([sourcing.trackingOwnerId], notice);
  };

  const placementBoard = new LsPlacementBoardService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    dataSource,
    deps.settings,
    consoleRepository,
    sourcing,
  );
  // Placement console v2: the work queue (ADM-PLC-001) and the load page header.
  const placementQueue = new LsPlacementQueueService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    dataSource,
    deps.settings,
    consoleRepository,
    sourcing,
  );
  // Placement console v2 bidding: ranks and position messages after every bid, Log a call, the
  // truck-number ask, Extend bidding and the minute timer sweep.
  const placementBidding = new LsPlacementBiddingService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    dataSource,
    sourcing,
  );
  placementBidding.setStaffNotifier(staffNotifier);
  placementBidding.setSettings(deps.settings);
  // LS_N_0138 (no truck yet) goes to the shipper on WhatsApp through the party notifier.
  if (deps.partyNotifier) placementBidding.setPartyNotifier(deps.partyNotifier);
  sourcing.setPlacementBidHook(placementBidding);
  // Loadsmart's bid to the shipper, floor approvals, Log shipper call, LS_N_0137 and its dispute.
  const placementOffer = new LsPlacementOfferService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    dataSource,
    deps.settings,
    sourcing,
    deps.loadBidService,
    placementBidding,
  );
  placementOffer.setStaffNotifier(staffNotifier);
  if (deps.partyNotifier) placementOffer.setPartyNotifier(deps.partyNotifier);
  // Truck, driver and the memo: the checklist, Remind broker, memo statuses and alerts.
  const placementMemo = new LsPlacementMemoService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    dataSource,
    sourcing,
  );
  placementMemo.setStaffNotifier(staffNotifier);
  if (deps.partyNotifier) placementMemo.setPartyNotifier(deps.partyNotifier);
  sourcing.setConfirmMemoGuard((loadId) => placementMemo.assertShipperCallSinceMemo(loadId));
  if (deps.truckCancellationService) {
    placementMemo.setTruckCancellation(deps.truckCancellationService);
  }
  // The Timeline tab and bids after acceptance.
  const placementTimeline = new LsPlacementTimelineService(
    repository,
    deps.loadActivityService,
    deps.auditService,
    dataSource,
    deps.settings,
  );
  shipper.setApprovalReminders(approvalReminders);
  tracking.setApprovalReminders(approvalReminders);
  payables.setApprovalReminders(approvalReminders);
  placementOffer.setApprovalReminders(approvalReminders);
  const placementTimersQueue = createJobQueue(PLACEMENT_TIMERS_QUEUE);

  // Lane matching: board offers, Placement's matched list and the requirement go only to the
  // brokers on the load's lane (modules/lane-matching).
  if (deps.brokerMatcher) {
    sourcing.setBrokerMatching(deps.brokerMatcher, staffNotifier);
    placement.setBrokerMatcher(deps.brokerMatcher);
    placementBoard.setBrokerMatcher(deps.brokerMatcher);
  }

  return {
    /** Hands the blacklist check to broker bids, placement and tracking (composition-root.ts). */
    setBlacklist: (blacklist: BlacklistChecks) => {
      sourcing.setBlacklist(blacklist);
      placement.setBlacklist(blacklist);
      trackingEdit.setBlacklist(blacklist);
      deps.loadMemoService.setCarrierCheck(sourcing.assertPlacedBrokerClear);
    },
    notifyEwayBillAtRisk,
    sourcingService: sourcing,
    settlementService: settlement,
    /** Placement console v2 bidding — composition-root sets its WhatsApp messenger and the
     *  shipper's in-app LS_N_0139. */
    placementBidding,
    /** Placement console v2 offers — composition-root sets the shipper's in-app LS_N_0137, and
     *  messaging takes its Not confirmed by me. */
    placementOffer,
    /** Placement console v2 memo — composition-root feeds it the memo's load events and notices. */
    placementMemo,
    approvalRemindersWorker: createApprovalReminderWorker((job) => approvalReminders.remind(job)),
    placementTimersWorker: createPlacementTimersWorker(async () => {
      await placementBidding.sweep();
      await placementMemo.sweep();
    }),
    schedulePlacementTimers: () => schedulePlacementTimers(placementTimersQueue),
    shipperService: shipper,
    opsRouter: createLoadsmartOpsRoutes(
      new LoadsmartOpsController(
        sourcing,
        settlement,
        placement,
        approval,
        tracking,
        cs,
        receivables,
        payables,
        consoleViews,
        staffNotifier,
        callLog,
        placementBoard,
        new LsShipperDirectoryService(dataSource, sourcing),
        placementQueue,
        placementBidding,
        placementOffer,
        placementMemo,
        placementTimeline,
        trackingLocation,
        trackingEdit,
        arService,
        arPayments,
        arInvoicing,
      ),
    ),
    shipperRouter: createLoadsmartShipperRoutes(
      new LoadsmartShipperController(shipper, receivables, placementOffer, placementBidding),
    ),
  };
}
