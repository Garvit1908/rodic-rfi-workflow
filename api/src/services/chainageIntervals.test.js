import { describe, expect, it } from 'vitest';
import {
  ChainageValidationError,
  assertLowerLayerApproved,
  assertNoOverlaps,
  findMissingStretches,
  findOverlaps,
  formatMissingStretchesMessage,
  isGapFillBetweenApproved,
  mergeIntervals,
  splitPartialApproval,
  totalApprovedKm,
  validateRangeWithinPackage
} from './chainageIntervals.js';

describe('validateRangeWithinPackage', () => {
  it('accepts valid integer metres and km+m strings inside package bounds', () => {
    expect(validateRangeWithinPackage(10000, 10500, 0, 20000)).toEqual({
      from_m: 10000,
      to_m: 10500
    });
    expect(validateRangeWithinPackage('0+000', '20+000', 0, 20000)).toEqual({
      from_m: 0,
      to_m: 20000
    });
    expect(validateRangeWithinPackage('10+500', '11+000', 5000, 15000)).toEqual({
      from_m: 10500,
      to_m: 11000
    });
  });

  it('rejects negative values, zero-length/inverted ranges, and out-of-bounds ranges', () => {
    expect(() => validateRangeWithinPackage(-100, 500, 0, 20000)).toThrow(
      ChainageValidationError
    );
    expect(() => validateRangeWithinPackage(0, -1, 0, 20000)).toThrow(
      ChainageValidationError
    );
    expect(() => validateRangeWithinPackage(10500, 10500, 0, 20000)).toThrow(
      ChainageValidationError
    );
    expect(() => validateRangeWithinPackage(11000, 10500, 0, 20000)).toThrow(
      ChainageValidationError
    );
    expect(() => validateRangeWithinPackage(19500, 20500, 0, 20000)).toThrow(
      ChainageValidationError
    );
    expect(() => validateRangeWithinPackage(4500, 6000, 5000, 20000)).toThrow(
      ChainageValidationError
    );
  });
});

describe('mergeIntervals & totalApprovedKm', () => {
  it('merges touching and overlapping intervals in sorted order without mutating input', () => {
    const input = [
      { from_m: 10700, to_m: 11000 },
      { from_m: 10200, to_m: 10600 },
      { from_m: 10000, to_m: 10300 },
      { from_m: 10600, to_m: 10700 }
    ];
    expect(mergeIntervals(input)).toEqual([{ from_m: 10000, to_m: 11000 }]);
    expect(input[0]).toEqual({ from_m: 10700, to_m: 11000 });
  });

  it('keeps disjoint intervals separate and returns empty array for empty input', () => {
    expect(mergeIntervals([])).toEqual([]);
    expect(
      mergeIntervals([
        { from_m: 10700, to_m: 11000 },
        { from_m: 10000, to_m: 10500 }
      ])
    ).toEqual([
      { from_m: 10000, to_m: 10500 },
      { from_m: 10700, to_m: 11000 }
    ]);
  });

  it('computes total approved km counting overlapping stretches only once', () => {
    expect(totalApprovedKm([])).toBe(0);
    expect(totalApprovedKm([{ from_m: 10000, to_m: 10300 }])).toBe(0.3);

    // Overlapping stretches: [0, 500], [200, 700], [300, 400] -> union [0, 700] = 0.7 km
    expect(
      totalApprovedKm([
        { from_m: 0, to_m: 500 },
        { from_m: 200, to_m: 700 },
        { from_m: 300, to_m: 400 }
      ])
    ).toBe(0.7);

    // Disjoint + touching stretches: [0, 1000] + [1000, 2500] + [5000, 5300] = 2.8 km
    expect(
      totalApprovedKm([
        { from_m: 0, to_m: 1000 },
        { from_m: 1000, to_m: 2500 },
        { from_m: 5000, to_m: 5300 }
      ])
    ).toBe(2.8);
  });
});

describe('findMissingStretches & assertLowerLayerApproved', () => {
  it('refuses 10+000 to 11+000 when GSB is only approved on 10+000..10+500 and 10+700..11+000', () => {
    const gsbApproved = [
      { from_m: 10000, to_m: 10500 },
      { from_m: 10700, to_m: 11000 }
    ];
    const requested = { from_m: 10000, to_m: 11000 };

    const missing = findMissingStretches(requested, gsbApproved);
    expect(missing).toEqual([{ from_m: 10500, to_m: 10700 }]);
    expect(formatMissingStretchesMessage('GSB', missing)).toBe(
      'GSB not approved on 10+500 to 10+700'
    );

    expect(() =>
      assertLowerLayerApproved(requested, gsbApproved, 'GSB')
    ).toThrowError(new ChainageValidationError('GSB not approved on 10+500 to 10+700'));
  });

  it('finds leading, trailing, and multiple internal gaps', () => {
    const approved = [
      { from_m: 10200, to_m: 10400 },
      { from_m: 10600, to_m: 10800 }
    ];
    expect(findMissingStretches({ from_m: 10000, to_m: 11000 }, approved)).toEqual([
      { from_m: 10000, to_m: 10200 },
      { from_m: 10400, to_m: 10600 },
      { from_m: 10800, to_m: 11000 }
    ]);
    expect(findMissingStretches({ from_m: 10000, to_m: 10500 }, [])).toEqual([
      { from_m: 10000, to_m: 10500 }
    ]);
  });

  it('passes when touching or overlapping lower-layer stretches fully cover requested range', () => {
    const approved = [
      { from_m: 9500, to_m: 10500 },
      { from_m: 10500, to_m: 11200 }
    ];
    expect(findMissingStretches({ from_m: 10000, to_m: 11000 }, approved)).toEqual([]);
    expect(() =>
      assertLowerLayerApproved({ from_m: 10000, to_m: 11000 }, approved, 'GSB')
    ).not.toThrow();
  });
});

describe('findOverlaps & assertNoOverlaps', () => {
  const existing = [
    {
      rfi_id: 1,
      display_number: 'PKG-1/WMM/0001',
      status: 'Submitted',
      from_m: 10000,
      to_m: 10500
    },
    {
      rfi_id: 2,
      display_number: 'PKG-1/WMM/0002',
      status: 'Approved',
      from_m: 11000,
      to_m: 11500
    },
    {
      rfi_id: 3,
      display_number: 'PKG-1/WMM/0003',
      status: 'Draft',
      from_m: 12000,
      to_m: 12500
    },
    {
      rfi_id: 4,
      display_number: 'PKG-1/WMM/0004',
      status: 'Rejected',
      from_m: 13000,
      to_m: 13500
    }
  ];

  it('allows touching boundaries on both sides without conflict', () => {
    expect(findOverlaps({ from_m: 10500, to_m: 11000 }, existing)).toEqual([]);
    expect(findOverlaps({ from_m: 9500, to_m: 10000 }, existing)).toEqual([]);
    expect(() =>
      assertNoOverlaps({ from_m: 10500, to_m: 11000 }, existing)
    ).not.toThrow();
  });

  it('rejects overlaps with Draft, Submitted, Scheduled, Inspected, or Approved RFIs and names conflicting RFI', () => {
    const conflicts = findOverlaps({ from_m: 10400, to_m: 11200 }, existing);
    expect(conflicts).toHaveLength(2);
    expect(conflicts[0]).toMatchObject({
      display_number: 'PKG-1/WMM/0001',
      overlap_from_m: 10400,
      overlap_to_m: 10500
    });
    expect(conflicts[0].message).toContain('PKG-1/WMM/0001');
    expect(conflicts[0].message).toContain('10+000 to 10+500');
    expect(conflicts[1].display_number).toBe('PKG-1/WMM/0002');

    expect(() =>
      assertNoOverlaps({ from_m: 12200, to_m: 12400 }, existing)
    ).toThrowError(/PKG-1\/WMM\/0003/);
  });

  it('ignores Rejected RFIs and respects excludeRfiId', () => {
    expect(findOverlaps({ from_m: 13000, to_m: 13500 }, existing)).toEqual([]);
    expect(
      findOverlaps({ from_m: 12000, to_m: 12500 }, existing, { excludeRfiId: 3 })
    ).toEqual([]);
  });
});

describe('splitPartialApproval', () => {
  it('splits 10+000..10+500 with 10+000..10+300 approved into approved [10000,10300] and rejected [10300,10500]', () => {
    const result = splitPartialApproval(
      { from_m: 10000, to_m: 10500 },
      [{ from_m: 10000, to_m: 10300 }]
    );
    expect(result).toEqual({
      approvedStretches: [{ from_m: 10000, to_m: 10300 }],
      rejectedStretches: [{ from_m: 10300, to_m: 10500 }]
    });
    expect(totalApprovedKm(result.approvedStretches)).toBe(0.3);
  });

  it('splits middle approval leaving two rejected ends', () => {
    const result = splitPartialApproval(
      { from_m: 10000, to_m: 10600 },
      [{ from_m: 10200, to_m: 10400 }]
    );
    expect(result).toEqual({
      approvedStretches: [{ from_m: 10200, to_m: 10400 }],
      rejectedStretches: [
        { from_m: 10000, to_m: 10200 },
        { from_m: 10400, to_m: 10600 }
      ]
    });
  });

  it('merges touching approved sub-ranges and rejects invalid partial approvals', () => {
    const mergedResult = splitPartialApproval(
      { from_m: 10000, to_m: 10800 },
      [
        { from_m: 10000, to_m: 10200 },
        { from_m: 10200, to_m: 10400 }
      ]
    );
    expect(mergedResult).toEqual({
      approvedStretches: [{ from_m: 10000, to_m: 10400 }],
      rejectedStretches: [{ from_m: 10400, to_m: 10800 }]
    });

    // Empty sub-ranges
    expect(() =>
      splitPartialApproval({ from_m: 10000, to_m: 10500 }, [])
    ).toThrow(ChainageValidationError);

    // Out of bounds
    expect(() =>
      splitPartialApproval(
        { from_m: 10000, to_m: 10500 },
        [{ from_m: 9900, to_m: 10300 }]
      )
    ).toThrow(ChainageValidationError);

    // Overlapping sub-ranges
    expect(() =>
      splitPartialApproval(
        { from_m: 10000, to_m: 10500 },
        [
          { from_m: 10000, to_m: 10300 },
          { from_m: 10200, to_m: 10400 }
        ]
      )
    ).toThrow(ChainageValidationError);

    // Full range (not partial)
    expect(() =>
      splitPartialApproval(
        { from_m: 10000, to_m: 10500 },
        [{ from_m: 10000, to_m: 10500 }]
      )
    ).toThrow(ChainageValidationError);
  });
});

describe('isGapFillBetweenApproved (Variant D)', () => {
  const approved = [
    { from_m: 2000, to_m: 2500 },
    { from_m: 2560, to_m: 3000 }
  ];

  it('allows a stretch < 100 m only when it fills an exact bounded gap between approved stretches', () => {
    expect(isGapFillBetweenApproved({ from_m: 2500, to_m: 2560 }, approved)).toBe(true);
  });

  it('rejects partial fills, unbounded short stretches, and stretches >= 100 m', () => {
    expect(isGapFillBetweenApproved({ from_m: 2500, to_m: 2540 }, approved)).toBe(false);
    expect(isGapFillBetweenApproved({ from_m: 1940, to_m: 2000 }, approved)).toBe(false);
    expect(isGapFillBetweenApproved({ from_m: 3000, to_m: 3060 }, approved)).toBe(false);
    expect(isGapFillBetweenApproved({ from_m: 5000, to_m: 5060 }, approved)).toBe(false);
    expect(
      isGapFillBetweenApproved(
        { from_m: 2500, to_m: 2600 },
        [
          { from_m: 2000, to_m: 2500 },
          { from_m: 2600, to_m: 3000 }
        ]
      )
    ).toBe(false);
  });
});
