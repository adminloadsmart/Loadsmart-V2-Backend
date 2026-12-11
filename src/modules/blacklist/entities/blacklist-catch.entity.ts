import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { BlacklistKind, BlacklistStep } from '../blacklist.types';
import { BlacklistEntryEntity } from './blacklist-entry.entity';

/** Each time a match stopped someone. */
@Entity({ schema: 'loads', name: 'blacklist_catches' })
@Index('blacklist_catches_entry_idx', ['entryId'])
export class BlacklistCatchEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'entry_id', type: 'uuid' })
  entryId!: string;

  @ManyToOne(() => BlacklistEntryEntity, (entry) => entry.catches, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'entry_id', foreignKeyConstraintName: 'FK_blacklist_catches_entry' })
  entry?: BlacklistEntryEntity;

  @CreateDateColumn({ type: 'timestamptz' })
  at!: Date;

  @Column({ type: 'varchar', length: 12 })
  step!: BlacklistStep;

  @Column({ name: 'matched_on', type: 'varchar', length: 10 })
  matchedOn!: BlacklistKind;

  @Column({ type: 'varchar', length: 40 })
  value!: string;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  context!: {
    note?: string;
    loadId?: string | null;
    applicationId?: string | null;
    actorId?: string | null;
  };
}
