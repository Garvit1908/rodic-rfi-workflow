import { describe, expect, it } from 'vitest';
import {
  formatChainage,
  formatChainageRange,
  formatPhysicalChainage,
  formatPhysicalRange,
  getPackagePhysicalBounds,
  isValidChainage,
  metresToKm,
  parseChainage,
  physicalToStation,
  resolveRangeWithRealignment,
  stationToPhysical
} from './chainage.js';

describe('chainage helpers', () => {
  it('formats integer metres into km+mmm strings', () => {
    expect(formatChainage(0)).toBe('0+000');
    expect(formatChainage(5)).toBe('0+005');
    expect(formatChainage(50)).toBe('0+050');
    expect(formatChainage(500)).toBe('0+500');
    expect(formatChainage(10000)).toBe('10+000');
    expect(formatChainage(12300)).toBe('12+300');
    expect(formatChainage(20000)).toBe('20+000');
  });

  it('rejects negative or non-integer values when formatting', () => {
    expect(() => formatChainage(-1)).toThrow(RangeError);
    expect(() => formatChainage(12.5)).toThrow(RangeError);
    expect(() => formatChainage(Number.NaN)).toThrow(RangeError);
  });

  it('parses km+mmm strings, integer strings, and integers into metres', () => {
    expect(parseChainage('0+000')).toBe(0);
    expect(parseChainage('0+050')).toBe(50);
    expect(parseChainage(' 12+300 ')).toBe(12300);
    expect(parseChainage('20+000')).toBe(20000);
    expect(parseChainage('12300')).toBe(12300);
    expect(parseChainage(12300)).toBe(12300);
  });

  it('rejects malformed or ambiguous chainage inputs', () => {
    expect(() => parseChainage('12+3')).toThrow(RangeError);
    expect(() => parseChainage('12+50')).toThrow(RangeError);
    expect(() => parseChainage('12+1000')).toThrow(RangeError);
    expect(() => parseChainage('12.3')).toThrow(RangeError);
    expect(() => parseChainage('-1+000')).toThrow(RangeError);
    expect(() => parseChainage('')).toThrow(RangeError);
    expect(() => parseChainage(null)).toThrow(TypeError);
  });

  it('formats valid chainage ranges and rejects inverted/empty ranges', () => {
    expect(formatChainageRange(10500, 10700)).toBe('10+500 to 10+700');
    expect(() => formatChainageRange(10500, 10500)).toThrow(RangeError);
    expect(() => formatChainageRange(11000, 10000)).toThrow(RangeError);
  });

  it('converts metres to km cleanly', () => {
    expect(metresToKm(0)).toBe(0);
    expect(metresToKm(300)).toBe(0.3);
    expect(metresToKm(4800)).toBe(4.8);
    expect(metresToKm(1234)).toBe(1.234);
  });

  it('validates chainage inputs safely', () => {
    expect(isValidChainage('10+500')).toBe(true);
    expect(isValidChainage(10500)).toBe(true);
    expect(isValidChainage('10+5')).toBe(false);
    expect(isValidChainage(-100)).toBe(false);
  });

  it('handles Variant C realignment chainage math and (Pre)/(Post) formatting', () => {
    const realignment = { back_station_m: 14600, ahead_station_m: 14450 };

    expect(stationToPhysical(14450, 0, realignment)).toBe(14450);
    expect(stationToPhysical(14600, 0, realignment)).toBe(14600);
    expect(stationToPhysical(14450, 1, realignment)).toBe(14600);
    expect(stationToPhysical(14500, 1, realignment)).toBe(14650);
    expect(stationToPhysical(20000, 1, realignment)).toBe(20150);

    expect(physicalToStation(14600, realignment, 'end')).toEqual({
      station_m: 14600,
      section: 0
    });
    expect(physicalToStation(14600, realignment, 'start')).toEqual({
      station_m: 14450,
      section: 1
    });

    // Cross-jump 14+500 Pre -> 14+550 Post = 200 m
    expect(
      resolveRangeWithRealignment(
        { from_m: '14+500', to_m: '14+550', from_section: 0, to_section: 1 },
        realignment
      )
    ).toEqual({
      from_m: 14500,
      to_m: 14550,
      from_section: 0,
      to_section: 1,
      phys_from_m: 14500,
      phys_to_m: 14700
    });

    // Smart inference across jump when sections omitted (14+550 -> 14+500 = 100 m)
    expect(
      resolveRangeWithRealignment(
        { from_m: '14+550', to_m: '14+500' },
        realignment
      )
    ).toEqual({
      from_m: 14550,
      to_m: 14500,
      from_section: 0,
      to_section: 1,
      phys_from_m: 14550,
      phys_to_m: 14650
    });

    // Formatting appends (Pre)/(Post) ONLY inside [14450, 14600]
    expect(formatPhysicalRange(10500, 10700, realignment)).toBe('10+500 to 10+700');
    expect(formatPhysicalRange(14450, 14600, realignment)).toBe(
      '14+450 (Pre) to 14+600 (Pre)'
    );
    expect(formatPhysicalRange(14600, 14750, realignment)).toBe(
      '14+450 (Post) to 14+600 (Post)'
    );
    expect(formatPhysicalChainage(15000, realignment)).toBe('14+850');

    expect(
      getPackagePhysicalBounds({ start_m: 0, end_m: 20000 }, realignment)
    ).toMatchObject({
      phys_start_m: 0,
      phys_end_m: 20150,
      total_physical_m: 20150,
      offset_m: 150
    });
  });
});
