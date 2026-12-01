import { MigrationInterface, QueryRunner } from 'typeorm';

const UUID_SHAPED = `'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`;

/**
 * Post a load's commodity picker could quick-add a product named by the id of the product the
 * user had actually picked (re-picking a kept option sent its id as typed text), so Settings >
 * Products listed e.g. "ca953334-…". Each such product is a duplicate of the product its name
 * points to: loads and postings are moved onto that real product and the duplicate is removed.
 * A UUID-named product whose id matches nothing can't get its name back — it is archived when
 * nothing uses it, and left as-is otherwise.
 */
export class RepairUuidNamedProducts1795670000000 implements MigrationInterface {
  name = 'RepairUuidNamedProducts1795670000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TEMP TABLE "uuid_named_products" AS
       SELECT bad."id" AS "bad_id", real."id" AS "real_id", real."product_details" AS "real_name"
       FROM "masters"."products" bad
       JOIN "masters"."products" real
         ON real."id"::text = lower(bad."product_details")
        AND real."tenant_id" = bad."tenant_id"
        AND real."id" <> bad."id"
       WHERE bad."product_details" ~* ${UUID_SHAPED}
         AND real."product_details" !~* ${UUID_SHAPED}`,
    );

    await queryRunner.query(
      `UPDATE "loads"."load_cargo_items" t SET "product_id" = m."real_id", "updated_at" = now()
       FROM "uuid_named_products" m WHERE t."product_id" = m."bad_id"`,
    );
    await queryRunner.query(
      `UPDATE "loads"."requisition_items" t SET "product_id" = m."real_id", "updated_at" = now()
       FROM "uuid_named_products" m WHERE t."product_id" = m."bad_id"`,
    );
    await queryRunner.query(
      `UPDATE "loads"."load_postings" t
       SET "commodity_id" = m."real_id", "commodity_name" = m."real_name", "updated_at" = now()
       FROM "uuid_named_products" m
       WHERE t."commodity_id" = m."bad_id" OR lower(t."commodity_name") = m."real_id"::text`,
    );

    await queryRunner.query(
      `DELETE FROM "masters"."product_sub_items" s
       USING "uuid_named_products" m WHERE s."product_id" = m."bad_id"`,
    );
    await queryRunner.query(
      `DELETE FROM "masters"."products" p
       USING "uuid_named_products" m WHERE p."id" = m."bad_id"`,
    );
    await queryRunner.query(`DROP TABLE "uuid_named_products"`);

    // Orphans: no product to take the name from. Hide the unused ones from the lists.
    await queryRunner.query(
      `UPDATE "masters"."products" p SET "deleted_at" = now(), "deleted_by" = p."created_by"
       WHERE p."product_details" ~* ${UUID_SHAPED}
         AND p."deleted_at" IS NULL
         AND NOT EXISTS (SELECT 1 FROM "loads"."load_cargo_items" c WHERE c."product_id" = p."id")
         AND NOT EXISTS (SELECT 1 FROM "loads"."requisition_items" r WHERE r."product_id" = p."id")
         AND NOT EXISTS (SELECT 1 FROM "loads"."load_postings" l WHERE l."commodity_id" = p."id")`,
    );
  }

  public async down(): Promise<void> {
    // Data repair — the removed duplicates had no name worth restoring.
  }
}
