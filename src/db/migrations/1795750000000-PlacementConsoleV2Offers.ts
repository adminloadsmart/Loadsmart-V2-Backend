import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Placement console v2, phase 3a (spec 30 Nov 2026 — Loadsmart's bid to the shipper):
 *  - ls_floor_approvals: a price below the margin floor waiting for, or decided by, Super Admin
 *    (ADM-PLC-028; the Approvals queue). Used once.
 *  - ls_sourcings: the rate agreed with the shipper on a call (LS_N_0137) and when he tapped
 *    Not confirmed by me.
 */
export class PlacementConsoleV2Offers1795750000000 implements MigrationInterface {
  name = 'PlacementConsoleV2Offers1795750000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "loads"."ls_floor_approvals" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "tenant_id" uuid NOT NULL,
        "sourcing_id" uuid NOT NULL,
        "load_id" uuid NOT NULL,
        "kind" varchar(20) NOT NULL,
        "partner_bid_id" uuid,
        "price" numeric(12,2) NOT NULL,
        "broker_rate" numeric(12,2) NOT NULL,
        "margin_percent" numeric(6,2),
        "note" varchar(1000) NOT NULL,
        "status" varchar(10) NOT NULL DEFAULT 'pending',
        "prior_placement_status" varchar(30) NOT NULL,
        "requested_by" uuid NOT NULL,
        "decided_by" uuid,
        "decided_at" TIMESTAMP WITH TIME ZONE,
        "decision_note" varchar(500),
        "used_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ls_floor_approvals" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ls_floor_approvals_sourcing" FOREIGN KEY ("sourcing_id")
          REFERENCES "loads"."ls_sourcings"("id") ON DELETE CASCADE
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "ls_floor_approvals_status_idx" ON "loads"."ls_floor_approvals" ("status", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX "ls_floor_approvals_sourcing_idx" ON "loads"."ls_floor_approvals" ("sourcing_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_sourcings"
       ADD COLUMN "call_rate" numeric(12,2),
       ADD COLUMN "call_rate_at" TIMESTAMP WITH TIME ZONE,
       ADD COLUMN "call_rate_disputed_at" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_sourcings"
       DROP COLUMN "call_rate_disputed_at", DROP COLUMN "call_rate_at", DROP COLUMN "call_rate"`,
    );
    await queryRunner.query(`DROP TABLE "loads"."ls_floor_approvals"`);
  }
}
