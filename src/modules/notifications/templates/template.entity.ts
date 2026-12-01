import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ schema: 'notifications', name: 'notification_templates' })
export class NotificationTemplateEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** The old env var name this template id replaced, e.g. MSG91_SMS_TEMPLATE_OTP. */
  @Column({ type: 'varchar', length: 120, nullable: true, unique: true })
  key!: string | null;

  /** The MSG91 template id (SMS Flow / email) or WhatsApp template name. */
  @Column({ name: 'template_id' })
  templateId!: string;

  @Column({ type: 'varchar', nullable: true })
  body!: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
