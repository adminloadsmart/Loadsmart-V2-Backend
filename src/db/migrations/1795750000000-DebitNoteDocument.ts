import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The shipper's debit note for a deduction on a load delivered with issues: a `debit_note`
 * document (one current per load) uploaded for purpose `loads/debit-note`. Sent with the claim
 * value on a Loadsmart load, or with the settlement on an own-transporter / indent load.
 *
 * Enum values are added outside a transaction (Postgres can't use a value added in the same
 * transaction), so this migration runs without one.
 */
export class DebitNoteDocument1795750000000 implements MigrationInterface {
  name = 'DebitNoteDocument1795750000000';
  transaction = false as const;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "storage"."files_purpose_enum" ADD VALUE IF NOT EXISTS 'loads/debit-note'`,
    );
    await queryRunner.query(
      `ALTER TYPE "loads"."load_documents_doc_type_enum" ADD VALUE IF NOT EXISTS 'debit_note'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The enum values stay (Postgres can't drop them); the documents filed under them go.
    await queryRunner.query(`DELETE FROM "loads"."load_documents" WHERE "doc_type" = 'debit_note'`);
  }
}
