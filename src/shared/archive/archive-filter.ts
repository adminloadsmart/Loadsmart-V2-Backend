import { z } from 'zod';
import { FindOperator, IsNull, Not, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

/**
 * Masters are never hard-deleted: "delete" archives them by stamping `deleted_at`. An archived
 * master is hidden from pickers and from the default master lists, stays on past loads and in
 * reports, and can be restored. List endpoints take `?archived=` to choose what they show.
 */
export const ARCHIVED_FILTERS = ['false', 'true', 'all'] as const;
export type ArchivedFilter = (typeof ARCHIVED_FILTERS)[number];

/** `?archived=false|true|all` — defaults to active (non-archived) records only. */
export const archivedQuery = z.enum(ARCHIVED_FILTERS).default('false');

/** Adds the `deleted_at` condition for `mode` to a query builder (`alias.deleted_at`). */
export function applyArchivedFilter<T extends ObjectLiteral>(
  query: SelectQueryBuilder<T>,
  alias: string,
  mode: ArchivedFilter = 'false',
): SelectQueryBuilder<T> {
  if (mode === 'false') query.andWhere(`${alias}.deleted_at IS NULL`);
  else if (mode === 'true') query.andWhere(`${alias}.deleted_at IS NOT NULL`);
  return query;
}

/** The same filter for a `find({ where })` object; `undefined` means "no condition". */
export function archivedWhere(mode: ArchivedFilter = 'false'): FindOperator<Date> | undefined {
  if (mode === 'false') return IsNull();
  if (mode === 'true') return Not(IsNull());
  return undefined;
}
