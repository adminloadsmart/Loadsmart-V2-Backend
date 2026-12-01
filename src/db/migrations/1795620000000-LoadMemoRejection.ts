import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When, by whom and why a load memo was rejected (B20, on top of LS_N_0069 Reject memo — the
 * `rejected` status and MEMO_REJECTED activity come from 1795610000000-LoadMemoRejected).
 */
export class LoadMemoRejection1795620000000 implements MigrationInterface {
  name = 'LoadMemoRejection1795620000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."load_memos"
        ADD "rejected_at" TIMESTAMP WITH TIME ZONE,
        ADD "rejected_by" uuid,
        ADD "rejection_reason" character varying(500)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."load_memos"
        DROP COLUMN "rejection_reason",
        DROP COLUMN "rejected_by",
        DROP COLUMN "rejected_at"`);
  }
}
