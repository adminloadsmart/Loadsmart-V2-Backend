import { MigrationInterface, QueryRunner } from 'typeorm';

/** LS_N_0112 — Tracking taps Forward to broker on a paid carrier advance or charge: the time it was
 *  forwarded, so each payment goes to the broker once. */
export class ForwardedToBroker1795810000000 implements MigrationInterface {
  name = 'ForwardedToBroker1795810000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partner_payments" ADD COLUMN "forwarded_to_broker_at" timestamptz`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."load_charges" ADD COLUMN "forwarded_to_broker_at" timestamptz`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."load_charges" DROP COLUMN "forwarded_to_broker_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partner_payments" DROP COLUMN "forwarded_to_broker_at"`,
    );
  }
}
