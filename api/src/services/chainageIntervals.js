import {
  formatChainage,
  formatPhysicalChainage,
  formatPhysicalRange,
  metresToKm,
  parseChainage
} from '../utils/chainage.js';

const OPEN_RFI_STATUSES = new Set(['Draft', 'Submitted', 'Scheduled', 'Inspected']);
const APPROVED_STATUSES = new Set(['Approved', 'Partly approved']);

export class ChainageValidationError extends Error {
  /**
   * @param {string} message
   * @param {{ statusCode?: number, code?: string, details?: Record<string, unknown> }} [options]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = 'ChainageValidationError';
    this.statusCode = options.statusCode ?? 400;
    this.code = options.code ?? 'CHAINAGE_VALIDATION_ERROR';
    this.details = options.details ?? {};
  }
}

function normalizeMetres(value, label) {
  try {
    return parseChainage(value);
  } catch (err) {
    throw new ChainageValidationError(
      `Invalid ${label} chainage: ${err.message}`,
      { code: 'INVALID_CHAINAGE', details: { label, value } }
    );
  }
}

function normalizeInterval(interval, label = 'interval') {
  if (!interval || typeof interval !== 'object') {
    throw new ChainageValidationError(`Invalid ${label}: expected { from_m, to_m }.`);
  }
  const rawFrom = interval.phys_from_m ?? interval.from_m;
  const rawTo = interval.phys_to_m ?? interval.to_m;
  const from_m = normalizeMetres(rawFrom, `${label}.from_m`);
  const to_m = normalizeMetres(rawTo, `${label}.to_m`);
  if (from_m >= to_m) {
    throw new ChainageValidationError(
      `Invalid ${label}: start (${formatChainage(from_m)}) must be strictly less than end (${formatChainage(to_m)}).`,
      { code: 'INVALID_RANGE', details: { from_m, to_m } }
    );
  }
  return { from_m, to_m };
}

/**
 * Validate that a chainage range has non-negative integers with from_m < to_m
 * and lies within [packageStartM, packageEndM].
 *
 * @param {number | string} fromM
 * @param {number | string} toM
 * @param {number} [packageStartM=0]
 * @param {number} [packageEndM=20000]
 * @param {object | null} [realignment=null]
 * @returns {{ from_m: number, to_m: number }}
 */
export function validateRangeWithinPackage(
  fromM,
  toM,
  packageStartM = 0,
  packageEndM = 20000,
  realignment = null
) {
  const pkgBounds = normalizeInterval(
    { from_m: packageStartM, to_m: packageEndM },
    'package bounds'
  );
  const from_m = normalizeMetres(fromM, 'from_m');
  const to_m = normalizeMetres(toM, 'to_m');

  if (from_m >= to_m) {
    throw new ChainageValidationError(
      `Invalid chainage range: start (${formatPhysicalChainage(from_m, realignment, 'start')}) must be strictly less than end (${formatPhysicalChainage(to_m, realignment, 'end')}).`,
      { code: 'INVALID_RANGE', details: { from_m, to_m } }
    );
  }

  if (from_m < pkgBounds.from_m || to_m > pkgBounds.to_m) {
    throw new ChainageValidationError(
      `Chainage range ${formatPhysicalRange(from_m, to_m, realignment)} is outside package bounds (${formatPhysicalRange(pkgBounds.from_m, pkgBounds.to_m, realignment)}).`,
      {
        code: 'OUT_OF_PACKAGE_BOUNDS',
        details: {
          from_m,
          to_m,
          package_start_m: pkgBounds.from_m,
          package_end_m: pkgBounds.to_m
        }
      }
    );
  }

  return { from_m, to_m };
}

/**
 * Merge touching or overlapping [from_m, to_m] intervals into sorted disjoint intervals.
 *
 * @param {Array<{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }>} intervals
 * @returns {Array<{ from_m: number, to_m: number }>}
 */
export function mergeIntervals(intervals) {
  if (!Array.isArray(intervals)) {
    throw new ChainageValidationError('Intervals must be an array.');
  }
  if (intervals.length === 0) {
    return [];
  }

  const normalized = intervals
    .map((item, idx) => normalizeInterval(item, `intervals[${idx}]`))
    .sort((a, b) => a.from_m - b.from_m || a.to_m - b.to_m);

  const merged = [{ ...normalized[0] }];
  for (let i = 1; i < normalized.length; i += 1) {
    const current = normalized[i];
    const last = merged[merged.length - 1];
    if (current.from_m <= last.to_m) {
      last.to_m = Math.max(last.to_m, current.to_m);
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

/**
 * Compute total approved kilometres from intervals, counting overlaps only once.
 *
 * @param {Array<{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }>} intervals
 * @returns {number}
 */
export function totalApprovedKm(intervals) {
  const merged = mergeIntervals(intervals);
  const totalMetres = merged.reduce((sum, iv) => sum + (iv.to_m - iv.from_m), 0);
  return metresToKm(totalMetres);
}

/**
 * Return exact uncovered sub-ranges inside `requiredRange` not covered by `approvedIntervals`.
 *
 * @param {{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }} requiredRange
 * @param {Array<{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }>} approvedIntervals
 * @returns {Array<{ from_m: number, to_m: number }>}
 */
export function findMissingStretches(requiredRange, approvedIntervals) {
  const req = normalizeInterval(requiredRange, 'requiredRange');
  const merged = mergeIntervals(approvedIntervals);

  const missing = [];
  let cursor = req.from_m;

  for (const iv of merged) {
    if (iv.to_m <= cursor) {
      continue;
    }
    if (iv.from_m >= req.to_m) {
      break;
    }
    if (iv.from_m > cursor) {
      missing.push({
        from_m: cursor,
        to_m: Math.min(iv.from_m, req.to_m)
      });
    }
    cursor = Math.max(cursor, Math.min(iv.to_m, req.to_m));
    if (cursor >= req.to_m) {
      break;
    }
  }

  if (cursor < req.to_m) {
    missing.push({ from_m: cursor, to_m: req.to_m });
  }

  return missing;
}

/**
 * Format uncovered lower-layer stretches into the standard error message,
 * e.g. "GSB not approved on 10+500 to 10+700".
 *
 * @param {string} layerName
 * @param {Array<{ from_m: number, to_m: number }>} missingStretches
 * @param {object | null} [realignment=null]
 * @returns {string}
 */
export function formatMissingStretchesMessage(
  layerName,
  missingStretches,
  realignment = null
) {
  const rangesText = missingStretches
    .map((s) => formatPhysicalRange(s.from_m, s.to_m, realignment))
    .join(', ');
  return `${layerName} not approved on ${rangesText}`;
}

/**
 * Assert that the lower layer covers all of `requiredRange`, throwing ChainageValidationError
 * naming the exact missing stretches if not.
 *
 * @param {{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }} requiredRange
 * @param {Array<{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }>} approvedIntervals
 * @param {string} lowerLayerName
 * @param {object | null} [realignment=null]
 */
export function assertLowerLayerApproved(
  requiredRange,
  approvedIntervals,
  lowerLayerName,
  realignment = null
) {
  const missing = findMissingStretches(requiredRange, approvedIntervals);
  if (missing.length > 0) {
    throw new ChainageValidationError(
      formatMissingStretchesMessage(lowerLayerName, missing, realignment),
      {
        code: 'LOWER_LAYER_NOT_APPROVED',
        details: {
          layer: lowerLayerName,
          missingStretches: missing
        }
      }
    );
  }
}

/**
 * Detect overlaps between `requestedRange` and existing open or approved stretches
 * on the same package + layer. Touching boundaries are permitted.
 *
 * @param {{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }} requestedRange
 * @param {Array<{ id?: number, rfi_id?: number, display_number?: string, status?: string, from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }>} existingActiveRanges
 * @param {{ excludeRfiId?: number | null, realignment?: object | null }} [options]
 */
export function findOverlaps(
  requestedRange,
  existingActiveRanges,
  options = {}
) {
  const req = normalizeInterval(requestedRange, 'requestedRange');
  if (!Array.isArray(existingActiveRanges)) {
    throw new ChainageValidationError('existingActiveRanges must be an array.');
  }

  const excludeRfiId = options.excludeRfiId ?? null;
  const realignment = options.realignment ?? null;
  const conflicts = [];

  for (let i = 0; i < existingActiveRanges.length; i += 1) {
    const item = existingActiveRanges[i];
    const itemRfiId = item?.rfi_id ?? item?.id ?? null;

    if (excludeRfiId !== null && itemRfiId === excludeRfiId) {
      continue;
    }

    if (
      item?.status !== undefined &&
      item?.status !== null &&
      !OPEN_RFI_STATUSES.has(item.status) &&
      !APPROVED_STATUSES.has(item.status)
    ) {
      continue;
    }

    const existing = normalizeInterval(item, `existingActiveRanges[${i}]`);
    const overlapFrom = Math.max(req.from_m, existing.from_m);
    const overlapTo = Math.min(req.to_m, existing.to_m);

    if (overlapFrom < overlapTo) {
      const displayNumber = item.display_number || 'Existing RFI';
      conflicts.push({
        rfi_id: itemRfiId,
        display_number: displayNumber,
        status: item.status ?? null,
        existing_from_m: existing.from_m,
        existing_to_m: existing.to_m,
        overlap_from_m: overlapFrom,
        overlap_to_m: overlapTo,
        message: `Overlaps with ${displayNumber} (${formatPhysicalRange(existing.from_m, existing.to_m, realignment)}) on ${formatPhysicalRange(overlapFrom, overlapTo, realignment)}`
      });
    }
  }

  return conflicts.sort(
    (a, b) => a.overlap_from_m - b.overlap_from_m || a.overlap_to_m - b.overlap_to_m
  );
}

/**
 * Assert that `requestedRange` does not overlap any existing open or approved stretch.
 *
 * @param {{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }} requestedRange
 * @param {Array<object>} existingActiveRanges
 * @param {{ excludeRfiId?: number | null, realignment?: object | null }} [options]
 */
export function assertNoOverlaps(requestedRange, existingActiveRanges, options = {}) {
  const conflicts = findOverlaps(requestedRange, existingActiveRanges, options);
  if (conflicts.length > 0) {
    throw new ChainageValidationError(
      conflicts.map((c) => c.message).join('; '),
      {
        statusCode: 409,
        code: 'OVERLAPPING_RFI',
        details: { conflicts }
      }
    );
  }
}

/**
 * Validate partial approval sub-ranges against `originalRange` and return both
 * the approved stretches and the remaining rejected stretches.
 *
 * @param {{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }} originalRange
 * @param {Array<{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }>} approvedSubRanges
 * @param {object | null} [realignment=null]
 */
export function splitPartialApproval(
  originalRange,
  approvedSubRanges,
  realignment = null
) {
  const orig = normalizeInterval(originalRange, 'originalRange');

  if (!Array.isArray(approvedSubRanges) || approvedSubRanges.length === 0) {
    throw new ChainageValidationError(
      'Partial approval requires at least one approved sub-range.',
      { code: 'EMPTY_PARTIAL_APPROVAL' }
    );
  }

  const normalizedSubs = approvedSubRanges
    .map((sub, idx) => normalizeInterval(sub, `approvedSubRanges[${idx}]`))
    .sort((a, b) => a.from_m - b.from_m || a.to_m - b.to_m);

  for (let i = 0; i < normalizedSubs.length; i += 1) {
    const sub = normalizedSubs[i];
    if (sub.from_m < orig.from_m || sub.to_m > orig.to_m) {
      throw new ChainageValidationError(
        `Approved sub-range ${formatPhysicalRange(sub.from_m, sub.to_m, realignment)} must lie within original RFI range (${formatPhysicalRange(orig.from_m, orig.to_m, realignment)}).`,
        {
          code: 'PARTIAL_RANGE_OUT_OF_BOUNDS',
          details: { subRange: sub, originalRange: orig }
        }
      );
    }
    if (i > 0 && sub.from_m < normalizedSubs[i - 1].to_m) {
      throw new ChainageValidationError(
        `Approved sub-ranges overlap between ${formatPhysicalRange(normalizedSubs[i - 1].from_m, normalizedSubs[i - 1].to_m, realignment)} and ${formatPhysicalRange(sub.from_m, sub.to_m, realignment)}.`,
        { code: 'OVERLAPPING_PARTIAL_RANGES' }
      );
    }
  }

  const approvedStretches = mergeIntervals(normalizedSubs);
  const rejectedStretches = findMissingStretches(orig, approvedStretches);

  if (rejectedStretches.length === 0) {
    throw new ChainageValidationError(
      `Approved sub-ranges cover the entire RFI range (${formatPhysicalRange(orig.from_m, orig.to_m, realignment)}); approve the full RFI instead of partial approval.`,
      { code: 'FULL_RANGE_PARTIAL_APPROVAL' }
    );
  }

  return {
    approvedStretches,
    rejectedStretches
  };
}

/**
 * Variant D: Check if a short range (< maxGapExclusive, default 100 m) fills an exact
 * uncovered gap bounded on BOTH sides by active merged approved stretches.
 *
 * @param {{ from_m?: number | string, to_m?: number | string, phys_from_m?: number, phys_to_m?: number }} physRange
 * @param {Array<object>} activeApprovedIntervals
 * @param {number} [maxGapExclusive=100]
 * @returns {boolean}
 */
export function isGapFillBetweenApproved(
  physRange,
  activeApprovedIntervals,
  maxGapExclusive = 100
) {
  const req = normalizeInterval(physRange, 'physRange');
  if (req.to_m - req.from_m >= maxGapExclusive) {
    return false;
  }
  const merged = mergeIntervals(activeApprovedIntervals);
  const hasLeftBound = merged.some((iv) => iv.to_m === req.from_m);
  const hasRightBound = merged.some((iv) => iv.from_m === req.to_m);
  return hasLeftBound && hasRightBound;
}
