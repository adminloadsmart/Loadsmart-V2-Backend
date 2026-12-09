import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Placement console v2, phase 1 (spec 30 Nov 2026):
 *  - `placement_status` — Placement's own status on a Loadsmart load (placement-status.ts), one
 *    queue bucket and next step each. Existing sourcings are mapped from their sourcing status.
 *  - `min_cut_amount` — the per-load minimum cut Placement may set (null: ₹500 or 2% of the
 *    broker's previous rate, whichever is lower).
 *  - The round-robin roster goes: loads are claimed by Placement members, and moved by Super Admin.
 */
export class PlacementConsoleV2Foundation1795730000000 implements MigrationInterface {
  name = 'PlacementConsoleV2Foundation1795730000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "loads"."ls_sourcings_placement_status_enum" AS ENUM(
        'to_send', 'no_broker_matched', 'collecting_bids', 'with_shipper', 'shipper_negotiating',
        'floor_approval_pending', 'truck_and_driver', 'memo_sent', 'memo_expired', 'memo_accepted',
        'lost', 'cancelled'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_sourcings"
       ADD COLUMN "placement_status" "loads"."ls_sourcings_placement_status_enum" NOT NULL DEFAULT 'to_send',
       ADD COLUMN "min_cut_amount" numeric(12,2)`,
    );
    await queryRunner.query(
      `UPDATE "loads"."ls_sourcings" s
       SET "placement_status" = (CASE
         WHEN s."status" = 'lost' THEN 'lost'
         WHEN s."status" = 'cancelled' THEN 'cancelled'
         WHEN s."status" = 'won' AND l."memo_accepted_at" IS NOT NULL THEN 'memo_accepted'
         WHEN s."status" = 'won' THEN 'truck_and_driver'
         WHEN s."status" = 'bid_sent' THEN 'with_shipper'
         WHEN s."requirement_sent_at" IS NOT NULL THEN 'collecting_bids'
         ELSE 'to_send'
       END)::"loads"."ls_sourcings_placement_status_enum"
       FROM "loads"."loads" l
       WHERE l."id" = s."load_id"`,
    );
    await queryRunner.query(
      `CREATE INDEX "ls_sourcings_placement_status_idx" ON "loads"."ls_sourcings" ("placement_status")`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "loads"."ls_placement_roster"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "loads"."ls_placement_roster" ("user_id" uuid NOT NULL, "on_duty" boolean NOT NULL DEFAULT true, "turn_order" integer NOT NULL, "updated_by" uuid, "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_f90328f3c78c7dff67d4fb41d65" PRIMARY KEY ("user_id"))`,
    );
    await queryRunner.query(`DROP INDEX "loads"."ls_sourcings_placement_status_idx"`);
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_sourcings" DROP COLUMN "min_cut_amount", DROP COLUMN "placement_status"`,
    );
    await queryRunner.query(`DROP TYPE "loads"."ls_sourcings_placement_status_enum"`);
  }
}
