import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Placement console v2 (handover doc §5.3, "Load (Placement fields): … Recreated tag with the
 * earlier broker and reason"): a load sent back to To send after its truck was cancelled carries
 * the Recreated tag on the queue and the load page. The tag never clears (doc §14, point 21).
 */
export class PlacementRecreatedTag1795760000000 implements MigrationInterface {
  name = 'PlacementRecreatedTag1795760000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_sourcings"
       ADD COLUMN "recreated_at" TIMESTAMP WITH TIME ZONE,
       ADD COLUMN "recreated_reason" varchar(200),
       ADD COLUMN "recreated_partner_name" varchar(200)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."ls_sourcings"
       DROP COLUMN "recreated_partner_name", DROP COLUMN "recreated_reason", DROP COLUMN "recreated_at"`,
    );
  }
}
