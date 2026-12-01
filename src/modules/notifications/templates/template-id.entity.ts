import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * One MSG91 template id/name per row, keyed by the env var name it used to live in
 * (e.g. MSG91_SMS_TEMPLATE_OTP → '6aca…'). Read through template-ids.ts, never directly.
 */
@Entity({ schema: 'notifications', name: 'template_ids' })
export class NotificationTemplateIdEntity {
  @PrimaryColumn({ type: 'varchar', length: 120 })
  key!: string;

  @Column({ type: 'varchar', length: 255 })
  value!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
