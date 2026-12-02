import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A transporter runs several truck types, added like lanes: the single truck type (body, tonnes,
 * length columns) becomes a `truck_types` jsonb list of { bodyType, capacityTons, lengthFt }.
 * A complete single truck type is carried over as the list's first entry; a partly filled one is
 * dropped (it was never a truck type the list offers). down() puts the first entry back.
 */
export class TransporterTruckTypesList1795720000000 implements MigrationInterface {
  name = 'TransporterTruckTypesList1795720000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "masters"."transporters" ADD "truck_types" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
    // 24.0 ft → "24", 16.00 T → 16.
    await queryRunner.query(`
      UPDATE "masters"."transporters"
      SET "truck_types" = jsonb_build_array(jsonb_build_object(
        'bodyType', "truck_body_type"::text,
        'capacityTons', "truck_capacity_tons"::float8,
        'lengthFt', trim(trailing '.' FROM trim(trailing '0' FROM "truck_length_ft"::text))
      ))
      WHERE "truck_body_type" IS NOT NULL
        AND "truck_capacity_tons" IS NOT NULL
        AND "truck_length_ft" IS NOT NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "masters"."transporters"
        DROP COLUMN "truck_body_type",
        DROP COLUMN "truck_capacity_tons",
        DROP COLUMN "truck_length_ft"
    `);
    await queryRunner.query(`DROP TYPE "masters"."transporters_truck_body_type_enum"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "masters"."transporters_truck_body_type_enum"
        AS ENUM('open', 'closed', 'single_axle', 'multi_axle', 'triple_axle')
    `);
    await queryRunner.query(`
      ALTER TABLE "masters"."transporters"
        ADD "truck_body_type" "masters"."transporters_truck_body_type_enum",
        ADD "truck_capacity_tons" numeric(6,2),
        ADD "truck_length_ft" numeric(5,1)
    `);
    // A range like "8-10" goes back as its lower bound.
    await queryRunner.query(`
      UPDATE "masters"."transporters"
      SET "truck_body_type" = ("truck_types"->0->>'bodyType')::"masters"."transporters_truck_body_type_enum",
          "truck_capacity_tons" = ("truck_types"->0->>'capacityTons')::numeric,
          "truck_length_ft" = substring("truck_types"->0->>'lengthFt' FROM '^[0-9.]+')::numeric
      WHERE jsonb_array_length("truck_types") > 0
    `);
    await queryRunner.query(`ALTER TABLE "masters"."transporters" DROP COLUMN "truck_types"`);
  }
}
