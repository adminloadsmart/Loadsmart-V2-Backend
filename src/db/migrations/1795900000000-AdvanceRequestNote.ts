import { MigrationInterface, QueryRunner } from 'typeorm';

/** Tracking's remarks to Super Admin on a carrier advance request. */
export class AdvanceRequestNote1795900000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE loads.ls_partner_payments ADD COLUMN request_note text`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE loads.ls_partner_payments DROP COLUMN request_note`);
  }
}
