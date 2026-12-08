import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Charges, the carrier advance and recording payments:
 *   balance) and how the shipper's approval came (`shipper_approval_via`: the shipper, Tracking on
 *   their behalf, or the shipper's pre-approved heads). A charge paid now gets its own payment
 *   record (amount, NEFT/UPI/RTGS, UTR, proof);
 * - the order flips: the shipper approves first, then Super Admin checks it. Charges still waiting
 *   for Super Admin's first approval under the old order go to the shipper (`raised`);
 * - Tracking records the advance payment with the amount and mode;
 * - a partner's no-TDS declaration (TDS 0%) is kept on the partner.
 */
export class TrackingChargesAdvance1795800000000 implements MigrationInterface {
  name = 'TrackingChargesAdvance1795800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."load_charges"
        ADD COLUMN "paid_with" varchar(10)
          CONSTRAINT "load_charges_paid_with_check" CHECK ("paid_with" IN ('now', 'advance', 'balance')),
        ADD COLUMN "shipper_approval_via" varchar(20)
          CONSTRAINT "load_charges_shipper_approval_via_check"
          CHECK ("shipper_approval_via" IN ('shipper', 'on_behalf', 'preapproved')),
        ADD COLUMN "paid_amount" numeric(12,2),
        ADD COLUMN "payment_mode" varchar(10)
          CONSTRAINT "load_charges_payment_mode_check" CHECK ("payment_mode" IN ('neft', 'upi', 'rtgs')),
        ADD COLUMN "payment_utr" varchar(60),
        ADD COLUMN "payment_proof_file_key" text,
        ADD COLUMN "paid_by" uuid,
        ADD COLUMN "paid_at" timestamptz`);
    await queryRunner.query(`
      UPDATE "loads"."load_charges"
         SET "status" = 'raised'
       WHERE "status" = 'pending_admin'
         AND "raised_by_party" = 'loadsmart'
         AND "admin_decided_at" IS NULL`);
    await queryRunner.query(`
      ALTER TABLE "loads"."ls_partner_payments"
        ADD COLUMN "paid_amount" numeric(12,2),
        ADD COLUMN "payment_mode" varchar(10)
          CONSTRAINT "ls_partner_payments_payment_mode_check" CHECK ("payment_mode" IN ('neft', 'upi', 'rtgs'))`);
    await queryRunner.query(`
      ALTER TABLE "loads"."ls_partners"
        ADD COLUMN "tds_declaration_on_file" boolean NOT NULL DEFAULT false`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partners" DROP COLUMN "tds_declaration_on_file"`,
    );
    await queryRunner.query(`
      ALTER TABLE "loads"."ls_partner_payments"
        DROP COLUMN "payment_mode",
        DROP COLUMN "paid_amount"`);
    await queryRunner.query(`
      ALTER TABLE "loads"."load_charges"
        DROP COLUMN "paid_at",
        DROP COLUMN "paid_by",
        DROP COLUMN "payment_proof_file_key",
        DROP COLUMN "payment_utr",
        DROP COLUMN "payment_mode",
        DROP COLUMN "paid_amount",
        DROP COLUMN "shipper_approval_via",
        DROP COLUMN "paid_with"`);
  }
}
