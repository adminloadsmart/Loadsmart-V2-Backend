import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BID-T7: a bid remembers that its transporter tapped "No, keep my bid", so BID-T5 (position
 * update, reduce your bid?) stops for it on that load.
 */
export class BidReduceAlertsStopped1795810000000 implements MigrationInterface {
  name = 'BidReduceAlertsStopped1795810000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."load_bids" ADD COLUMN "reduce_alerts_stopped" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "loads"."load_bids" DROP COLUMN "reduce_alerts_stopped"`);
  }
}
