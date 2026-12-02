import { MigrationInterface, QueryRunner } from 'typeorm';

const LS_N_0128_KEY = 'MSG91_WHATSAPP_TEMPLATE_LS_N_0128';

/**
 * LS_N_0128 "New trip" (to the driver) uses the new MSG91 template ls_n_0128_new_trip_driver
 * (named parameters, submitted 27 Nov; replaces ls_n_0128 — the old one must not be sent).
 */
export class LsN0128TemplateId1795700000000 implements MigrationInterface {
  name = 'LsN0128TemplateId1795700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
       ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
      [LS_N_0128_KEY, 'ls_n_0128_new_trip_driver'],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "notifications"."notification_templates" WHERE "key" = $1`,
      [LS_N_0128_KEY],
    );
  }
}
