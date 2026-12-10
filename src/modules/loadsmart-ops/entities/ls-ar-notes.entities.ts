import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ArContactMode } from '../ar-rules';

/** A follow-up AR logged against one ticket — the call or email itself is made outside the app
 *  (handover §9.9). Kept on the ticket only. */
@Entity({ schema: 'loads', name: 'ls_ar_follow_ups' })
@Index('idx_ls_ar_follow_ups_ticket', ['ticketId'])
export class LsArFollowUpEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'ticket_id', type: 'uuid' })
  ticketId!: string;

  @Column({ type: 'varchar', length: 10 })
  mode!: ArContactMode;

  @Column({ name: 'with_whom', type: 'varchar', length: 200 })
  withWhom!: string;

  @Column({ type: 'text' })
  note!: string;

  @Column({ name: 'attachment_file_key', type: 'varchar', length: 500, nullable: true })
  attachmentFileKey!: string | null;

  @Column({ name: 'happened_at', type: 'timestamptz' })
  happenedAt!: Date;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** A reminder: shows in Reminders due until marked done; an overdue one shows as missed. */
@Entity({ schema: 'loads', name: 'ls_ar_reminders' })
@Index('idx_ls_ar_reminders_ticket', ['ticketId'])
export class LsArReminderEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'ticket_id', type: 'uuid' })
  ticketId!: string;

  @Column({ name: 'remind_on', type: 'date' })
  remindOn!: string;

  /** IST `HH:mm`. */
  @Column({ name: 'remind_time', type: 'varchar', length: 5 })
  remindTime!: string;

  @Column({ type: 'varchar', length: 10 })
  mode!: ArContactMode;

  @Column({ name: 'to_whom', type: 'varchar', length: 200 })
  toWhom!: string;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ name: 'done_at', type: 'timestamptz', nullable: true })
  doneAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** Who pays the balance when it is the consignee — entered by AR by hand for now (a consignee
 *  master comes later). The invoice still goes to the shipper; follow-ups go to the consignee. */
@Entity({ schema: 'loads', name: 'ls_consignee_contacts' })
export class LsConsigneeContactEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'load_id', type: 'uuid', unique: true })
  loadId!: string;

  @Column({ type: 'varchar', length: 150 })
  name!: string;

  @Column({ type: 'varchar', length: 20 })
  phone!: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  email!: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** The original POD sent on from Loadsmart to the shipper (handover §9.8). Receiving it starts
 *  the due-date clock. */
@Entity({ schema: 'loads', name: 'ls_ar_pod_dispatches' })
export class LsArPodDispatchEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'load_id', type: 'uuid', unique: true })
  loadId!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'sent_via', type: 'varchar', length: 10 })
  sentVia!: 'courier' | 'hand';

  @Column({ name: 'courier_name', type: 'varchar', length: 100, nullable: true })
  courierName!: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  awb!: string | null;

  @Column({ name: 'sent_on', type: 'date' })
  sentOn!: string;

  @Column({ name: 'expected_on', type: 'date', nullable: true })
  expectedOn!: string | null;

  /** The business date the shipper had it (back dating allowed). */
  @Column({ name: 'received_by_shipper_on', type: 'date', nullable: true })
  receivedByShipperOn!: string | null;

  @Column({ name: 'received_recorded_at', type: 'timestamptz', nullable: true })
  receivedRecordedAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** One combined invoice (handover §9.6): two or more of a weekly-billed shipper's balance
 *  tickets, each with its own Zoho invoice, emailed together with a summary sheet. */
@Entity({ schema: 'loads', name: 'ls_combined_invoices' })
export class LsCombinedInvoiceEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'combined_number', type: 'varchar', length: 20, unique: true })
  combinedNumber!: string;

  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId!: string;

  @Column({ type: 'varchar', length: 10, default: 'draft' })
  status!: 'draft' | 'sent';

  @Column({ name: 'summary_file_key', type: 'varchar', length: 500, nullable: true })
  summaryFileKey!: string | null;

  @Column({ name: 'sent_to', type: 'varchar', length: 200, nullable: true })
  sentTo!: string | null;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
