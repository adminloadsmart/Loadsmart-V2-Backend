import { MigrationInterface, QueryRunner } from 'typeorm';

/** MSG91 names of the set-price load requests: to the shipper's transporters and to brokers. */
export class SetPriceLoadRequestTemplates1795910000000 implements MigrationInterface {
  name = 'SetPriceLoadRequestTemplates1795910000000';

  private readonly templates = [
    ['MSG91_WHATSAPP_TEMPLATE_TRANSPORTER_LOAD_REQUEST', 'transporter_load_request_v2'],
    ['MSG91_WHATSAPP_TEMPLATE_BROKER_LOAD_REQUEST', 'broker_load_request'],
  ];

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const template of this.templates) {
      await queryRunner.query(
        `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
         ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
        template,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [key] of this.templates) {
      await queryRunner.query(
        `DELETE FROM "notifications"."notification_templates" WHERE "key" = $1`,
        [key],
      );
    }
  }
}
