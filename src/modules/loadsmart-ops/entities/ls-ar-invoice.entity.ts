import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { ArInvoiceStatus, BillingParty } from '../ar-rules';

/** A Zoho invoice on a balance ticket (handover §9.5): accounts create it in Zoho Books from the
 *  sheet the app produced; AR uploads the PDF with its number and the app emails it. Always
 *  addressed to the shipper, even when the consignee pays. A cancelled one stays on record. */
@Entity({ schema: 'loads', name: 'ls_ar_invoices' })
@Index('idx_ls_ar_invoices_ticket', ['ticketId'])
export class LsArInvoiceEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'ticket_id', type: 'uuid' })
  ticketId!: string;

  @Column({ name: 'load_id', type: 'uuid' })
  loadId!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'invoice_number', type: 'varchar', length: 20 })
  invoiceNumber!: string;

  /** What the invoice collects (the Zoho total; defaults to the balance to invoice). */
  @Column({ type: 'numeric', precision: 14, scale: 2 })
  amount!: string;

  /** The advance was still unpaid when this invoice was made, so it is collected with the balance. */
  @Column({ name: 'advance_included', type: 'boolean', default: false })
  advanceIncluded!: boolean;

  @Column({ name: 'sheet_file_key', type: 'varchar', length: 500, nullable: true })
  sheetFileKey!: string | null;

  @Column({ name: 'pdf_file_key', type: 'varchar', length: 500 })
  pdfFileKey!: string;

  /** Edited for this invoice only; null uses the shipper master's. */
  @Column({ name: 'bill_to', type: 'jsonb', nullable: true })
  billTo!: BillingParty | null;

  @Column({ name: 'ship_to', type: 'jsonb', nullable: true })
  shipTo!: BillingParty | null;

  @Column({ name: 'sent_to', type: 'varchar', length: 200, nullable: true })
  sentTo!: string | null;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt!: Date | null;

  /** The IST day the app emailed it — the invoice receipt date. */
  @Column({ name: 'receipt_date', type: 'date', nullable: true })
  receiptDate!: string | null;

  @Column({ name: 'combined_invoice_id', type: 'uuid', nullable: true })
  combinedInvoiceId!: string | null;

  @Column({ type: 'varchar', length: 10, default: 'draft' })
  status!: ArInvoiceStatus;

  @Column({ name: 'cancel_reason', type: 'varchar', length: 30, nullable: true })
  cancelReason!: string | null;

  @Column({ name: 'cancel_remark', type: 'text', nullable: true })
  cancelRemark!: string | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  @Column({ name: 'reissued_from_id', type: 'uuid', nullable: true })
  reissuedFromId!: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @VersionColumn()
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
