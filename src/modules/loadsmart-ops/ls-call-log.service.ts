import { IsNull, Not } from 'typeorm';
import { rethrow } from '../../shared/errors';
import { TrackingClient } from '../../adapters/tracking.client';
import { AuditService } from '../audit/audit.service';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LsCallLogEntity } from './entities/ls-call-log.entity';
import { CallContact, CallOutcome, EtaTarget } from './loadsmart.types';
import { LoadsmartRepository } from './loadsmart.repository';
import { LsServiceBase } from './ls-base';

export interface CallLogInput {
  contact: CallContact;
  phone?: string;
  outcome: CallOutcome;
  note?: string;
  /** Where the truck is, as the driver said it. Left out, tracking's position is used when fresh. */
  locationLabel?: string;
  latitude?: number;
  longitude?: number;
  /** When the truck reaches the loading (or unloading) point, as the driver said it. */
  etaAt?: Date;
  etaTarget?: EtaTarget;
}

/** A position older than this is not filled in automatically. */
const FRESH_POSITION_MS = 30 * 60 * 1000;

/**
 * Tracking's call log: every call about a Loadsmart load. A call can carry the truck's current
 * location and its ETA to the loading point; with SIM/GPS tracking on, the location is captured
 * from the tracking service when the caller gives none. The latest call with a location (or ETA)
 * is what the load's panel shows as the truck's current location and ETA.
 */
export class LsCallLogService extends LsServiceBase {
  constructor(
    repository: LoadsmartRepository,
    loadActivityService: LoadActivityService,
    auditService: AuditService,
    private readonly trackingClient: TrackingClient,
    now?: () => Date,
  ) {
    super(repository, loadActivityService, auditService, now);
  }

  async logCall(actorId: string, loadId: string, input: CallLogInput): Promise<LsCallLogEntity> {
    try {
      const sourcing = await this.assertWonLoad(loadId);
      const now = this.now();
      let { latitude, longitude, locationLabel } = input;
      let locationSource: 'call' | 'tracking' | null =
        latitude !== undefined || locationLabel ? 'call' : null;
      if (!locationSource) {
        // SIM/GPS tracking is on: take the position the tracking service holds.
        const { position } = await this.trackingClient.getTrip(sourcing.tenantId, loadId);
        if (position && now.getTime() - position.recordedAt.getTime() <= FRESH_POSITION_MS) {
          latitude = position.lat;
          longitude = position.lng;
          locationLabel = position.placeName ?? undefined;
          locationSource = 'tracking';
        }
      }
      return await this.repository.callLogs.save(
        this.repository.callLogs.create({
          tenantId: sourcing.tenantId,
          loadId,
          sourcingId: sourcing.id,
          calledBy: actorId,
          calledAt: now,
          contact: input.contact,
          phone: input.phone ?? null,
          outcome: input.outcome,
          note: input.note ?? null,
          locationLabel: locationLabel ?? null,
          latitude: latitude === undefined ? null : String(latitude),
          longitude: longitude === undefined ? null : String(longitude),
          locationSource,
          etaAt: input.etaAt ?? null,
          etaTarget: input.etaAt ? (input.etaTarget ?? 'loading') : null,
        }),
      );
    } catch (error) {
      rethrow(error, 'Failed to log the call');
    }
  }

  async listCalls(loadId: string, limit = 100): Promise<LsCallLogEntity[]> {
    const sourcing = await this.assertWonLoad(loadId);
    return this.repository.callLogs.find({
      where: { loadId, tenantId: sourcing.tenantId },
      order: { calledAt: 'DESC' },
      take: Math.min(limit, 200),
    });
  }

  /** Tracking's older calls (ls_call_logs), latest first. */
  async callLog(loadId: string, limit = 100) {
    const sourcing = await this.assertWonLoad(loadId);
    const take = Math.min(limit, 200);
    const [calls, legacy] = await Promise.all([
      this.repository.loadCalls(loadId, take),
      this.repository.legacyCallLogs(loadId, take),
    ]);
    const names = await this.loadActivityService.namesOf([
      ...calls.map((call) => call.calledByUserId),
      ...legacy.map((call) => call.calledBy),
    ]);
    const entries = [
      ...calls.map((call) => ({
        id: call.id,
        source: 'load_calls' as const,
        at: call.createdAt,
        team: call.team,
        calledBy: { id: call.calledByUserId, name: names.get(call.calledByUserId) ?? null },
        parties: call.parties,
        outcome: call.outcome,
        notes: call.notes,
        price: call.price,
        reminderAt: call.reminderAt,
      })),
      ...legacy.map((call) => ({
        id: call.id,
        source: 'ls_call_logs' as const,
        at: call.calledAt,
        team: 'tracking',
        calledBy: { id: call.calledBy, name: names.get(call.calledBy) ?? null },
        parties: [{ role: call.contact, phone: call.phone }],
        outcome: call.outcome,
        notes: call.note ?? '',
        price: null,
        reminderAt: null,
      })),
    ];
    entries.sort((a, b) => b.at.getTime() - a.at.getTime());
    return { loadId: sourcing.loadId, items: entries.slice(0, take) };
  }

  /** The load's activity, newest first and paged: claims, reassigns,
   *  stage moves (with who moved them), location and ETA entries, edits, documents, charges,
   *  approvals, payments, alerts closed — everything recorded on loads.load_activities. */
  async activity(loadId: string, page = 1, limit = 50) {
    const sourcing = await this.assertWonLoad(loadId);
    const size = Math.min(limit, 200);
    const current = Math.max(page, 1);
    const [rows, total] = await this.repository.loadActivityPage(
      sourcing.tenantId,
      loadId,
      current,
      size,
    );
    const names = await this.loadActivityService.namesOf(rows.map((row) => row.actorId));
    return {
      total,
      page: current,
      limit: size,
      items: rows.map((row) => ({
        id: row.id,
        at: row.createdAt,
        action: row.action,
        // A Loadsmart step is named in toValue (tracking_owner_claimed, partner_advance_paid…).
        step: row.action === 'LOADSMART_STEP' ? row.toValue : null,
        from: row.fromValue,
        to: row.toValue,
        metadata: row.metadata,
        actor: row.actorId ? { id: row.actorId, name: names.get(row.actorId) ?? null } : null,
      })),
    };
  }

  /** The latest call that gave a location, and the latest that gave an ETA — the truck's current
   *  location and its ETA as Tracking last heard them. */
  async latestFromCalls(loadId: string) {
    const [withLocation, withEta] = await Promise.all([
      this.repository.callLogs.findOne({
        where: { loadId, locationSource: Not(IsNull()) },
        order: { calledAt: 'DESC' },
      }),
      this.repository.callLogs.findOne({
        where: { loadId, etaAt: Not(IsNull()) },
        order: { calledAt: 'DESC' },
      }),
    ]);
    return { withLocation, withEta };
  }
}
