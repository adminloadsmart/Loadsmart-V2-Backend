import { MigrationInterface, QueryRunner } from 'typeorm';

// U64: the agreed rate is for one truck type (body · tonnes · feet). Contracts made before this
// have none until they are next edited.
export class ContractTruckType1795920000000 implements MigrationInterface {
  name = 'ContractTruckType1795920000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "masters"."transporter_contracts" ADD "truck_type" jsonb`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "masters"."transporter_contracts" DROP COLUMN "truck_type"`,
    );
  }
}
