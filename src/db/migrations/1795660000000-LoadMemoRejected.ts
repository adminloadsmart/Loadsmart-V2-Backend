import { MigrationInterface, QueryRunner } from 'typeorm';

/** LS_N_0069 Reject memo: a memo the shipper turned down is `rejected`, logged as MEMO_REJECTED. */
export class LoadMemoRejected1795660000000 implements MigrationInterface {
  name = 'LoadMemoRejected1795660000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "loads"."load_memos_status_enum" ADD VALUE IF NOT EXISTS 'rejected'`,
    );
    await queryRunner.query(
      `ALTER TYPE "loads"."load_activities_action_enum" ADD VALUE IF NOT EXISTS 'MEMO_REJECTED'`,
    );
  }

  public async down(): Promise<void> {
    // Postgres can't drop an enum value; a rejected memo stays readable.
  }
}
