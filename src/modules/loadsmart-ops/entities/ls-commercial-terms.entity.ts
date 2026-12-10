import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { BillingInstruction } from '../billing-rules';
import { POD_TYPES, PodType } from '../loadsmart.types';
import { BALANCE_PAYERS, BalancePayer, GST_TREATMENTS, GstTreatment } from '../receivables-rules';

export interface PreapprovedCharge {
  head: string;
  /** Null: any amount. */
  maxAmount: number | null;
}

/** Loadsmart's terms with one shipper — the margin it adds and the trucker advance it pays
 *  partners ("adds the margin and the trucker advance from the masters"). A shipper without a
 *  row gets the defaults in loadsmart.types.ts. */
@Entity({ schema: 'loads', name: 'ls_commercial_terms' })
export class LsCommercialTermsEntity {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'margin_percent', type: 'numeric', precision: 5, scale: 2 })
  marginPercent!: string;

  @Column({ name: 'trucker_advance_percent', type: 'numeric', precision: 5, scale: 2 })
  truckerAdvancePercent!: string;

  /** "Preapproved loading and unloading charges": a charge Loadsmart raises under one of these
   *  heads (up to the amount, when one is set) is approved as it is raised. */
  @Column({ name: 'preapproved_charges', type: 'jsonb', default: () => "'[]'" })
  preapprovedCharges!: PreapprovedCharge[];

  /** "Balance due (credit days from invoice receipt)" — null: the settings' default. */
  @Column({ name: 'credit_days', type: 'integer', nullable: true })
  creditDays!: number | null;

  /** The advance the shipper pays Loadsmart, as a % of freight + approved loading charges, agreed
   *  at onboarding. Null: the load's own advance %, else the settings' default. */
  @Column({
    name: 'shipper_advance_percent',
    type: 'numeric',
    precision: 5,
    scale: 2,
    nullable: true,
  })
  shipperAdvancePercent!: string | null;

  /** Who settles the balance — the shipper, or the consignee at the drop. */
  @Column({
    name: 'balance_payer',
    type: 'enum',
    enum: [...BALANCE_PAYERS],
    enumName: 'ls_balance_payer_enum',
    default: 'shipper',
  })
  balancePayer!: BalancePayer;

  /** How Loadsmart's invoices to this shipper carry GST — reverse charge (the shipper pays it)
   *  or forward charge (Loadsmart charges it). Null: Settings' default. */
  @Column({
    name: 'gst_treatment',
    type: 'enum',
    enum: [...GST_TREATMENTS],
    enumName: 'ls_gst_treatment_enum',
    nullable: true,
  })
  gstTreatment!: GstTreatment | null;

  /** Bill on the POD image, or wait for the physical original. */
  @Column({ name: 'pod_type', type: 'enum', enum: [...POD_TYPES], default: 'image' })
  podType!: PodType;

  /** Applied by the invoice builder, e.g. loading under ₹2,000 not billed. */
  @Column({ name: 'billing_instructions', type: 'jsonb', default: () => "'[]'" })
  billingInstructions!: BillingInstruction[];

  /** Anything else Receivables should know when billing this shipper. */
  @Column({ name: 'billing_note', type: 'text', nullable: true })
  billingNote!: string | null;

  /** Within how many days of loading the shipper's advance is due. Null: none set. */
  @Column({ name: 'shipper_advance_days', type: 'integer', nullable: true })
  shipperAdvanceDays!: number | null;

  /** The shipper needs the physical LR book. */
  @Column({ name: 'physical_lr', type: 'boolean', default: false })
  physicalLr!: boolean;

  @Column({ name: 'physical_lr_note', type: 'text', nullable: true })
  physicalLrNote!: string | null;

  /** Billed weekly on one combined invoice instead of one invoice per load. */
  @Column({ name: 'weekly_combined_billing', type: 'boolean', default: false })
  weeklyCombinedBilling!: boolean;

  /** Where invoices are emailed. */
  @Column({ name: 'accounts_contact_name', type: 'varchar', length: 150, nullable: true })
  accountsContactName!: string | null;

  @Column({ name: 'accounts_contact_phone', type: 'varchar', length: 20, nullable: true })
  accountsContactPhone!: string | null;

  @Column({ name: 'accounts_contact_email', type: 'varchar', length: 200, nullable: true })
  accountsContactEmail!: string | null;

  /** The addresses and GSTIN invoices are made out to. */
  @Column({ name: 'bill_to', type: 'jsonb', nullable: true })
  billTo!: { name: string; gstin: string | null; address: string | null } | null;

  @Column({ name: 'ship_to', type: 'jsonb', nullable: true })
  shipTo!: { name: string; gstin: string | null; address: string | null } | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
