import { MigrationInterface, QueryRunner } from 'typeorm';

/** Payables works loads from a queue like Placement and Tracking: New loads (nobody owns it) and
 *  My loads (claimed). A third owner on the sourcing, separate from the other two teams'. */
export class PayablesOwner1795830000000 implements MigrationInterface {
  name = 'PayablesOwner1795830000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."ls_sourcings"
        ADD COLUMN IF NOT EXISTS "payables_owner_id" uuid,
        ADD COLUMN IF NOT EXISTS "payables_claimed_at" timestamptz
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_ls_sourcings_payables_owner"
        ON "loads"."ls_sourcings" ("payables_owner_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "loads"."idx_ls_sourcings_payables_owner"`);
    await queryRunner.query(`
      ALTER TABLE "loads"."ls_sourcings"
        DROP COLUMN IF EXISTS "payables_owner_id",
        DROP COLUMN IF EXISTS "payables_claimed_at"
    `);
  }
}
