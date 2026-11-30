import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The shipper's GST treatment in Loadsmart's terms — prefilled on its invoices (reverse or forward
 * charge). Null: Settings' default.
 */
export class ShipperGstTreatment1795620000000 implements MigrationInterface {
  name = 'ShipperGstTreatment1795620000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "loads"."ls_gst_treatment_enum" AS ENUM('reverse_charge', 'forward_charge')`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_commercial_terms" ADD "gst_treatment" "loads"."ls_gst_treatment_enum"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_commercial_terms" DROP COLUMN "gst_treatment"`,
    );
    await queryRunner.query(`DROP TYPE "loads"."ls_gst_treatment_enum"`);
  }
}
