import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Payables (handover §8): the carrier balance becomes balance REQUESTS — several per load, each
 * with its own BR number, decided by Super Admin and paid in one or more transfers — with AP
 * deductions, the original POD's delivery method / lost mark, and a saved AP status for the queue.
 * The single `balance` row in ls_partner_payments is carried over as the load's first request.
 */
export class PayablesBalanceRequests1795840000000 implements MigrationInterface {
  name = 'PayablesBalanceRequests1795840000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."ls_original_pods"
        ADD COLUMN IF NOT EXISTS "method" varchar(10),
        ADD COLUMN IF NOT EXISTS "expected_on" date,
        ADD COLUMN IF NOT EXISTS "note" text,
        ADD COLUMN IF NOT EXISTS "received_on" date,
        ADD COLUMN IF NOT EXISTS "lost_by" varchar(10),
        ADD COLUMN IF NOT EXISTS "lost_on" date,
        ADD COLUMN IF NOT EXISTS "lost_note" text
    `);
    await queryRunner.query(`
      UPDATE "loads"."ls_original_pods"
         SET "received_on" = ("received_at" AT TIME ZONE 'Asia/Kolkata')::date
       WHERE "received_at" IS NOT NULL AND "received_on" IS NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "loads"."ls_sourcings"
        ADD COLUMN IF NOT EXISTS "ap_status" varchar(30)
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_ls_sourcings_ap_status" ON "loads"."ls_sourcings" ("ap_status")`,
    );

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_deductions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "sourcing_id" uuid NOT NULL,
        "load_id" uuid NOT NULL,
        "amount" numeric(12,2) NOT NULL,
        "reason" text NOT NULL,
        "source" varchar(20) NOT NULL DEFAULT 'ap',
        "created_by" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_deductions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ls_deductions_sourcing" FOREIGN KEY ("sourcing_id")
          REFERENCES "loads"."ls_sourcings"("id") ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ls_deductions_sourcing" ON "loads"."ls_deductions" ("sourcing_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_balance_requests" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "sourcing_id" uuid NOT NULL,
        "load_id" uuid NOT NULL,
        "partner_id" uuid NOT NULL,
        "request_number" varchar(20) NOT NULL,
        "gross_amount" numeric(12,2) NOT NULL,
        "tds_percent" numeric(5,2) NOT NULL DEFAULT 0,
        "tds_amount" numeric(12,2) NOT NULL,
        "net_amount" numeric(12,2) NOT NULL,
        "note" text,
        "lines" jsonb,
        "status" varchar(12) NOT NULL DEFAULT 'pending',
        "raised_by" uuid,
        "raised_at" timestamptz,
        "decided_by" uuid,
        "decided_at" timestamptz,
        "decision_reason" text,
        "withdrawn_at" timestamptz,
        "paid_at" timestamptz,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_balance_requests" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_ls_balance_requests_number" UNIQUE ("request_number"),
        CONSTRAINT "FK_ls_balance_requests_sourcing" FOREIGN KEY ("sourcing_id")
          REFERENCES "loads"."ls_sourcings"("id") ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ls_balance_requests_sourcing" ON "loads"."ls_balance_requests" ("sourcing_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_ls_balance_requests_status" ON "loads"."ls_balance_requests" ("status")`,
    );

    await queryRunner.query(`
      CREATE TABLE "loads"."ls_balance_payments" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "request_id" uuid NOT NULL,
        "sourcing_id" uuid NOT NULL,
        "load_id" uuid NOT NULL,
        "amount" numeric(12,2) NOT NULL,
        "utr_reference" varchar(100) NOT NULL,
        "mode" varchar(10) NOT NULL,
        "paid_on" date NOT NULL,
        "proof_file_key" varchar(500) NOT NULL,
        "recorded_by" uuid,
        "recorded_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_balance_payments" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ls_balance_payments_request" FOREIGN KEY ("request_id")
          REFERENCES "loads"."ls_balance_requests"("id") ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ls_balance_payments_request" ON "loads"."ls_balance_payments" ("request_id")`,
    );

    // Carry the single balance row over as the load's first request (BR-1, BR-2, …).
    await queryRunner.query(`
      INSERT INTO "loads"."ls_balance_requests"
        ("sourcing_id","load_id","partner_id","request_number","gross_amount","tds_percent",
         "tds_amount","net_amount","lines","status","raised_by","raised_at","decided_by",
         "decided_at","decision_reason","paid_at")
      SELECT p."sourcing_id", p."load_id", p."partner_id",
             'BR-' || ROW_NUMBER() OVER (ORDER BY p."created_at", p."id"),
             p."gross_amount", 0, p."tds_amount", p."net_amount", p."lines",
             CASE p."status" WHEN 'approved' THEN 'approved' WHEN 'paid' THEN 'approved'
                             WHEN 'rejected' THEN 'rejected' ELSE 'pending' END,
             p."raised_by", p."raised_at", p."decided_by", p."decided_at", p."decision_reason",
             CASE WHEN p."status" = 'paid' THEN p."paid_at" END
        FROM "loads"."ls_partner_payments" p
       WHERE p."payment_type" = 'balance'
    `);
    await queryRunner.query(`
      INSERT INTO "loads"."ls_balance_payments"
        ("request_id","sourcing_id","load_id","amount","utr_reference","mode","paid_on",
         "proof_file_key","recorded_by","recorded_at")
      SELECT r."id", p."sourcing_id", p."load_id", COALESCE(p."paid_amount", p."net_amount"),
             COALESCE(p."utr_reference", 'NA'), COALESCE(p."payment_mode", 'neft'),
             (p."paid_at" AT TIME ZONE 'Asia/Kolkata')::date,
             COALESCE(p."proof_file_key", ''), p."paid_by", p."paid_at"
        FROM "loads"."ls_partner_payments" p
        JOIN "loads"."ls_balance_requests" r
          ON r."sourcing_id" = p."sourcing_id" AND r."paid_at" IS NOT NULL
       WHERE p."payment_type" = 'balance' AND p."status" = 'paid'
    `);
    await queryRunner.query(
      `DELETE FROM "loads"."ls_partner_payments" WHERE "payment_type" = 'balance'`,
    );
    // Nobody in Payables owns a load yet, so every load already on the tracker starts in New.
    await queryRunner.query(`
      UPDATE "loads"."ls_sourcings" SET "ap_status" = 'new'
       WHERE "id" IN (SELECT "sourcing_id" FROM "loads"."ls_original_pods")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "loads"."ls_balance_payments"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "loads"."ls_balance_requests"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "loads"."ls_deductions"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "loads"."idx_ls_sourcings_ap_status"`);
    await queryRunner.query(`ALTER TABLE "loads"."ls_sourcings" DROP COLUMN IF EXISTS "ap_status"`);
    await queryRunner.query(`
      ALTER TABLE "loads"."ls_original_pods"
        DROP COLUMN IF EXISTS "method", DROP COLUMN IF EXISTS "expected_on",
        DROP COLUMN IF EXISTS "note", DROP COLUMN IF EXISTS "received_on",
        DROP COLUMN IF EXISTS "lost_by", DROP COLUMN IF EXISTS "lost_on",
        DROP COLUMN IF EXISTS "lost_note"
    `);
    // The balance rows removed from ls_partner_payments are not restored.
  }
}
