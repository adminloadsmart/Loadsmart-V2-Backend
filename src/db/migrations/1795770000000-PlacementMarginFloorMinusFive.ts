import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Margin floor −5% (admin console handover doc §10.1): "Central margin 5% — target margin. Margin
 * floor −5% — minimum allowed margin without Super Admin approval." Versions 1 and 2 of Super
 * Admin → Settings were seeded with a floor of +2%, so every shipper price under a 2% margin went
 * red and to Super Admin. This corrects the stored floor on the versions still holding the seed
 * value; loads keep pointing at their version, so they read −5% too. A floor Super Admin set to
 * anything else is left alone.
 */
export class PlacementMarginFloorMinusFive1795770000000 implements MigrationInterface {
  name = 'PlacementMarginFloorMinusFive1795770000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "loads"."settings_versions"
       SET "settings" = jsonb_set("settings", '{marginFloorPercent}', '-5'::jsonb)
       WHERE ("settings"->>'marginFloorPercent')::numeric = 2`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "loads"."settings_versions"
       SET "settings" = jsonb_set("settings", '{marginFloorPercent}', '2'::jsonb)
       WHERE "version" IN (1, 2) AND ("settings"->>'marginFloorPercent')::numeric = -5`,
    );
  }
}
