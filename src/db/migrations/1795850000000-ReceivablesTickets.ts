import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Receivables (handover §9): AR works on tickets — an advance ticket and a balance ticket per load —
 * each claimed, worked and closed on its own, with payments (cheques, deductions, back dating),
 * follow-ups and reminders, the three-step Zoho invoice flow, combined invoices, the consignee
 * contact and the original POD sent on to the shipper. The shipper master gains the fields AR
 * reads (weekly combined billing, accounts contact, bill-to and ship-to).
 */
export class ReceivablesTickets1795850000000 implements MigrationInterface {
  name = 'ReceivablesTickets1795850000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."ls_commercial_terms"
        ADD COLUMN IF NOT EXISTS "weekly_combined_billing" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "accounts_contact_name" varchar(150),
        ADD COLUMN IF NOT EXISTS "accounts_contact_phone" varchar(20),
        ADD COLUMN IF NOT EXISTS "accounts_contact_email" varchar(200),
        ADD COLUMN IF NOT EXISTS "bill_to" jsonb,
        ADD COLUMN IF NOT EXISTS "ship_to" jsonb
    `);

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_combined_invoices" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "tenant_id" uuid NOT NULL,
        "combined_number" varchar(20) NOT NULL,
        "owner_id" uuid NOT NULL,
        "status" varchar(10) NOT NULL DEFAULT 'draft',
        "summary_file_key" varchar(500),
        "sent_to" varchar(200),
        "sent_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_combined_invoices" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_ls_combined_invoices_number" UNIQUE ("combined_number")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_ar_tickets" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "ticket_number" varchar(20) NOT NULL,
        "tenant_id" uuid NOT NULL,
        "load_id" uuid NOT NULL,
        "sourcing_id" uuid NOT NULL,
        "kind" varchar(10) NOT NULL,
        "owner_id" uuid,
        "claimed_at" timestamptz,
        "released_at" timestamptz,
        "stage" varchar(30) NOT NULL,
        "closed_how" varchar(20),
        "closed_remark" text,
        "closed_by" uuid,
        "closed_at" timestamptz,
        "reopen_history" jsonb NOT NULL DEFAULT '[]',
        "advance_requested_at" timestamptz,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_ar_tickets" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_ls_ar_tickets_number" UNIQUE ("ticket_number"),
        CONSTRAINT "UQ_ls_ar_tickets_load_kind" UNIQUE ("load_id", "kind"),
        CONSTRAINT "FK_ls_ar_tickets_sourcing" FOREIGN KEY ("sourcing_id")
          REFERENCES "loads"."ls_sourcings"("id") ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ls_ar_tickets_owner" ON "loads"."ls_ar_tickets" ("owner_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_ls_ar_tickets_stage" ON "loads"."ls_ar_tickets" ("stage")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_ls_ar_tickets_tenant" ON "loads"."ls_ar_tickets" ("tenant_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_ar_invoices" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "ticket_id" uuid NOT NULL,
        "load_id" uuid NOT NULL,
        "tenant_id" uuid NOT NULL,
        "invoice_number" varchar(20) NOT NULL,
        "amount" numeric(14,2) NOT NULL,
        "advance_included" boolean NOT NULL DEFAULT false,
        "sheet_file_key" varchar(500),
        "pdf_file_key" varchar(500) NOT NULL,
        "bill_to" jsonb,
        "ship_to" jsonb,
        "sent_to" varchar(200),
        "sent_at" timestamptz,
        "receipt_date" date,
        "combined_invoice_id" uuid,
        "status" varchar(10) NOT NULL DEFAULT 'draft',
        "cancel_reason" varchar(30),
        "cancel_remark" text,
        "cancelled_at" timestamptz,
        "reissued_from_id" uuid,
        "created_by" uuid,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_ar_invoices" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ls_ar_invoices_ticket" FOREIGN KEY ("ticket_id")
          REFERENCES "loads"."ls_ar_tickets"("id") ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ls_ar_invoices_ticket" ON "loads"."ls_ar_invoices" ("ticket_id")`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_ls_ar_invoices_number_live" ON "loads"."ls_ar_invoices" ("invoice_number")
       WHERE "status" <> 'cancelled'
    `);

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_ar_payments" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "ticket_id" uuid NOT NULL,
        "load_id" uuid NOT NULL,
        "amount" numeric(14,2) NOT NULL,
        "paid_on" date NOT NULL,
        "mode" varchar(10) NOT NULL,
        "mode_note" varchar(200),
        "paid_from" varchar(200),
        "payer" varchar(10) NOT NULL DEFAULT 'shipper',
        "utr_reference" varchar(100),
        "proof_file_key" varchar(500),
        "tds_held" numeric(14,2) NOT NULL DEFAULT 0,
        "deductions" jsonb NOT NULL DEFAULT '[]',
        "remark" text,
        "cheque_number" varchar(6),
        "cheque_bank" varchar(150),
        "cheque_branch" varchar(150),
        "cheque_date" date,
        "cheque_status" varchar(10),
        "cheque_cleared_on" date,
        "cheque_bounced_on" date,
        "cheque_bounce_reason" text,
        "combined_payment_id" uuid,
        "paid_with_balance" boolean NOT NULL DEFAULT false,
        "edit_history" jsonb NOT NULL DEFAULT '[]',
        "recorded_by" uuid,
        "recorded_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_ar_payments" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ls_ar_payments_ticket" FOREIGN KEY ("ticket_id")
          REFERENCES "loads"."ls_ar_tickets"("id") ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ls_ar_payments_ticket" ON "loads"."ls_ar_payments" ("ticket_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_ls_ar_payments_utr" ON "loads"."ls_ar_payments" ("utr_reference")`,
    );

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_ar_follow_ups" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "ticket_id" uuid NOT NULL,
        "mode" varchar(10) NOT NULL,
        "with_whom" varchar(200) NOT NULL,
        "note" text NOT NULL,
        "attachment_file_key" varchar(500),
        "happened_at" timestamptz NOT NULL,
        "created_by" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_ar_follow_ups" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ls_ar_follow_ups_ticket" FOREIGN KEY ("ticket_id")
          REFERENCES "loads"."ls_ar_tickets"("id") ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ls_ar_follow_ups_ticket" ON "loads"."ls_ar_follow_ups" ("ticket_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_ar_reminders" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "ticket_id" uuid NOT NULL,
        "remind_on" date NOT NULL,
        "remind_time" varchar(5) NOT NULL,
        "mode" varchar(10) NOT NULL,
        "to_whom" varchar(200) NOT NULL,
        "note" text,
        "done_at" timestamptz,
        "created_by" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_ar_reminders" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ls_ar_reminders_ticket" FOREIGN KEY ("ticket_id")
          REFERENCES "loads"."ls_ar_tickets"("id") ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ls_ar_reminders_ticket" ON "loads"."ls_ar_reminders" ("ticket_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_consignee_contacts" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "load_id" uuid NOT NULL,
        "name" varchar(150) NOT NULL,
        "phone" varchar(20) NOT NULL,
        "email" varchar(200),
        "updated_by" uuid,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_consignee_contacts" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_ls_consignee_contacts_load" UNIQUE ("load_id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_ar_pod_dispatches" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "load_id" uuid NOT NULL,
        "tenant_id" uuid NOT NULL,
        "sent_via" varchar(10) NOT NULL,
        "courier_name" varchar(100),
        "awb" varchar(20),
        "sent_on" date NOT NULL,
        "expected_on" date,
        "received_by_shipper_on" date,
        "received_recorded_at" timestamptz,
        "created_by" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_ar_pod_dispatches" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_ls_ar_pod_dispatches_load" UNIQUE ("load_id")
      )
    `);

    // Backfill: an advance ticket for every load already loaded (with an advance), a balance
    // ticket for every load whose POD image is in. Open until a payment closes them.
    await queryRunner.query(`
      INSERT INTO "loads"."ls_ar_tickets"
        ("ticket_number","tenant_id","load_id","sourcing_id","kind","stage","created_at")
      SELECT 'AR-A' || ROW_NUMBER() OVER (ORDER BY l."loading_confirmed_at", l."id"),
             s."tenant_id", l."id", s."id", 'advance', 'advance_due', l."loading_confirmed_at"
        FROM "loads"."ls_sourcings" s
        JOIN "loads"."loads" l ON l."id" = s."load_id"
        LEFT JOIN "loads"."ls_commercial_terms" t ON t."tenant_id" = s."tenant_id"
       WHERE s."status" = 'won' AND l."loading_confirmed_at" IS NOT NULL
         AND COALESCE(l."advance_percentage", t."shipper_advance_percent", 0) > 0
    `);
    await queryRunner.query(`
      INSERT INTO "loads"."ls_ar_tickets"
        ("ticket_number","tenant_id","load_id","sourcing_id","kind","stage","created_at")
      SELECT 'AR-B' || ROW_NUMBER() OVER (ORDER BY l."delivered_at", l."id"),
             s."tenant_id", l."id", s."id", 'balance', 'pod_image_in', COALESCE(l."delivered_at", now())
        FROM "loads"."ls_sourcings" s
        JOIN "loads"."loads" l ON l."id" = s."load_id"
       WHERE s."status" = 'won' AND l."pod_file_key" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [
      'ls_ar_pod_dispatches',
      'ls_consignee_contacts',
      'ls_ar_reminders',
      'ls_ar_follow_ups',
      'ls_ar_payments',
      'ls_ar_invoices',
      'ls_ar_tickets',
      'ls_combined_invoices',
    ]) {
      await queryRunner.query(`DROP TABLE IF EXISTS "loads"."${table}"`);
    }
    await queryRunner.query(`
      ALTER TABLE "loads"."ls_commercial_terms"
        DROP COLUMN IF EXISTS "weekly_combined_billing",
        DROP COLUMN IF EXISTS "accounts_contact_name",
        DROP COLUMN IF EXISTS "accounts_contact_phone",
        DROP COLUMN IF EXISTS "accounts_contact_email",
        DROP COLUMN IF EXISTS "bill_to",
        DROP COLUMN IF EXISTS "ship_to"
    `);
  }
}
