import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import type { BlacklistKind, BlacklistPartyType } from '../blacklist.types';
import { BlacklistEntryEntity } from './blacklist-entry.entity';

/** One identifier of a blacklisted party, normalised, so a match is one indexed lookup. */
@Entity({ schema: 'loads', name: 'blacklist_identifiers' })
@Index('blacklist_identifiers_match_idx', ['partyType', 'kind', 'value'], {
  where: '"active"',
})
@Index('blacklist_identifiers_entry_idx', ['entryId'])
export class BlacklistIdentifierEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'entry_id', type: 'uuid' })
  entryId!: string;

  @ManyToOne(() => BlacklistEntryEntity, (entry) => entry.identifiers, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'entry_id', foreignKeyConstraintName: 'FK_blacklist_identifiers_entry' })
  entry?: BlacklistEntryEntity;

  @Column({ name: 'party_type', type: 'varchar', length: 10 })
  partyType!: BlacklistPartyType;

  @Column({ type: 'varchar', length: 10 })
  kind!: BlacklistKind;

  @Column({ type: 'varchar', length: 40 })
  value!: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  tag!: 'new_owner' | null;

  /** False once the entry is lifted. */
  @Column({ type: 'boolean', default: true })
  active!: boolean;
}
