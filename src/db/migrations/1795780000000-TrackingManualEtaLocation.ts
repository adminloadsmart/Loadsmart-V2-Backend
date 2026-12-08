import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tracking enters after a call with the driver, kept
 * on the load so the tracking service (which reads `loads.loads`) shows it on the shipper portal:
 * - the ETA by hand: to the loading point at Truck assigned (the driver may still be unloading
 *   elsewhere), or a revised ETA to the drop on a FASTag-only load;
 * - the truck's location by hand: one Google Places pick, plotted on the shipper's map.
 * Only the latest of each is kept here; every entry is in the load's activity.
 */
export class TrackingManualEtaLocation1795780000000 implements MigrationInterface {
  name = 'TrackingManualEtaLocation1795780000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."loads"
        ADD COLUMN "manual_eta_at" timestamptz,
        ADD COLUMN "manual_eta_target" varchar(12)
          CONSTRAINT "loads_manual_eta_target_check" CHECK ("manual_eta_target" IN ('loading', 'unloading')),
        ADD COLUMN "manual_eta_set_by" uuid,
        ADD COLUMN "manual_eta_set_at" timestamptz,
        ADD COLUMN "manual_location" jsonb`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "loads"."loads"
        DROP COLUMN "manual_location",
        DROP COLUMN "manual_eta_set_at",
        DROP COLUMN "manual_eta_set_by",
        DROP COLUMN "manual_eta_target",
        DROP COLUMN "manual_eta_at"`);
  }
}
