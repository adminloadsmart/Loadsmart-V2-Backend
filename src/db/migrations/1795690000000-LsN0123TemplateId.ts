import { MigrationInterface, QueryRunner } from 'typeorm';

const LS_N_0123_KEY = 'MSG91_WHATSAPP_TEMPLATE_LS_N_0123';

/**
 * LS_N_0123 moves to the new MSG91 template ls_n_0123_confirmed_send_truck_transporter (named
 * parameters, submitted 27 Nov; replaces ls_n_0123 — the old one must not be sent).
 */
export class LsN0123TemplateId1795690000000 implements MigrationInterface {
  name = 'LsN0123TemplateId1795690000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
       ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
      [LS_N_0123_KEY, 'ls_n_0123_confirmed_send_truck_transporter'],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "notifications"."notification_templates" SET "template_id" = $2 WHERE "key" = $1`,
      [LS_N_0123_KEY, 'ls_n_0123'],
    );
  }
}
