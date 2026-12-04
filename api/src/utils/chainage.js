const KM_PLUS_M_REGEX = /^(\d+)\+(\d{3})$/;
const INTEGER_STRING_REGEX = /^\d+$/;
const STATION_WITH_SECTION_REGEX = /^(.+?)\s*\((pre|post)\)$/i;

/**
 * Format integer metres as a highway chainage string (`km+mmm`).
 * Example: 12300 -> "12+300", 50 -> "0+050", 0 -> "0+000".
 *
 * @param {number} metres
 * @returns {string}
 */
export function formatChainage(metres) {
  if (!Number.isSafeInteger(metres) || metres < 0) {
    throw new RangeError(
      `Invalid chainage metres (${metres}). Expected a non-negative integer.`
    );
  }
  const km = Math.floor(metres / 1000);
  const rem = metres % 1000;
  return `${km}+${String(rem).padStart(3, '0')}`;
}

/**
 * Parse a chainage input (`km+mmm` string, plain integer string, or integer metres)
 * into non-negative integer metres.
 * Example: "12+300" -> 12300, "0+050" -> 50, 12300 -> 12300.
 *
 * @param {string | number} input
 * @returns {number}
 */
export function parseChainage(input) {
  if (typeof input === 'number') {
    if (!Number.isSafeInteger(input) || input < 0) {
      throw new RangeError(
        `Invalid chainage metres (${input}). Expected a non-negative integer.`
      );
    }
    return input;
  }

  if (typeof input !== 'string') {
    throw new TypeError(
      "Invalid chainage input. Expected 'km+mmm' string (e.g., '12+300') or integer metres."
    );
  }

  const trimmed = input.trim();
  const kmMatch = KM_PLUS_M_REGEX.exec(trimmed);
  if (kmMatch) {
    const km = Number(kmMatch[1]);
    const metresPart = Number(kmMatch[2]);
    const total = km * 1000 + metresPart;
    if (!Number.isSafeInteger(total)) {
      throw new RangeError(`Chainage exceeds maximum safe integer: "${input}"`);
    }
    return total;
  }

  if (INTEGER_STRING_REGEX.test(trimmed)) {
    const total = Number(trimmed);
    if (!Number.isSafeInteger(total)) {
      throw new RangeError(`Chainage exceeds maximum safe integer: "${input}"`);
    }
    return total;
  }

  throw new RangeError(
    `Invalid chainage "${input}". Expected 'km+mmm' (e.g., '12+300') or non-negative integer metres.`
  );
}

/**
 * Format a chainage interval as `"from to to"` (e.g., "10+500 to 10+700").
 *
 * @param {number} fromM
 * @param {number} toM
 * @returns {string}
 */
export function formatChainageRange(fromM, toM) {
  const start = formatChainage(fromM);
  const end = formatChainage(toM);
  if (toM <= fromM) {
    throw new RangeError(
      `Invalid chainage range: ${start} to ${end} (end must exceed start).`
    );
  }
  return `${start} to ${end}`;
}

/**
 * Convert integer metres to kilometres rounded to 3 decimal places (1 m precision).
 * Example: 300 -> 0.3, 4800 -> 4.8.
 *
 * @param {number} metres
 * @returns {number}
 */
export function metresToKm(metres) {
  if (!Number.isFinite(metres) || metres < 0) {
    throw new RangeError(
      `Invalid length in metres (${metres}). Expected a non-negative number.`
    );
  }
  return Number((metres / 1000).toFixed(3));
}

/**
 * Check whether an input can be parsed as a valid non-negative chainage.
 *
 * @param {unknown} input
 * @returns {boolean}
 */
export function isValidChainage(input) {
  try {
    parseChainage(input);
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// Variant C: Chainage Equation / Realignment Helpers
// ============================================================================

/**
 * Parse a station input that may optionally include a "(Pre)" or "(Post)" tag.
 *
 * @param {string | number} input
 * @param {number | null | undefined} explicitSection
 * @returns {{ station_m: number, section: number | null }}
 */
export function parseStationInput(input, explicitSection = undefined) {
  let inferredTagSection = null;
  let valueToParse = input;

  if (typeof input === 'string') {
    const match = STATION_WITH_SECTION_REGEX.exec(input.trim());
    if (match) {
      valueToParse = match[1].trim();
      inferredTagSection = match[2].toLowerCase() === 'pre' ? 0 : 1;
    }
  }

  const station_m = parseChainage(valueToParse);

  let section = null;
  if (explicitSection !== undefined && explicitSection !== null && explicitSection !== '') {
    const numSec = Number(explicitSection);
    if (numSec !== 0 && numSec !== 1) {
      throw new RangeError(`Invalid section (${explicitSection}). Expected 0 (Pre) or 1 (Post).`);
    }
    if (inferredTagSection !== null && inferredTagSection !== numSec) {
      throw new RangeError(
        `Conflicting section indicators: "${input}" vs section=${explicitSection}.`
      );
    }
    section = numSec;
  } else if (inferredTagSection !== null) {
    section = inferredTagSection;
  }

  return { station_m, section };
}

/**
 * Return the realignment jump offset (`back_station_m - ahead_station_m`) in metres.
 *
 * @param {{ back_station_m: number, ahead_station_m: number } | null | undefined} realignment
 * @returns {number}
 */
export function getRealignmentOffset(realignment) {
  if (!realignment) return 0;
  return realignment.back_station_m - realignment.ahead_station_m;
}

/**
 * Convert a `(stationM, section)` pair into monotonic physical metres from package start.
 *
 * @param {number} stationM
 * @param {number} [section=0]
 * @param {{ back_station_m: number, ahead_station_m: number } | null | undefined} [realignment=null]
 * @returns {number}
 */
export function stationToPhysical(stationM, section = 0, realignment = null) {
  if (!Number.isSafeInteger(stationM) || stationM < 0) {
    throw new RangeError(`Invalid station metres (${stationM}).`);
  }
  if (section !== 0 && section !== 1) {
    throw new RangeError(`Invalid realignment section (${section}). Expected 0 or 1.`);
  }

  if (!realignment) {
    if (section === 1) {
      throw new RangeError('Section 1 (Post-realignment) requires an active package realignment.');
    }
    return stationM;
  }

  const { back_station_m: back, ahead_station_m: ahead } = realignment;
  const offset = back - ahead;

  if (section === 0) {
    if (stationM > back) {
      throw new RangeError(
        `Pre-realignment station ${formatChainage(stationM)} cannot exceed back station ${formatChainage(back)}.`
      );
    }
    return stationM;
  }

  if (stationM < ahead) {
    throw new RangeError(
      `Post-realignment station ${formatChainage(stationM)} cannot precede ahead station ${formatChainage(ahead)}.`
    );
  }
  return stationM + offset;
}

/**
 * Convert monotonic physical metres back to `{ station_m, section }`.
 * At the exact jump point (`physM === back_station_m`), `boundary = 'end'` resolves to
 * `(back_station_m, 0)` (Pre) while `boundary = 'start'` resolves to `(ahead_station_m, 1)` (Post).
 *
 * @param {number} physM
 * @param {{ back_station_m: number, ahead_station_m: number } | null | undefined} [realignment=null]
 * @param {'start' | 'end'} [boundary='start']
 * @returns {{ station_m: number, section: number }}
 */
export function physicalToStation(physM, realignment = null, boundary = 'start') {
  if (!Number.isSafeInteger(physM) || physM < 0) {
    throw new RangeError(`Invalid physical chainage metres (${physM}).`);
  }
  if (!realignment) {
    return { station_m: physM, section: 0 };
  }

  const { back_station_m: back, ahead_station_m: ahead } = realignment;
  const offset = back - ahead;

  if (physM < back) {
    return { station_m: physM, section: 0 };
  }
  if (physM > back) {
    return { station_m: physM - offset, section: 1 };
  }
  // Exact jump point
  return boundary === 'end'
    ? { station_m: back, section: 0 }
    : { station_m: ahead, section: 1 };
}

/**
 * Resolve station inputs (with smart section inference) or physical inputs against a package realignment.
 *
 * @param {{
 *   from_m?: number | string,
 *   to_m?: number | string,
 *   from_section?: number | null,
 *   to_section?: number | null,
 *   phys_from_m?: number,
 *   phys_to_m?: number
 * }} input
 * @param {{ back_station_m: number, ahead_station_m: number } | null | undefined} [realignment=null]
 * @returns {{
 *   from_m: number,
 *   to_m: number,
 *   from_section: number,
 *   to_section: number,
 *   phys_from_m: number,
 *   phys_to_m: number
 * }}
 */
export function resolveRangeWithRealignment(input, realignment = null) {
  if (input?.phys_from_m !== undefined && input?.phys_to_m !== undefined) {
    const phys_from_m = parseChainage(input.phys_from_m);
    const phys_to_m = parseChainage(input.phys_to_m);
    if (phys_from_m >= phys_to_m) {
      throw new RangeError(
        `Invalid physical range: ${phys_from_m} to ${phys_to_m} (end must exceed start).`
      );
    }
    const startSt = physicalToStation(phys_from_m, realignment, 'start');
    const endSt = physicalToStation(phys_to_m, realignment, 'end');
    return {
      from_m: startSt.station_m,
      to_m: endSt.station_m,
      from_section: startSt.section,
      to_section: endSt.section,
      phys_from_m,
      phys_to_m
    };
  }

  const parsedFrom = parseStationInput(input.from_m, input.from_section);
  const parsedTo = parseStationInput(input.to_m, input.to_section);
  const from_m = parsedFrom.station_m;
  const to_m = parsedTo.station_m;

  let from_section = parsedFrom.section;
  let to_section = parsedTo.section;

  if (!realignment) {
    if (from_section === 1 || to_section === 1) {
      throw new RangeError('Section 1 (Post-realignment) is invalid when package has no realignment.');
    }
    from_section = 0;
    to_section = 0;
  } else {
    const { back_station_m: back, ahead_station_m: ahead } = realignment;

    if (from_section === null) {
      if (from_m < ahead) {
        from_section = 0;
      } else if (from_m > back) {
        from_section = 1;
      } else {
        from_section = 0;
      }
    }

    if (to_section === null) {
      if (to_m < ahead) {
        to_section = 0;
      } else if (to_m > back) {
        to_section = 1;
      } else if (from_section === 1 || to_m <= from_m) {
        to_section = 1;
      } else {
        to_section = 0;
      }
    }
  }

  const phys_from_m = stationToPhysical(from_m, from_section, realignment);
  const phys_to_m = stationToPhysical(to_m, to_section, realignment);

  if (phys_from_m >= phys_to_m) {
    throw new RangeError(
      `Invalid range: ${formatPhysicalChainage(phys_from_m, realignment, 'start')} must precede ${formatPhysicalChainage(phys_to_m, realignment, 'end')}.`
    );
  }

  return {
    from_m,
    to_m,
    from_section,
    to_section,
    phys_from_m,
    phys_to_m
  };
}

/**
 * Format physical metres as `km+m`, appending " (Pre)" or " (Post)" ONLY when inside
 * the overlapping realignment zone [ahead_station_m, back_station_m].
 *
 * @param {number} physM
 * @param {{ back_station_m: number, ahead_station_m: number } | null | undefined} [realignment=null]
 * @param {'start' | 'end'} [boundary='start']
 * @returns {string}
 */
export function formatPhysicalChainage(physM, realignment = null, boundary = 'start') {
  const { station_m, section } = physicalToStation(physM, realignment, boundary);
  const base = formatChainage(station_m);

  if (
    realignment &&
    station_m >= realignment.ahead_station_m &&
    station_m <= realignment.back_station_m
  ) {
    return `${base} (${section === 0 ? 'Pre' : 'Post'})`;
  }
  return base;
}

/**
 * Format a physical interval `[physFromM, physToM]` cleanly using realignment labels when needed.
 *
 * @param {number} physFromM
 * @param {number} physToM
 * @param {{ back_station_m: number, ahead_station_m: number } | null | undefined} [realignment=null]
 * @returns {string}
 */
export function formatPhysicalRange(physFromM, physToM, realignment = null) {
  if (physToM <= physFromM) {
    throw new RangeError(
      `Invalid physical range: ${physFromM} to ${physToM} (end must exceed start).`
    );
  }
  return `${formatPhysicalChainage(physFromM, realignment, 'start')} to ${formatPhysicalChainage(physToM, realignment, 'end')}`;
}

/**
 * Compute physical bounds `[phys_start_m, phys_end_m]` and total physical length of a package.
 *
 * @param {{ start_m: number, end_m: number }} pkg
 * @param {{ back_station_m: number, ahead_station_m: number } | null | undefined} [realignment=null]
 */
export function getPackagePhysicalBounds(pkg, realignment = null) {
  const offset_m = getRealignmentOffset(realignment);
  const phys_start_m = pkg.start_m;
  const phys_end_m = pkg.end_m + offset_m;
  return {
    start_m: pkg.start_m,
    end_m: pkg.end_m,
    phys_start_m,
    phys_end_m,
    total_physical_m: phys_end_m - phys_start_m,
    offset_m
  };
}

/**
 * Build standardized package + realignment API metadata.
 *
 * @param {object} pkgRow
 * @param {object | null | undefined} [realignmentRow=null]
 */
export function formatRealignmentMeta(pkgRow, realignmentRow = null) {
  const realignment = realignmentRow
    ? {
        id: realignmentRow.id,
        package_id: realignmentRow.package_id,
        back_station_m: realignmentRow.back_station_m,
        ahead_station_m: realignmentRow.ahead_station_m,
        offset_m: realignmentRow.back_station_m - realignmentRow.ahead_station_m,
        jump_phys_m: realignmentRow.back_station_m,
        back_chainage: formatChainage(realignmentRow.back_station_m),
        ahead_chainage: formatChainage(realignmentRow.ahead_station_m),
        note: realignmentRow.note ?? null
      }
    : null;

  const bounds = getPackagePhysicalBounds(pkgRow, realignment);
  return {
    realignment,
    total_physical_m: bounds.total_physical_m,
    phys_start_m: bounds.phys_start_m,
    phys_end_m: bounds.phys_end_m,
    length_km: metresToKm(bounds.total_physical_m)
  };
}
