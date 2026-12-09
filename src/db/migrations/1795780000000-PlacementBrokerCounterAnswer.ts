import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Placement: "Ask the broker" on the shipper's Negotiate price. Placement offers the broker behind
 * Loadsmart's bid a lower rate (the shipper's price less the margin); his answer — agreed on
 * WhatsApp (PLC-05) or on a call — is kept on his bid next to the offer
 * (broker_counter_rate / _sent_at / _sent_by, already there), so the Shipper bid tab can show
 * Asked → Agreed / Declined before Placement sends the revised bid to the shipper.
 */
export class PlacementBrokerCounterAnswer1795780000000 implements MigrationInterface {
  name = 'PlacementBrokerCounterAnswer1795780000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partner_bids"
       ADD COLUMN "broker_counter_answer" varchar(10),
       ADD COLUMN "broker_counter_answered_at" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_partner_bids"
       DROP COLUMN "broker_counter_answered_at", DROP COLUMN "broker_counter_answer"`,
    );
  }
}
