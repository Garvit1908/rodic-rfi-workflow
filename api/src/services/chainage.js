import {
  formatChainage,
  formatChainageRange,
  isValidChainage,
  metresToKm,
  parseChainage as baseParseChainage
} from '../utils/chainage.js';
import { AppError } from '../utils/errors.js';

export const DEFAULT_PACKAGE_BOUNDS = Object.freeze({
  start_m: 0,
  end_m: 20000
});

const ACTIVE_RFI_STATUSES = new Set([
  'Draft',
  'Submitted',
  'Scheduled',
  'Inspected',
  'Approved'
]);

export { formatChainage, formatChainageRange, isValidChainage, metresToKm };

/**
 * Parse a chainage input ("12+300", "12300", or 12300) into integer metres.
 * Rejects negative numbers, malformed strings, and values outside optional package bounds.
 *
 * @param {string | number} input
 * @param {{ start_m?: number, end_m?: number }} [bounds]
 * @returns {number}
 */
export function parseChainage(input, bounds = null) {
  let metres;
  try {
    metres = baseParseChainage(input);
  } catch (err) {
    throw new AppError(400, err.message, { code: 'INVALID_CHAINAGE' });
  }

  if (bounds) {
    const startM = bounds.start_m ?? DEFAULT_PACKAGE_BOUNDS.start_m;
    const endM = bounds.end_m ?? DEFAULT_PACKAGE_BOUNDS.end_m;
    if (metres < startM || metres > endM) {
      throw new AppError(
        400,
        `Chainage ${formatChainage(metres)} is outside package bounds (${formatChainageRange(startM, endM)}).`,
        { code: 'OUT_OF_BOUNDS' }
      );
    }
  }

  return metres;
}

/**
 * Normalize an interval input ({ from_m, to_m } or [from_m, to_m]) without bounds check.
 *
 * @param {{ from_m: number | string, to_m: number | string } | [number | string, number | string]} range
 * @returns {{ from_m: number, to_m: number }}
 */
function normalizeInterval(range) {
  if (!range || (typeof range !== 'object' && !Array.isArray(range))) {
    throw new AppError(400, 'Range must be an object { from_m, to_m } or tuple [from_m, to_m].', {
      code: 'INVALID_RANGE'
    });
  }

  const rawFrom = Array.isArray(range) ? range[0] : range.from_m;
  const rawTo = Array.isArray(range) ? range[1] : range.to_m;

  const fromM = parseChainage(rawFrom);
  const toM = parseChainage(rawTo);

  if (fromM >= toM) {
    throw new AppError(
      400,
      `Invalid chainage range: from_m (${formatChainage(fromM)}) must be strictly less than to_m (${formatChainage(toM)}).`,
      { code: 'INVALID_RANGE' }
    );
  }

  return { from_m: fromM, to_m: toM };
}

/**
 * Validate a requested chainage range against package bounds (default 0+000 to 20+000).
 *
 * @param {{ from_m: number | string, to_m: number | string } | [number | string, number | string]} range
 * @param {{ start_m?: number, end_m?: number }} [packageBounds]
 * @returns {{ from_m: number, to_m: number }}
 */
export function validateChainageRange(range, packageBounds = DEFAULT_PACKAGE_BOUNDS) {
  const { from_m, to_m } = normalizeInterval(range);
  const startM = packageBounds?.start_m ?? DEFAULT_PACKAGE_BOUNDS.start_m;
  const endM = packageBounds?.end_m ?? DEFAULT_PACKAGE_BOUNDS.end_m;

  if (startM < 0 || endM <= startM) {
    throw new AppError(400, 'Invalid package bounds configured.', {
      code: 'INVALID_BOUNDS'
    });
  }

  if (from_m < startM || to_m > endM) {
    throw new AppError(
      400,
      `Chainage range ${formatChainageRange(from_m, to_m)} is outside package bounds (${formatChainageRange(startM, endM)}).`,
      {
        code: 'OUT_OF_PACKAGE_BOUNDS',
        details: { from_m, to_m, start_m: startM, end_m: endM }
      }
    );
  }

  return { from_m, to_m };
}

/**
 * Merge touching or overlapping [from_m, to_m] ranges into sorted disjoint intervals.
 *
 * @param {Array<{ from_m: number | string, to_m: number | string } | [number | string, number | string]>} intervals
 * @returns {Array<{ from_m: number, to_m: number }>}
 */
export function mergeIntervals(intervals = []) {
  if (!Array.isArray(intervals)) {
    throw new AppError(400, 'Intervals must be an array.', { code: 'INVALID_INTERVALS' });
  }
  if (intervals.length === 0) {
    return [];
  }

  const sorted = intervals
    .map(normalizeInterval)
    .sort((a, b) => a.from_m - b.from_m || a.to_m - b.to_m);

  const merged = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i];
    const last = merged[merged.length - 1];
    if (next.from_m <= last.to_m) {
      last.to_m = Math.max(last.to_m, next.to_m);
    } else {
      merged.push({ ...next });
    }
  }

  return merged;
}

/**
 * Compute total approved length in kilometres using merged intervals so overlaps
 * are counted only once (e.g., 300 m -> 0.3 km).
 *
 * @param {Array<{ from_m: number | string, to_m: number | string }>} intervals
 * @returns {number}
 */
export function totalApprovedKm(intervals = []) {
  const merged = mergeIntervals(intervals);
  const totalMetres = merged.reduce((sum, seg) => sum + (seg.to_m - seg.from_m), 0);
  return metresToKm(totalMetres);
}

/**
 * Find exact uncovered sub-ranges inside `requiredRange` that are not covered by `approvedIntervals`.
 *
 * @param {{ from_m: number | string, to_m: number | string }} requiredRange
 * @param {Array<{ from_m: number | string, to_m: number | string }>} approvedIntervals
 * @returns {Array<{ from_m: number, to_m: number }>}
 */
export function findMissingStretches(requiredRange, approvedIntervals = []) {
  const required = normalizeInterval(requiredRange);
  const merged = mergeIntervals(approvedIntervals);

  const missing = [];
  let cursor = required.from_m;

  for (const seg of merged) {
    if (seg.to_m <= cursor) {
      continue;
    }
    if (seg.from_m >= required.to_m) {
      break;
    }
    if (seg.from_m > cursor) {
      missing.push({
        from_m: cursor,
        to_m: Math.min(seg.from_m, required.to_m)
      });
    }
    cursor = Math.max(cursor, Math.min(seg.to_m, required.to_m));
    if (cursor >= required.to_m) {
      break;
    }
  }

  if (cursor < required.to_m) {
    missing.push({ from_m: cursor, to_m: required.to_m });
  }

  return missing;
}

/**
 * Format missing lower-layer stretches into the canonical domain error message, e.g.:
 * "GSB not approved on 10+500 to 10+700"
 *
 * @param {string} lowerLayerName
 * @param {Array<{ from_m: number, to_m: number }>} missingStretches
 * @returns {string | null}
 */
export function formatMissingStretchesMessage(lowerLayerName, missingStretches) {
  if (!missingStretches || missingStretches.length === 0) {
    return null;
  }
  const formattedRanges = missingStretches
    .map((seg) => formatChainageRange(seg.from_m, seg.to_m))
    .join(', ');
  return `${lowerLayerName} not approved on ${formattedRanges}`;
}

/**
 * Assert that the layer immediately below is approved over the full requested range;
 * otherwise throw an HTTP 400 AppError naming the exact missing stretches.
 *
 * @param {{ from_m: number | string, to_m: number | string }} requiredRange
 * @param {string} lowerLayerName
 * @param {Array<{ from_m: number | string, to_m: number | string }>} approvedIntervals
 */
export function assertLowerLayerApproved(requiredRange, lowerLayerName, approvedIntervals = []) {
  const missing = findMissingStretches(requiredRange, approvedIntervals);
  if (missing.length > 0) {
    throw new AppError(400, formatMissingStretchesMessage(lowerLayerName, missing), {
      code: 'LOWER_LAYER_NOT_APPROVED',
      details: {
        lowerLayer: lowerLayerName,
        missingStretches: missing.map((s) => ({
          ...s,
          label: formatChainageRange(s.from_m, s.to_m)
        }))
      }
    });
  }
}

/**
 * Expand an existing RFI/stretch record into the active blocking intervals it occupies.
 * - Open statuses (Draft, Submitted, Scheduled, Inspected) and Approved occupy [from_m, to_m].
 * - Partly approved occupies only its approved_stretches (if provided) or [from_m, to_m] if it is
 *   already a stretch row from `rfi_approved_stretches`.
 * - Rejected does not block new RFIs.
 *
 * @param {object} entry
 * @returns {Array<{ from_m: number, to_m: number }>}
 */
function extractBlockingRanges(entry) {
  if (entry.status === 'Rejected') {
    return [];
  }
  if (entry.status === 'Partly approved' && Array.isArray(entry.approved_stretches)) {
    return entry.approved_stretches.map(normalizeInterval);
  }
  if (entry.status && !ACTIVE_RFI_STATUSES.has(entry.status) && entry.status !== 'Partly approved') {
    return [];
  }
  return [normalizeInterval(entry)];
}

/**
 * Detect overlaps between `requestedRange` and open/approved RFIs on the same package + layer.
 * Touching endpoints (e.g. 10+000..10+500 and 10+500..11+000) do not overlap.
 *
 * @param {{ from_m: number | string, to_m: number | string }} requestedRange
 * @param {Array<object>} existingActiveRanges
 * @param {{ excludeRfiId?: number | string }} [options]
 * @returns {Array<{
 *   rfi_id: number | string | null,
 *   display_number: string,
 *   status: string | null,
 *   existing_range: { from_m: number, to_m: number },
 *   overlap_range: { from_m: number, to_m: number },
 *   message: string
 * }>}
 */
export function findOverlaps(requestedRange, existingActiveRanges = [], options = {}) {
  const req = normalizeInterval(requestedRange);
  const excludeId = options?.excludeRfiId;
  const conflicts = [];

  for (const item of existingActiveRanges) {
    const itemId = item.id ?? item.rfi_id ?? null;
    if (excludeId !== undefined && excludeId !== null && itemId === excludeId) {
      continue;
    }

    const label = item.display_number || item.rfi_number || (itemId ? `RFI #${itemId}` : 'Existing RFI');
    const blockingRanges = extractBlockingRanges(item);

    for (const block of blockingRanges) {
      const overlapStart = Math.max(req.from_m, block.from_m);
      const overlapEnd = Math.min(req.to_m, block.to_m);
      if (overlapStart < overlapEnd) {
        const overlapLabel = formatChainageRange(overlapStart, overlapEnd);
        const existingLabel = formatChainageRange(block.from_m, block.to_m);
        const statusText = item.status ? ` (${item.status})` : '';
        conflicts.push({
          rfi_id: itemId,
          display_number: label,
          status: item.status ?? null,
          existing_range: block,
          overlap_range: { from_m: overlapStart, to_m: overlapEnd },
          message: `Overlaps with ${label}${statusText} [${existingLabel}] on ${overlapLabel}`
        });
      }
    }
  }

  return conflicts.sort(
    (a, b) => a.overlap_range.from_m - b.overlap_range.from_m || a.overlap_range.to_m - b.overlap_range.to_m
  );
}

/**
 * Assert no same-layer overlaps exist; throws HTTP 409 naming conflicting RFI(s) and range(s).
 *
 * @param {{ from_m: number | string, to_m: number | string }} requestedRange
 * @param {Array<object>} existingActiveRanges
 * @param {{ excludeRfiId?: number | string }} [options]
 */
export function assertNoOverlaps(requestedRange, existingActiveRanges = [], options = {}) {
  const conflicts = findOverlaps(requestedRange, existingActiveRanges, options);
  if (conflicts.length > 0) {
    const summary = conflicts.map((c) => c.message).join('; ');
    throw new AppError(409, summary, {
      code: 'RFI_OVERLAP',
      details: { conflicts }
    });
  }
}

/**
 * Validate and split a partial approval into approved sub-stretches and remaining rejected stretches.
 * Approved sub-range(s) must lie strictly inside `originalRange`, must not overlap each other,
 * and must leave at least one unapproved sub-range to reject.
 *
 * @param {{ from_m: number | string, to_m: number | string }} originalRange
 * @param {Array<{ from_m: number | string, to_m: number | string }>} approvedSubRanges
 * @returns {{
 *   approvedStretches: Array<{ from_m: number, to_m: number }>,
 *   rejectedStretches: Array<{ from_m: number, to_m: number }>,
 *   approvedKm: number,
 *   rejectedKm: number
 * }}
 */
export function splitPartialApproval(originalRange, approvedSubRanges) {
  const original = normalizeInterval(originalRange);

  if (!Array.isArray(approvedSubRanges) || approvedSubRanges.length === 0) {
    throw new AppError(
      400,
      'Partial approval requires at least one approved sub-range.',
      { code: 'INVALID_PARTIAL_APPROVAL' }
    );
  }

  const normalizedApproved = approvedSubRanges.map(normalizeInterval).sort(
    (a, b) => a.from_m - b.from_m || a.to_m - b.to_m
  );

  for (let i = 0; i < normalizedApproved.length; i += 1) {
    const sub = normalizedApproved[i];
    if (sub.from_m < original.from_m || sub.to_m > original.to_m) {
      throw new AppError(
        400,
        `Approved sub-range ${formatChainageRange(sub.from_m, sub.to_m)} lies outside original RFI range ${formatChainageRange(original.from_m, original.to_m)}.`,
        { code: 'APPROVED_RANGE_OUT_OF_BOUNDS' }
      );
    }

    if (i > 0 && sub.from_m < normalizedApproved[i - 1].to_m) {
      throw new AppError(
        400,
        `Approved sub-ranges overlap between ${formatChainageRange(normalizedApproved[i - 1].from_m, normalizedApproved[i - 1].to_m)} and ${formatChainageRange(sub.from_m, sub.to_m)}.`,
        { code: 'OVERLAPPING_APPROVED_SUBRANGES' }
      );
    }
  }

  const approvedStretches = mergeIntervals(normalizedApproved);
  const rejectedStretches = findMissingStretches(original, approvedStretches);

  if (rejectedStretches.length === 0) {
    throw new AppError(
      400,
      'Partial approval cannot approve the entire RFI range; use full Approved status instead.',
      { code: 'PARTIAL_APPROVAL_COVERS_ALL' }
    );
  }

  return {
    approvedStretches,
    rejectedStretches,
    approvedKm: totalApprovedKm(approvedStretches),
    rejectedKm: totalApprovedKm(rejectedStretches)
  };
}
