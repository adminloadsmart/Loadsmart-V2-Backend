import { EntityManager } from 'typeorm';
import { CodeSequenceEntityKind } from '../utils/loads.types';

export class CodeSequenceRepository {
  // Kept for the existing construction sites; `next` works off the caller's transaction only.
  constructor(_dataSource?: unknown) {}

  /**
   * Atomically returns the next integer for (entityKind, scopeId). Most counters are scoped per
   * tenant; load codes use the single platform-wide LOAD_CODE_SEQUENCE_SCOPE (code.util.ts).
   *
   * One upsert does it all: the first call for a scope inserts the row with 1, every later call
   * bumps it. Postgres row-locks the counter until the caller's transaction ends, so two
   * concurrent creates can never be handed the same value, and a rolled-back create gives its
   * number back. (The old find → insert → catch fallback failed on a first-call race: the losing
   * INSERT aborted the whole transaction before the fallback could re-read the row.)
   *
   * Must be called with the transactional `manager` from `dataSource.transaction(...)`.
   */
  async next(
    entityKind: CodeSequenceEntityKind,
    scopeId: string,
    manager: EntityManager,
  ): Promise<number> {
    const rows: { value: number }[] = await manager.query(
      `INSERT INTO "loads"."code_sequences" ("entity", "scope_id", "value")
       VALUES ($1, $2, 1)
       ON CONFLICT ("entity", "scope_id")
       DO UPDATE SET "value" = "code_sequences"."value" + 1, "updated_at" = now()
       RETURNING "value"`,
      [entityKind, scopeId],
    );
    return Number(rows[0].value);
  }
}
