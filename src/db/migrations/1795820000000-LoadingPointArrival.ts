import { MigrationInterface, QueryRunner } from 'typeorm';

/** LS_N_0074 — a Loadsmart load's truck reached the loading point: the shipper may dispute the
 *  arrival (Not reached; Tracking confirms or reverts it) and may ask Loadsmart for the e-LR. */
export class LoadingPointArrival1795820000000 implements MigrationInterface {
  name = 'LoadingPointArrival1795820000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."loads"
        ADD COLUMN IF NOT EXISTS "arrival_disputed_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "arrival_disputed_by" uuid,
        ADD COLUMN IF NOT EXISTS "elr_requested_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "elr_requested_by" uuid
    `);
    for (const value of ['ARRIVAL_DISPUTED', 'ARRIVAL_DISPUTE_DECIDED', 'ELR_REQUESTED']) {
      await queryRunner.query(
        `ALTER TYPE "loads"."load_activities_action_enum" ADD VALUE IF NOT EXISTS '${value}'`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."loads"
        DROP COLUMN IF EXISTS "elr_requested_by",
        DROP COLUMN IF EXISTS "elr_requested_at",
        DROP COLUMN IF EXISTS "arrival_disputed_by",
        DROP COLUMN IF EXISTS "arrival_disputed_at"
    `);
    // Postgres can't drop an enum value; the activity rows stay readable.
  }
}
