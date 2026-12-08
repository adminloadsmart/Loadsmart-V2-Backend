import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PLC-01 — when Placement last asked a broker for the truck number on his bid (the Ask for truck
 * number nudge is at most every 10 minutes). Also seeds PLC-02's MSG91 name (the artifact lists it
 * as dropped on 30 Nov; built on the user's request, 8 Dec). LS_N_0107 moves to its v2 name
 * (`ls_n_0107_rate_accepted_broker`, named parameters; user, 8 Dec).
 */
export class BrokerTruckAsks1795790000000 implements MigrationInterface {
  name = 'BrokerTruckAsks1795790000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partner_bids" ADD COLUMN IF NOT EXISTS "truck_asked_at" timestamptz`,
    );
    await queryRunner.query(
      `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
       ON CONFLICT ("key") DO NOTHING`,
      ['MSG91_WHATSAPP_TEMPLATE_PLC_02', 'plc_02_loadsmart_rate_offer'],
    );
    await queryRunner.query(
      `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
       ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
      ['MSG91_WHATSAPP_TEMPLATE_LS_N_0107', 'ls_n_0107_rate_accepted_broker'],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "notifications"."notification_templates" SET "template_id" = $2 WHERE "key" = $1`,
      ['MSG91_WHATSAPP_TEMPLATE_LS_N_0107', 'ls_n_0107'],
    );
    await queryRunner.query(
      `DELETE FROM "notifications"."notification_templates" WHERE "key" = $1`,
      ['MSG91_WHATSAPP_TEMPLATE_PLC_02'],
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partner_bids" DROP COLUMN IF EXISTS "truck_asked_at"`,
    );
  }
}
