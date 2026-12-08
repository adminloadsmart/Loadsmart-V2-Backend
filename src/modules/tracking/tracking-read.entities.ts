import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * Read-only views of tables the tracking service (Loadsmart-tracking) owns in the shared
 * database's `tracking` schema. That service creates and migrates them; this backend only reads
 * them (Tracking's desk: last ping, SIM consent, open alerts). Only the columns read here are
 * mapped. Never written from this side.
 */

/** One GPS / app / SIM fix. The table has no primary key of its own; TypeORM needs one, so the
 *  natural one (vehicle, source, time) is declared — reads only. */
@Entity({ schema: 'tracking', name: 'location_points', synchronize: false })
export class TrackingLocationPointEntity {
  @PrimaryColumn({ name: 'vehicle_id', type: 'uuid' }) vehicleId!: string;
  @PrimaryColumn({ type: 'text' }) source!: string;
  @PrimaryColumn({ name: 'recorded_at', type: 'timestamptz' }) recordedAt!: Date;
  @Column({ name: 'trip_id', type: 'uuid', nullable: true }) tripId!: string | null;
}

/** A driver's SIM-tracking consent, per mobile number (about 9 months). */
@Entity({ schema: 'tracking', name: 'sim_consents', synchronize: false })
export class TrackingSimConsentEntity {
  @PrimaryColumn({ type: 'text' }) phone!: string;
  @Column({ type: 'text' }) status!: string;
  @Column({ name: 'valid_until', type: 'timestamptz', nullable: true }) validUntil!: Date | null;
  @Column({ name: 'withdrawn_at', type: 'timestamptz', nullable: true }) withdrawnAt!: Date | null;
}

/** An alert the tracking service raised on a trip (halt, delay, deviation…). */
@Entity({ schema: 'tracking', name: 'alerts', synchronize: false })
export class TrackingAlertEntity {
  @PrimaryColumn({ type: 'uuid' }) id!: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Column({ name: 'trip_id', type: 'uuid', nullable: true }) tripId!: string | null;
  @Column({ name: 'rule_id', type: 'text' }) ruleId!: string;
  /** info | warning | medium | high | critical */
  @Column({ type: 'text' }) severity!: string;
  /** open | acknowledged | closed */
  @Column({ type: 'text' }) status!: string;
  @Column({ type: 'text' }) title!: string;
  @Column({ type: 'jsonb' }) payload!: Record<string, unknown>;
  @Column({ name: 'repeat_count', type: 'int' }) repeatCount!: number;
  @Column({ name: 'opened_at', type: 'timestamptz' }) openedAt!: Date;
  @Column({ name: 'acknowledged_by', type: 'uuid', nullable: true }) acknowledgedBy!: string | null;
  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true }) closedAt!: Date | null;
  @Column({ name: 'close_reason', type: 'text', nullable: true }) closeReason!: string | null;
}
