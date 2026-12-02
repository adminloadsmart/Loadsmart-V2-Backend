import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * U94: the load's money ledger. A payment records who paid it (`paid_by`), and editing a payment
 * or a charge the shipper's team added is noted on the load's timeline.
 */
export class LoadMoneyLedger1795700000001 implements MigrationInterface {
  name = 'LoadMoneyLedger1795700000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."load_payments" ADD COLUMN IF NOT EXISTS "paid_by" varchar(150)`,
    );
    await queryRunner.query(
      `ALTER TYPE "loads"."load_activities_action_enum" ADD VALUE IF NOT EXISTS 'PAYMENT_UPDATED'`,
    );
    await queryRunner.query(
      `ALTER TYPE "loads"."load_activities_action_enum" ADD VALUE IF NOT EXISTS 'CHARGE_UPDATED'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "loads"."load_payments" DROP COLUMN IF EXISTS "paid_by"`);
    // The enum values stay — Postgres can't drop an enum value.
  }
}
