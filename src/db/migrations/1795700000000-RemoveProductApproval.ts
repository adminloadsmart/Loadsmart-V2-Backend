import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Products have no approval step (decided 28 Nov): the shipper portal never had an approve action
 * and the admin console's Approvals covers shipper onboarding only, so the field only ever read
 * "Approved". A product is active as soon as it is saved.
 *
 * - A product still waiting for an approval that can no longer happen goes active, as a new one
 *   would now. A rejected one stays as it is (inactive); it can be made active from its status.
 * - The approval columns, their index and enum go; the status default becomes 'active'.
 *
 * down() brings the columns back with every product 'approved': who approved or rejected what is
 * not recoverable.
 */
export class RemoveProductApproval1795700000000 implements MigrationInterface {
  name = 'RemoveProductApproval1795700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "masters"."products" SET "status" = 'active'
       WHERE "approval_status" = 'pending_approval' AND "deleted_at" IS NULL`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "masters"."products_tenant_approval_status_idx"`);
    await queryRunner.query(
      `ALTER TABLE "masters"."products"
       DROP COLUMN "approval_status",
       DROP COLUMN "approved_by",
       DROP COLUMN "approved_at",
       DROP COLUMN "rejected_by",
       DROP COLUMN "rejected_at",
       DROP COLUMN "rejection_reason"`,
    );
    await queryRunner.query(`DROP TYPE "masters"."products_approval_status_enum"`);
    await queryRunner.query(
      `ALTER TABLE "masters"."products" ALTER COLUMN "status" SET DEFAULT 'active'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "masters"."products" ALTER COLUMN "status" SET DEFAULT 'inactive'`,
    );
    await queryRunner.query(
      `CREATE TYPE "masters"."products_approval_status_enum" AS ENUM('pending_approval', 'approved', 'rejected')`,
    );
    await queryRunner.query(
      `ALTER TABLE "masters"."products"
       ADD "approval_status" "masters"."products_approval_status_enum" NOT NULL DEFAULT 'approved',
       ADD "approved_by" uuid,
       ADD "approved_at" TIMESTAMP WITH TIME ZONE,
       ADD "rejected_by" uuid,
       ADD "rejected_at" TIMESTAMP WITH TIME ZONE,
       ADD "rejection_reason" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "masters"."products" ALTER COLUMN "approval_status" SET DEFAULT 'pending_approval'`,
    );
    await queryRunner.query(
      `CREATE INDEX "products_tenant_approval_status_idx" ON "masters"."products" ("tenant_id", "approval_status")`,
    );
  }
}
