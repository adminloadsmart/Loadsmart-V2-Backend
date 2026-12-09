import { LoadingArrivalService } from '../arrival/loading-arrival.service';
import { Request, Response } from 'express';
import {
  AddTransporterChargeInput,
  LoadChargeService,
  UpdateTransporterChargeInput,
} from '../money/load-charge.service';
import { respond } from '../../../shared/responses/respond';
import { requireTenantId } from '../../../shared/middleware/require-tenant.middleware';
import { RequisitionService } from '../requisitions/requisition.service';
import { DispatchPlanningService } from '../dispatch-planning/dispatch-planning.service';
import { LoadService } from './load.service';
import { LoadPaymentService } from '../payments/load-payment.service';
import { LoadActivityService } from '../activity/load-activity.service';
import {
  CreateRequisitionInput,
  ListRequisitionsInput,
  RequisitionParams,
} from '../utils/requisition.interface';
import { ListVehiclesInput } from '../../masters/vehicle/vehicle.interface';
import { PlanDispatchInput } from '../utils/dispatch-planning.interface';
import {
  AssignLoadInput,
  ConfirmLoadingInput,
  ListLiveLoadsInput,
  ListLoadsInput,
  LoadDocumentParams,
  LoadParams,
  UnloadingDetailsInput,
  TransporterInvoiceInput,
  ReviewPodInput,
  SetLoadingContactInput,
  SetLoadingPointInput,
  SettleDeliveryIssueInput,
  UpdateLoadStatusInput,
  UploadPodInput,
} from '../utils/load.interface';
import {
  RecordAdvanceInput,
  RecordBalanceInput,
  UpdatePaymentInput,
} from '../utils/load-payment.interface';

export class LoadsController {
  constructor(
    private readonly requisitionService: RequisitionService,
    private readonly dispatchPlanningService: DispatchPlanningService,
    private readonly loadService: LoadService,
    private readonly loadPaymentService: LoadPaymentService,
    private readonly loadActivityService: LoadActivityService,
    private readonly loadChargeService: LoadChargeService,
    private readonly loadingArrivalService: LoadingArrivalService,
  ) {}

  // --- Requisitions ---

  createRequisition = async (req: Request, res: Response) => {
    const requisition = await this.requisitionService.create(
      requireTenantId(req),
      req.user!.id,
      req.body as CreateRequisitionInput,
    );
    respond(res, requisition, 201);
  };

  listRequisitions = async (req: Request, res: Response) => {
    const requisitions = await this.requisitionService.list(
      requireTenantId(req),
      req.validatedQuery as ListRequisitionsInput,
    );
    respond(res, requisitions);
  };

  getRequisition = async (req: Request<RequisitionParams>, res: Response) => {
    const result = await this.requisitionService.get(
      requireTenantId(req),
      req.params.requisitionId,
    );
    respond(res, result);
  };

  closeRequisition = async (req: Request<RequisitionParams>, res: Response) => {
    const requisition = await this.requisitionService.close(
      requireTenantId(req),
      req.user!.id,
      req.params.requisitionId,
      (req.body as { reason: string }).reason,
    );
    respond(res, requisition);
  };

  deleteRequisition = async (req: Request<RequisitionParams>, res: Response) => {
    await this.requisitionService.delete(
      requireTenantId(req),
      req.user!.id,
      req.params.requisitionId,
    );
    respond(res, { success: true });
  };

  // --- Dispatch Planning ---

  planDispatch = async (req: Request<RequisitionParams>, res: Response) => {
    const result = await this.dispatchPlanningService.planDispatch(
      requireTenantId(req),
      req.user!.id,
      req.params.requisitionId,
      req.body as PlanDispatchInput,
    );
    respond(res, result, 201);
  };

  listAvailableVehicles = async (req: Request<RequisitionParams>, res: Response) => {
    const result = await this.dispatchPlanningService.listAvailableVehicles(
      requireTenantId(req),
      req.params.requisitionId,
      req.validatedQuery as ListVehiclesInput,
    );
    respond(res, result);
  };

  // --- Loads ---

  listLoads = async (req: Request, res: Response) => {
    const loads = await this.loadService.list(
      requireTenantId(req),
      req.validatedQuery as ListLoadsInput,
      req.locale,
    );
    respond(res, loads);
  };

  listLiveLoads = async (req: Request, res: Response) => {
    const result = await this.loadService.listLive(
      requireTenantId(req),
      req.validatedQuery as ListLiveLoadsInput,
      req.locale,
    );
    respond(res, result);
  };

  getLoad = async (req: Request<LoadParams>, res: Response) => {
    const result = await this.loadService.get(
      requireTenantId(req),
      req.user!.role,
      req.params.loadId,
      undefined,
      req.locale,
    );
    respond(res, result);
  };

  assignLoad = async (req: Request<LoadParams>, res: Response) => {
    const result = await this.loadService.assign(
      requireTenantId(req),
      req.user!.id,
      req.params.loadId,
      req.body as AssignLoadInput,
    );
    respond(res, result);
  };

  confirmLoading = async (req: Request<LoadParams>, res: Response) => {
    const load = await this.loadService.confirmLoading(
      requireTenantId(req),
      req.user!.id,
      req.user!.role,
      req.params.loadId,
      req.body as ConfirmLoadingInput,
    );
    respond(res, load);
  };

  // Plain document attach/replace — no status-transition semantics, usable any time before
  // closed. See LoadService.updateDocuments.
  updateDocuments = async (req: Request<LoadParams>, res: Response) => {
    const load = await this.loadService.updateDocuments(
      requireTenantId(req),
      req.user!.id,
      req.user!.role,
      req.params.loadId,
      req.body as ConfirmLoadingInput,
    );
    respond(res, load);
  };

  // Delete one loading paper. See LoadService.removeDocument.
  removeDocument = async (req: Request<LoadDocumentParams>, res: Response) => {
    const load = await this.loadService.removeDocument(
      requireTenantId(req),
      req.user!.id,
      req.params.loadId,
      req.params.docType,
    );
    respond(res, load);
  };

  updateLoadStatus = async (req: Request<LoadParams>, res: Response) => {
    const load = await this.loadService.updateStatus(
      requireTenantId(req),
      req.user!.id,
      req.params.loadId,
      (req.body as UpdateLoadStatusInput).toStatus,
    );
    respond(res, load);
  };

  releaseTruck = async (req: Request<LoadParams>, res: Response) => {
    const load = await this.loadService.releaseTruck(
      requireTenantId(req),
      req.user!.id,
      req.params.loadId,
    );
    respond(res, load);
  };

  /** LS_N_0074 Not reached — the arrival is flagged Disputed and Tracking is asked to call. */
  disputeArrival = async (req: Request<LoadParams>, res: Response) =>
    respond(
      res,
      await this.loadingArrivalService.disputeArrival(
        requireTenantId(req),
        req.user!.id,
        req.params.loadId,
      ),
    );

  /** LS_N_0074 Request e-LR — Loadsmart issues the LR instead of the shipper uploading one. */
  requestElr = async (req: Request<LoadParams>, res: Response) =>
    respond(
      res,
      await this.loadingArrivalService.requestElr(
        requireTenantId(req),
        req.user!.id,
        req.params.loadId,
      ),
    );

  uploadTransporterInvoice = async (req: Request<LoadParams>, res: Response) => {
    const load = await this.loadService.uploadTransporterInvoice(
      requireTenantId(req),
      req.user!.id,
      req.user!.role,
      req.params.loadId,
      req.body as TransporterInvoiceInput,
    );
    respond(res, load);
  };

  uploadPod = async (req: Request<LoadParams>, res: Response) => {
    const load = await this.loadService.uploadPod(
      requireTenantId(req),
      req.user!.id,
      req.user!.role,
      req.params.loadId,
      req.body as UploadPodInput,
    );
    respond(res, load);
  };

  reviewPod = async (req: Request<LoadParams>, res: Response) => {
    const load = await this.loadService.reviewPod(
      requireTenantId(req),
      req.user!.id,
      req.params.loadId,
      req.body as ReviewPodInput,
    );
    respond(res, load);
  };

  setUnloadingDetails = async (req: Request<LoadParams>, res: Response) =>
    respond(
      res,
      await this.loadService.setUnloadingDetails(
        requireTenantId(req),
        req.user!.id,
        req.params.loadId,
        req.body as UnloadingDetailsInput,
      ),
    );

  setLoadingContact = async (req: Request<LoadParams>, res: Response) => {
    const load = await this.loadService.setLoadingContact(
      requireTenantId(req),
      req.user!.id,
      req.params.loadId,
      req.body as SetLoadingContactInput,
      req.user!,
    );
    respond(res, load);
  };

  setLoadingPoint = async (req: Request<LoadParams>, res: Response) => {
    const load = await this.loadService.setLoadingPoint(
      requireTenantId(req),
      req.user!.id,
      req.params.loadId,
      req.body as SetLoadingPointInput,
    );
    respond(res, load);
  };

  settleDeliveryIssue = async (req: Request<LoadParams>, res: Response) => {
    const body = req.body as SettleDeliveryIssueInput;
    const load = await this.loadService.settleDeliveryIssue(
      requireTenantId(req),
      req.user!.id,
      req.params.loadId,
      body.note,
      false,
      { hasDeduction: body.hasDeduction, amount: body.deductionAmount },
      body.debitNoteFileKey
        ? { fileKey: body.debitNoteFileKey, actorRole: req.user!.role }
        : undefined,
    );
    respond(res, load);
  };

  markOriginalPodReceived = async (req: Request<LoadParams>, res: Response) =>
    respond(
      res,
      await this.loadService.markOriginalPodReceived(
        requireTenantId(req),
        req.user!.id,
        req.params.loadId,
      ),
    );

  listStageHistory = async (req: Request<LoadParams>, res: Response) =>
    respond(res, await this.loadService.stageHistory(requireTenantId(req), req.params.loadId));

  listLoadActivities = async (req: Request<LoadParams>, res: Response) => {
    const activities = await this.loadActivityService.listByLoad(
      requireTenantId(req),
      req.params.loadId,
    );
    respond(res, activities);
  };

  // Driver-app "Report An Issue" reports, staff read-only view — the driver-side POST lives on
  // driver-portal, not here (see driver-portal.controller.ts's reportMyIssue).
  resolveLoadIssue = async (req: Request<LoadParams & { issueId: string }>, res: Response) => {
    const issue = await this.loadService.resolveIssue(
      requireTenantId(req),
      req.user!.id,
      req.params.loadId,
      req.params.issueId,
    );
    respond(res, issue);
  };

  listLoadIssues = async (req: Request<LoadParams>, res: Response) => {
    const issues = await this.loadService.listIssues(requireTenantId(req), req.params.loadId);
    respond(res, issues);
  };

  // --- Payments ---

  nextAction = async (req: Request<LoadParams>, res: Response) =>
    respond(res, await this.loadPaymentService.nextAction(requireTenantId(req), req.params.loadId));
  moneySummary = async (req: Request<LoadParams>, res: Response) =>
    respond(res, await this.loadPaymentService.summary(requireTenantId(req), req.params.loadId));

  addTransporterCharge = async (req: Request<LoadParams>, res: Response) =>
    respond(
      res,
      await this.loadChargeService.add(
        requireTenantId(req),
        req.user!.id,
        req.user!.role,
        req.params.loadId,
        req.body as AddTransporterChargeInput,
      ),
      201,
    );

  moneyLedger = async (req: Request<LoadParams>, res: Response) =>
    respond(
      res,
      await this.loadPaymentService.ledger(requireTenantId(req), req.user!.role, req.params.loadId),
    );

  updateLoadPayment = async (req: Request<LoadParams & { paymentId: string }>, res: Response) =>
    respond(
      res,
      await this.loadPaymentService.updatePayment(
        requireTenantId(req),
        req.user!.id,
        req.user!.role,
        req.params.loadId,
        req.params.paymentId,
        req.body as UpdatePaymentInput,
      ),
    );

  updateTransporterCharge = async (
    req: Request<LoadParams & { chargeId: string }>,
    res: Response,
  ) =>
    respond(
      res,
      await this.loadChargeService.update(
        requireTenantId(req),
        req.user!.id,
        req.user!.role,
        req.params.loadId,
        req.params.chargeId,
        req.body as UpdateTransporterChargeInput,
      ),
    );

  recordAdvancePayment = async (req: Request<LoadParams>, res: Response) => {
    const payment = await this.loadPaymentService.recordAdvance(
      requireTenantId(req),
      req.user!.id,
      req.user!.role,
      req.params.loadId,
      req.body as RecordAdvanceInput,
    );
    respond(res, payment, 201);
  };

  recordBalancePayment = async (req: Request<LoadParams>, res: Response) => {
    const payment = await this.loadPaymentService.recordBalance(
      requireTenantId(req),
      req.user!.id,
      req.user!.role,
      req.params.loadId,
      req.body as RecordBalanceInput,
    );
    respond(res, payment, 201);
  };

  listLoadPayments = async (req: Request<LoadParams>, res: Response) => {
    const payments = await this.loadPaymentService.listByLoad(
      requireTenantId(req),
      req.params.loadId,
    );
    respond(res, payments);
  };
}
