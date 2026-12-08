import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A Loadsmart load can't move to In transit for
 * unloading until the carrier advance is paid.
 * - `partner_advance_paid_at`: when the advance was recorded paid (the stage rule reads it, as
 *   `partner_balance_paid_at` gates the close). Backfilled from advances already paid.
 * - `departed_pickup_at`: the truck left the loading point's geofence while the advance was still
 *   unpaid. The load stays Loaded; recording the payment moves it on, stamped with this time.
 */
export class TrackingAdvanceGate1795770000000 implements MigrationInterface {
  name = 'TrackingAdvanceGate1795770000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."loads"
        ADD COLUMN "partner_advance_paid_at" timestamptz,
        ADD COLUMN "departed_pickup_at" timestamptz`);
    await queryRunner.query(`
      UPDATE "loads"."loads" l
         SET "partner_advance_paid_at" = p."paid_at"
        FROM "loads"."ls_sourcings" s
        JOIN "loads"."ls_partner_payments" p
          ON p."sourcing_id" = s."id" AND p."payment_type" = 'advance' AND p."status" = 'paid'
       WHERE s."load_id" = l."id"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."loads"
        DROP COLUMN "departed_pickup_at",
        DROP COLUMN "partner_advance_paid_at"`);
  }
}
