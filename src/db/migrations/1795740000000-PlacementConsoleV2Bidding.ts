import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Placement console v2, phase 2 (spec 30 Nov 2026 — bidding rules, Log a call, timers):
 *  - ls_partner_bids: where the rate came from (WhatsApp / call), cuts used, locked after three
 *    cuts, "No, keep my bid", and when Placement last asked for a truck number (PLC-01).
 *  - ls_call_logs: the person spoken to, a truck number given on the call, the call-back reminder.
 *  - ls_requirement_recipients: when Placement was told the rate request sat unread 30 minutes.
 *  - ls_sourcings.placement_timers: the timers already fired on the load, so each fires once.
 */
export class PlacementConsoleV2Bidding1795740000000 implements MigrationInterface {
  name = 'PlacementConsoleV2Bidding1795740000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partner_bids"
       ADD COLUMN "source" varchar(10) NOT NULL DEFAULT 'whatsapp',
       ADD COLUMN "cuts_used" integer NOT NULL DEFAULT 0,
       ADD COLUMN "locked" boolean NOT NULL DEFAULT false,
       ADD COLUMN "kept" boolean NOT NULL DEFAULT false,
       ADD COLUMN IF NOT EXISTS "truck_asked_at" TIMESTAMP WITH TIME ZONE`,
    );
    // A bid Placement logged from the console came from a call.
    await queryRunner.query(
      `UPDATE "loads"."ls_partner_bids" SET "source" = 'call' WHERE "entered_by" IS NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_call_logs"
       ADD COLUMN "contact_name" varchar(150),
       ADD COLUMN "truck_no" varchar(20),
       ADD COLUMN "call_back_at" TIMESTAMP WITH TIME ZONE,
       ADD COLUMN "call_back_alerted_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_requirement_recipients"
       ADD COLUMN "unread_alerted_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_sourcings"
       ADD COLUMN "placement_timers" jsonb NOT NULL DEFAULT '{}'::jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "loads"."ls_sourcings" DROP COLUMN "placement_timers"`);
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_requirement_recipients" DROP COLUMN "unread_alerted_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_call_logs"
       DROP COLUMN "call_back_alerted_at", DROP COLUMN "call_back_at",
       DROP COLUMN "truck_no", DROP COLUMN "contact_name"`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partner_bids"
       DROP COLUMN IF EXISTS "truck_asked_at", DROP COLUMN "kept", DROP COLUMN "locked",
       DROP COLUMN "cuts_used", DROP COLUMN "source"`,
    );
  }
}
