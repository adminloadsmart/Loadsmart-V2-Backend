import { MigrationInterface, QueryRunner } from 'typeorm';

/** Self-service profile edit (PATCH /auth/me): the user's own profile photo, stored as a storage
 *  key on auth.users. Uploaded under the existing 'profile' purpose. */
export class AddUserProfilePhotoKey1795810000000 implements MigrationInterface {
  name = 'AddUserProfilePhotoKey1795810000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "auth"."users" ADD COLUMN IF NOT EXISTS "profile_photo_key" varchar(500)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "auth"."users" DROP COLUMN IF EXISTS "profile_photo_key"`);
  }
}
