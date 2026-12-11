import { MigrationInterface, QueryRunner } from 'typeorm';

// Super Admin → Blacklist: entries, their identifiers and the log of matches; and the statuses a
// blacklisted party's own record and a withdrawn broker bid take.
export class Blacklist1795930000000 implements MigrationInterface {
  name = 'Blacklist1795930000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "auth"."organizations_status_enum" ADD VALUE IF NOT EXISTS 'blacklisted'`,
    );
    await queryRunner.query(
      `ALTER TYPE "loads"."ls_partner_bids_status_enum" ADD VALUE IF NOT EXISTS 'withdrawn'`,
    );
    await queryRunner.query(
      `ALTER TABLE "brokers"."broker_drivers" DROP CONSTRAINT "broker_drivers_status_chk"`,
    );
    await queryRunner.query(`
      ALTER TABLE "brokers"."broker_drivers" ADD CONSTRAINT "broker_drivers_status_chk"
      CHECK ("status" IN ('active', 'inactive', 'blacklisted'))`);
    await queryRunner.query(`ALTER TABLE "brokers"."brokers" DROP CONSTRAINT "brokers_status_chk"`);
    await queryRunner.query(`
      ALTER TABLE "brokers"."brokers" ADD CONSTRAINT "brokers_status_chk"
      CHECK ("status" IN ('approved', 'awaiting_approval', 'on_hold', 'rejected', 'blacklisted'))`);
    await queryRunner.query(`
      CREATE TABLE "loads"."blacklist_entries" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "party_type" varchar(10) NOT NULL,
        "party_id" uuid,
        "party_key" varchar(64) NOT NULL,
        "via_broker_id" uuid,
        "name" varchar(200) NOT NULL,
        "detail" varchar(300) NOT NULL,
        "reason_code" varchar(100) NOT NULL,
        "reason" varchar(500) NOT NULL,
        "prev_status" varchar(30),
        "prev_driver_statuses" jsonb,
        "rc_owner_name" varchar(200),
        "status" varchar(12) NOT NULL DEFAULT 'blacklisted',
        "blacklisted_by" uuid NOT NULL,
        "blacklisted_at" timestamptz NOT NULL DEFAULT now(),
        "lift_reason" varchar(500),
        "lifted_by" uuid,
        "lifted_at" timestamptz,
        CONSTRAINT "PK_blacklist_entries" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "blacklist_entries_live_party_uq"
      ON "loads"."blacklist_entries" ("party_type", "party_key") WHERE "status" = 'blacklisted'`);
    await queryRunner.query(`
      CREATE TABLE "loads"."blacklist_identifiers" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "entry_id" uuid NOT NULL,
        "party_type" varchar(10) NOT NULL,
        "kind" varchar(10) NOT NULL,
        "value" varchar(40) NOT NULL,
        "tag" varchar(20),
        "active" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_blacklist_identifiers" PRIMARY KEY ("id"),
        CONSTRAINT "FK_blacklist_identifiers_entry" FOREIGN KEY ("entry_id")
          REFERENCES "loads"."blacklist_entries"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`
      CREATE INDEX "blacklist_identifiers_match_idx"
      ON "loads"."blacklist_identifiers" ("party_type", "kind", "value") WHERE "active"`);
    await queryRunner.query(`
      CREATE INDEX "blacklist_identifiers_entry_idx"
      ON "loads"."blacklist_identifiers" ("entry_id")`);
    await queryRunner.query(`
      CREATE TABLE "loads"."blacklist_catches" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "entry_id" uuid NOT NULL,
        "at" timestamptz NOT NULL DEFAULT now(),
        "step" varchar(12) NOT NULL,
        "matched_on" varchar(10) NOT NULL,
        "value" varchar(40) NOT NULL,
        "context" jsonb NOT NULL DEFAULT '{}',
        CONSTRAINT "PK_blacklist_catches" PRIMARY KEY ("id"),
        CONSTRAINT "FK_blacklist_catches_entry" FOREIGN KEY ("entry_id")
          REFERENCES "loads"."blacklist_entries"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`
      CREATE INDEX "blacklist_catches_entry_idx" ON "loads"."blacklist_catches" ("entry_id")`);
  }

  // The two enum values stay: Postgres can't drop one.
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "loads"."blacklist_catches"`);
    await queryRunner.query(`DROP TABLE "loads"."blacklist_identifiers"`);
    await queryRunner.query(`DROP TABLE "loads"."blacklist_entries"`);
  }
}
