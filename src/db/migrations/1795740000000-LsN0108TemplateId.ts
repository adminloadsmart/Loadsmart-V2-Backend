import { MigrationInterface, QueryRunner } from 'typeorm';

const LS_N_0108_KEY = 'MSG91_WHATSAPP_TEMPLATE_LS_N_0108';

/**
 * LS_N_0108 "Truck failed a check" must use the MSG91 template ls_n_0108_truck_check_failed
 * (named parameters from_area, to_area, vehicle_no, check_issue; Send new truck = ls_truck_form
 * Flow). NotificationTemplateIds copied an old `ls_n_0108` value ahead of its seed and never
 * overwrites a row, so the remote DB still had the old name.
 */
export class LsN0108TemplateId1795740000000 implements MigrationInterface {
  name = 'LsN0108TemplateId1795740000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
       ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
      [LS_N_0108_KEY, 'ls_n_0108_truck_check_failed'],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "notifications"."notification_templates" SET "template_id" = $2 WHERE "key" = $1`,
      [LS_N_0108_KEY, 'ls_n_0108'],
    );
  }
}
