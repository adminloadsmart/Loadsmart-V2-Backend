import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from 'typeorm';
import { CodeSequenceRepository } from './code-sequence.repository';
import { LOAD_CODE_SEQUENCE_SCOPE, formatLoadCode, sortByLoadCode } from '../utils/code.util';

describe('CodeSequenceRepository.next', () => {
  it('bumps the counter with one upsert on the caller transaction and returns the new value', async () => {
    const query = vi.fn().mockResolvedValue([{ value: 51 }]);
    const manager = { query } as unknown as EntityManager;

    const value = await new CodeSequenceRepository().next(
      'load',
      LOAD_CODE_SEQUENCE_SCOPE,
      manager,
    );

    expect(value).toBe(51);
    expect(formatLoadCode(value)).toBe('LOAD-1051');
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/ON CONFLICT \("entity", "scope_id"\)/);
    expect(sql).toMatch(/RETURNING "value"/);
    expect(params).toEqual(['load', LOAD_CODE_SEQUENCE_SCOPE]);
  });

  it('casts a string value from the driver to a number', async () => {
    const manager = {
      query: vi.fn().mockResolvedValue([{ value: '7' }]),
    } as unknown as EntityManager;
    await expect(new CodeSequenceRepository().next('requisition', 't-1', manager)).resolves.toBe(7);
  });
});

describe('sortByLoadCode', () => {
  it('orders codes by number across a digit boundary', () => {
    const loads = [{ code: 'LOAD-10000' }, { code: 'LOAD-9999' }, { code: 'LOAD-10001' }];
    expect(sortByLoadCode(loads).map((l) => l.code)).toEqual([
      'LOAD-9999',
      'LOAD-10000',
      'LOAD-10001',
    ]);
  });
});
