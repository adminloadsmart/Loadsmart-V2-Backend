import { DataSource, Repository } from 'typeorm';
import { ConflictError, NotFoundError, rethrow, ValidationError } from '../../../shared/errors';
import { AuditService } from '../../audit/audit.service';
import { SettingsReader } from '../../settings/settings.types';
import { LoadActivityService } from '../activity/load-activity.service';
import { LoadBidRepository } from '../bids/load-bid.repository';
import { LoadRepository } from '../core/load.repository';
import { LoadStageService } from '../core/load-stage.service';
import { LoadCancellationEntity } from '../entities/load-cancellation.entity';
import { LoadEntity } from '../entities/load.entity';
import { LoadMemoRepository } from '../memo/load-memo.repository';
import {
  LOAD_CANCELLABLE_STAGES,
  LOAD_WITHDRAWABLE_STAGES,
  WITHDRAW_DEFAULT_REASON,
} from '../money/money-rules';
import type { TripCancelledHook } from '../utils/load-alert.interface';
import type { WithdrawLoadInput } from '../utils/load.interface';

export interface CancelLoadInput {
  /** An active reason code from Super Admin → Settings (e.g. shipper_cancelled). */
  reasonCode: string;
  note?: string;
}

export interface CancelLoadResult {
  /** `cancelled`: done; `pending`: an older request still waiting for Super Admin (decide()). */
  outcome: 'cancelled' | 'pending';
  load: LoadEntity;
  cancellation: LoadCancellationEntity;
}

/** Who cancelled the load: the shipper on its portal, or Loadsmart's admin on the console. */
export type LoadCancelledBy = 'shipper' | 'loadsmart';

/** Runs after a load is cancelled (the Loadsmart module tells its staff). */
export type LoadCancelledHook = (
  load: LoadEntity,
  by: LoadCancelledBy,
  cancellation: LoadCancellationEntity,
) => Promise<void>;

/**
 * Cancelling a whole load, any time before Loaded ("cancellations do happen even after
 * confirmation"), with a reason code from Settings. It takes effect at once on every route — a
 * shipper's cancellation needs no Loadsmart approval, even on a load Loadsmart has won (U107,
 * decided 30 Nov) — and Loadsmart's admin can cancel a load from the console too.
 * Cancelling rejects every open bid and withdraws an open memo; the stage move tells the brokers,
 * transporters and driver on WhatsApp, and the Loadsmart module's stage hook closes its own side
 * (the sourcing). The load moves to Cancelled, outside the 13 stages, and the cancellation with
 * its reason stays in load_cancellations.
 */
export class LoadCancelService {
  private readonly cancellations: Repository<LoadCancellationEntity>;
  private cancelledHook?: LoadCancelledHook;
  /** LS_N_0101 to the shipper in app (composition root → notifications). */
  private shipperNotifier?: (event: {
    tenantId: string;
    loadId: string;
    cancelledBy: LoadCancelledBy;
    reason: string | null;
  }) => Promise<void>;
  private tripCancelledHook?: TripCancelledHook;

  constructor(
    dataSource: DataSource,
    private readonly loadRepository: LoadRepository,
    private readonly stageService: LoadStageService,
    private readonly bidRepository: LoadBidRepository,
    private readonly memoRepository: LoadMemoRepository,
    private readonly loadActivityService: LoadActivityService,
    private readonly auditService: AuditService,
    private readonly settings: SettingsReader,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.cancellations = dataSource.getRepository(LoadCancellationEntity);
  }

  setCancelledHook(hook: LoadCancelledHook): void {
    this.cancelledHook = hook;
  }

  setShipperNotifier(notifier: NonNullable<LoadCancelService['shipperNotifier']>): void {
    this.shipperNotifier = notifier;
  }

  /** LS_N_0133 — the driver on the load is told the trip is cancelled. */
  setTripCancelledHook(hook: TripCancelledHook): void {
    this.tripCancelledHook = hook;
  }

  /** The shipper cancels — at once, on any route, until Loaded. */
  async cancel(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: CancelLoadInput,
  ): Promise<CancelLoadResult> {
    try {
      return await this.cancelAs('shipper', tenantId, actorId, loadId, input);
    } catch (error) {
      rethrow(error, 'Failed to cancel the load');
    }
  }

  /** Loadsmart's admin cancels the load from the console — at once, until Loaded. */
  async cancelByLoadsmart(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: CancelLoadInput,
  ): Promise<CancelLoadResult> {
    try {
      return await this.cancelAs('loadsmart', tenantId, actorId, loadId, input);
    } catch (error) {
      rethrow(error, 'Failed to cancel the load');
    }
  }

  private async cancelAs(
    by: LoadCancelledBy,
    tenantId: string,
    actorId: string,
    loadId: string,
    input: CancelLoadInput,
  ): Promise<CancelLoadResult> {
    const load = await this.loadRepository.findById(tenantId, loadId);
    if (!load) throw new NotFoundError(`Load ${loadId} not found`);
    this.assertCancellable(load);
    const reason = await this.assertReason(load, input.reasonCode);
    const note = input.note?.trim() || null;

    const updated = await this.cancelNow(
      load,
      actorId,
      by === 'shipper' ? 'shipper' : 'ls_team',
      reason.code,
    );
    // A request made under the old approval flow and still waiting is closed by this cancellation
    // rather than left in Super Admin's queue.
    const pending = await this.cancellations.findOneBy({
      tenantId,
      loadId,
      kind: 'load',
      status: 'pending',
    });
    const decided = by === 'loadsmart' ? { decidedBy: actorId, decidedAt: this.now() } : {};
    let cancellation: LoadCancellationEntity;
    if (pending) {
      await this.cancellations.update(
        { id: pending.id },
        {
          status: 'approved',
          reasonCode: reason.code,
          note: note ?? pending.note,
          cancelledBy: actorId,
          decidedBy: actorId,
          decidedAt: this.now(),
          decisionNote: by === 'shipper' ? 'Cancelled by the shipper' : 'Cancelled by Loadsmart',
        },
      );
      cancellation = (await this.cancellations.findOneBy({ id: pending.id }))!;
    } else {
      cancellation = await this.cancellations.save(
        this.cancellations.create({
          tenantId,
          loadId,
          kind: 'load',
          status: 'approved',
          reasonCode: reason.code,
          note,
          nextStep: null,
          fromStage: load.status,
          transporterId: load.transporterId,
          vehicleNumber: load.vehicleNumber,
          driverName: load.driverName,
          driverMobile: load.driverNumber,
          cancelledBy: actorId,
          ...decided,
        }),
      );
    }

    if (this.cancelledHook) {
      try {
        await this.cancelledHook(updated, by, cancellation);
      } catch (error) {
        console.warn(`[loads] cancelled hook failed for load ${loadId}`, error);
      }
    }
    try {
      await this.shipperNotifier?.({
        tenantId,
        loadId,
        cancelledBy: by,
        reason: reason.label ?? null,
      });
    } catch (error) {
      console.warn(`[loads] LS_N_0101 failed for load ${loadId}`, error);
    }
    return { outcome: 'cancelled', load: updated, cancellation };
  }

  /** "Withdraw load" — "you can withdraw the load until you accept the load memo". The same
   *  write as a cancellation (open bids rejected, an open memo withdrawn), allowed only before
   *  the memo is accepted. */
  async withdraw(
    tenantId: string,
    actorId: string,
    loadId: string,
    input: WithdrawLoadInput,
  ): Promise<CancelLoadResult> {
    try {
      const load = await this.loadRepository.findById(tenantId, loadId);
      if (!load) throw new NotFoundError(`Load ${loadId} not found`);
      if (load.memoAcceptedAt || !LOAD_WITHDRAWABLE_STAGES.includes(load.status)) {
        throw new ConflictError(
          load.status === 'cancelled'
            ? 'This load is already cancelled'
            : 'A load can be withdrawn only until the load memo is accepted — cancel it instead',
        );
      }
      return await this.cancel(tenantId, actorId, loadId, {
        reasonCode: input.reasonCode ?? WITHDRAW_DEFAULT_REASON,
        ...(input.note ? { note: input.note } : {}),
      });
    } catch (error) {
      rethrow(error, 'Failed to withdraw the load');
    }
  }

  /** What the cancel form needs: whether this load can be cancelled now (and why not), the
   *  latest cancellation, and the active reason codes from the settings the load was posted
   *  under (also used to cancel a truck). A cancellation never waits for Loadsmart now, so
   *  `needsLoadsmartApproval` is always false (kept for older clients). */
  async options(tenantId: string, loadId: string) {
    try {
      const load = await this.loadRepository.findById(tenantId, loadId);
      if (!load) throw new NotFoundError(`Load ${loadId} not found`);
      const [{ values }, pending, latest] = await Promise.all([
        this.settings.forLoad(load),
        this.cancellations.findOneBy({ tenantId, loadId, kind: 'load', status: 'pending' }),
        this.cancellations.findOne({
          where: { tenantId, loadId, kind: 'load' },
          order: { createdAt: 'DESC' },
        }),
      ]);
      const cancellable = LOAD_CANCELLABLE_STAGES.includes(load.status);
      return {
        canCancel: cancellable,
        blocker: cancellable
          ? null
          : load.status === 'cancelled'
            ? 'This load is already cancelled'
            : 'A load can be cancelled only before it is Loaded',
        needsLoadsmartApproval: false,
        pending,
        latest,
        cancelledAt: load.cancelledAt,
        cancelledFromStage: load.cancelledFromStage,
        reasonCodes: values.reasonCodes
          .filter((reason) => reason.active)
          .map(({ code, label }) => ({ code, label })),
      };
    } catch (error) {
      rethrow(error, 'Failed to read the cancellation options');
    }
  }

  /** Super Admin's queue: requests made under the old approval flow still waiting, oldest first.
   *  New cancellations never land here (they take effect at once). */
  listPending(): Promise<LoadCancellationEntity[]> {
    return this.cancellations.find({
      where: { kind: 'load', status: 'pending' },
      relations: { load: true },
      order: { createdAt: 'ASC' },
    });
  }

  /** Super Admin approves (the load is cancelled) or rejects (it carries on) a request. */
  async decide(
    actorId: string,
    cancellationId: string,
    input: { decision: 'approved' | 'rejected'; note?: string },
  ): Promise<CancelLoadResult> {
    try {
      const row = await this.cancellations.findOneBy({ id: cancellationId, kind: 'load' });
      if (!row) throw new NotFoundError(`Cancellation ${cancellationId} not found`);
      if (row.status !== 'pending')
        throw new ConflictError(`This request is already ${row.status}`);
      const load = await this.loadRepository.findById(row.tenantId, row.loadId);
      if (!load) throw new NotFoundError(`Load ${row.loadId} not found`);
      const note = input.note?.trim() || null;
      if (input.decision === 'rejected' && !note) {
        throw new ValidationError('Say why the cancellation is rejected');
      }

      let updated = load;
      if (input.decision === 'approved') {
        // It may have been Loaded while the request waited.
        this.assertCancellable(load);
        updated = await this.cancelNow(load, actorId, 'ls_team', row.reasonCode);
      } else {
        await this.loadActivityService.record(
          row.tenantId,
          row.loadId,
          actorId,
          'LOAD_CANCEL_REJECTED',
          null,
          null,
          { cancellationId: row.id, note },
        );
      }
      const result = await this.cancellations.update(
        { id: row.id, status: 'pending' },
        { status: input.decision, decidedBy: actorId, decidedAt: this.now(), decisionNote: note },
      );
      if (!result.affected) throw new ConflictError('The request changed — reload it');
      await this.auditService.log({
        tenantId: row.tenantId,
        userId: actorId,
        action: 'LOAD_CANCEL_DECIDED',
        resourceType: 'load',
        newData: { id: row.loadId, cancellationId: row.id, decision: input.decision, note },
      });
      const cancellation = (await this.cancellations.findOneBy({ id: row.id }))!;
      if (input.decision === 'approved' && this.cancelledHook) {
        await this.cancelledHook(updated, 'loadsmart', cancellation).catch((error) =>
          console.warn(`[loads] cancelled hook failed for load ${row.loadId}`, error),
        );
      }
      return {
        outcome: input.decision === 'approved' ? 'cancelled' : 'pending',
        load: updated,
        cancellation,
      };
    } catch (error) {
      rethrow(error, 'Failed to decide the cancellation');
    }
  }

  private async cancelNow(
    load: LoadEntity,
    actorId: string,
    actorType: 'shipper' | 'ls_team',
    reasonCode: string,
  ): Promise<LoadEntity> {
    const now = this.now();
    const updated = await this.stageService.transition({
      tenantId: load.tenantId,
      loadId: load.id,
      trigger: 'load_cancelled',
      actorType,
      actorId,
      load,
      auditAction: 'LOAD_CANCELLED',
      fields: { cancelledAt: now, cancelledFromStage: load.status, updatedBy: actorId },
      metadata: { reasonCode },
    });
    await this.bidRepository.rejectAllOpen(load.tenantId, load.id, actorId);
    const memo = await this.memoRepository.findLatest(load.tenantId, load.id);
    if (memo?.status === 'sent') await this.memoRepository.markWithdrawn(memo);
    await this.loadActivityService.record(
      load.tenantId,
      load.id,
      actorId,
      'LOAD_CANCELLED',
      load.status,
      'cancelled',
      { reasonCode },
    );
    // The load from before the cancel names the driver.
    await this.tripCancelledHook?.(load);
    return updated;
  }

  private assertCancellable(load: LoadEntity): void {
    if (!LOAD_CANCELLABLE_STAGES.includes(load.status)) {
      throw new ConflictError(
        load.status === 'cancelled'
          ? 'This load is already cancelled'
          : 'A load can be cancelled only before it is Loaded',
      );
    }
  }

  private async assertReason(load: LoadEntity, code: string) {
    const { values } = await this.settings.forLoad(load);
    const reason = values.reasonCodes.find((reason) => reason.code === code && reason.active);
    if (!reason) throw new ValidationError(`"${code}" is not an active reason code`);
    return reason;
  }
}
