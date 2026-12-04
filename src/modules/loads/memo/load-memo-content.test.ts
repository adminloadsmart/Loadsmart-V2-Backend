import { describe, expect, it } from 'vitest';
import { addressLine, memoTransporterName } from './load-memo.service';
import type { LoadEntity } from '../entities/load.entity';

const load = (route: string | null, awardedParty: string | null = null) =>
  ({ route, awardedParty }) as unknown as LoadEntity;

describe('load memo PDF content', () => {
  it('says a place once when a master point repeats its name as line 1 and locality', () => {
    expect(
      addressLine({
        label: 'A.J.Exports',
        addressLine1: 'A.J.Exports',
        areaLocality: 'A. J. Exports',
        city: 'Ludhiana',
        state: 'Punjab',
        pinCode: '141003',
      }).full,
    ).toBe('A.J.Exports, Ludhiana, Punjab – 141003');
  });

  it('keeps every part of a real address', () => {
    expect(
      addressLine({
        label: 'Mohali Plant',
        addressLine1: 'Plot 66',
        areaLocality: 'Focal Point',
        city: 'Rajpura',
        state: 'Punjab',
        pinCode: '140401',
      }).full,
    ).toBe('Mohali Plant, Plot 66, Focal Point, Rajpura, Punjab – 140401');
  });

  it("keeps a state that is part of the place's name", () => {
    expect(addressLine({ label: 'Punjab Steel', city: 'Ludhiana', state: 'Punjab' }).full).toBe(
      'Punjab Steel, Ludhiana, Punjab',
    );
  });

  it('names Loadsmart on a Loadsmart load and Own fleet on an own fleet load', () => {
    expect(memoTransporterName(load('loadsmart'), null)).toBe('Loadsmart');
    expect(memoTransporterName(load(null, 'loadsmart'), undefined)).toBe('Loadsmart');
    expect(memoTransporterName(load('own_fleet'), null)).toBe('Own fleet');
    expect(memoTransporterName(load('own_transporter'), 'Shyam Roadlines')).toBe('Shyam Roadlines');
  });
});
