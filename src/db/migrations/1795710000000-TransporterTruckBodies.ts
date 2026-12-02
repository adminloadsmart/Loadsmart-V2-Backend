import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Add Transporter's truck type: the body offers the interim truck types sheet's app bodies (Open,
 * Closed, Single axle, Multi axle, Triple axle) and there is no tyre step, so the tyre count goes.
 * Existing open / closed bodies, tonnes and lengths stay as they are.
 *
 * ADD VALUE runs outside a transaction, as in LoadEditAndCancel1795100000000. down() brings the
 * tyre column back empty; Postgres can't drop enum values, so the three new bodies stay.
 */
export class TransporterTruckBodies1795710000000 implements MigrationInterface {
  name = 'TransporterTruckBodies1795710000000';
  transaction = false as const;

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const body of ['single_axle', 'multi_axle', 'triple_axle']) {
      await queryRunner.query(
        `ALTER TYPE "masters"."transporters_truck_body_type_enum" ADD VALUE IF NOT EXISTS '${body}'`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "masters"."transporters" DROP COLUMN IF EXISTS "truck_wheel_count"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "masters"."transporters" ADD "truck_wheel_count" smallint`,
    );
  }
}
