import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * B50: Loadsmart's invoices never got a due date — it was set only when Receivables recorded a
 * receipt date. An invoice reaches the shipper's app the moment it is issued, so that is its
 * receipt: invoices still without a due date are marked received (in the app) on their issue
 * date (IST), and due that date + their credit days. A receipt date already recorded is kept.
 */
export class InvoiceDueDateAtIssue1795700000000 implements MigrationInterface {
  name = 'InvoiceDueDateAtIssue1795700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "loads"."ls_invoices"
       SET "received_on" = COALESCE("received_on", ("created_at" AT TIME ZONE 'Asia/Kolkata')::date),
           "sent_via" = COALESCE("sent_via", 'app'),
           "sent_at" = COALESCE("sent_at", "created_at"),
           "due_date" = COALESCE("received_on", ("created_at" AT TIME ZONE 'Asia/Kolkata')::date)
                        + COALESCE("credit_days", 0)
       WHERE "due_date" IS NULL`,
    );
  }

  public async down(): Promise<void> {
    // Not reversible: which invoices had no due date is not recorded.
  }
}
