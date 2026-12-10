import { MigrationInterface, QueryRunner } from 'typeorm';

/** Links the shipper-facing money records to the Receivables ticket work that writes them: a
 *  receipt to its AR payment, the load's advance row to its AR advance ticket. */
export class ArShipperSync1795890000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE loads.ls_receipts ADD COLUMN ar_payment_id uuid`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX ls_receipts_ar_payment_unique ON loads.ls_receipts (ar_payment_id)
       WHERE ar_payment_id IS NOT NULL`,
    );
    await queryRunner.query(`ALTER TABLE loads.load_payments ADD COLUMN ar_ticket_id uuid`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE loads.load_payments DROP COLUMN ar_ticket_id`);
    await queryRunner.query(`DROP INDEX loads.ls_receipts_ar_payment_unique`);
    await queryRunner.query(`ALTER TABLE loads.ls_receipts DROP COLUMN ar_payment_id`);
  }
}
