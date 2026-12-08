import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Setup for the notifications added in this release, in one migration. While it is unreleased,
 * add the next notification's schema change or template id here; once it has run anywhere, add a
 * new migration instead.
 *
 * 1. LS_N_0089 "Accept the resolution": Customer support marks a claim resolved with a summary,
 *    and the claim waits for the shipper to accept before it settles. Adds the `resolved` claim
 *    status and the time it was resolved (the 24 h and 72 h reminders count from it).
 *
 * 2. MSG91 email template ids, by the same convention as the other ls_n_NNNN templates. Each
 *    template has to exist on the MSG91 dashboard under its id; if it is named differently there,
 *    update the row. A row is inserted only when its key is missing.
 *    - LS_N_0090 Invoice ready: subject "Invoice {{invoice_no}} for {{load_ref}}, due
 *      {{due_date}}", variables invoice_no, load_ref, due_date, amount.
 *    - LS_N_0087 Delivered: subject "Delivered: {{load_ref}}, POD attached",
 *      variables load_ref, delivered_at.
 */
const EMAIL_TEMPLATES: [key: string, templateId: string][] = [
  ['MSG91_EMAIL_TEMPLATE_INVOICE_READY', 'ls_n_0090'],
  ['MSG91_EMAIL_TEMPLATE_DELIVERED', 'ls_n_0087'],
];

export class NotificationSetup1795790000000 implements MigrationInterface {
  name = 'NotificationSetup1795790000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "loads"."load_claims_status_enum" ADD VALUE IF NOT EXISTS 'resolved'`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."load_claims" ADD COLUMN IF NOT EXISTS "resolved_at" TIMESTAMPTZ`,
    );
    for (const [key, templateId] of EMAIL_TEMPLATES) {
      await queryRunner.query(
        `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
         ON CONFLICT ("key") DO NOTHING`,
        [key, templateId],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [key, templateId] of EMAIL_TEMPLATES) {
      await queryRunner.query(
        `DELETE FROM "notifications"."notification_templates" WHERE "key" = $1 AND "template_id" = $2`,
        [key, templateId],
      );
    }
    // Postgres cannot drop an enum value; the `resolved` status stays on rollback, unused.
    await queryRunner.query(
      `ALTER TABLE "loads"."load_claims" DROP COLUMN IF EXISTS "resolved_at"`,
    );
  }
}
