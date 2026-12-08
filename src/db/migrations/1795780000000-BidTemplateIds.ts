import { MigrationInterface, QueryRunner } from 'typeorm';

const NAMES: ReadonlyArray<readonly [key: string, current: string, previous: string]> = [
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0067', 'ls_n_0067_loadsmart_bid', 'ls_n_0067'],
  // v2 goes first; while MSG91 / Meta has not approved it the send falls back to v1.
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0120_V2', 'ls_n_0120_truck_needed_agreed_v2', ''],
  // Not built yet: nothing reads it until PLC-04 is.
  ['MSG91_WHATSAPP_TEMPLATE_PLC_04', 'plc_04_load_details_updated', ''],
];

/**
 * LS_N_0120_V2 and PLC_04 are added with the artifact's names. LS_N_0107 is NOT moved: its code still
 * sends the old variables, so the new template name would make every send fail until it is rebuilt.
 * LS_N_0067 uses the new MSG91 template (named parameters). LS_N_0103 is deliberately not set
 * here: no template value is wanted for it yet. The row is overwritten, as the earlier seed never
 * replaced a value.
 */
export class BidTemplateIds1795780000000 implements MigrationInterface {
  name = 'BidTemplateIds1795780000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [key, current] of NAMES) {
      await queryRunner.query(
        `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
         ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
        [key, current],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [key, , previous] of NAMES) {
      if (!previous) {
        await queryRunner.query(
          `DELETE FROM "notifications"."notification_templates" WHERE "key" = $1`,
          [key],
        );
        continue;
      }
      await queryRunner.query(
        `UPDATE "notifications"."notification_templates" SET "template_id" = $2 WHERE "key" = $1`,
        [key, previous],
      );
    }
  }
}
