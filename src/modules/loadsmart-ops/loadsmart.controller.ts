import { NextFunction, Request, RequestHandler, Response } from 'express';
import { respond } from '../../shared/responses/respond';
import { hasPermission } from '../../shared/middleware/require-permission.middleware';
import { LS_MARGIN_MANAGE, LS_MARGIN_VIEW } from '../../shared/constants/permissions';
import { AuthorizationError } from '../../shared/errors';
import { redactMargin } from './redact-margin';
import { redactMoney } from './redact-money';
import { moneyVisibility } from './console-rules';
import { requireTenantId } from '../../shared/middleware/require-tenant.middleware';
import { LsSourcingService } from './ls-sourcing.service';
import { LsSettlementService } from './ls-settlement.service';
import { LsShipperService } from './ls-shipper.service';
import { LsPlacementService } from './ls-placement.service';
import { LsShipperDirectoryService } from './ls-shipper-directory.service';
import { LsApprovalService } from './ls-approval.service';
import { LsTrackingService } from './ls-tracking.service';
import { LsCsService } from './ls-cs.service';
import { LsPlacementBoardService, PlacementBoardQuery } from './ls-placement-board.service';
import { LsPlacementQueueService, PlacementQueueQuery } from './ls-placement-queue.service';
import { LsPlacementBiddingService } from './ls-placement-bidding.service';
import { LsPlacementOfferService } from './ls-placement-offer.service';
import { LsPlacementMemoService } from './ls-placement-memo.service';
import { LsPlacementTimelineService, TimelineFilter } from './ls-placement-timeline.service';
import { LsReceivablesService, ReceivablesBoardQuery } from './ls-receivables.service';
import type { GstTreatment } from './receivables-rules';
import { LsArService, ArQueueQuery } from './ls-ar.service';
import { LsArPaymentsService } from './ls-ar-payments.service';
import { LsArInvoicingService } from './ls-ar-invoicing.service';
import { LsPayablesService, OriginalPodFilter, PayablesQueueQuery } from './ls-payables.service';
import { AllLoadsQuery, ChargeApprovalsQuery, LsConsoleService } from './ls-console.service';
import { LsStaffNotifier } from './ls-staff-notifier';
import { LsTrackingLocationService } from './ls-tracking-location.service';
import { LsTrackingEditService } from './ls-tracking-edit.service';
import { LsCallLogService } from './ls-call-log.service';
import type { LiveStatus } from './console-rules';
import { LoadsmartActor, LoadsmartRouteParams, PartnerInput } from './loadsmart.interface';
import { ApprovalType, PartnerPaymentStatus, UnclaimedStatus } from './loadsmart.types';
import type { ManualTrackingStatus } from '../loads/utils/loads.types';

const actorOf = (req: Request): LoadsmartActor => ({ id: req.user!.id, role: req.user!.role });

/** The Loadsmart ops console — platform staff, across every shipper. */
export class LoadsmartOpsController {
  constructor(
    private readonly sourcing: LsSourcingService,
    private readonly settlement: LsSettlementService,
    private readonly placementService: LsPlacementService,
    private readonly approvalService: LsApprovalService,
    private readonly tracking: LsTrackingService,
    private readonly cs: LsCsService,
    private readonly receivables: LsReceivablesService,
    private readonly payables: LsPayablesService,
    private readonly consoleViews: LsConsoleService,
    private readonly staffNotifier: LsStaffNotifier,
    private readonly callLogs: LsCallLogService,
    private readonly placementBoard: LsPlacementBoardService,
    private readonly shipperDirectory: LsShipperDirectoryService,
    private readonly placementQueueService: LsPlacementQueueService,
    private readonly placementBidding: LsPlacementBiddingService,
    private readonly placementOffer: LsPlacementOfferService,
    private readonly placementMemo: LsPlacementMemoService,
    private readonly placementTimeline: LsPlacementTimelineService,
    private readonly trackingLocation: LsTrackingLocationService,
    private readonly trackingEdit: LsTrackingEditService,
    private readonly ar: LsArService,
    private readonly arPayments: LsArPaymentsService,
    private readonly arInvoicing: LsArInvoicingService,
  ) {}

  /** Placement writes: only the load's owner (or Super Admin) acts on it (doc §3.2). Keyed by the
   *  route's `sourcingId` or `loadId`. */
  placementOwner =
    (by: 'sourcing' | 'load'): RequestHandler =>
    (req: Request, _res: Response, next: NextFunction) => {
      const params = req.params as Record<string, string>;
      this.placementService
        .assertCanAct(
          req.user!,
          by === 'sourcing' ? { sourcingId: params.sourcingId } : { loadId: params.loadId },
        )
        .then(() => next(), next);
    };

  placementReassign = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementService.reassign(req.user!.id, req.params.sourcingId, req.body),
    );
  placementSendMemo = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementMemo.sendMemo(req.user!.id, req.params.sourcingId), 201);
  placementChangeTruck = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementMemo.changeTruck(req.user!.id, req.params.sourcingId, req.body),
    );
  placementRejectShipperPrice = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementOffer.rejectShipperPrice(req.user!.id, req.params.sourcingId),
    );

  // --- Placement console v2: truck cancelled, timeline, bids after acceptance ---
  placementTruckCancelled = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementMemo.truckCancelled(req.user!.id, req.params.sourcingId, req.body),
    );
  placementTimelineList = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementTimeline.timeline(
        req.params.sourcingId,
        (req.validatedQuery as { filter?: TimelineFilter } | undefined)?.filter,
      ),
    );
  placementFinalBids = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementTimeline.finalBids(req.params.sourcingId));
  placementFinalBidsExport = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const buffer = await this.placementTimeline.exportFinalBids(req.params.sourcingId);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', 'attachment; filename="placement-bids.xlsx"');
    res.send(buffer);
  };

  // --- Placement console v2: truck, driver and memo ---
  placementChecklist = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementMemo.checklist(req.params.sourcingId));
  placementTruckAvailability = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const { vehicleNumber } = req.validatedQuery as { vehicleNumber: string };
    this.out(
      req,
      res,
      await this.sourcing.assertTruckAvailable(req.params.sourcingId, vehicleNumber),
    );
  };
  placementDriverAvailability = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const driver = req.validatedQuery as { mobile?: string; licenceNumber?: string };
    this.out(req, res, await this.sourcing.assertDriverAvailable(req.params.sourcingId, driver));
  };
  placementAfterAcceptance = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementMemo.afterAcceptance(req.params.sourcingId));
  placementRemindBroker = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementMemo.remindBroker(req.user!.id, req.params.sourcingId));

  // --- Placement console v2: Loadsmart's bid to the shipper, floor approvals, shipper calls ---
  placementSendOffer = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementOffer.sendOffer(req.user!.id, req.params.sourcingId, req.body),
      201,
    );
  placementShipperBid = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementOffer.thread(req.params.sourcingId));
  placementAskBroker = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementOffer.askBroker(req.user!.id, req.params.sourcingId, req.body),
    );
  placementBrokerAnswer = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementOffer.recordBrokerAnswer(req.user!.id, req.params.sourcingId, req.body),
    );
  placementShipperCall = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementOffer.logShipperCall(req.user!.id, req.params.sourcingId, req.body),
      201,
    );
  placementFloorRequest = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementOffer.requestFloorApproval(req.user!.id, req.params.sourcingId, req.body),
      201,
    );
  placementFloorList = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.placementOffer.listFloorApprovals(
        (req.validatedQuery as { status?: 'pending' | 'approved' | 'rejected' } | undefined)
          ?.status,
      ),
    );
  placementFloorDecision = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementOffer.decideFloorApproval(req.user!.id, req.params.approvalId, req.body),
    );

  // --- Placement console v2: calls, truck number, minimum cut, extend, broker search ---
  placementLogCall = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBidding.logCall(req.user!.id, req.params.sourcingId, req.body),
      201,
    );
  placementBrokersTable = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBidding.brokersTable(
        req.params.sourcingId,
        await this.placementService.matchBrokers(req.params.sourcingId),
      ),
    );
  placementAskTruck = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBidding.askTruckNumber(
        req.user!.id,
        req.params.sourcingId,
        req.params.partnerId,
      ),
    );
  placementVerifyBidTruck = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBidding.verifyBidTruckByHand(
        req.user!.id,
        req.params.sourcingId,
        req.params.partnerId,
        String(req.body.note),
      ),
    );
  placementMinCut = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBidding.setMinCut(req.user!.id, req.params.sourcingId, req.body.amount),
    );
  placementExtendBidding = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBidding.extendBidding(req.user!.id, req.params.sourcingId, req.body),
    );
  placementBrokerSearch = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBidding.searchBrokers(
        req.params.sourcingId,
        (req.validatedQuery as { q: string }).q,
      ),
    );

  // --- Placement console v2: work queue and load header ---
  placementQueueList = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.placementQueueService.queue(
        req.user!.id,
        (req.validatedQuery ?? {}) as PlacementQueueQuery,
      ),
    );
  placementQueueExport = async (req: Request, res: Response) => {
    const buffer = await this.placementQueueService.exportQueue(
      req.user!.id,
      (req.validatedQuery ?? {}) as PlacementQueueQuery,
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="placement-queue-${new Date().toISOString().slice(0, 10)}.xlsx"`,
    );
    res.send(buffer);
  };
  placementHeader = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementQueueService.header(req.user!, req.params.sourcingId));

  // --- Placement work queue and load page ---
  placementBoardList = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBoard.board(
        req.user!.id,
        (req.validatedQuery ?? {}) as PlacementBoardQuery,
      ),
    );
  placementPage = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementBoard.page(req.params.sourcingId));
  addBroker = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBoard.addBroker(req.user!.id, req.params.sourcingId, req.body),
      201,
    );
  addBrokers = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBoard.addBrokers(req.user!.id, req.params.sourcingId, req.body.brokerIds),
      201,
    );
  removeBroker = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    await this.placementBoard.removeBroker(
      req.user!.id,
      req.params.sourcingId,
      req.params.partnerId,
    );
    res.status(204).end();
  };
  bidHistory = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBoard.bidHistory(req.params.sourcingId, req.params.partnerId),
    );
  logBrokerCall = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBoard.logBrokerCall(req.user!.id, req.params.sourcingId, req.body),
      201,
    );
  brokerCalls = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementBoard.brokerCalls(req.params.sourcingId));
  askBrokerForTruck = async (
    req: Request<LoadsmartRouteParams & { bidId: string }>,
    res: Response,
  ) =>
    this.out(
      req,
      res,
      await this.placementBoard.askBrokerForTruck(
        req.user!.id,
        req.params.sourcingId,
        req.params.bidId,
      ),
    );
  extendBidWindow = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBoard.extendBidWindow(
        req.user!.id,
        req.params.sourcingId,
        req.body.hours,
        req.body.reason,
      ),
    );
  sendRequirement = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementBoard.sendRequirement(
        req.user!.id,
        req.params.sourcingId,
        (req.body as { partnerIds?: string[] } | undefined)?.partnerIds,
      ),
    );

  // --- Tracking: papers, POD, documents page ---
  addDocument = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(res, await this.settlement.uploadDocument(actorOf(req), req.params.loadId, req.body));
  uploadPapers = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(res, await this.settlement.uploadPapers(actorOf(req), req.params.loadId, req.body));
  uploadPod = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.settlement.uploadPod(actorOf(req), req.params.loadId, req.body));
  documentsPage = async (req: Request, res: Response) =>
    respond(
      res,
      await this.settlement.documentsPage(
        actorOf(req),
        (req.validatedQuery ?? {}) as Parameters<LsSettlementService['documentsPage']>[1],
      ),
    );

  // --- Tracking's call log ---
  logCall = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(res, await this.callLogs.logCall(req.user!.id, req.params.loadId, req.body), 201);
  callLog = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.callLogs.callLog(
        req.params.loadId,
        ((req.validatedQuery ?? {}) as { limit?: number }).limit,
      ),
    );
  loadActivity = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const query = (req.validatedQuery ?? {}) as { page?: number; limit?: number };
    respond(res, await this.callLogs.activity(req.params.loadId, query.page, query.limit));
  };
  listCalls = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.callLogs.listCalls(
        req.params.loadId,
        ((req.validatedQuery ?? {}) as { limit?: number }).limit,
      ),
    );

  // --- The member's own in-app inbox ---
  notifications = async (req: Request, res: Response) => {
    const query = (req.validatedQuery ?? {}) as { unreadOnly?: boolean; limit?: number };
    respond(res, await this.staffNotifier.list(req.user!.id, query));
  };
  readNotification = async (req: Request<{ notificationId: string }>, res: Response) => {
    await this.staffNotifier.markRead(req.user!.id, req.params.notificationId);
    respond(res, { read: true });
  };
  readAllNotifications = async (req: Request, res: Response) =>
    respond(res, { read: await this.staffNotifier.markAllRead(req.user!.id) });

  /** Every ops response goes through here: margin is stripped unless the caller may see it
   *  (LS_MARGIN_VIEW — Placement and the Admin team; platform_admin via its bypass). */
  private out(req: Request, res: Response, data: unknown, statusCode = 200): void {
    respond(res, hasPermission(req.user!, LS_MARGIN_VIEW) ? data : redactMargin(data), statusCode);
  }

  /** Margin is an Admin setting (notes §4 Settings): Approval saves a shipper's terms and approves
   *  loads, but only the Admin team (LS_MARGIN_MANAGE; platform_admin via its bypass) may send a
   *  marginPercent on either. */
  private assertMayChangeMargin(req: Request): void {
    if (req.body?.marginPercent !== undefined && !hasPermission(req.user!, LS_MARGIN_MANAGE)) {
      throw new AuthorizationError('Only the Admin team can change the margin');
    }
  }

  // --- Cross-team views: All loads (L01), approvals (S01), analytics (S02), live map (T07) ---
  allLoads = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.consoleViews.allLoads(req.user!, (req.validatedQuery ?? {}) as AllLoadsQuery),
    );
  trackingInbox = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.consoleViews.trackingInbox(
        { id: req.user!.id, role: req.user!.role, permissions: req.user!.permissions },
        (req.validatedQuery ?? {}) as Parameters<LsConsoleService['trackingInbox']>[1],
      ),
    );
  loadPanel = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.consoleViews.loadPanel(req.user!, req.params.loadId));
  approvals = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.consoleViews.approvals(req.validatedQuery as { type?: ApprovalType[] }),
    );
  chargeApprovals = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.consoleViews.chargeApprovals((req.validatedQuery ?? {}) as ChargeApprovalsQuery),
    );
  cancellationOptions = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.consoleViews.cancellationOptions(req.params.loadId));
  cancelLoad = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.consoleViews.cancelLoad(req.user!.id, req.params.loadId, req.body),
    );
  cancellationRequests = async (req: Request, res: Response) =>
    this.out(req, res, await this.consoleViews.cancellationRequests());
  decideCancellation = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.consoleViews.decideCancellation(
        req.user!.id,
        req.params.cancellationId!,
        req.body,
      ),
    );
  analytics = async (req: Request, res: Response) => {
    const { from, to } = req.validatedQuery as { from: Date; to: Date };
    this.out(req, res, await this.consoleViews.analytics(from, to));
  };
  liveMap = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.consoleViews.liveMap(
        (req.validatedQuery ?? {}) as { q?: string; status?: LiveStatus[] },
      ),
    );

  // --- Tracking: charges, e-LR, carrier advance ---
  raiseCharge = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.raiseCharge(actorOf(req), req.params.loadId, req.body),
      201,
    );
  decideChargeAsAdmin = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.decideChargeAsAdmin(
        req.user!.id,
        req.params.loadId,
        req.params.chargeId!,
        req.body,
      ),
    );
  approveChargeOnBehalf = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.approveChargeOnBehalf(
        req.user!.id,
        req.params.loadId,
        req.params.chargeId!,
        req.body,
      ),
    );
  recordChargePayment = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.recordChargePayment(
        req.user!.id,
        req.params.loadId,
        req.params.chargeId!,
        req.body,
      ),
      201,
    );
  partnerAdvancePreview = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.tracking.partnerAdvancePreview(req.params.loadId));
  replyToChargeQuery = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.replyToChargeQuery(
        req.user!.id,
        req.params.loadId,
        req.params.chargeId!,
        req.body,
      ),
    );
  changeTruck = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.trackingEdit.changeTruck(req.user!.id, req.params.loadId, req.body.vehicleNumber),
    );
  changeDriver = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.trackingEdit.changeDriver(req.user!.id, req.params.loadId, req.body),
    );
  decideArrival = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.trackingEdit.decideArrivalDispute(
        req.user!.id,
        req.params.loadId,
        req.body.decision,
      ),
    );
  editLoadDetails = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.trackingEdit.editLoad(req.user!.id, req.params.loadId, req.body));
  issueElr = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.issueElr(actorOf(req), req.params.loadId, req.body),
      201,
    );
  editElr = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.tracking.editElr(actorOf(req), req.params.loadId, req.body));
  cancelElr = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.cancelElr(req.user!.id, req.params.loadId, req.body.note),
    );
  elrRevisions = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.tracking.elrRevisions(req.params.loadId));
  raisePartnerAdvance = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.raisePartnerAdvance(req.user!.id, req.params.loadId, req.body),
      201,
    );
  partnerPayments = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.listPartnerPayments(
        ((req.validatedQuery ?? {}) as { status?: PartnerPaymentStatus[] }).status ?? [
          'raised',
          'on_hold',
        ],
      ),
    );
  decidePartnerPayment = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.decidePartnerPayment(req.user!.id, req.params.paymentId!, req.body),
    );

  // --- Placement ---
  setPartnerClaims = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementService.setPartnerClaims(req.user!.id, req.params.partnerId, req.body),
    );
  updatePartnerProfile = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementService.updatePartnerProfile(req.user!, req.params.partnerId, req.body),
    );
  matchBrokers = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementService.matchBrokers(req.params.sourcingId));
  placementInbox = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.placementService.inbox(
        req.user!.id,
        (req.validatedQuery ?? {}) as { mine?: boolean; tenantId?: string },
      ),
    );
  moveOwner = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      req.body.team === 'tracking'
        ? await this.tracking.moveTrackingOwner(
            req.user!.id,
            req.params.sourcingId,
            req.body.ownerId,
          )
        : req.body.team === 'payables'
          ? await this.payables.moveOwner(req.user!.id, req.params.sourcingId, req.body.ownerId)
          : await this.placementService.moveOwner(req.user!.id, req.params.sourcingId, {
              ownerId: req.body.ownerId,
              reason: req.body.reason,
              note: req.body.note,
            }),
    );
  claimPlacement = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.placementService.claim(req.user!.id, req.params.sourcingId));
  claimTracking = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.tracking.claimLoad(req.user!.id, req.params.loadId));
  setTrackingEta = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.trackingLocation.setEta(req.user!.id, req.params.loadId, req.body),
    );
  updateTrackingLocation = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.trackingLocation.updateLocation(req.user!.id, req.params.loadId, req.body),
    );
  refreshTrackingAddress = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.trackingLocation.refreshAddress(req.params.loadId));
  unclaimTracking = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.tracking.unclaimLoad(req.user!, req.params.loadId));
  claimPayables = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.payables.claimLoad(req.user!.id, req.params.loadId));
  unclaimPayables = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.payables.unclaimLoad(req.user!, req.params.loadId));
  reassignPayables = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.reassignLoad(req.user!, req.params.loadId, req.body.ownerId),
    );
  reassignTracking = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.reassignLoad(req.user!, req.params.loadId, req.body.ownerId),
    );
  trackingAlerts = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.consoleViews.trackingAlerts(
        { id: req.user!.id, role: req.user!.role, permissions: req.user!.permissions },
        (req.validatedQuery ?? {}) as { status?: string[]; limit?: number },
      ),
    );
  loadTrackingAlerts = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.consoleViews.trackingAlerts(
        { id: req.user!.id, role: req.user!.role, permissions: req.user!.permissions },
        {
          ...((req.validatedQuery ?? {}) as { status?: string[] }),
          loadId: req.params.loadId,
        },
      ),
    );
  closeTrackingAlert = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.consoleViews.closeTrackingAlert(
        { id: req.user!.id, role: req.user!.role, permissions: req.user!.permissions },
        req.params.alertId,
        req.body.remark,
      ),
    );
  resendSimConsent = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.consoleViews.resendSimConsent(req.params.loadId));
  markLost = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementService.markLost(req.user!.id, req.params.sourcingId, req.body),
    );
  withdrawMemo = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementService.withdrawMemo(req.user!.id, req.params.loadId, req.body.reason),
    );

  cancelTruck = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.placementService.cancelTruck(req.user!.id, req.params.loadId, req.body),
    );

  // --- Approval ---
  listShippers = async (req: Request, res: Response) => {
    const query = req.validatedQuery as { search?: string; limit: number };
    this.out(req, res, await this.approvalService.listShippers(query.search, query.limit));
  };
  // --- Approval: the shipper accounts (the Shippers master, read-only) ---
  shipperAccounts = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.shipperDirectory.list(
        req.validatedQuery as Parameters<LsShipperDirectoryService['list']>[0],
      ),
    );
  shipperAccount = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.shipperDirectory.profile(req.params.tenantId));
  shipperAccountLoadingPoints = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.shipperDirectory.loadingPoints(req.params.tenantId));
  shipperAccountConsignees = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.shipperDirectory.consignees(req.params.tenantId));
  shipperAccountDocuments = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.shipperDirectory.documents(req.params.tenantId));
  shipperAccountInvoices = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.shipperDirectory.invoices(req.params.tenantId));
  shipperAccountTickets = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.shipperDirectory.tickets(req.params.tenantId));
  saveShipperAccountTerms = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.shipperDirectory.saveTerms(req.user!.id, req.params.tenantId, req.body),
    );
  shipperAccountActivity = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.shipperDirectory.activity(
        req.params.tenantId,
        (req.validatedQuery as { limit: number }).limit,
      ),
    );
  shipperRecentCustomers = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.approvalService.pickers.recentCustomers(
        req.params.tenantId,
        (req.validatedQuery as { limit: number }).limit,
      ),
    );
  shipperCustomers = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const query = req.validatedQuery as { search?: string; limit: number };
    this.out(
      req,
      res,
      await this.approvalService.pickers.customers(req.params.tenantId, query.search, query.limit),
    );
  };
  shipperUnloadingPoints = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.approvalService.pickers.unloadingPoints(
        req.params.tenantId,
        req.params.customerId as string,
        (req.validatedQuery as { search?: string }).search,
      ),
    );
  shipperLoadingPoints = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.approvalService.pickers.loadingPoints(
        req.params.tenantId,
        (req.validatedQuery as { search?: string }).search,
      ),
    );
  shipperCommodities = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.approvalService.pickers.commodities(
        req.params.tenantId,
        (req.validatedQuery as { search?: string }).search,
      ),
    );
  shipperTruckOptions = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      this.approvalService.pickers.truckOptions(
        req.validatedQuery as Parameters<LsApprovalService['pickers']['truckOptions']>[0],
      ),
    );
  shipperPostingRules = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.approvalService.pickers.rules());
  postForShipper = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.approvalService.postForShipper(
        req.user!,
        req.params.tenantId,
        req.body,
        req.header('Idempotency-Key') ?? undefined,
      ),
      201,
    );

  listPartners = async (req: Request, res: Response) =>
    this.out(req, res, await this.sourcing.listPartners());
  createPartner = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.savePartner(req.user!.id, req.body as PartnerInput),
      201,
    );
  updatePartner = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.savePartner(req.user!.id, req.body as PartnerInput, req.params.partnerId),
    );

  getTerms = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.sourcing.getTerms(req.params.tenantId));
  saveTerms = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    this.assertMayChangeMargin(req);
    this.out(req, res, await this.sourcing.saveTerms(req.user!.id, req.params.tenantId, req.body));
  };

  approvalQueue = async (req: Request, res: Response) =>
    this.out(req, res, await this.sourcing.approvalQueue());
  approve = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    this.assertMayChangeMargin(req);
    this.out(req, res, await this.sourcing.approve(req.user!.id, req.params.sourcingId, req.body));
  };
  reject = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.reject(req.user!.id, req.params.sourcingId, req.body.reason),
    );

  loadBoard = async (req: Request, res: Response) =>
    this.out(req, res, await this.sourcing.loadBoard());
  placementQueue = async (req: Request, res: Response) =>
    this.out(req, res, await this.sourcing.placementQueue());
  placement = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.sourcing.placement(req.params.sourcingId));
  partnerBid = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.recordPartnerBid(actorOf(req), req.params.sourcingId, req.body),
      201,
    );
  counterBroker = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.counterToBroker(req.user!.id, req.params.sourcingId, req.body),
    );

  sendBids = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.sendBids(req.user!.id, req.params.sourcingId, req.body.bids),
      201,
    );

  sendBid = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.sendBid(req.user!.id, req.params.sourcingId, req.body),
      201,
    );

  lookupDriver = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const { licenceNumber, mobile } = req.query as { licenceNumber?: string; mobile?: string };
    this.out(
      req,
      res,
      await this.sourcing.lookupDriver(req.params.loadId, { licenceNumber, mobile }),
    );
  };

  nameDriver = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.sourcing.nameDriver(req.user!.id, req.params.loadId, req.body));

  trackingQueue = async (req: Request, res: Response) =>
    this.out(req, res, await this.sourcing.trackingQueue());
  forwardAdvanceToBroker = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.tracking.forwardAdvanceToBroker(req.params.loadId));
  forwardChargeToBroker = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.forwardChargeToBroker(req.params.loadId, req.params.chargeId!),
    );
  partnerAdvance = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.tracking.payPartnerAdvance(req.user!.id, req.params.loadId, req.body),
      201,
    );

  rate = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.settlement.rate(req.user!.id, req.params.loadId, req.body));
  answerShipperCounter = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.answerShipperCounter(
        req.user!.id,
        req.params.loadId,
        req.params.bidId!,
        req.body,
      ),
    );
  updateDriverDocuments = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.updateDriverDocuments(req.user!.id, req.params.loadId, req.body),
    );

  rerunChecks = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.sourcing.rerunChecks(req.user!.id, req.params.loadId));
  verifyTruckManually = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.verifyTruckManually(req.user!.id, req.params.loadId, req.body),
    );
  verifyDriverManually = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.verifyDriverManually(req.user!.id, req.params.loadId, req.body),
    );
  confirmMemo = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.sourcing.confirmMemoOnCall(req.user!.id, req.params.loadId, req.body),
    );
  setUnloadingDetails = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.settlement.setUnloadingDetails(req.user!.id, req.params.loadId, req.body),
    );
  updateLoadStatus = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.settlement.updateLoadStatus(
        req.user!.id,
        req.params.loadId,
        (req.body as { toStatus: ManualTrackingStatus }).toStatus,
        (req.body as { note?: string }).note,
      ),
    );
  listDocuments = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const { history } = (req.validatedQuery ?? {}) as { history?: boolean };
    this.out(
      req,
      res,
      await this.settlement.listDocuments(req.user!, req.params.loadId, Boolean(history)),
    );
  };
  reviewDocument = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.settlement.reviewDocument(
        req.user!,
        req.params.loadId,
        req.params.documentId!,
        req.body,
      ),
    );
  decidePod = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.settlement.decidePod(req.user!.id, req.params.loadId, req.body));
  // --- Customer support: claims ---
  claimsInbox = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.cs.inbox({
        actorId: req.user!.id,
        mine: Boolean(((req.validatedQuery ?? {}) as { mine?: boolean }).mine),
      }),
    );
  getClaim = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.cs.getClaim(req.params.loadId));
  assignClaim = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.cs.assign(req.user!.id, req.params.loadId, req.body.agentId));
  updateClaim = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.cs.update(actorOf(req), req.params.loadId, req.body));
  resolveClaim = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.cs.resolve(req.user!.id, req.params.loadId, req.body.note));

  // --- Receivables ---
  receivablesInbox = async (req: Request, res: Response) =>
    this.out(req, res, await this.receivables.inbox());
  invoicePreview = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.preview(
        req.params.loadId,
        ((req.validatedQuery ?? {}) as { gstTreatment?: GstTreatment }).gstTreatment,
      ),
    );
  issueInvoice = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.issue(
        actorOf(req),
        req.params.loadId,
        (req.body as { gstTreatment?: GstTreatment } | undefined)?.gstTreatment,
        { sendWhatsapp: (req.body as { sendWhatsapp?: boolean } | undefined)?.sendWhatsapp },
      ),
      201,
    );
  receivablesBoard = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.board((req.validatedQuery ?? {}) as ReceivablesBoardQuery),
    );
  receivableLoad = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.receivables.loadDetail(req.params.loadId));
  recordLoadReceipt = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.recordLoadReceipt(actorOf(req), req.params.loadId, req.body),
      201,
    );
  recordPayerPod = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.recordPayerPod(req.user!.id, req.params.invoiceId!, req.body),
    );
  recalculateInvoice = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.recalculateInvoice(actorOf(req), req.params.invoiceId!),
    );
  remindAdvance = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.receivables.remindAdvance(actorOf(req), req.params.loadId!));
  remindShipper = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.receivables.remindShipper(actorOf(req), req.params.invoiceId!));
  invoiceDelivery = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.recordDelivery(req.user!.id, req.params.invoiceId!, req.body),
    );
  listReceipts = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.receivables.listReceipts(req.params.invoiceId!));
  recordReceipt = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.recordReceipt(req.user!.id, req.params.invoiceId!, req.body),
      201,
    );
  listUnclaimed = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.listUnclaimed(
        ((req.validatedQuery ?? {}) as { status?: UnclaimedStatus[] }).status ?? [
          'unclaimed',
          'under_review',
        ],
      ),
    );
  addUnclaimed = async (req: Request, res: Response) =>
    this.out(req, res, await this.receivables.addUnclaimed(req.user!.id, req.body), 201);
  updateUnclaimed = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.updateUnclaimed(req.user!.id, req.params.paymentId!, req.body),
    );
  matchUnclaimed = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.receivables.matchUnclaimed(req.user!.id, req.params.paymentId!, req.body),
      201,
    );

  // --- Payables: original POD and the carrier balance ---
  originalPods = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.listOriginalPods((req.validatedQuery ?? {}) as OriginalPodFilter),
    );
  updateOriginalPod = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.updateOriginalPod(req.user!, req.params.loadId, req.body),
    );
  logOriginalPodCall = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.payables.logCall(req.user!, req.params.loadId, req.body), 201);
  apLoad = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.payables.loadDetail(req.user!, req.params.loadId));
  updateBalancePayment = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.updateBalancePayment(
        req.user!,
        req.params.requestId,
        req.params.paymentId,
        req.body,
      ),
    );
  updateOriginalPodCall = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.updateCall(req.user!, req.params.loadId, req.params.callId, req.body),
    );
  apQueue = async (req: Request, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.queue(req.user!, req.validatedQuery as PayablesQueueQuery),
    );
  setPodMethod = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.payables.setPodMethod(req.user!, req.params.loadId, req.body));
  markPodReceived = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.payables.markPodReceived(req.user!, req.params.loadId, req.body));
  markPodLost = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.payables.markPodLost(req.user!, req.params.loadId, req.body));
  clearPodLost = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.payables.clearPodLost(req.user!, req.params.loadId));
  addDeduction = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.addDeduction(req.user!, req.params.loadId, req.body),
      201,
    );
  updateDeduction = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.updateDeduction(
        req.user!,
        req.params.loadId,
        req.params.deductionId,
        req.body,
      ),
    );
  removeDeduction = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.removeDeduction(req.user!, req.params.loadId, req.params.deductionId),
    );
  balancePreview = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.payables.balancePreview(req.params.loadId));
  raiseBalanceRequest = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.raiseBalanceRequest(req.user!, req.params.loadId, req.body),
      201,
    );
  withdrawBalanceRequest = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.payables.withdrawBalanceRequest(req.user!, req.params.requestId));
  decideBalanceRequest = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.decideBalanceRequest(req.user!.id, req.params.requestId, req.body),
    );
  recordBalancePayment = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.payables.recordBalancePayment(req.user!, req.params.requestId, req.body),
      201,
    );

  /** Everything Loadsmart holds on one load. */
  // Money as the caller's team may see it: Tracking gets carrier money only, CS none.
  loadDetail = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      redactMoney(await this.settlement.loadDetail(req.params.loadId), moneyVisibility(req.user!)),
    );
  // The carrier advance and balance with their UTR and payment advice — Tracking passes it on.
  partnerPaymentsOfLoad = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(res, await this.tracking.partnerPaymentsOf(actorOf(req), req.params.loadId));

  // --- Receivables (AR): tickets, payments, invoices, original POD to the shipper ---
  arQueue = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.queue(req.user!, req.validatedQuery as ArQueueQuery));
  arDetail = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.detail(req.user!, req.params.ticketId));
  arActivity = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.activity(req.params.ticketId));
  arClaim = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.claim(req.user!.id, req.params.ticketId));
  arRelease = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.release(req.user!, req.params.ticketId));
  arReassign = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.reassign(req.user!, req.params.ticketId, req.body.ownerId));
  arMove = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.move(req.user!, req.params.ticketId, req.body.ownerId));
  arAddFollowUp = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.addFollowUp(req.user!, req.params.ticketId, req.body), 201);
  arAdvanceRequest = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.ar.logAdvanceRequest(req.user!, req.params.ticketId, req.body),
      201,
    );
  arAddReminder = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.addReminder(req.user!, req.params.ticketId, req.body), 201);
  arUpdateReminder = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.ar.updateReminder(req.user!, req.params.ticketId, req.params.reminderId, req.body),
    );
  arDeleteReminder = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.ar.deleteReminder(req.user!, req.params.ticketId, req.params.reminderId),
    );
  arShipperBilling = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.ar.updateShipperBilling(req.user!.id, req.params.tenantId, req.body),
    );
  arCombinedDetail = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.arInvoicing.combinedDetail(req.user!, req.params.combinedId));
  arCombinedRemove = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arInvoicing.removeFromCombined(
        req.user!,
        req.params.combinedId,
        req.params.ticketId,
      ),
    );
  arCombinedCancel = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.arInvoicing.cancelCombined(req.user!, req.params.combinedId));
  arCombinedSummary = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arInvoicing.attachCombinedSummary(
        req.user!,
        req.params.combinedId,
        req.body.fileKey,
      ),
    );
  arInvoiceReceipt = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arInvoicing.recordInvoiceReceipt(
        req.user!,
        req.params.ticketId,
        req.body.receiptDate,
      ),
    );
  arConsignee = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.setConsigneeContact(req.user!, req.params.ticketId, req.body));
  arRecordPayment = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arPayments.recordPayment(req.user!, req.params.ticketId, req.body),
      201,
    );
  arClose = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.arPayments.close(req.user!, req.params.ticketId, req.body));
  arWriteOff = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.arPayments.writeOff(req.user!, req.params.ticketId, req.body));
  arReopen = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.arPayments.reopen(req.user!, req.params.ticketId, req.body));
  arEditPayment = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arPayments.editPayment(req.user!, req.params.paymentId, req.body),
    );
  arChequeCleared = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arPayments.chequeCleared(req.user!, req.params.paymentId, req.body),
    );
  arChequeBounced = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arPayments.chequeBounced(req.user!, req.params.paymentId, req.body),
    );
  arUploadInvoice = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arInvoicing.uploadInvoice(req.user!, req.params.ticketId, req.body),
      201,
    );
  arInvoiceAddresses = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arInvoicing.updateBillingAddresses(req.user!, req.params.ticketId, req.body),
    );
  arSendInvoice = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.arInvoicing.sendInvoice(req.user!, req.params.ticketId));
  arReissueInvoice = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arInvoicing.cancelAndReissue(req.user!, req.params.ticketId, req.body),
      201,
    );
  arCreateCombined = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.arInvoicing.createCombined(req.user!, req.body), 201);
  arSendCombined = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.arInvoicing.sendCombined(req.user!, req.params.combinedId));
  arCombinedPayment = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arPayments.recordCombinedPayment(req.user!, req.params.combinedId, req.body),
      201,
    );
  arSendOriginalPod = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.arInvoicing.sendOriginalPod(req.user!, req.body), 201);
  arUpdatePodDispatch = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arInvoicing.updateOriginalPodDispatch(req.user!, req.params.ticketId, req.body),
    );
  arPodReceived = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(
      req,
      res,
      await this.arInvoicing.markReceivedByShipper(req.user!, req.params.ticketId, req.body),
    );
  arShippers = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.shippers(req.user!));
  arShipper = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.shipperDetail(req.user!, req.params.tenantId));
  arInvoiceTracker = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.invoiceTracker(req.user!));
  arPodTracker = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.originalPodTracker(req.user!));
  arSearch = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    this.out(req, res, await this.ar.search(req.user!, (req.validatedQuery as { q: string }).q));
  arInvoiceSheet = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const { fileName, buffer } = await this.arInvoicing.invoiceSheet(
      req.user!,
      req.params.ticketId,
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  };
  arCombinedSheet = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const { fileName, buffer } = await this.arInvoicing.combinedSummarySheet(
      req.user!,
      req.params.combinedId,
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  };
  arInvoiceSheets = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const { fileName, buffer } = await this.arInvoicing.invoiceSheets(
      req.user!,
      req.body.ticketIds,
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  };
}

/** The shipper's side of a Loadsmart load, on /v1/loads. */
export class LoadsmartShipperController {
  constructor(
    private readonly service: LsShipperService,
    private readonly receivables: LsReceivablesService,
    private readonly placementOffer?: LsPlacementOfferService,
    private readonly placementBidding?: LsPlacementBiddingService,
  ) {}

  /** LS_N_0138 in the app: Placed elsewhere, or Still need it with a new reporting time. */
  answerNoTruck = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const tenantId = requireTenantId(req);
    const body = req.body as { answer: 'placed_elsewhere' | 'still_need_it'; reportingAt?: Date };
    respond(
      res,
      body.answer === 'placed_elsewhere'
        ? {
            outcome: await this.placementBidding!.placedElsewhere(
              tenantId,
              req.params.loadId,
              req.user!.id,
            ),
          }
        : await this.placementBidding!.stillNeedIt(
            tenantId,
            req.params.loadId,
            req.user!.id,
            new Date(body.reportingAt!),
          ),
    );
  };

  /** The load page's Loadsmart prompts: the call-rate card and the No truck yet question. */
  placementPrompts = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.placementBidding!.shipperPrompts(requireTenantId(req), req.params.loadId),
    );

  /** LS_N_0137 in the app: "Not confirmed by me" on a rate agreed on a call. */
  disputeCallRate = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(res, {
      outcome: await this.placementOffer!.disputeCallRate(
        requireTenantId(req),
        req.params.loadId,
        req.user!.id,
      ),
    });

  listCharges = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.service.listCharges(requireTenantId(req), req.params.loadId, req.user!.role),
    );
  decideCharges = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.service.decideCharges(
        requireTenantId(req),
        req.user!.id,
        req.params.loadId,
        req.body.decisions,
        req.user!.role,
      ),
    );
  decideCharge = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.service.decideCharge(
        requireTenantId(req),
        req.user!.id,
        req.params.loadId,
        req.params.chargeId,
        req.body,
        req.user!.role,
      ),
    );
  addCharge = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.service.addCharge(requireTenantId(req), req.user!.id, req.params.loadId, req.body),
      201,
    );
  getClaim = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(res, await this.service.getClaim(requireTenantId(req), req.params.loadId));
  /** LS_N_0089 — the shipper accepts CS's resolution: the claim closes and the deduction posts. */
  acceptResolution = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.service.acceptClaimResolution(
        requireTenantId(req),
        req.user!.id,
        req.params.loadId,
      ),
    );
  /** LS_N_0092 — the shipper marks the original POD Loadsmart sent them received. */
  markOriginalPodReceived = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.service.markOriginalPodReceived(
        requireTenantId(req),
        req.user!.id,
        req.params.loadId,
      ),
    );
  claimValue = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.service.addClaimValue(
        requireTenantId(req),
        req.user!.id,
        req.params.loadId,
        req.body,
        req.user!.role,
      ),
    );
  invoice = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.service.getInvoice(requireTenantId(req), req.user!.role, req.params.loadId),
    );
  /** The shipper's "Generate invoice" on a delivered Loadsmart load: the same issue as Receivables'
   *  (same checks — POD approved, no charge waiting, GSTIN on file — and Delivered → Invoice
   *  generated), run for the shipper's own load only. */
  generateOwnInvoice = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    await this.service.assertOwnLoadsmartLoad(requireTenantId(req), req.params.loadId);
    respond(res, await this.receivables.issue(actorOf(req), req.params.loadId));
  };
  documentsBundle = async (req: Request<LoadsmartRouteParams>, res: Response) =>
    respond(
      res,
      await this.service.documentsBundle(requireTenantId(req), req.user!.role, req.params.loadId),
    );
  documentsZip = async (req: Request<LoadsmartRouteParams>, res: Response) => {
    const { fileName, buffer } = await this.service.documentsZip(
      requireTenantId(req),
      req.user!.role,
      req.params.loadId,
    );
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  };
}
