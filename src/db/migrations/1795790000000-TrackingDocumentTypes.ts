import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A load may also carry more than one goods invoice: the extra ones are `invoice` rows marked
 * `extracted.additional` — no schema change for that.
 *
 * Enum values are added outside a transaction (Postgres can't use a value added in the same
 * transaction), so this migration runs without one.
 */
export class TrackingDocumentTypes1795790000000 implements MigrationInterface {
  name = 'TrackingDocumentTypes1795790000000';
  transaction = false as const;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "storage"."files_purpose_enum" ADD VALUE IF NOT EXISTS 'loads/loading-slip'`,
    );
    await queryRunner.query(
      `ALTER TYPE "storage"."files_purpose_enum" ADD VALUE IF NOT EXISTS 'loads/document'`,
    );
    await queryRunner.query(
      `ALTER TYPE "loads"."load_documents_doc_type_enum" ADD VALUE IF NOT EXISTS 'loading_slip'`,
    );
    await queryRunner.query(
      `ALTER TYPE "loads"."load_documents_doc_type_enum" ADD VALUE IF NOT EXISTS 'other'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The enum values stay (Postgres can't drop them); the documents filed under them go.
    await queryRunner.query(
      `DELETE FROM "loads"."load_documents" WHERE "doc_type" IN ('loading_slip', 'other')`,
    );
  }
}
