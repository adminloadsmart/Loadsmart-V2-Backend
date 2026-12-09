import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BID-T8 — the shipper's Nudge on a transporter who has not answered a rate request: how many
 * nudges went out (up to 3) and when the last one did (at least 10 minutes apart). Also:
 * - BID-T1 v1 (`bid_t1_rate_request_own`, the approved one) is the fallback while v2 waits on
 *   approval; v2 and BID-T8's names were seeded by LoadFlowTemplateIds.
 * - LS_N_0119_QUOTE is replaced by BID-T1 and no longer sent: its template name is dropped.
 */
export class RecipientNudges1795770000000 implements MigrationInterface {
  name = 'RecipientNudges1795770000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."load_recipients"
         ADD COLUMN IF NOT EXISTS "nudge_count" integer NOT NULL DEFAULT 0,
         ADD COLUMN IF NOT EXISTS "last_nudged_at" timestamptz`,
    );
    await queryRunner.query(
      `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
       ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
      ['MSG91_WHATSAPP_TEMPLATE_BID_T1', 'bid_t1_rate_request_own'],
    );
    await queryRunner.query(
      `DELETE FROM "notifications"."notification_templates" WHERE "key" = $1`,
      ['MSG91_WHATSAPP_TEMPLATE_LS_N_0119_QUOTE'],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
       ON CONFLICT ("key") DO NOTHING`,
      ['MSG91_WHATSAPP_TEMPLATE_LS_N_0119_QUOTE', 'ls_n_0138'],
    );
    await queryRunner.query(
      `DELETE FROM "notifications"."notification_templates" WHERE "key" = $1`,
      ['MSG91_WHATSAPP_TEMPLATE_BID_T1'],
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."load_recipients"
         DROP COLUMN IF EXISTS "last_nudged_at", DROP COLUMN IF EXISTS "nudge_count"`,
    );
  }
}
