import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * LS_N_0070 / MEMO-01: the shipper's "I still want the truck" on an expired memo (once per memo),
 * and the activity lines for the request and for a truck that is no longer free.
 */
export class LoadMemoResendRequest1795670000000 implements MigrationInterface {
  name = 'LoadMemoResendRequest1795670000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."load_memos" ADD COLUMN IF NOT EXISTS "resend_requested_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."load_memos" ADD COLUMN IF NOT EXISTS "resend_requested_by" uuid`,
    );
    await queryRunner.query(
      `ALTER TYPE "loads"."load_activities_action_enum" ADD VALUE IF NOT EXISTS 'MEMO_RESEND_REQUESTED'`,
    );
    await queryRunner.query(
      `ALTER TYPE "loads"."load_activities_action_enum" ADD VALUE IF NOT EXISTS 'MEMO_TRUCK_UNAVAILABLE'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "loads"."load_memos" DROP COLUMN IF EXISTS "resend_requested_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "loads"."load_memos" DROP COLUMN IF EXISTS "resend_requested_at"`,
    );
    // Postgres can't drop an enum value.
  }
}
