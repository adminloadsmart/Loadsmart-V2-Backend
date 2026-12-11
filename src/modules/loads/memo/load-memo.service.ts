import { ConflictError, NotFoundError, rethrow, ValidationError } from '../../../shared/errors';
import { AuditService } from '../../audit/audit.service';
import { LoadActivityService } from '../activity/load-activity.service';
import { LoadRepository } from '../core/load.repository';
import { LoadEntity } from '../entities/load.entity';
import { LoadBidRepository } from '../bids/load-bid.repository';
import { SettingsReader } from '../../settings/settings.types';
import { MemoStatus } from '../utils/loads.types';
import { humanizeStatus } from '../../../shared/utils/humanize';
import { LoadMemoEntity } from './load-memo.entity';
import { LoadMemoRepository } from './load-memo.repository';
import { LoadVerificationService } from '../verification/load-verification.service';
import {
  AcceptMemoInput,
  LoadingContact,
  MemoAwardRelease,
  MemoExpiryJob,
  MemoExpiryScheduler,
  MemoResendRequestedHook,
  TruckReplacedHook,
  DetailsReminder,
  MemoResendRequestResult,
  MemoView,
  NameDriverInput,
  NameDriverOptions,
  NameDriverRefusalDetails,
  NameDriverResult,
  TruckAvailabilityResult,
  RejectMemoInput,
} from '../utils/load-memo.interface';
import { MEMO_EXPIRY_JOB_GRACE_MS, NAME_DRIVER_REFUSALS } from './load-memo.constants';
import {
  LoadChecksView,
  ManualDriverCheckInput,
  ManualTruckCheckInput,
} from '../utils/load-verification.interface';
import { LoadStageService } from '../core/load-stage.service';
import { isLoadsmartLoad } from '../utils/load-stages';
import { StorageService } from '../../storage/storage.service';
import { LoadDocumentService } from '../documents/load-document.service';
import { buildMemoPdfContent, renderMemoPdf } from './memo-pdf';
import { FailedCheck, LoadPartyNotifier } from '../utils/load-party-notifier.interface';
import type { LoadEventNotifier } from '../../notifications/notifications.interface';
import type {
  DriverAccountMatcher,
  DriverLicenceLookup,
  DriverOnRecord,
} from '../core/tracking-source.hook';
import type { BlacklistChecks } from '../../blacklist/blacklist.types';
import { truckTypeDisplayLabel } from '../../masters/transporter/transporter-truck.constants';

/** A sent memo past its hour is expired, whatever the row still says. */
export function effectiveMemoStatus(memo: LoadMemoEntity, now: Date): MemoStatus {
  return memo.status === 'sent' && memo.expiresAt <= now ? 'expired' : memo.status;
}

/**
 * The load memo on market and indent loads. Once a bid is awarded (the load stays at Bids
 * received), the transporter names the driver; the truck is checked on VAHAN and the licence on
 * Sarathi, and "the memo goes only when every detail is in and every check passes". Each memo is a
 * version (LM-<load>-v1, v2…) with its own PDF; a changed truck or driver, or a resend, is the next
 * version and supersedes the open one. It expires per the load's settings. The shipper accepts it —
 * or, on a Loadsmart load, Placement confirms it after a call — and that is the trigger into Truck
 * assigned (stage-rules.ts `memo_accepted`); the accepted PDF goes into the documents register.
 */
export class LoadMemoService {
  constructor(
    private readonly memoRepository: LoadMemoRepository,
    private readonly bidRepository: LoadBidRepository,
    private readonly loadRepository: LoadRepository,
    private readonly loadActivityService: LoadActivityService,
    private readonly auditService: AuditService,
    private readonly verification: LoadVerificationService,
    /** Memo expiry, from the settings version the load was posted under. */
    private readonly settings: SettingsReader,
    private readonly stageService: LoadStageService,
    private readonly storageService: StorageService,
    private readonly documents: LoadDocumentService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private notifyParties?: LoadPartyNotifier;

  /** The driver account behind a mobile number, so a named market / indent driver who has the app
   *  is tracked by it (tracking-source.hook.ts createDriverAccountMatcher). */
  private matchDriverAccount?: DriverAccountMatcher;

  setDriverAccountMatcher(matcher: DriverAccountMatcher): void {
    this.matchDriverAccount = matcher;
  }

  /** Super Admin → Blacklist: a matching truck or driver is refused wherever one is put on a load. */
  private blacklist?: BlacklistChecks;

  setBlacklist(blacklist: BlacklistChecks): void {
    this.blacklist = blacklist;
  }

  /** Loadsmart ops: refuses a Loadsmart load whose placed broker has since been blacklisted. */
  private assertCarrierClear?: (load: LoadEntity) => Promise<void>;

  setCarrierCheck(check: (load: LoadEntity) => Promise<void>): void {
    this.assertCarrierClear = check;
  }

  /** Blacklisting is allowed until Truck assigned, so what is already on the load is checked
   *  again before its memo goes out or is accepted. */
  private async assertStillClear(load: LoadEntity): Promise<void> {
    await this.assertNotBlacklisted(load, load.vehicleNumber, {
      licenceNumber: load.driverLicenceNumber,
      mobile: load.driverNumber,
      name: load.driverName,
    });
    if (isLoadsmartLoad(load)) await this.assertCarrierClear?.(load);
  }

  private async assertNotBlacklisted(
    load: LoadEntity,
    vehicleNumber: string | null | undefined,
    driver?: { licenceNumber?: string | null; mobile?: string | null; name?: string | null },
  ): Promise<void> {
    if (vehicleNumber) {
      await this.blacklist?.assertClear(
        'truck',
        { vehicles: [vehicleNumber] },
        { step: 'truck', note: `Offered for load ${load.code}`, loadId: load.id },
      );
    }
    if (driver?.licenceNumber || driver?.mobile) {
      await this.blacklist?.assertClear(
        'driver',
        { dlNo: driver.licenceNumber, phones: [driver.mobile] },
        {
          step: 'driver',
          note: `Named${driver.name ? ` as ${driver.name}` : ''} on load ${load.code}`,
          loadId: load.id,
        },
      );
    }
  }

  /** The driver already on file by licence or mobile (tracking-source.hook.ts
   *  createDriverLicenceLookup) — naming that driver uses the record's name, mobile and DOB. */
  private findDriver?: DriverLicenceLookup;

  setDriverLicenceLookup(lookup: DriverLicenceLookup): void {
    this.findDriver = lookup;
  }

  /**
   * The driver on file for this licence or mobile — one person per driver, so the memo never
   * names a second "driver" for someone we already know. Licence first; else the mobile's owner,
   * unless a different licence is on file for them. A licence and a mobile that belong to two
   * different drivers, or a mobile whose owner has another licence, is a conflict to fix.
   */
  async resolveDriverOnRecord(
    licenceNumber: string | null | undefined,
    mobile: string | null | undefined,
  ): Promise<{ driver: DriverOnRecord | null; conflict: string | null }> {
    const licence = licenceNumber?.replace(/[\s-]+/g, '').toUpperCase() || null;
    const [byLicence, byMobile] = await Promise.all([
      licence ? (this.findDriver?.byLicence(licence) ?? null) : null,
      mobile ? (this.findDriver?.byMobile(mobile) ?? null) : null,
    ]);
    if (byLicence && byMobile && byLicence.id !== byMobile.id) {
      return {
        driver: null,
        conflict:
          `Licence ${licence} belongs to ${byLicence.fullName}` +
          `${byLicence.mobile ? ` (${byLicence.mobile})` : ''}, but mobile ${mobile} belongs to ` +
          `${byMobile.fullName}. Check which driver is on this truck.`,
      };
    }
    if (byLicence) return { driver: byLicence, conflict: null };
    if (byMobile && licence && byMobile.licenceNumber && byMobile.licenceNumber !== licence) {
      return {
        driver: null,
        conflict:
          `Mobile ${mobile} belongs to ${byMobile.fullName}, whose licence on file is ` +
          `${byMobile.licenceNumber}. Enter that licence, or a different mobile for this driver.`,
      };
    }
    return { driver: byMobile, conflict: null };
  }

  /** Told after every memo version is sent (the shipper gets it on WhatsApp — modules/messaging). */
  setPartyNotifier(notifier: LoadPartyNotifier): void {
    this.notifyParties = notifier;
  }

  /** LS_N_0069 in app: every memo version is a card to the shipper account (modules/notifications). */
  private onLoadEvent?: LoadEventNotifier;

  setLoadEventNotifier(notifier: LoadEventNotifier): void {
    this.onLoadEvent = notifier;
  }

  /** Takes the award off the load after a rejected memo (LoadBidService). */
  private releaseAward?: MemoAwardRelease;

  /** Queues the job that expires each memo version when its hour runs out (LS_N_0070). */
  private scheduleExpiry?: MemoExpiryScheduler;

  setExpiryScheduler(scheduler: MemoExpiryScheduler): void {
    this.scheduleExpiry = scheduler;
  }

  /** Placement's console task when the shipper asks for a new memo on a Loadsmart load. */
  private onResendRequested?: MemoResendRequestedHook;

  setResendRequestedHook(hook: MemoResendRequestedHook): void {
    this.onResendRequested = hook;
  }

  /** Sends BID-T9 on the shipper's Remind (modules/messaging). */
  private detailsReminder?: DetailsReminder;

  setDetailsReminder(reminder: DetailsReminder): void {
    this.detailsReminder = reminder;
  }

  /** BID-T9 Remind: refused when it went under 10 minutes ago, nothing is missing, or the load
   *  isn't waiting for its transporter's truck and driver details. */
  async remindDetails(tenantId: string, _actorId: string, loadId: string): Promise<void> {
    try {
      await this.assertMemoLoad(tenantId, loadId);
      if (!this.detailsReminder) throw new ConflictError('WhatsApp reminders are not set up');
      const result = await this.detailsReminder(tenantId, loadId);
      if (result === 'too_soon') {
        throw new ConflictError('A reminder went less than 10 minutes ago — try again shortly');
      }
      if (result === 'complete') {
        throw new ConflictError('The truck and driver details are all in');
      }
      if (result === 'closed') {
        throw new ConflictError("This load isn't waiting for its transporter's details");
      }
    } catch (error) {
      rethrow(error, 'Failed to send the reminder');
    }
  }

  /** Placement's won bid row follows a truck replaced on WhatsApp (LS_N_0108, Loadsmart load). */
  private onTruckReplaced?: TruckReplacedHook;

  setTruckReplacedHook(hook: TruckReplacedHook): void {
    this.onTruckReplaced = hook;
  }

  setAwardRelease(release: MemoAwardRelease): void {
    this.releaseAward = release;
  }

  /** The truck (checked now if it never was) and driver checks the memo waits on. */
  private async checksFor(load: LoadEntity): Promise<LoadChecksView> {
    await this.verification.ensureTruckChecked(load.tenantId, load);
    return this.verification.checksForLoad(load.tenantId, load);
  }

  private static failureSummary(checks: LoadChecksView): string {
    return checks.blockers.join('; ');
  }

  /** What the memo still waits on beyond the checks: the driver named. Null when it can go. On a
   *  Loadsmart load Placement then presses Send load memo (autoSendPlan). */
  private static memoHold(load: LoadEntity): string | null {
    if (!load.driverName || !load.driverNumber) return 'Name the driver first';
    return null;
  }

  /** Placement console v2: on a Loadsmart load the memo goes when Placement presses Send load
   *  memo, never by itself — except a new version of a memo already out (a truck or driver
   *  change), which keeps that memo's expiry ("the expiry does not restart"). Other loads keep
   *  sending as soon as every check passes. */
  private async autoSendPlan(load: LoadEntity): Promise<{ send: boolean; keepExpiresAt?: Date }> {
    if (!isLoadsmartLoad(load)) return { send: true };
    const latest = await this.memoRepository.findLatest(load.tenantId, load.id);
    if (latest && effectiveMemoStatus(latest, this.now()) === 'sent') {
      return { send: true, keepExpiresAt: latest.expiresAt };
    }
    return { send: false };
  }

  private async assertMemoLoad(tenantId: string, loadId: string): Promise<LoadEntity> {
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (!load) throw new NotFoundError(`Load ${loadId} not found`);
    if (load.postingType === 'own_fleet') {
      throw new ConflictError('Own-fleet trips have no load memo');
    }
    // The memo follows the award, at Bids received; accepting it moves the load to Truck assigned.
    if (load.status !== 'bids_received' || (!load.route && !load.awardedParty)) {
      throw new ConflictError('The load memo goes out once a bid is awarded, before the trip');
    }
    if (load.memoAcceptedAt) throw new ConflictError('The load memo is already accepted');
    return load;
  }

  private toView(memo: LoadMemoEntity, now: Date): MemoView {
    const { load: _load, ...rest } = memo;
    return { ...rest, status: effectiveMemoStatus(memo, now) };
  }

  /**
   * A truck or driver already on a live trip (Assignment → Reached unloading) can't be named on
   * this load — checked in EVERY tenant, since a market truck and its driver work for many
   * shippers, and every time (also for a truck that came with the bid). The other load's code is
   * only named when it is in the same tenant: codes repeat across tenants, and another shipper's
   * load is not ours to show.
   */
  private async assertTruckAndDriverFree(
    load: LoadEntity,
    vehicleNumber: string,
    driver: { licenceNumber: string; mobile: string; name: string },
    /** The sender is waiting for an answer: LS_N_0108B goes even if it went before. */
    answering = false,
  ): Promise<void> {
    await this.assertNotBlacklisted(load, vehicleNumber, driver);
    const [truckClash, driverClash] = await Promise.all([
      this.loadRepository.findOnRoadByVehicleNumberAnyTenant(vehicleNumber, load.id),
      this.loadRepository.findOnRoadByDriverAnyTenant(driver, load.id),
    ]);
    if (truckClash) throw this.truckInUseError(load, vehicleNumber, truckClash);
    if (driverClash) {
      const { text, details } = this.clashWhere(load, driverClash);
      // LS_N_0108B — a driver busy on another trip can't be used: whoever sent the driver is told
      // on WhatsApp like for a failed Sarathi check, whoever entered it.
      await this.notifyParties?.({
        kind: 'check_failed',
        tenantId: load.tenantId,
        loadId: load.id,
        failures: [
          {
            kind: 'driver',
            item: `driver ${driver.name}`,
            issue: `${driver.name} is already ${text}`,
            vehicleNumber,
            driverName: driver.name,
            ...(answering ? { requested: true } : {}),
          },
        ],
      });
      throw new ConflictError(
        `Driver ${driver.name} (${driver.mobile}) is already ${text}. Name a different driver — the same driver can't be on two trips at once.`,
        {
          reason: NAME_DRIVER_REFUSALS.driverInUse,
          driverName: driver.name,
          ...details,
        } satisfies NameDriverRefusalDetails,
      );
    }
  }

  /**
   * The truck half of assertTruckAndDriverFree: a truck already on a live trip in ANY tenant
   * can't be offered or named on this load. Placement calls it when a partner bid comes with a
   * truck number, so a busy truck is refused at the bid rather than at the memo.
   */
  async assertTruckFree(load: LoadEntity, vehicleNumber: string): Promise<void> {
    await this.assertNotBlacklisted(load, vehicleNumber);
    const clash = await this.loadRepository.findOnRoadByVehicleNumberAnyTenant(
      vehicleNumber,
      load.id,
    );
    if (clash) throw this.truckInUseError(load, vehicleNumber, clash);
  }

  /** The driver half, by licence or mobile as it is typed. Only answers — LS_N_0108B goes when
   *  the driver is actually named. */
  async assertDriverFree(
    load: LoadEntity,
    driver: { licenceNumber?: string; mobile?: string },
  ): Promise<void> {
    await this.assertNotBlacklisted(load, null, driver);
    const clash = await this.loadRepository.findOnRoadByDriverAnyTenant(driver, load.id);
    if (!clash) return;
    const { text, details } = this.clashWhere(load, clash);
    const who = driver.mobile
      ? `The driver with mobile ${driver.mobile}`
      : `The driver with licence ${driver.licenceNumber}`;
    throw new ConflictError(`${who} is already ${text}. Name a different driver.`, {
      reason: NAME_DRIVER_REFUSALS.driverInUse,
      ...details,
    } satisfies NameDriverRefusalDetails);
  }

  private truckInUseError(load: LoadEntity, vehicleNumber: string, clash: LoadEntity) {
    const { text, details } = this.clashWhere(load, clash);
    return new ConflictError(
      `Truck ${vehicleNumber} is already ${text}. Name a different truck — the same truck can't be on two trips at once.`,
      {
        reason: NAME_DRIVER_REFUSALS.vehicleInUse,
        vehicleNumber,
        ...details,
      } satisfies NameDriverRefusalDetails,
    );
  }

  /** Where a clashing load is — its code only when it is in this load's tenant. */
  private clashWhere(load: LoadEntity, clash: LoadEntity) {
    const stage = humanizeStatus(clash.status);
    return {
      text:
        clash.tenantId === load.tenantId
          ? `on load ${clash.code} (${stage})`
          : `on another active trip (${stage})`,
      details: {
        clashStatus: stage,
        ...(clash.tenantId === load.tenantId ? { clashLoadCode: clash.code } : {}),
      },
    };
  }

  /**
   * Everything that can refuse a "name the driver" before anything is saved: the driver on file
   * (licence / mobile conflicts), the truck number, and a truck or driver busy on another live
   * trip. Returns the details to save — the record's, where the driver is on file.
   */
  private async prepareDriver(load: LoadEntity, input: NameDriverInput, answering = false) {
    const licenceNumber = input.licenceNumber.replace(/\s+/g, '').toUpperCase();
    // A driver already on file (by licence, else mobile) is that driver: the record's name,
    // mobile and date of birth are used (and checked on Sarathi), whatever was typed — so the
    // load never shows a second name for the same person. A field missing on the record keeps
    // the typed value.
    const { driver: onRecord, conflict } = await this.resolveDriverOnRecord(
      licenceNumber,
      input.driverMobile,
    );
    if (conflict) {
      throw new ConflictError(conflict, {
        reason: NAME_DRIVER_REFUSALS.driverConflict,
        vehicleNumber: input.vehicleNumber ?? load.vehicleNumber ?? undefined,
        driverName: input.driverName,
      } satisfies NameDriverRefusalDetails);
    }
    const driverName = onRecord?.fullName || input.driverName;
    const driverMobile = onRecord?.mobile ?? input.driverMobile;
    const dateOfBirth = onRecord?.dateOfBirth ?? input.dateOfBirth;
    const vehicleNumber = input.vehicleNumber
      ? input.vehicleNumber.replace(/\s+/g, '').toUpperCase()
      : load.vehicleNumber;
    if (!vehicleNumber) {
      const details: NameDriverRefusalDetails = { reason: NAME_DRIVER_REFUSALS.vehicleMissing };
      throw new ValidationError('Add the truck number with the driver', details);
    }
    await this.assertTruckAndDriverFree(
      load,
      vehicleNumber,
      { licenceNumber, mobile: driverMobile, name: driverName },
      answering,
    );
    return { licenceNumber, onRecord, driverName, driverMobile, dateOfBirth, vehicleNumber };
  }

  /** Runs prepareDriver's refusals without saving anything — Placement calls it before it stores
   *  the licence and RC photos, so a refused driver leaves nothing behind. */
  async precheckDriver(tenantId: string, loadId: string, input: NameDriverInput): Promise<void> {
    try {
      await this.prepareDriver(await this.assertMemoLoad(tenantId, loadId), input);
    } catch (error) {
      rethrow(error, 'Failed to check the driver');
    }
  }

  /** The transporter names the driver — and the truck, when the load has none yet (not sent with
   *  the bid, or the truck was cancelled). The truck is checked on VAHAN and the licence on
   *  Sarathi; "the memo goes only when every detail is in and every check passes" — otherwise
   *  what blocks it comes back. Naming a different truck or driver later sends a new version. */
  async nameDriver(
    tenantId: string,
    /** null: the transporter sent the details on WhatsApp (LS_N_0121) — no user entered them. */
    actorId: string | null,
    loadId: string,
    input: NameDriverInput,
    asLoadsmart = false,
    options: NameDriverOptions = {},
  ): Promise<NameDriverResult> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      if (isLoadsmartLoad(load) && !asLoadsmart) {
        throw new ConflictError("On a Loadsmart load, Loadsmart's placement team names the driver");
      }
      const { licenceNumber, onRecord, driverName, driverMobile, dateOfBirth, vehicleNumber } =
        await this.prepareDriver(load, input, actorId === null);
      // Re-matched every time: a different mobile number unlinks the previous driver's account.
      // The driver on file is linked directly; otherwise the account behind the mobile, if any.
      const driverId = onRecord?.id ?? (await this.matchDriverAccount?.(driverMobile))?.id ?? null;
      const updated = await this.loadRepository.update(tenantId, loadId, {
        vehicleNumber,
        driverId,
        driverName,
        driverNumber: driverMobile,
        driverLicenceNumber: licenceNumber,
        driverDateOfBirth: dateOfBirth,
        updatedBy: actorId,
      });
      if (!updated) throw new ConflictError('Naming the driver failed');

      await this.loadActivityService.record(tenantId, loadId, actorId, 'DRIVER_NAMED', null, null, {
        driverName,
        driverMobile,
        licenceNumber,
        ...(onRecord ? { driverOnRecordId: onRecord.id } : {}),
        ...(input.reason ? { reason: input.reason, onBehalf: true } : {}),
      });
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_DRIVER_NAMED',
        resourceType: 'load',
        oldData: { id: loadId, driverName: load.driverName, driverNumber: load.driverNumber },
        newData: { id: loadId, driverName, driverNumber: driverMobile },
      });

      // Truck first: its weight decides the licence class the driver needs.
      await this.verification.ensureTruckChecked(tenantId, updated);
      await this.verification.verifyDriver(tenantId, updated, {
        licenceNumber,
        dateOfBirth,
      });
      const checks = await this.checksFor(updated);
      const driver = {
        name: driverName,
        mobile: driverMobile,
        dateOfBirth,
        driverOnRecordId: onRecord?.id ?? null,
      };
      // Details the transporter sent on WhatsApp are answered there; typed in by a user, the
      // transporter / broker hears of a failed check on WhatsApp (LS_N_0108).
      if (actorId || options.tellFailedChecks) {
        await this.notifyFailedChecks(updated, checks, actorId === null);
      }
      if (!checks.clear || options.holdMemo || LoadMemoService.memoHold(updated)) {
        return { memo: null, checks, driver };
      }
      const plan = await this.autoSendPlan(updated);
      if (!plan.send) return { memo: null, checks, driver };
      return {
        memo: await this.send(updated, actorId, undefined, plan.keepExpiresAt),
        checks,
        driver,
      };
    } catch (error) {
      rethrow(error, 'Failed to name the driver');
    }
  }

  /** Sends a fresh memo for the load's current truck and driver — e.g. after the last one expired. */
  async resend(
    tenantId: string,
    actorId: string,
    loadId: string,
    loadingContact?: LoadingContact,
  ): Promise<MemoView> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      const hold = LoadMemoService.memoHold(load);
      if (hold) throw new ConflictError(hold);
      const checks = await this.checksFor(load);
      if (!checks.clear) {
        throw new ConflictError(
          `The load memo can't go out until these checks pass: ${LoadMemoService.failureSummary(checks)}`,
          { checks },
        );
      }
      return await this.send(load, actorId, loadingContact);
    } catch (error) {
      rethrow(error, 'Failed to send the load memo');
    }
  }

  /** The driver's licence (front, back) and the RC copy, for the memo PDF. Best effort: a file
   *  that can't be read becomes a note, never a failed memo. A Loadsmart load's memo carries the
   *  DL number only, never the licence photo (Placement console spec, LS_N_0069). */
  private async driverAttachments(load: LoadEntity) {
    const labels: Record<string, string> = isLoadsmartLoad(load)
      ? { rc_copy: 'RC copy' }
      : {
          driver_licence_front: 'Driving licence (front)',
          driver_licence_back: 'Driving licence (back)',
          rc_copy: 'RC copy',
        };
    try {
      const keys = await this.documents.currentFileKeys(
        load.tenantId,
        load.id,
        Object.keys(labels),
      );
      const items: { label: string; data: Buffer | null; note?: string }[] = [];
      for (const [docType, label] of Object.entries(labels)) {
        const key = keys[docType];
        if (!key) continue;
        try {
          const url = await this.storageService.getPresignedDownloadUrlForKey(key);
          const response = await fetch(url);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = Buffer.from(await response.arrayBuffer());
          const isJpeg = data[0] === 0xff && data[1] === 0xd8;
          const isPng = data[0] === 0x89 && data[1] === 0x50;
          items.push(
            isJpeg || isPng
              ? { label, data }
              : { label, data: null, note: 'Uploaded as a PDF — on file with Loadsmart' },
          );
        } catch {
          items.push({ label, data: null, note: 'Document on file with Loadsmart' });
        }
      }
      return items;
    } catch {
      return [];
    }
  }

  /** The loading point master's contact: the load's own point, else the requisition's it was
   *  planned from, else the posting's pickup point. */
  private async pointContact(
    load: LoadEntity,
  ): Promise<{ name: string | null; phone: string | null }> {
    let point = load.loadingPoint ?? null;
    if (!point && load.requisitionId) {
      point = await this.bidRepository.findRequisitionLoadingPoint(
        load.tenantId,
        load.requisitionId,
      );
    }
    if (!point && load.postingId) {
      point =
        (await this.bidRepository.findPosting(load.tenantId, load.postingId))?.pickupLoadingPoint ??
        null;
    }
    return { name: point?.contactPersonName ?? null, phone: point?.contactPersonNumber ?? null };
  }

  /** Renders the memo PDF (with the driver's papers) and stores it — at send, and again at accept
   *  when the shipper sets the loading contact, so the accepted memo prints it. */
  private async renderMemoFile(
    load: LoadEntity,
    uploader: string,
    memo: {
      reference: string;
      sentAt: Date;
      expiresAt: Date;
      loadingContactName: string | null;
      loadingContactPhone: string | null;
    },
  ) {
    const { vehicleNumber, driverName, driverNumber } = load;
    if (!vehicleNumber || !driverName || !driverNumber) {
      throw new ConflictError('Name the truck and driver before the load memo');
    }
    const attachments = await this.driverAttachments(load);
    const [detail, shipperName] = await Promise.all([
      this.loadRepository.findDetailById(load.tenantId, load.id),
      this.loadRepository.findShipperName(load.tenantId),
    ]);
    const pdf = await renderMemoPdf({
      ...buildMemoPdfContent({
        ...memo,
        loadCode: load.code,
        shipperName,
        ...memoRoute(detail ?? load),
        truckType: truckTypeDisplayLabel(detail?.truckType?.name) ?? load.feetWheels ?? null,
        transporterName: memoTransporterName(load, detail?.transporter?.name),
        vehicleNumber,
        driverName,
        driverMobile: driverNumber,
        driverLicenceNumber: load.driverLicenceNumber,
        freightType: load.freightType,
        freightValue: load.freightValue,
        advancePercentage: load.advancePercentage,
        balancePercentage: load.balancePercentage,
      }),
      attachments,
    });
    return this.storageService.uploadTenantFile(
      load.tenantId,
      uploader,
      {
        purpose: 'loads/memo',
        fileName: `${memo.reference}.pdf`,
        mimeType: 'application/pdf',
        sizeBytes: pdf.length,
      },
      pdf,
    );
  }

  private async send(
    load: LoadEntity,
    actorId: string | null,
    loadingContact?: LoadingContact,
    /** A new version of a memo already out keeps its expiry. */
    keepExpiresAt?: Date,
  ): Promise<MemoView> {
    if (!load.vehicleNumber) throw new ConflictError('The load has no truck number yet');
    if (!load.driverName || !load.driverNumber) {
      throw new ConflictError('Name the driver before sending the load memo');
    }
    await this.assertStillClear(load);
    const sentAt = this.now();
    const { values } = await this.settings.forLoad(load);
    const expiresAt =
      keepExpiresAt && keepExpiresAt > sentAt
        ? keepExpiresAt
        : new Date(sentAt.getTime() + values.memoExpiryMinutes * 60_000);
    const version = await this.memoRepository.nextVersion(load.tenantId, load.id);
    const reference = `LM-${load.code}-v${version}`;
    const pointContact = await this.pointContact(load);
    const loadingContactName = loadingContact?.name ?? load.loadingContactName ?? pointContact.name;
    const loadingContactPhone =
      loadingContact?.phone ?? load.loadingContactPhone ?? pointContact.phone;
    // A memo sent from the transporter's WhatsApp reply has no entering user: it is filed under
    // the shipper user who posted the load.
    const uploader = actorId ?? load.createdBy;
    if (!uploader) throw new ConflictError('The load has no user to file the memo under');
    const file = await this.renderMemoFile(load, uploader, {
      reference,
      sentAt,
      expiresAt,
      loadingContactName,
      loadingContactPhone,
    });

    await this.memoRepository.supersedeOpen(load.tenantId, load.id);
    const memo = await this.memoRepository.create({
      tenantId: load.tenantId,
      loadId: load.id,
      version,
      reference,
      transporterId: load.transporterId,
      vehicleNumber: load.vehicleNumber,
      driverName: load.driverName,
      driverMobile: load.driverNumber,
      driverLicenceNumber: load.driverLicenceNumber,
      freightType: load.freightType,
      freightValue: load.freightValue,
      advancePercentage: load.advancePercentage,
      balancePercentage: load.balancePercentage,
      loadingContactName,
      loadingContactPhone,
      pdfFileKey: file.key,
      sentAt,
      sentBy: actorId,
      expiresAt,
    });

    await this.loadActivityService.record(
      load.tenantId,
      load.id,
      actorId,
      'MEMO_SENT',
      null,
      memo.id,
      { reference, version, expiresAt: memo.expiresAt.toISOString() },
    );
    await this.auditService.log({
      tenantId: load.tenantId,
      userId: actorId,
      action: 'LOAD_MEMO_SENT',
      resourceType: 'load_memo',
      newData: {
        id: memo.id,
        loadId: load.id,
        reference,
        version,
        expiresAt: memo.expiresAt.toISOString(),
      },
    });
    await this.notifyParties?.({
      kind: 'memo_sent',
      tenantId: load.tenantId,
      loadId: load.id,
      memoId: memo.id,
    });
    await this.onLoadEvent?.({
      kind: 'memo_sent',
      tenantId: load.tenantId,
      loadId: load.id,
      memoId: memo.id,
      version: memo.version,
      expiresAt: memo.expiresAt,
    });
    try {
      await this.scheduleExpiry?.(
        { tenantId: load.tenantId, loadId: load.id, memoId: memo.id },
        Math.max(0, memo.expiresAt.getTime() - sentAt.getTime()) + MEMO_EXPIRY_JOB_GRACE_MS,
      );
    } catch (error) {
      console.warn(`[loads] could not queue the expiry of memo ${memo.id}`, error);
    }
    return this.toView(memo, sentAt);
  }

  /** The shipper asks the transporter for another truck: LS_N_0108 ("Truck can't be used … Send
   *  new truck") goes to them on WhatsApp, and their new truck replaces this one (VAHAN runs
   *  again). Own transporter and indent loads only — on a Loadsmart load Placement handles the
   *  truck. */
  async askForAnotherTruck(tenantId: string, loadId: string): Promise<{ vehicleNumber: string }> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      if (isLoadsmartLoad(load)) {
        throw new ConflictError(
          "On a Loadsmart load, Loadsmart's placement team handles the truck",
        );
      }
      if (!load.vehicleNumber) throw new ConflictError('The load has no truck to replace yet');
      await this.notifyParties?.({
        kind: 'check_failed',
        tenantId,
        loadId,
        failures: [
          {
            kind: 'truck',
            item: `truck ${load.vehicleNumber}`,
            issue: 'The shipper has asked for a different truck',
            vehicleNumber: load.vehicleNumber,
            driverName: load.driverName,
            requested: true,
          },
        ],
      });
      return { vehicleNumber: load.vehicleNumber };
    } catch (error) {
      rethrow(error, 'Failed to ask for another truck');
    }
  }

  /** Runs the truck (VAHAN) and driver (Sarathi) checks again — after a portal couldn't be
   *  reached, or a document was fixed. When everything then passes and no memo is open, the memo
   *  goes out, as when the driver was named. */
  async rerunChecks(
    tenantId: string,
    actorId: string,
    loadId: string,
    asLoadsmart = false,
  ): Promise<NameDriverResult> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      if (isLoadsmartLoad(load) && !asLoadsmart) {
        throw new ConflictError("On a Loadsmart load, Loadsmart's placement team runs the checks");
      }
      if (!load.vehicleNumber) throw new ConflictError('The load has no truck number yet');
      // A manual pass (VAHAN was down) stands for this truck; re-running it would only bring the
      // outage back. A new truck number gets a fresh VAHAN check.
      if (!(await this.verification.hasManualPass(tenantId, load))) {
        await this.verification.verifyTruck(tenantId, load.id, load.vehicleNumber);
      }
      // Same for a licence an admin verified by hand while Sarathi couldn't confirm it.
      if (
        load.driverLicenceNumber &&
        load.driverDateOfBirth &&
        !(await this.verification.hasManualDriverPass(tenantId, load))
      ) {
        await this.verification.verifyDriver(tenantId, load, {
          licenceNumber: load.driverLicenceNumber,
          dateOfBirth: load.driverDateOfBirth,
        });
      }
      const checks = await this.verification.checksForLoad(tenantId, load);
      await this.loadActivityService.record(tenantId, loadId, actorId, 'CHECKS_RERUN', null, null, {
        clear: checks.clear,
        blockers: checks.blockers,
      });
      return await this.sendIfClear(load, actorId, checks);
    } catch (error) {
      rethrow(error, 'Failed to run the checks again');
    }
  }

  /** LS_N_0108: each failed truck / driver check goes to whoever must send another — never a
   *  check that couldn't run (portal down), only a real failure. Repeats are dropped by
   *  messaging (one message per failed check). */
  private async notifyFailedChecks(
    load: LoadEntity,
    checks: LoadChecksView,
    /** The sender is waiting for an answer: sent even if the same failure went before. */
    answering = false,
  ): Promise<void> {
    const failures: FailedCheck[] = [];
    if (checks.truck?.status === 'failed') {
      failures.push({
        kind: 'truck',
        item: `truck ${load.vehicleNumber ?? checks.truck.subjectRef}`,
        issue: checks.truck.failures.join('; ') || 'the truck failed its check',
        vehicleNumber: load.vehicleNumber ?? checks.truck.subjectRef,
        driverName: load.driverName,
      });
    }
    if (checks.driver?.status === 'failed') {
      failures.push({
        kind: 'driver',
        item: `driver ${load.driverName ?? checks.driver.subjectRef}`,
        issue: checks.driver.failures.join('; ') || 'the licence failed its check',
        vehicleNumber: load.vehicleNumber,
        driverName: load.driverName ?? checks.driver.subjectRef,
      });
    }
    if (!failures.length) return;
    await this.notifyParties?.({
      kind: 'check_failed',
      tenantId: load.tenantId,
      loadId: load.id,
      failures: answering ? failures.map((failure) => ({ ...failure, requested: true })) : failures,
    });
  }

  /**
   * LS_N_0108 Send new truck: the broker / transporter's new truck replaces the failed one and
   * VAHAN runs at once. Fail: LS_N_0108 again with the new reason. Pass with the driver named: the
   * memo goes out — a new version if one was already sent. Refused (with the reason the reply
   * names) when the truck is on another active trip.
   */
  async replaceTruckFromWhatsapp(
    tenantId: string,
    loadId: string,
    vehicleNumber: string,
  ): Promise<LoadChecksView> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      const truck = vehicleNumber.replace(/\s+/g, '').toUpperCase();
      await this.assertNotBlacklisted(load, truck);
      const clash = await this.loadRepository.findOnRoadByVehicleNumberAnyTenant(truck, load.id);
      if (clash) {
        throw new ConflictError(`Truck ${truck} is already on another active trip`, {
          reason: NAME_DRIVER_REFUSALS.vehicleInUse,
          vehicleNumber: truck,
        } satisfies NameDriverRefusalDetails);
      }
      const updated = await this.loadRepository.update(tenantId, loadId, {
        vehicleNumber: truck,
        vehicleId: null,
        updatedBy: null,
      });
      if (!updated) throw new ConflictError('Replacing the truck failed');
      const checks = await this.checksFor(updated);
      await this.loadActivityService.record(tenantId, loadId, null, 'CHECKS_RERUN', null, null, {
        clear: checks.clear,
        blockers: checks.blockers,
        truckReplaced: { from: load.vehicleNumber, to: truck, via: 'whatsapp' },
      });
      if (isLoadsmartLoad(updated)) {
        const status = checks.truck?.status;
        await this.onTruckReplaced?.(
          updated,
          truck,
          status === 'passed' ? true : status === 'failed' ? false : null,
        );
      }
      await this.notifyFailedChecks(updated, checks, true);
      if (checks.clear && !LoadMemoService.memoHold(updated)) {
        const plan = await this.autoSendPlan(updated);
        if (plan.send) await this.send(updated, null, undefined, plan.keepExpiresAt);
      }
      return checks;
    } catch (error) {
      rethrow(error, 'Failed to replace the truck');
    }
  }

  /** When every check passes and no memo is open, the memo goes out. */
  private async sendIfClear(
    load: LoadEntity,
    actorId: string,
    checks: LoadChecksView,
  ): Promise<NameDriverResult> {
    await this.notifyFailedChecks(load, checks);
    const latest = await this.memoRepository.findLatest(load.tenantId, load.id);
    const open = latest && effectiveMemoStatus(latest, this.now()) === 'sent';
    if (!checks.clear || open || LoadMemoService.memoHold(load)) return { memo: null, checks };
    // A Loadsmart memo waits for Placement's Send load memo.
    if (isLoadsmartLoad(load)) return { memo: null, checks };
    return { memo: await this.send(load, actorId), checks };
  }

  /** "Send load memo" (and "Resend memo" after it expired) on a Loadsmart load: Placement sends
   *  it once the truck is cleared on Vahan, the DL on Sarathi and the driver's name and mobile
   *  are in (the caller has checked the rate is agreed). A new version; the old one stops working. */
  async sendForLoadsmart(tenantId: string, actorId: string, loadId: string): Promise<MemoView> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      if (!isLoadsmartLoad(load))
        throw new ConflictError('Only a Loadsmart load is sent from here');
      const hold = LoadMemoService.memoHold(load);
      if (hold) throw new ConflictError(hold);
      const latest = await this.memoRepository.findLatest(tenantId, loadId);
      if (latest && effectiveMemoStatus(latest, this.now()) === 'sent') {
        throw new ConflictError('A load memo is already with the shipper');
      }
      const checks = await this.checksFor(load);
      if (!checks.clear) {
        throw new ConflictError(
          `The load memo can't go out until these checks pass: ${LoadMemoService.failureSummary(checks)}`,
          { checks },
        );
      }
      return await this.send(load, actorId);
    } catch (error) {
      rethrow(error, 'Failed to send the load memo');
    }
  }

  /**
   * "Change truck" (Placement console v2): the same broker and rate, a new truck number — VAHAN
   * runs at once — and the same driver or a new one. With a memo out: a new version goes to the
   * shipper with the same expiry, or, with no driver yet (or the new truck not cleared), the memo
   * is withdrawn until it is. Refused when the truck is on another active trip.
   */
  async changeTruck(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: { vehicleNumber: string; keepDriver: boolean },
  ): Promise<NameDriverResult> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      const truck = input.vehicleNumber.replace(/\s+/g, '').toUpperCase();
      if (truck === load.vehicleNumber)
        throw new ConflictError('That is the truck on the load now');
      await this.assertNotBlacklisted(load, truck);
      const clash = await this.loadRepository.findOnRoadByVehicleNumberAnyTenant(truck, load.id);
      if (clash) {
        throw new ConflictError(`Truck ${truck} is already on another active trip`, {
          reason: NAME_DRIVER_REFUSALS.vehicleInUse,
          vehicleNumber: truck,
        } satisfies NameDriverRefusalDetails);
      }
      const updated = await this.loadRepository.update(tenantId, loadId, {
        vehicleNumber: truck,
        vehicleId: null,
        ...(input.keepDriver
          ? {}
          : {
              driverId: null,
              driverName: null,
              driverNumber: null,
              driverLicenceNumber: null,
              driverDateOfBirth: null,
            }),
        updatedBy: actorId,
      });
      if (!updated) throw new ConflictError('Changing the truck failed');
      const checks = await this.checksFor(updated);
      await this.loadActivityService.record(tenantId, loadId, actorId, 'CHECKS_RERUN', null, null, {
        clear: checks.clear,
        blockers: checks.blockers,
        truckReplaced: { from: load.vehicleNumber, to: truck, via: 'placement' },
      });
      await this.notifyFailedChecks(updated, checks);
      const latest = await this.memoRepository.findLatest(tenantId, loadId);
      const open = latest && effectiveMemoStatus(latest, this.now()) === 'sent' ? latest : null;
      if (!open) return { memo: null, checks };
      if (checks.clear && !LoadMemoService.memoHold(updated)) {
        return { memo: await this.send(updated, actorId, undefined, open.expiresAt), checks };
      }
      await this.memoRepository.markWithdrawn(open);
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'MEMO_WITHDRAWN',
        null,
        open.id,
        { reference: open.reference, reason: 'Truck changed; the memo waits for the new details' },
      );
      return { memo: null, checks };
    } catch (error) {
      rethrow(error, 'Failed to change the truck');
    }
  }

  /** VAHAN couldn't be reached for the truck, so an admin verifies it by hand (the RC checkbox,
   *  optional paper expiry dates). Then, as after a rerun, the memo goes out if everything passes.
   *  On a Loadsmart load only Loadsmart's Admin team does this. */
  async verifyTruckManually(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: ManualTruckCheckInput,
    asLoadsmart = false,
  ): Promise<NameDriverResult> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      if (isLoadsmartLoad(load) && !asLoadsmart) {
        throw new ConflictError("On a Loadsmart load, Loadsmart's team verifies the truck");
      }
      const check = await this.verification.recordManualTruckCheck(tenantId, load, actorId, input);
      const checks = await this.verification.checksForLoad(tenantId, load);
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'TRUCK_VERIFIED_MANUALLY',
        null,
        null,
        { vehicleNumber: load.vehicleNumber, status: check.status, failures: check.failures },
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_TRUCK_VERIFIED_MANUALLY',
        resourceType: 'load_verification',
        newData: {
          id: check.id,
          loadId,
          vehicleNumber: load.vehicleNumber,
          status: check.status,
          note: input.note ?? null,
        },
      });
      return await this.sendIfClear(load, actorId, checks);
    } catch (error) {
      rethrow(error, 'Failed to verify the truck manually');
    }
  }

  /** Sarathi couldn't confirm the driver's licence (not reachable, or no match), so an admin
   *  verifies it by hand (the licence checkbox, an optional validity date). Then, as after a
   *  rerun, the memo goes out if everything passes. On a Loadsmart load only Loadsmart's Admin team
   *  does this. */
  async verifyDriverManually(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: ManualDriverCheckInput,
    asLoadsmart = false,
  ): Promise<NameDriverResult> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      if (isLoadsmartLoad(load) && !asLoadsmart) {
        throw new ConflictError("On a Loadsmart load, Loadsmart's team verifies the driver");
      }
      const check = await this.verification.recordManualDriverCheck(tenantId, load, actorId, input);
      const checks = await this.verification.checksForLoad(tenantId, load);
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'DRIVER_VERIFIED_MANUALLY',
        null,
        null,
        { licenceNumber: load.driverLicenceNumber, status: check.status, failures: check.failures },
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_DRIVER_VERIFIED_MANUALLY',
        resourceType: 'load_verification',
        newData: {
          id: check.id,
          loadId,
          licenceNumber: load.driverLicenceNumber,
          status: check.status,
          note: input.note ?? null,
        },
      });
      return await this.sendIfClear(load, actorId, checks);
    } catch (error) {
      rethrow(error, 'Failed to verify the driver manually');
    }
  }

  /** "Withdraw memo" — the open memo can no longer be accepted (a wrong truck, a broker who
   *  backed out). A new version goes out once the truck and driver are named again. On a Loadsmart
   *  load Placement withdraws it. */
  async withdraw(
    tenantId: string,
    actorId: string,
    loadId: string,
    reason: string,
    asLoadsmart = false,
  ): Promise<MemoView> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      if (isLoadsmartLoad(load) && !asLoadsmart) {
        throw new ConflictError(
          "On a Loadsmart load, Loadsmart's placement team withdraws the memo",
        );
      }
      const memo = await this.memoRepository.findLatest(tenantId, loadId);
      const now = this.now();
      if (!memo || effectiveMemoStatus(memo, now) !== 'sent') {
        throw new ConflictError('There is no open memo to withdraw');
      }
      if (!(await this.memoRepository.markWithdrawn(memo))) {
        throw new ConflictError('The load memo changed — reload and try again');
      }
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'MEMO_WITHDRAWN',
        null,
        memo.id,
        {
          reference: memo.reference,
          reason,
        },
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_MEMO_WITHDRAWN',
        resourceType: 'load_memo',
        newData: { id: memo.id, loadId, reference: memo.reference, reason },
      });
      return this.toView({ ...memo, status: 'withdrawn' }, now);
    } catch (error) {
      rethrow(error, 'Failed to withdraw the load memo');
    }
  }

  /** A short-lived link to a stored file, for a key read from this load's own record (so no
   *  per-file access rule applies). Null when it can't be signed. */
  async downloadUrlForKey(key: string | null | undefined): Promise<string | null> {
    if (!key) return null;
    try {
      return await this.storageService.getPresignedDownloadUrlForKey(key);
    } catch {
      return null;
    }
  }

  /** Every memo version on the load, latest first. */
  async listVersions(tenantId: string, loadId: string): Promise<MemoView[]> {
    try {
      const load = await this.loadRepository.findById(tenantId, loadId);
      if (!load) throw new NotFoundError(`Load ${loadId} not found`);
      const now = this.now();
      return (await this.memoRepository.listByLoad(tenantId, loadId)).map((memo) =>
        this.toView(memo, now),
      );
    } catch (error) {
      rethrow(error, 'Failed to list the load memos');
    }
  }

  /** The load's latest truck and driver checks, and what still blocks the memo. */
  async getChecks(tenantId: string, loadId: string): Promise<LoadChecksView> {
    try {
      const load = await this.loadRepository.findById(tenantId, loadId);
      if (!load) throw new NotFoundError(`Load ${loadId} not found`);
      return await this.verification.checksForLoad(tenantId, load);
    } catch (error) {
      rethrow(error, 'Failed to read the load checks');
    }
  }

  async getCurrent(tenantId: string, loadId: string): Promise<MemoView> {
    try {
      const memo = await this.memoRepository.findLatest(tenantId, loadId);
      if (!memo) throw new NotFoundError(`Load ${loadId} has no load memo yet`);
      const now = this.now();
      if (effectiveMemoStatus(memo, now) === 'expired' && memo.status === 'sent') {
        await this.memoRepository.markExpired(memo);
      }
      return this.toView(memo, now);
    } catch (error) {
      rethrow(error, 'Failed to fetch the load memo');
    }
  }

  /**
   * LS_N_0069 Reject memo (app or WhatsApp): the open memo is rejected — first answer wins, as
   * with accept. The broker or transporter whose truck was on it is told (MEMO-02) while the load
   * still names them; then the award, truck and driver come off (a market load waits in Bids
   * received for another pick, an indent opens to the market — user, 30 Nov 2026). `actorId` is
   * null for a tap from a WhatsApp number with no user. The portal may give a reason; it is kept
   * on the memo with who rejected it and when.
   */
  async reject(
    tenantId: string,
    actorId: string | null,
    loadId: string,
    actorType: 'shipper' | 'ls_team' = 'shipper',
    input: RejectMemoInput = {},
  ): Promise<MemoView> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      if (actorType === 'ls_team' && !isLoadsmartLoad(load)) {
        throw new ConflictError('Only the shipper rejects the memo on this load');
      }
      const memo = await this.memoRepository.findLatest(tenantId, loadId);
      if (!memo) throw new ConflictError('No load memo has been sent yet');
      const now = this.now();
      const status = effectiveMemoStatus(memo, now);
      if (status === 'expired') {
        await this.memoRepository.markExpired(memo);
        throw new ConflictError('The load memo has expired — send a fresh one');
      }
      if (status !== 'sent') throw new ConflictError(`The load memo is already ${status}`);
      const reason = input.reason?.trim() || null;
      const rejection = { rejectedAt: now, rejectedBy: actorId, rejectionReason: reason };
      if (!(await this.memoRepository.markRejected(memo, rejection))) {
        throw new ConflictError('The load memo changed — reload and try again');
      }
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'MEMO_REJECTED',
        null,
        memo.id,
        {
          reference: memo.reference,
          vehicleNumber: memo.vehicleNumber,
          reason,
        },
      );
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_MEMO_REJECTED',
        resourceType: 'load_memo',
        newData: { id: memo.id, loadId, reference: memo.reference, reason },
      });
      // MEMO-02 first: it is addressed from the award that is about to come off.
      await this.notifyParties?.({ kind: 'memo_rejected', tenantId, loadId, memoId: memo.id });
      await this.onLoadEvent?.({ kind: 'memo_rejected', tenantId, loadId, memoId: memo.id });
      await this.releaseAward?.(tenantId, actorId, loadId, actorType);
      return this.toView({ ...memo, ...rejection, status: 'rejected' }, now);
    } catch (error) {
      rethrow(error, 'Failed to reject the load memo');
    }
  }

  /**
   * The memo's expiry job (LS_N_0070): when the hour ran out with the memo still unanswered, it
   * is marked expired and the shipper is asked whether they still want the truck (WhatsApp and
   * in app, once per memo version — both sides dedupe on the memo id). A memo already marked
   * expired by a read still counts; one accepted, rejected or replaced by a newer version doesn't.
   */
  async expireIfDue(job: MemoExpiryJob): Promise<void> {
    const memo = await this.memoRepository.findById(job.tenantId, job.memoId);
    if (!memo) return;
    if (effectiveMemoStatus(memo, this.now()) !== 'expired') return;
    if (memo.status === 'sent') await this.memoRepository.markExpired(memo);
    const latest = await this.memoRepository.findLatest(job.tenantId, job.loadId);
    const load = await this.loadRepository.findById(job.tenantId, job.loadId);
    if (latest?.id !== memo.id || !load || load.memoAcceptedAt) return;
    if (load.status !== 'bids_received') return;
    const event = { tenantId: job.tenantId, loadId: job.loadId, memoId: memo.id };
    await this.notifyParties?.({ kind: 'memo_expired', ...event });
    await this.onLoadEvent?.({ kind: 'memo_expired', ...event });
  }

  /**
   * "I still want the truck" on LS_N_0070: logged on the load once per expired memo; the truck's
   * broker (Loadsmart load) or transporter is asked if it is still free (MEMO-01), and Placement
   * gets a console task on a Loadsmart load. Nothing changes stage.
   */
  async requestNewMemo(
    tenantId: string,
    actorId: string,
    loadId: string,
    memoId: string,
  ): Promise<MemoResendRequestResult> {
    const load = await this.loadRepository.findById(tenantId, loadId);
    const latest = await this.memoRepository.findLatest(tenantId, loadId);
    if (!load || !latest || load.memoAcceptedAt || load.status !== 'bids_received') {
      return 'closed';
    }
    if (latest.id !== memoId) return 'superseded';
    const status = effectiveMemoStatus(latest, this.now());
    if (status === 'sent') return 'not_expired';
    if (status !== 'expired') return 'closed';
    if (latest.status === 'sent') await this.memoRepository.markExpired(latest);
    if (!load.vehicleNumber) return 'closed';
    const marked = await this.memoRepository.markResendRequested(
      { ...latest, status: 'expired' },
      actorId,
      this.now(),
    );
    if (!marked) return 'already_requested';
    await this.loadActivityService.record(
      tenantId,
      loadId,
      actorId,
      'MEMO_RESEND_REQUESTED',
      null,
      latest.id,
      { reference: latest.reference, vehicleNumber: latest.vehicleNumber },
    );
    await this.auditService.log({
      tenantId,
      userId: actorId,
      action: 'LOAD_MEMO_RESEND_REQUESTED',
      resourceType: 'load_memo',
      newData: { id: latest.id, loadId, reference: latest.reference },
    });
    await this.notifyParties?.({ kind: 'memo_resend_requested', tenantId, loadId, memoId });
    if (isLoadsmartLoad(load)) {
      try {
        await this.onResendRequested?.(load, latest);
      } catch (error) {
        console.warn(`[loads] Placement task for memo ${latest.id} failed`, error);
      }
    }
    return 'requested';
  }

  /**
   * MEMO-01, from the truck's broker or transporter: Yes, truck available reissues the memo with
   * a fresh hour (a new LS_N_0069, "Accept the updated load memo") as the shipper user who asked;
   * Not available takes the truck and award off the load, as a rejected memo does, and the
   * shipper is told in app. Only for the expired memo the request was made on.
   */
  async answerTruckAvailability(
    tenantId: string,
    loadId: string,
    memoId: string,
    available: boolean,
  ): Promise<TruckAvailabilityResult> {
    const load = await this.loadRepository.findById(tenantId, loadId);
    const latest = await this.memoRepository.findLatest(tenantId, loadId);
    const vehicleNumber = latest?.vehicleNumber ?? null;
    if (!load || !latest || load.memoAcceptedAt || load.status !== 'bids_received') {
      return { result: 'closed', vehicleNumber };
    }
    if (
      latest.id !== memoId ||
      !latest.resendRequestedBy ||
      effectiveMemoStatus(latest, this.now()) !== 'expired'
    ) {
      return { result: 'stale', vehicleNumber };
    }
    if (available) {
      await this.resend(tenantId, latest.resendRequestedBy, loadId);
      return { result: 'reissued', vehicleNumber };
    }
    await this.loadActivityService.record(
      tenantId,
      loadId,
      null,
      'MEMO_TRUCK_UNAVAILABLE',
      null,
      latest.id,
      { reference: latest.reference, vehicleNumber },
    );
    await this.auditService.log({
      tenantId,
      userId: null,
      action: 'LOAD_MEMO_TRUCK_UNAVAILABLE',
      resourceType: 'load_memo',
      newData: { id: latest.id, loadId, reference: latest.reference },
    });
    // Told before the award comes off, so the card can still name the truck.
    await this.onLoadEvent?.({ kind: 'memo_truck_unavailable', tenantId, loadId, memoId });
    await this.releaseAward?.(tenantId, null, loadId, 'shipper', 'truck_unavailable');
    return { result: 'released', vehicleNumber };
  }

  /** The shipper accepts the memo within its expiry, optionally changing the loading contact or
   *  point — the trigger into Truck assigned (`memo_accepted`). On a Loadsmart award this is when
   *  the load becomes a Loadsmart load. Loadsmart staff record an acceptance given on a call
   *  (`actorType` 'ls_team', Loadsmart loads only), recorded as accepted on a call. The accepted
   *  version's PDF goes into the load's documents register. */
  async accept(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: AcceptMemoInput,
    actorType: 'shipper' | 'ls_team' = 'shipper',
  ): Promise<MemoView> {
    try {
      const load = await this.assertMemoLoad(tenantId, loadId);
      if (actorType === 'ls_team' && !isLoadsmartLoad(load)) {
        throw new ConflictError('Only the shipper accepts the memo on this load');
      }
      const memo = await this.memoRepository.findLatest(tenantId, loadId);
      if (!memo) throw new ConflictError('No load memo has been sent yet');

      const now = this.now();
      const status = effectiveMemoStatus(memo, now);
      if (status === 'expired') {
        await this.memoRepository.markExpired(memo);
        throw new ConflictError('The load memo has expired — send a fresh one');
      }
      if (status !== 'sent') throw new ConflictError(`The load memo is already ${status}`);
      await this.assertStillClear(load);

      // The loading contact: what the shipper gave, else the memo's, else the loading point
      // master's. It is kept on the load (Truck assigned shows it) and printed on the memo.
      const pointContact = await this.pointContact(load);
      const loadingContactName =
        input.loadingContactName?.trim() || memo.loadingContactName || pointContact.name;
      const loadingContactPhone =
        input.loadingContactPhone?.trim() || memo.loadingContactPhone || pointContact.phone;
      // The accepted memo always prints who meets the truck (U91). Loadsmart recording an
      // acceptance given on a call may not have it to hand, so only the shipper is held to it.
      if (actorType === 'shipper' && (!loadingContactName || !loadingContactPhone)) {
        throw new ValidationError(
          'Add the loading contact — the name and mobile of who meets the truck at loading',
        );
      }
      const contactChanged =
        loadingContactName !== memo.loadingContactName ||
        loadingContactPhone !== memo.loadingContactPhone;
      const pdfFileKey = contactChanged
        ? (
            await this.renderMemoFile(load, actorId, {
              reference: memo.reference,
              sentAt: memo.sentAt,
              expiresAt: memo.expiresAt,
              loadingContactName,
              loadingContactPhone,
            })
          ).key
        : memo.pdfFileKey;

      const acceptedVia = actorType === 'ls_team' ? 'call' : 'app';
      const accepted = await this.memoRepository.accept(memo, {
        acceptedAt: now,
        acceptedBy: actorId,
        acceptedVia,
        loadingContactName,
        loadingContactPhone,
        pdfFileKey,
        ...(input.loadingPointNote !== undefined
          ? { loadingPointNote: input.loadingPointNote }
          : {}),
      });
      if (!accepted) throw new ConflictError('The load memo changed — reload and try again');
      // Only an override is stored on the load; the point master's own contact stays null there.
      const loadContact =
        loadingContactName === pointContact.name && loadingContactPhone === pointContact.phone
          ? {}
          : { loadingContactName, loadingContactPhone };

      await this.stageService.transition({
        tenantId,
        loadId,
        trigger: 'memo_accepted',
        actorType,
        actorId,
        load,
        auditAction: 'LOAD_MEMO_ACCEPTED',
        fields: { memoAcceptedAt: now, ...loadContact },
        metadata: { memoId: memo.id, reference: memo.reference, acceptedVia },
        channel: acceptedVia === 'call' ? 'call' : 'web',
      });
      if (pdfFileKey) {
        await this.documents.save(
          tenantId,
          load,
          { updatedBy: actorId },
          { userId: actorId, source: actorType === 'ls_team' ? 'console' : 'web' },
          [{ docType: 'load_memo', fileKey: pdfFileKey }],
        );
      }
      await this.loadActivityService.record(
        tenantId,
        loadId,
        actorId,
        'MEMO_ACCEPTED',
        null,
        memo.id,
        { ...input, reference: memo.reference, acceptedVia },
      );
      // LS_N_0071 — the shipper's in-app card.
      await this.onLoadEvent?.({
        kind: 'memo_accepted',
        tenantId,
        loadId,
        memoId: memo.id,
        at: now,
      });
      await this.auditService.log({
        tenantId,
        userId: actorId,
        action: 'LOAD_MEMO_ACCEPTED',
        resourceType: 'load_memo',
        newData: { id: memo.id, loadId, reference: memo.reference, acceptedVia, ...input },
      });
      return this.toView(accepted, now);
    } catch (error) {
      rethrow(error, 'Failed to accept the load memo');
    }
  }
}

type AddressParts = {
  label?: string | null;
  title?: string | null;
  addressLine1?: string | null;
  areaLocality?: string | null;
  city?: string | null;
  state?: string | null;
  pinCode?: string | null;
};

/** Who carries the load, as the shipper knows them: the awarded transporter; Loadsmart on a
 *  Loadsmart load (the shipper never sees Loadsmart's broker); "Own fleet" for the shipper's own
 *  truck. */
export function memoTransporterName(load: LoadEntity, transporterName: string | null | undefined) {
  if (transporterName) return transporterName;
  if (isLoadsmartLoad(load)) return 'Loadsmart';
  if (load.route === 'own_fleet') return 'Own fleet';
  return null;
}

/** Spacing, punctuation and case don't make a place different: "A.J.Exports" = "AJ Exports". */
const placeKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/** "Plot 66, Focal Point, Rajpura, Punjab – 140401" — a point's address on one line. A point
 *  saved from a master often repeats its name as line 1 and locality ("A.J.Exports, A.J.Exports,
 *  A.J.Exports"): line 1 or the locality is left out when an earlier part already says it, a
 *  city, state or PIN when it repeats one exactly. */
export function addressLine(point: AddressParts | null | undefined): {
  city: string | null;
  full: string | null;
} {
  if (!point) return { city: null, full: null };
  const said: string[] = [];
  const fresh = (part: string | null | undefined, contained = false): string | null => {
    const text = part?.trim();
    const key = text ? placeKey(text) : '';
    const repeats = (earlier: string) => earlier === key || (contained && earlier.includes(key));
    if (!text || !key || said.some(repeats)) return null;
    said.push(key);
    return text;
  };
  const join = (parts: (string | null)[], sep: string) => parts.filter(Boolean).join(sep);
  const name = fresh(point.label ?? point.title);
  const street = join(
    [fresh(point.addressLine1, true), fresh(point.areaLocality, true), fresh(point.city)],
    ', ',
  );
  const region = join([fresh(point.state), fresh(point.pinCode)], ' – ');
  const full = join([name, street || null, region || null], ', ');
  return { city: point.city ?? null, full: full || null };
}

/** The memo's From, To and reporting time: the posting's (Post a Load), else the requisition's
 *  loading and delivery points (a dispatch-planned load). */
function memoRoute(load: LoadEntity): {
  from: { city: string | null; full: string | null };
  to: { city: string | null; full: string | null };
  reportingAt: Date | null;
} {
  const posting = load.posting;
  const requisition = load.requisition;
  const reportingDay = requisition?.pickupDate
    ? new Date(`${requisition.pickupDate}T00:00:00+05:30`)
    : null;
  return {
    from: addressLine(posting?.pickupAddress ?? requisition?.loadingPoint),
    to: addressLine(posting?.dropAddress ?? requisition?.customerDeliveryPoint),
    reportingAt: posting?.pickupAt ? new Date(posting.pickupAt) : reportingDay,
  };
}
