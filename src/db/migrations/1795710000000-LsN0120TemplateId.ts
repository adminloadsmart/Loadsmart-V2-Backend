import { MigrationInterface, QueryRunner } from 'typeorm';

const LS_N_0120_KEY = 'MSG91_WHATSAPP_TEMPLATE_LS_N_0120';

/**
 * LS_N_0120 "Truck needed at agreed freight" must use the MSG91 template
 * ls_n_0120_truck_needed_agreed (named parameters, Accept = ls_truck_form Flow, Reject).
 * NotificationTemplateIds copied an old staging .env value (`ls_n_0120`) ahead of its seed, so
 * every LS_N_0120 send went out on the wrong template and failed on WhatsApp (1–2 Dec).
 */
export class LsN0120TemplateId1795710000000 implements MigrationInterface {
  name = 'LsN0120TemplateId1795710000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
       ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
      [LS_N_0120_KEY, 'ls_n_0120_truck_needed_agreed'],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "notifications"."notification_templates" SET "template_id" = $2 WHERE "key" = $1`,
      [LS_N_0120_KEY, 'ls_n_0120'],
    );
  }
}
