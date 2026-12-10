import { MigrationInterface, QueryRunner } from 'typeorm';

/** A number people can quote for a carrier advance (ADV-…). Existing advances take ADV-1, ADV-2…
 *  by age; new ones start at ADV-1001. */
export class AdvanceNumbers1795860000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partner_payments" ADD "payment_number" character varying(20)`,
    );
    await queryRunner.query(`
      UPDATE "loads"."ls_partner_payments" p
         SET "payment_number" = 'ADV-' || n.row_number
        FROM (SELECT "id", ROW_NUMBER() OVER (ORDER BY "created_at", "id") AS row_number
                FROM "loads"."ls_partner_payments"
               WHERE "payment_type" = 'advance') n
       WHERE p."id" = n."id"
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partner_payments" DROP COLUMN "payment_number"`,
    );
  }
}
