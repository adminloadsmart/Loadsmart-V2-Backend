import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * LOAD-nnnn codes move from a per-tenant counter to one platform-wide counter (scope
 * LOAD_CODE_SEQUENCE_SCOPE in loads/utils/code.util.ts), so two companies are never handed the
 * same code again. The global counter starts at the highest LOAD-nnnn in any tenant, so the next
 * code is above every existing one. Existing codes are left untouched — they are already on
 * WhatsApp messages, e-way bills and LRs — so codes created before this migration may still repeat
 * across tenants; the (tenant_id, code) unique index stays as it is for that reason.
 *
 * The old per-tenant `entity = 'load'` rows are left in place; nothing reads them any more.
 */
export class GlobalLoadCodeSequence1795600000000 implements MigrationInterface {
  name = 'GlobalLoadCodeSequence1795600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "loads"."code_sequences" ("entity", "scope_id", "value")
      SELECT 'load', '00000000-0000-0000-0000-000000000000',
             COALESCE(MAX(substring("code" FROM '^LOAD-(\\d+)$')::int) - 1000, 0)
      FROM "loads"."loads"
      ON CONFLICT ("entity", "scope_id")
      DO UPDATE SET "value" = GREATEST("code_sequences"."value", EXCLUDED."value")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "loads"."code_sequences"
      WHERE "entity" = 'load' AND "scope_id" = '00000000-0000-0000-0000-000000000000'
    `);
  }
}
