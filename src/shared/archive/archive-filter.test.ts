import { describe, expect, it, vi } from 'vitest';
import type { SelectQueryBuilder } from 'typeorm';
import { applyArchivedFilter, archivedQuery, archivedWhere } from './archive-filter';

function fakeQuery() {
  const andWhere = vi.fn();
  const query = { andWhere } as unknown as SelectQueryBuilder<object>;
  andWhere.mockReturnValue(query);
  return { query, andWhere };
}

describe('archive filter', () => {
  it('defaults to active records only', () => {
    expect(archivedQuery.parse(undefined)).toBe('false');
    const { query, andWhere } = fakeQuery();
    applyArchivedFilter(query, 'lp');
    expect(andWhere).toHaveBeenCalledWith('lp.deleted_at IS NULL');
  });

  it('lists only archived records for archived=true', () => {
    const { query, andWhere } = fakeQuery();
    applyArchivedFilter(query, 'c', 'true');
    expect(andWhere).toHaveBeenCalledWith('c.deleted_at IS NOT NULL');
  });

  it('adds no condition for archived=all', () => {
    const { query, andWhere } = fakeQuery();
    applyArchivedFilter(query, 'c', 'all');
    expect(andWhere).not.toHaveBeenCalled();
    expect(archivedWhere('all')).toBeUndefined();
  });

  it('rejects unknown values', () => {
    expect(() => archivedQuery.parse('yes')).toThrow();
  });
});
