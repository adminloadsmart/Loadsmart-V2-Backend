import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A shipper's salesperson, assigned by Admin (Shippers master → Assign, or the application
 * review). Until now the only salesperson was the owner of the referral code the shipper signed
 * up with, so a shipper who came in without a code could never get one. The referral code's owner
 * stays the fallback when nobody is assigned.
 */
export class OrganizationSalesperson1795730000000 implements MigrationInterface {
  name = 'OrganizationSalesperson1795730000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "auth"."organizations" ADD COLUMN IF NOT EXISTS "sales_user_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "auth"."organizations" ADD CONSTRAINT "FK_organizations_sales_user"
       FOREIGN KEY ("sales_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "auth"."organizations" DROP CONSTRAINT IF EXISTS "FK_organizations_sales_user"`,
    );
    await queryRunner.query(
      `ALTER TABLE "auth"."organizations" DROP COLUMN IF EXISTS "sales_user_id"`,
    );
  }
}
