import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Over-dimensional cargo (ODC) on a posting — the shipper ticks it on Post a load; transporters
 * are told in LS_N_0120 v2 / BID-T1 ("ODC: Yes, over-dimensional cargo" or "No").
 */
export class PostingOdc1795600000000 implements MigrationInterface {
  name = 'PostingOdc1795600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."load_postings" ADD COLUMN IF NOT EXISTS "is_odc" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "loads"."load_postings" DROP COLUMN IF EXISTS "is_odc"`);
  }
}
