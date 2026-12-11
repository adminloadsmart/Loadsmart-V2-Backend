import { createNewTripPushHook } from './alerts/new-trip-push';
import { PhotoRejectionNotifier } from './alerts/photo-not-accepted';
import { TripCancelledNotifier } from './alerts/trip-cancelled';
import { DeliveryPointNotifier } from './alerts/delivery-point';
import { LoadingArrivalService } from './arrival/loading-arrival.service';
import { PapersApprovedNotifier } from './alerts/papers-approved';
import { WhatsappResubmissionService } from './documents/whatsapp-resubmission.service';
import { OnRecordFirstDlClient } from './verification/on-record-licence.client';
import { LoadDispatchNotifier } from './load-posting/load-dispatch-notifier';
import { LoadCallRepository } from './calls/load-call.repository';
import { LoadCallService } from './calls/load-call.service';
import { LoadCallController } from './calls/load-call.controller';
import { BrokerRepository } from '../brokers/broker.repository';
import { BrokerService } from '../brokers/broker.service';
import { BrokerController } from '../brokers/broker.controller';
import { createBrokerRoutes } from '../brokers/broker.routes';
import { BrokerDetailRepository } from '../brokers/broker-detail.repository';
import { BrokerDetailService } from '../brokers/broker-detail.service';
import { BrokerDriverRepository } from '../brokers/broker-driver.repository';
import { BrokerDriverService } from '../brokers/broker-driver.service';
import { BrokerDriverController } from '../brokers/broker-driver.controller';
import {
  createLoadsmartLoadCallRoutes,
  createShipperLoadCallRoutes,
} from './calls/load-call.routes';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { StorageService } from '../storage/storage.service';
import { CustomerService } from '../customers/customer.service';
import { VehicleService } from '../masters/vehicle/vehicle.service';
import { TransporterService } from '../masters/transporter/transporter.service';
import { TruckTypeService } from '../masters/truck-type/truck-type.service';
import { LoadingPointService } from '../masters/loading-point/loading-point.service';
import { ProductService } from '../masters/product/product.service';

import { RequisitionRepository } from './requisitions/requisition.repository';
import { RequisitionService } from './requisitions/requisition.service';
import { CodeSequenceRepository } from './code-sequence/code-sequence.repository';
import { LoadRepository } from './core/load.repository';
import { LoadService } from './core/load.service';
import { LoadPaymentRepository } from './payments/load-payment.repository';
import { LoadPaymentService } from './payments/load-payment.service';
import { LoadIssueRepository } from './issues/load-issue.repository';
import { LoadActivityRepository } from './activity/load-activity.repository';
import { LoadActivityService } from './activity/load-activity.service';
import { LoadStageService } from './core/load-stage.service';
import { LoadStageHistoryRepository } from './core/load-stage-history.repository';
import { LoadDocumentRepository } from './documents/load-document.repository';
import { LoadDocumentService } from './documents/load-document.service';
import { LoadChargeService } from './money/load-charge.service';
import { TruckCancellationService } from './sourcing/truck-cancellation.service';
import { LoadCancelService } from './sourcing/load-cancel.service';
import { LoadDocumentController } from './documents/load-document.controller';
import { createLoadDocumentRoutes } from './documents/load-document.routes';
import { DispatchPlanningService } from './dispatch-planning/dispatch-planning.service';
import { LoadsController } from './core/loads.controller';
import { createLoadsProtectedRoutes } from './core/loads.routes';
import {
  LoadEventNotifier,
  NotificationTriggers,
  IssueReportedNotifier,
} from '../notifications/notifications.interface';
import { createLoadPostingModule } from './load-posting';
import { LoadPostingRepository } from './load-posting/load-posting.repository';
import { AssignmentComplianceService } from './compliance/assignment-compliance.service';
import { LoadEntity } from './entities/load.entity';
import { LoadStatus } from './utils/loads.types';
import { LoadBidRepository } from './bids/load-bid.repository';
import { LoadBidService } from './bids/load-bid.service';
import { LoadMemoRepository } from './memo/load-memo.repository';
import { effectiveMemoStatus, LoadMemoService } from './memo/load-memo.service';
import { LoadSourcingController } from './sourcing/load-sourcing.controller';
import { createLoadSourcingRoutes } from './sourcing/load-sourcing.routes';
import { ElrService } from './elr/elr.service';
import { createJobQueue } from '../../jobs/queue-registry';
import { LoadAlertScheduler, LOAD_REMINDERS_QUEUE } from './alerts/load-alert-scheduler';
import {
  createDriverTrackingReevaluator,
  createTrackingSourceHook,
  createDriverAccountMatcher,
  createDriverLicenceLookup,
} from './core/tracking-source.hook';
import { createLoadRemindersWorker } from './workers/load-reminders.worker';
import { MEMO_EXPIRY_JOB, MEMO_EXPIRY_JOB_ID_PREFIX } from './memo/load-memo.constants';
import { LoadVerificationRepository } from './verification/load-verification.repository';
import { LoadVerificationService } from './verification/load-verification.service';
import type { TrackingClient } from '../../adapters/tracking.client';
import { createSimConsentHook } from './core/sim-consent.hook';
import { DlVerificationClient } from '../../adapters/sarathi.client';
import { DriverTripNotifier } from './utils/load-alert.interface';
import { LoadStageHook } from './utils/load.interface';
import { LoadPostingHooks } from './load-posting/utils/load-posting.interface';
import { VehicleRegistryClient } from './utils/load-verification.interface';
import { SettingsReader } from '../settings/settings.types';
import type { BlacklistChecks } from '../blacklist/blacklist.types';

export function createLoadsModule(
  dataSource: DataSource,
  deps: {
    auditService: AuditService;
    authService: AuthService;
    storageService: StorageService;
    customerService: CustomerService;
    vehicleService: VehicleService;
    transporterService: TransporterService;
    truckTypeService: TruckTypeService;
    loadingPointService: LoadingPointService;
    productService: ProductService;
    // LS_N_0017 — built in composition-root.ts, which also hands it to the notification resolvers.
    assignmentComplianceService: AssignmentComplianceService;
    onIssueReported?: IssueReportedNotifier;
    onLoadEvent?: LoadEventNotifier;
    /** VAHAN (ULIP) and Sarathi lookups for the load-time truck and driver checks. */
    vehicleRegistry: VehicleRegistryClient;
    dlVerificationClient: DlVerificationClient;
    /** No-tracking alerts: shipper reminders through the catalog, E-POD reminders to the driver app. */
    notificationTriggers: NotificationTriggers;
    driverTripNotifier: DriverTripNotifier;
    /** Asks for the driver's SIM consent when the memo is accepted. */
    trackingClient: Pick<TrackingClient, 'requestSimConsent'>;
    /** Super Admin → Settings: every timer and threshold, per the version a load was posted under. */
    settings: SettingsReader;
    /** How a posted load reaches transporters (WhatsApp, from the messaging module); logs only when unset. */
    loadDispatchNotifier?: LoadDispatchNotifier;
  },
) {
  const loadActivityRepository = new LoadActivityRepository(dataSource);
  const loadActivityService = new LoadActivityService(loadActivityRepository, deps.authService);

  const requisitionRepository = new RequisitionRepository(dataSource);
  const loadRepository = new LoadRepository(dataSource);
  const loadPaymentRepository = new LoadPaymentRepository(dataSource);
  const loadIssueRepository = new LoadIssueRepository(dataSource);
  const codeSequenceRepository = new CodeSequenceRepository(dataSource);

  const requisitionService = new RequisitionService(
    dataSource,
    requisitionRepository,
    loadRepository,
    codeSequenceRepository,
    deps.customerService,
    deps.productService,
    deps.loadingPointService,
    deps.auditService,
  );

  // No-tracking alerts queued as a load enters a stage. Pickup time and drop ETA come from the
  // posting; a load planned from a requisition has neither, so it gets no arrival reminders.
  const loadBidRepository = new LoadBidRepository(dataSource);
  const remindersQueue = createJobQueue(LOAD_REMINDERS_QUEUE);
  const loadAlertScheduler = new LoadAlertScheduler(
    deps.notificationTriggers,
    remindersQueue,
    async (load) => {
      const posting = load.postingId
        ? await loadBidRepository.findPosting(load.tenantId, load.postingId)
        : null;
      return { pickupAt: posting?.pickupAt ?? null, dropDueAt: posting?.deliverByAt ?? null };
    },
  );

  // Everything that reacts to a stage move — the alert scheduler here, and the Loadsmart ops
  // module (built later, it pushes its own hook in composition-root.ts).
  // LS_N_0131 — the driver hears where to unload (push, else WhatsApp once messaging sets the
  // party notifier): on entering In-transit for unloading, and on every save of the details.
  const deliveryPointNotifier = new DeliveryPointNotifier(loadRepository, deps.driverTripNotifier);
  // LS_N_0130 — the driver may leave once Tracking approves the loading papers (Loaded).
  const papersApprovedNotifier = new PapersApprovedNotifier(
    loadRepository,
    deps.driverTripNotifier,
  );
  const stageHooks: LoadStageHook[] = [
    loadAlertScheduler.onStageEntered,
    // Saves loads.tracking_source when a truck is assigned.
    createTrackingSourceHook(dataSource, loadRepository),
    // Memo accepted: the driver's SIM consent is asked at once (needs the source saved above).
    createSimConsentHook(deps.trackingClient),
    // LS_N_0128 — "New trip" push to the driver app once the memo is accepted.
    createNewTripPushHook(loadRepository, deps.driverTripNotifier),
    deliveryPointNotifier.onStageEntered,
    papersApprovedNotifier.onStageEntered,
  ];
  const runStageHooks = async (load: LoadEntity, to: LoadStatus) => {
    for (const hook of stageHooks) {
      try {
        await hook(load, to);
      } catch (error) {
        console.warn(`[loads] stage hook failed for load ${load.id} at ${to}`, error);
      }
    }
  };
  const loadStageService = new LoadStageService(
    loadRepository,
    loadActivityService,
    deps.auditService,
    deps.vehicleService,
    new LoadStageHistoryRepository(dataSource),
    deps.onLoadEvent,
    runStageHooks,
  );

  // The documents register — every upload on a load goes through it.
  const loadDocumentService = new LoadDocumentService(
    new LoadDocumentRepository(dataSource),
    loadRepository,
    deps.storageService,
    loadActivityService,
    deps.auditService,
  );
  // LS_N_0129 — the driver is told a rejected paper or POD must be sent again (push, else
  // WhatsApp once messaging sets the party notifier), and a WhatsApp photo reply replaces it.
  const photoRejectionNotifier = new PhotoRejectionNotifier(
    loadRepository,
    deps.driverTripNotifier,
  );
  loadDocumentService.setRejectionNotifier(photoRejectionNotifier.onRejected);
  const whatsappResubmissionService = new WhatsappResubmissionService(
    loadRepository,
    new LoadDocumentRepository(dataSource),
    loadDocumentService,
    deps.storageService,
    loadActivityService,
    deps.onLoadEvent,
  );

  const loadService = new LoadService(
    loadRepository,
    deps.authService,
    loadPaymentRepository,
    loadIssueRepository,
    deps.transporterService,
    deps.storageService,
    loadActivityService,
    deps.auditService,
    loadStageService,
    deps.assignmentComplianceService,
    deps.driverTripNotifier,
    loadDocumentService,
    deps.onIssueReported,
    deps.onLoadEvent,
  );

  // Charges with proof on own-transporter and indent loads (money/).
  const loadChargeService = new LoadChargeService(
    dataSource,
    loadRepository,
    deps.storageService,
    loadDocumentService,
    loadActivityService,
    deps.auditService,
  );
  const loadPaymentService = new LoadPaymentService(
    loadPaymentRepository,
    loadRepository,
    deps.transporterService,
    loadActivityService,
    deps.auditService,
    loadStageService,
    loadChargeService,
    deps.storageService,
    loadDocumentService,
  );

  const dispatchPlanningService = new DispatchPlanningService(
    dataSource,
    requisitionRepository,
    loadRepository,
    codeSequenceRepository,
    deps.vehicleService,
    deps.truckTypeService,
    loadActivityService,
    deps.auditService,
    deps.driverTripNotifier,
    deps.assignmentComplianceService,
    new LoadPostingRepository(dataSource),
    deps.onLoadEvent,
    runStageHooks,
    (tenantId) => deps.authService.getFleetOwner(tenantId),
    (tenantId) => deps.authService.ownsFleet(tenantId),
  );

  // The e-LR — Loadsmart loads, issued by Loadsmart's Tracking team (loadsmart-ops).
  const elrService = new ElrService(
    dataSource,
    loadRepository,
    deps.storageService,
    loadActivityService,
    deps.auditService,
    loadDocumentService,
    loadStageService,
  );

  // LS_N_0074 — Not reached, Request e-LR and the papers form on a Loadsmart load at the loading point.
  const loadingArrivalService = new LoadingArrivalService(
    loadRepository,
    loadDocumentService,
    deps.storageService,
    loadActivityService,
  );
  const controller = new LoadsController(
    requisitionService,
    dispatchPlanningService,
    loadService,
    loadPaymentService,
    loadActivityService,
    loadChargeService,
    loadingArrivalService,
  );
  const protectedRouter = createLoadsProtectedRoutes(controller);
  protectedRouter.use(createLoadDocumentRoutes(new LoadDocumentController(loadDocumentService)));

  // Govt-portal checks of the truck and driver put on a load.
  const loadVerificationService = new LoadVerificationService(
    new LoadVerificationRepository(dataSource),
    deps.vehicleRegistry,
    // Like My Drivers: a licence already verified on our drivers is answered from the record.
    new OnRecordFirstDlClient(dataSource, deps.dlVerificationClient),
  );

  // Filled in by the Loadsmart ops module (composition-root.ts), which is built after this one:
  // every market posting, and every rejected indent, opens a Loadsmart sourcing.
  const postingHooks: LoadPostingHooks = {};

  // Sourcing — bids, indent acceptance, driver and load memo (market and indent loads).
  const loadMemoRepository = new LoadMemoRepository(dataSource);
  // The shipper's next action needs to know whether a memo is out for them.
  loadPaymentService.setMemoReader(async (tenantId, loadId) => {
    const memo = await loadMemoRepository.findLatest(tenantId, loadId);
    return !!memo && effectiveMemoStatus(memo, new Date()) === 'sent';
  });
  const loadBidService = new LoadBidService(
    loadBidRepository,
    loadRepository,
    deps.transporterService,
    loadStageService,
    loadActivityService,
    deps.auditService,
    loadVerificationService,
    postingHooks,
    deps.onLoadEvent,
  );
  const loadMemoService = new LoadMemoService(
    loadMemoRepository,
    loadBidRepository,
    loadRepository,
    loadActivityService,
    deps.auditService,
    loadVerificationService,
    deps.settings,
    loadStageService,
    deps.storageService,
    loadDocumentService,
  );
  // LS_N_0069 Reject memo: the award comes off through the bid service; every memo version is
  // also an in-app card (modules/notifications).
  loadMemoService.setAwardRelease((tenantId, actorId, loadId, actorType, cause) =>
    loadBidService.releaseAwardAfterMemoRejected(tenantId, actorId, loadId, actorType, cause),
  );
  if (deps.onLoadEvent) loadMemoService.setLoadEventNotifier(deps.onLoadEvent);
  // LS_N_0070: each memo version expires by a delayed job when its hour runs out.
  loadMemoService.setExpiryScheduler((job, delayMs) =>
    remindersQueue.enqueue(MEMO_EXPIRY_JOB, job, {
      delay: delayMs,
      jobId: `${MEMO_EXPIRY_JOB_ID_PREFIX}${job.memoId}`,
    }),
  );
  loadService.setAmountDueResolver(loadPaymentService.amountDueFor);
  loadService.setExpectedTotalResolver(loadPaymentService.expectedTotal);
  const matchDriverAccount = createDriverAccountMatcher(dataSource);
  loadService.setDriverAccountMatcher(matchDriverAccount);
  loadService.setDeliveryPointHook(deliveryPointNotifier.onDetailsSaved);
  loadMemoService.setDriverAccountMatcher(matchDriverAccount);
  elrService.setDriverAccountMatcher(matchDriverAccount);
  if (deps.onLoadEvent) elrService.setLoadEventNotifier(deps.onLoadEvent);
  loadMemoService.setDriverLicenceLookup(createDriverLicenceLookup(dataSource));
  const truckCancellationService = new TruckCancellationService(
    dataSource,
    loadRepository,
    loadStageService,
    loadActivityService,
    deps.settings,
  );
  const loadCancelService = new LoadCancelService(
    dataSource,
    loadRepository,
    loadStageService,
    loadBidRepository,
    loadMemoRepository,
    loadActivityService,
    deps.auditService,
    deps.settings,
  ); // LS_N_0133 — the driver hears of a load or truck cancel (push, else WhatsApp once messaging
  // sets the party notifier).
  const tripCancelledNotifier = new TripCancelledNotifier(loadRepository, deps.driverTripNotifier);
  loadCancelService.setTripCancelledHook(tripCancelledNotifier.onTripCancelled);
  truckCancellationService.setTripCancelledHook(tripCancelledNotifier.onTripCancelled);
  if (deps.onLoadEvent) truckCancellationService.setLoadEventNotifier(deps.onLoadEvent);

  protectedRouter.use(
    createLoadSourcingRoutes(
      new LoadSourcingController(
        loadBidService,
        loadMemoService,
        truckCancellationService,
        loadCancelService,
      ),
    ),
  );

  // Post a load (load-posting/) — mounted under /post (this router itself sits at /v1/loads, so the full path is /v1/loads/post)
  // (the routes above are all /requisitions/* or /loads/*).
  const loadPosting = createLoadPostingModule(dataSource, {
    auditService: deps.auditService,
    customerService: deps.customerService,
    transporterService: deps.transporterService,
    vehicleService: deps.vehicleService,
    loadRepository,
    codeSequenceRepository,
    loadActivityService,
    driverNotifier: deps.driverTripNotifier,
    truckTypeService: deps.truckTypeService,
    assignmentComplianceService: deps.assignmentComplianceService,
    settings: deps.settings,
    onLoadEvent: deps.onLoadEvent,
    onStageEntered: runStageHooks,
    hooks: postingHooks,
    fleetOwnerLookup: (tenantId) => deps.authService.getFleetOwner(tenantId),
    ownsFleetLookup: (tenantId) => deps.authService.ownsFleet(tenantId),
    notifier: deps.loadDispatchNotifier,
  });
  protectedRouter.use('/post', loadPosting.router);

  // Log a call (spec p.36) — the shipper's own team here; Loadsmart's teams via
  // loadCallOpsRouter at /loadsmart-ops (composition-root.ts).
  const loadCallService = new LoadCallService(
    new LoadCallRepository(dataSource),
    loadActivityService,
    deps.notificationTriggers,
  );
  const loadCallController = new LoadCallController(loadCallService);
  protectedRouter.use(createShipperLoadCallRoutes(loadCallController));

  // Masters → Drivers: the drivers brokers put on Loadsmart loads.
  const brokerDriverService = new BrokerDriverService(
    new BrokerDriverRepository(dataSource),
    deps.storageService,
    deps.auditService,
  );

  return {
    /** Hands the blacklist check to every step here that puts a truck or driver on a load, adds
     *  a driver or posts a load (composition-root.ts). */
    setBlacklist: (blacklist: BlacklistChecks) => {
      loadMemoService.setBlacklist(blacklist);
      loadBidService.setBlacklist(blacklist);
      brokerDriverService.setBlacklist(blacklist);
      loadPosting.postingService.setBlacklist(blacklist);
    },
    requisitionService,
    loadService,
    loadStageService,
    loadBidService,
    loadMemoService,
    truckCancellationService,
    loadVerificationService,
    loadPaymentService,
    loadActivityService,
    loadCallService,
    loadCallOpsRouter: createLoadsmartLoadCallRoutes(loadCallController),
    // The Brokers page and Masters → Drivers at /loadsmart-ops/brokers (composition-root.ts).
    brokerOpsRouter: createBrokerRoutes(
      new BrokerController(
        new BrokerService(new BrokerRepository(dataSource)),
        new BrokerDetailService(
          new BrokerDetailRepository(dataSource),
          deps.settings,
          deps.auditService,
        ),
      ),
      new BrokerDriverController(brokerDriverService),
    ),
    // Placement's "Verify truck and driver" keeps the drivers master in step (composition-root.ts).
    brokerDriverService,
    dispatchPlanningService,
    loadPosting,
    postingHooks,
    stageHooks,
    loadRepository,
    // A driver logging into the app moves their SIM/FASTag loads to driver_app (composition-root.ts).
    reevaluateDriverTracking: createDriverTrackingReevaluator(dataSource, loadRepository),
    elrService,
    loadCancelService,
    loadDocumentService,
    // LS_N_0129 — WhatsApp for the rejection (composition-root sets its party notifier) and the
    // driver's photo reply (the WhatsApp router).
    photoRejectionNotifier,
    tripCancelledNotifier,
    deliveryPointNotifier,
    papersApprovedNotifier,
    loadingArrivalService,
    whatsappResubmissionService,
    protectedRouter,
    loadRemindersWorker: createLoadRemindersWorker(loadRepository, deps.driverTripNotifier, (job) =>
      loadMemoService.expireIfDue(job),
    ),
  };
}
