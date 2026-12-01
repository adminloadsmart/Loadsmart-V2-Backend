import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * U50 · a loading point can have several points of contact. They live in `contacts` (jsonb, the
 * primary first); the contact_person_* columns keep the primary one so everything that reads them
 * is unchanged. Existing points get their one contact as the list's first entry.
 */
export class LoadingPointContacts1795680000000 implements MigrationInterface {
  name = 'LoadingPointContacts1795680000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "masters"."loading_points"
       ADD COLUMN IF NOT EXISTS "contacts" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
    await queryRunner.query(
      `UPDATE "masters"."loading_points"
       SET "contacts" = jsonb_build_array(jsonb_build_object(
         'fullName', NULLIF(trim("contact_person_name"), ''),
         'designation', NULL,
         'phone', NULLIF(trim("contact_person_number"), ''),
         'email', NULLIF(trim("contact_person_email"), '')
       ))
       WHERE "contacts" = '[]'::jsonb
         AND (NULLIF(trim("contact_person_name"), '') IS NOT NULL
           OR NULLIF(trim("contact_person_number"), '') IS NOT NULL
           OR NULLIF(trim("contact_person_email"), '') IS NOT NULL)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "masters"."loading_points" DROP COLUMN "contacts"`);
  }
}
