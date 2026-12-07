import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * B15: editing a load's pickup or drop kept the road distance of the old route, so Placement's
 * queue showed a wrong km (e.g. 69 km for Zirakpur → Ludhiana). Edits now clear it; this clears
 * the ones already kept, so the queue looks each up again from the posting's current points
 * (at most 10 per queue load). Nothing to put back on down — the values were a cache.
 */
export class ResetPostingDistanceKm1795730000000 implements MigrationInterface {
  name = 'ResetPostingDistanceKm1795730000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "loads"."load_postings" SET "distance_km" = NULL WHERE "distance_km" IS NOT NULL`,
    );
  }

  public async down(): Promise<void> {}
}
