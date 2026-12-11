import { MigrationInterface, QueryRunner } from 'typeorm';

// U59: road freight has no conversion model or volumetric weight. The volume (CBM) stays.
export class DropProductVolumetrics1795910000000 implements MigrationInterface {
  name = 'DropProductVolumetrics1795910000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "masters"."products"
        DROP COLUMN "conversion_model", DROP COLUMN "volumetric_weight_kg"
    `);
    await queryRunner.query(`DROP TYPE "masters"."products_conversion_model_enum"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "masters"."products_conversion_model_enum" AS ENUM('surface_road', 'express_air')`,
    );
    await queryRunner.query(`
      ALTER TABLE "masters"."products"
        ADD "conversion_model" "masters"."products_conversion_model_enum",
        ADD "volumetric_weight_kg" numeric(14,2)
    `);
  }
}
