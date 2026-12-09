import { Router } from 'express';
import { loadChargeValidators } from '../money/load-charge.validators';
import { asyncHandler } from '../../../shared/middleware/async-handler';
import { validate } from '../../../shared/middleware/validate.middleware';
import { requirePermission } from '../../../shared/middleware/require-permission.middleware';
import { requireTenant } from '../../../shared/middleware/require-tenant.middleware';
import {
  REQUISITIONS_MANAGE,
  DISPATCH_PLANNING_MANAGE,
  LOADS_DOCUMENTS_MANAGE,
  PAYMENTS_MANAGE,
} from '../../../shared/constants/permissions';
import { LoadsController } from './loads.controller';
import { requisitionValidators } from '../requisitions/requisition.validators';
import { dispatchPlanningValidators } from '../dispatch-planning/dispatch-planning.validators';
import { loadValidators } from './load.validators';
import { loadPaymentValidators } from '../payments/load-payment.validators';
import { loadIssueValidators } from '../issues/load-issue.validators';

export function createLoadsProtectedRoutes(controller: LoadsController): Router {
  const router = Router();

  // Tenant-owned resources only — no platform-scope caller has any business here, same as
  // masters.routes.ts.
  router.use(requireTenant);

  const canManageRequisitions = requirePermission(REQUISITIONS_MANAGE);
  const canManageDispatch = requirePermission(DISPATCH_PLANNING_MANAGE);
  const canManageDocuments = requirePermission(LOADS_DOCUMENTS_MANAGE);
  const canManagePayments = requirePermission(PAYMENTS_MANAGE);
  // Requisition reads — whoever raises them (sales_cs) or plans them (dispatch).
  const canSeeRequisitions = requirePermission(REQUISITIONS_MANAGE, DISPATCH_PLANNING_MANAGE);

  // --- Requisitions ---
  router.post(
    '/requisitions',
    canManageRequisitions,
    validate(requisitionValidators.create),
    asyncHandler(controller.createRequisition),
  );
  router.get(
    '/requisitions',
    canSeeRequisitions,
    validate(requisitionValidators.list),
    asyncHandler(controller.listRequisitions),
  );
  router.get(
    '/requisitions/:requisitionId',
    canSeeRequisitions,
    validate(requisitionValidators.get),
    asyncHandler(controller.getRequisition),
  );
  router.patch(
    '/requisitions/:requisitionId/close',
    canManageRequisitions,
    validate(requisitionValidators.close),
    asyncHandler(controller.closeRequisition),
  );
  // Hard delete — only while zero loads exist against the requisition (undoes a mistaken
  // create); once one does, close it instead.
  router.delete(
    '/requisitions/:requisitionId',
    canManageRequisitions,
    validate(requisitionValidators.delete),
    asyncHandler(controller.deleteRequisition),
  );

  // --- Dispatch Planning — splits a requisition into one Load per planned truck. ---
  router.post(
    '/requisitions/:requisitionId/dispatch-plan',
    canManageDispatch,
    validate(dispatchPlanningValidators.plan),
    asyncHandler(controller.planDispatch),
  );
  // Vehicle picker for the plan above — flags each vehicle with why it can't be assigned here.
  router.get(
    '/requisitions/:requisitionId/available-vehicles',
    canSeeRequisitions,
    validate(dispatchPlanningValidators.availableVehicles),
    asyncHandler(controller.listAvailableVehicles),
  );

  // --- Loads ---
  router.get('/loads', validate(loadValidators.list), asyncHandler(controller.listLoads));
  // Home Live Loads — registered before /loads/:loadId so "live" isn't read as a load id.
  router.get(
    '/loads/live',
    validate(loadValidators.listLive),
    asyncHandler(controller.listLiveLoads),
  );
  router.get('/loads/:loadId', validate(loadValidators.get), asyncHandler(controller.getLoad));
  router.get(
    '/loads/:loadId/stage-history',
    validate(loadValidators.getActivities),
    asyncHandler(controller.listStageHistory),
  );
  router.get(
    '/loads/:loadId/activities',
    validate(loadValidators.getActivities),
    asyncHandler(controller.listLoadActivities),
  );

  // Load Assignment — vehicle/driver (own-fleet) or freight terms (market).
  router.patch(
    '/loads/:loadId/assign',
    canManageDispatch,
    validate(loadValidators.assign),
    asyncHandler(controller.assignLoad),
  );

  // Loading & Documents and Tracking/E-POD — Ops.
  router.patch(
    '/loads/:loadId/confirm-loading',
    canManageDocuments,
    validate(loadValidators.confirmLoading),
    asyncHandler(controller.confirmLoading),
  );
  // Plain document attach/replace, decoupled from confirm-loading's status transition — usable
  // any time before the load is closed, e.g. to correct a document after loading was confirmed.
  router.patch(
    '/loads/:loadId/documents',
    canManageDocuments,
    validate(loadValidators.updateDocuments),
    asyncHandler(controller.updateDocuments),
  );
  // Delete an uploaded invoice / e-way bill / signed LR so the right one can be uploaded.
  router.delete(
    '/loads/:loadId/documents/:docType',
    canManageDocuments,
    validate(loadValidators.removeDocument),
    asyncHandler(controller.removeDocument),
  );
  router.patch(
    '/loads/:loadId/status',
    canManageDocuments,
    validate(loadValidators.updateStatus),
    asyncHandler(controller.updateLoadStatus),
  );
  // LS_N_0074 — Not reached, and Request e-LR, on a Loadsmart load at the loading point.
  router.post(
    '/loads/:loadId/arrival/dispute',
    canManageDocuments,
    validate(loadValidators.disputeArrival),
    asyncHandler(controller.disputeArrival),
  );
  router.post(
    '/loads/:loadId/elr-request',
    canManageDocuments,
    validate(loadValidators.requestElr),
    asyncHandler(controller.requestElr),
  );
  router.post(
    '/loads/:loadId/release-truck',
    canManageDocuments,
    validate(loadValidators.releaseTruck),
    asyncHandler(controller.releaseTruck),
  );
  router.patch(
    '/loads/:loadId/pod',
    canManageDocuments,
    validate(loadValidators.uploadPod),
    asyncHandler(controller.uploadPod),
  );
  // Staff accept/reject of a pending E-POD — see LoadService.reviewPod.
  router.patch(
    '/loads/:loadId/pod/review',
    canManageDocuments,
    validate(loadValidators.reviewPod),
    asyncHandler(controller.reviewPod),
  );
  // The load page's "Change contact" / "Change loading point" — this load only, until the truck
  // reaches the loading point.
  // Unloading details — the receiver or the appointment, before the truck reaches the drop.
  router.put(
    '/loads/:loadId/unloading-details',
    canManageDispatch,
    validate(loadValidators.unloadingDetails),
    asyncHandler(controller.setUnloadingDetails),
  );
  router.patch(
    '/loads/:loadId/loading-contact',
    canManageDispatch,
    validate(loadValidators.setLoadingContact),
    asyncHandler(controller.setLoadingContact),
  );
  router.patch(
    '/loads/:loadId/loading-point',
    canManageDispatch,
    validate(loadValidators.setLoadingPoint),
    asyncHandler(controller.setLoadingPoint),
  );
  // Delivered with issues -> Delivered without issues, once the damage/shortage/pilferage noted
  // on the POD is settled — see LoadService.settleDeliveryIssue.
  router.patch(
    '/loads/:loadId/delivery-issue/settle',
    canManageDocuments,
    validate(loadValidators.settleDeliveryIssue),
    asyncHandler(controller.settleDeliveryIssue),
  );
  // LS_N_0095: the shipper has the transporter's original POD (own transporter, Delivered).
  router.post(
    '/loads/:loadId/original-pod/received',
    canManageDocuments,
    validate(loadValidators.markOriginalPodReceived),
    asyncHandler(controller.markOriginalPodReceived),
  );

  // --- Payments — Accounts. ---
  router.post(
    '/loads/:loadId/payments/advance',
    canManagePayments,
    validate(loadPaymentValidators.recordAdvance),
    asyncHandler(controller.recordAdvancePayment),
  );
  // Where the load's money stands, and charges with proof (own transporter / indent).
  router.get(
    '/loads/:loadId/next-action',
    validate(loadPaymentValidators.summary),
    asyncHandler(controller.nextAction),
  );
  router.get(
    '/loads/:loadId/money',
    requirePermission(PAYMENTS_MANAGE, DISPATCH_PLANNING_MANAGE),
    validate(loadPaymentValidators.summary),
    asyncHandler(controller.moneySummary),
  );
  router.post(
    '/loads/:loadId/transporter-charges',
    canManagePayments,
    validate(loadChargeValidators.add),
    asyncHandler(controller.addTransporterCharge),
  );
  // U94: the money ledger — every payment and charge, retrievable and correctable.
  router.get(
    '/loads/:loadId/ledger',
    requirePermission(PAYMENTS_MANAGE, DISPATCH_PLANNING_MANAGE),
    validate(loadPaymentValidators.ledger),
    asyncHandler(controller.moneyLedger),
  );
  router.patch(
    '/loads/:loadId/payments/:paymentId',
    canManagePayments,
    validate(loadPaymentValidators.updatePayment),
    asyncHandler(controller.updateLoadPayment),
  );
  router.patch(
    '/loads/:loadId/transporter-charges/:chargeId',
    canManagePayments,
    validate(loadChargeValidators.update),
    asyncHandler(controller.updateTransporterCharge),
  );
  // Stage 11 (own transporter / indent): the transporter's invoice, before the balance.
  router.post(
    '/loads/:loadId/transporter-invoice',
    canManagePayments,
    validate(loadValidators.transporterInvoice),
    asyncHandler(controller.uploadTransporterInvoice),
  );
  router.post(
    '/loads/:loadId/payments/balance',
    canManagePayments,
    validate(loadPaymentValidators.recordBalance),
    asyncHandler(controller.recordBalancePayment),
  );
  router.get(
    '/loads/:loadId/payments',
    canManagePayments,
    validate(loadPaymentValidators.list),
    asyncHandler(controller.listLoadPayments),
  );

  // Driver-app "Report An Issue" reports — read-only here; the driver-side POST lives on
  // driver-portal (self-service, no :driverId param), not this staff-facing router.
  router.get(
    '/loads/:loadId/issues',
    validate(loadIssueValidators.list),
    asyncHandler(controller.listLoadIssues),
  );
  // Staff releases a trip held by a driver-reported accident/breakdown.
  router.patch(
    '/loads/:loadId/issues/:issueId/resolve',
    canManageDispatch,
    validate(loadIssueValidators.resolve),
    asyncHandler(controller.resolveLoadIssue),
  );

  return router;
}
