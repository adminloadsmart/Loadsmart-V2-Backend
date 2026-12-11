import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { BlacklistEntryStatus, BlacklistPartyType } from '../blacklist.types';
import { BlacklistCatchEntity } from './blacklist-catch.entity';
import { BlacklistIdentifierEntity } from './blacklist-identifier.entity';

/** One blacklisting. Lifting keeps the row as history; blacklisting again makes a new one.
 *  Platform-wide (no tenant). */
@Entity({ schema: 'loads', name: 'blacklist_entries' })
// One live entry per party, so two Super Admins at once leave one.
@Index('blacklist_entries_live_party_uq', ['partyType', 'partyKey'], {
  unique: true,
  where: `"status" = 'blacklisted'`,
})
export class BlacklistEntryEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'party_type', type: 'varchar', length: 10 })
  partyType!: BlacklistPartyType;

  /** The organisation, broker or broker-driver row; null for a truck. */
  @Column({ name: 'party_id', type: 'uuid', nullable: true })
  partyId!: string | null;

  /** Who the entry is about: the party id, a driver's licence number or the truck number. */
  @Column({ name: 'party_key', type: 'varchar', length: 64 })
  partyKey!: string;

  /** Not used yet; kept for fleet owners when they join. */
  @Column({ name: 'via_broker_id', type: 'uuid', nullable: true })
  viaBrokerId!: string | null;

  /** Snapshots at the time of blacklisting. */
  @Column({ type: 'varchar', length: 200 })
  name!: string;

  @Column({ type: 'varchar', length: 300 })
  detail!: string;

  @Column({ name: 'reason_code', type: 'varchar', length: 100 })
  reasonCode!: string;

  @Column({ type: 'varchar', length: 500 })
  reason!: string;

  /** The party's status before, restored on lift. */
  @Column({ name: 'prev_status', type: 'varchar', length: 30, nullable: true })
  prevStatus!: string | null;

  /** A driver has one row per broker: each row's status before, by row id. */
  @Column({ name: 'prev_driver_statuses', type: 'jsonb', nullable: true })
  prevDriverStatuses!: Record<string, string> | null;

  /** A truck's RC owner when it was blacklisted; null when VAHAN couldn't say. */
  @Column({ name: 'rc_owner_name', type: 'varchar', length: 200, nullable: true })
  rcOwnerName!: string | null;

  @Column({ type: 'varchar', length: 12, default: 'blacklisted' })
  status!: BlacklistEntryStatus;

  @Column({ name: 'blacklisted_by', type: 'uuid' })
  blacklistedBy!: string;

  @CreateDateColumn({ name: 'blacklisted_at', type: 'timestamptz' })
  blacklistedAt!: Date;

  @Column({ name: 'lift_reason', type: 'varchar', length: 500, nullable: true })
  liftReason!: string | null;

  @Column({ name: 'lifted_by', type: 'uuid', nullable: true })
  liftedBy!: string | null;

  @Column({ name: 'lifted_at', type: 'timestamptz', nullable: true })
  liftedAt!: Date | null;

  @OneToMany(() => BlacklistIdentifierEntity, (identifier) => identifier.entry)
  identifiers?: BlacklistIdentifierEntity[];

  @OneToMany(() => BlacklistCatchEntity, (hit) => hit.entry)
  catches?: BlacklistCatchEntity[];
}
