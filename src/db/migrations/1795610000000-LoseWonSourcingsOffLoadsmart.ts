import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A sourcing stayed `won` when its load later went to another route (the truck was cancelled and
 * the load reopened, then the shipper gave it to their own transporter or indent). The console
 * then showed those loads as Loadsmart's — "Closed" with Loadsmart's invoice "Not issued".
 * LsSourcingService.markLostIfAssignedElsewhere now marks such sourcings lost; this repairs the
 * ones already in that state. Loads still waiting on a winner (Created / Bids received with no
 * route) are left alone: a Loadsmart award is unrouted until its memo is accepted.
 */
export class LoseWonSourcingsOffLoadsmart1795610000000 implements MigrationInterface {
  name = 'LoseWonSourcingsOffLoadsmart1795610000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "loads"."ls_sourcings" s
      SET "status" = 'lost'
      FROM "loads"."loads" l
      WHERE l."id" = s."load_id"
        AND s."status" = 'won'
        AND l."route" IS NOT NULL
        AND l."route" <> 'loadsmart'
    `);
  }

  public async down(): Promise<void> {
    // Not reversible: which sourcings were `won` before is not kept, and `won` was wrong for them.
  }
}
