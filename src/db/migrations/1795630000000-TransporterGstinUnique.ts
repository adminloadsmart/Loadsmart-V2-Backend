import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * One GSTIN per active transporter in a tenant. A GSTIN on two transporters let a contract
 * bulk upload attach a contract to the wrong one. Existing duplicates are resolved first: the
 * GSTIN stays on its likeliest owner (GST-verified with the name matching the register, then
 * verified, then the oldest) and is cleared, with the reason in gst_verification_error, on the
 * others. Contracts are not moved. `down` drops the index only — cleared GSTINs aren't restored.
 */
export class TransporterGstinUnique1795630000000 implements MigrationInterface {
  name = 'TransporterGstinUnique1795630000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      WITH ranked AS (
        SELECT
          "id", "tenant_id", "gstin",
          ROW_NUMBER() OVER (
            PARTITION BY "tenant_id", "gstin"
            ORDER BY
              ("gst_verification_status" = 'verified' AND "gst_name_matched" IS TRUE) DESC,
              ("gst_verification_status" = 'verified') DESC,
              "created_at" ASC,
              "id" ASC
          ) AS "rank"
        FROM "masters"."transporters"
        WHERE "gstin" IS NOT NULL AND "deleted_at" IS NULL
      ),
      keepers AS (
        SELECT r."tenant_id", r."gstin", t."code", t."name"
        FROM ranked r
        JOIN "masters"."transporters" t ON t."id" = r."id"
        WHERE r."rank" = 1
      )
      UPDATE "masters"."transporters" t
      SET
        "gstin" = NULL,
        "pan" = NULL,
        "gst_state_code" = NULL,
        "gst_verification_status" = 'unverified',
        "gst_verification_id" = NULL,
        "gst_verified_at" = NULL,
        "gst_registry_name" = NULL,
        "gst_name_matched" = NULL,
        "gst_verification_error" = LEFT(
          'GSTIN ' || r."gstin" || ' removed: also on ' ||
            CONCAT_WS(' · ', k."code", k."name"),
          500
        ),
        "updated_at" = now()
      FROM ranked r
      JOIN keepers k ON k."tenant_id" = r."tenant_id" AND k."gstin" = r."gstin"
      WHERE t."id" = r."id" AND r."rank" > 1
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "transporters_tenant_gstin_active_unique"
      ON "masters"."transporters" ("tenant_id", "gstin")
      WHERE "gstin" IS NOT NULL AND "deleted_at" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "masters"."transporters_tenant_gstin_active_unique"`,
    );
  }
}
