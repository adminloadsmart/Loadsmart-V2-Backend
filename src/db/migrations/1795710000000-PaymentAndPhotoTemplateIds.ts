import { MigrationInterface, QueryRunner } from 'typeorm';

/** New MSG91 templates submitted 27 Nov (named parameters); they replace ls_n_0126 and ls_n_0129,
 *  which must not be sent any more. */
const TEMPLATES: [key: string, templateId: string, previous: string | null][] = [
  // LS_N_0126 Payment recorded — three versions, picked by the proof the shipper attached.
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0126', 'ls_n_0126_payment_recorded_transporter', 'ls_n_0126'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0126_PDF', 'ls_n_0126_payment_recorded_transporter_pdf', null],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0126_IMG', 'ls_n_0126_payment_recorded_transporter_img', null],
  // LS_N_0129 Photo not accepted (driver).
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0129', 'ls_n_0129_photo_not_accepted', null],
];

export class PaymentAndPhotoTemplateIds1795710000000 implements MigrationInterface {
  name = 'PaymentAndPhotoTemplateIds1795710000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [key, templateId] of TEMPLATES) {
      await queryRunner.query(
        `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
         ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
        [key, templateId],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [key, , previous] of TEMPLATES) {
      if (previous) {
        await queryRunner.query(
          `UPDATE "notifications"."notification_templates" SET "template_id" = $2 WHERE "key" = $1`,
          [key, previous],
        );
      } else {
        await queryRunner.query(
          `DELETE FROM "notifications"."notification_templates" WHERE "key" = $1`,
          [key],
        );
      }
    }
  }
}
