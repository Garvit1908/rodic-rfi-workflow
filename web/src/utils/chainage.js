const KM_PLUS_M_REGEX = /^(\d+)\+(\d{3})$/;
const INTEGER_STRING_REGEX = /^\d+$/;
const STATION_WITH_SECTION_REGEX = /^(.+?)\s*\((pre|post)\)$/i;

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
    const total = Number(kmMatch[1]) * 1000 + Number(kmMatch[2]);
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

export function metresToKm(metres) {
  if (!Number.isFinite(metres) || metres < 0) {
    throw new RangeError(
      `Invalid length in metres (${metres}). Expected a non-negative number.`
    );
  }
  return Number((metres / 1000).toFixed(3));
}

export function isValidChainage(input) {
  try {
    parseChainage(input);
    return true;
  } catch {
    return false;
  }
}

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
  return boundary === 'end'
    ? { station_m: back, section: 0 }
    : { station_m: ahead, section: 1 };
}

export function resolveRangeWithRealignment(input, realignment = null) {
  if (input?.phys_from_m !== undefined && input?.phys_to_m !== undefined) {
    const phys_from_m = parseChainage(input.phys_from_m);
    const phys_to_m = parseChainage(input.phys_to_m);
    if (phys_from_m >= phys_to_m) {
      throw new RangeError('End chainage must exceed start chainage.');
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
      from_section = from_m > back ? 1 : 0;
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

export function formatPhysicalRange(physFromM, physToM, realignment = null) {
  if (physToM <= physFromM) {
    throw new RangeError('End chainage must exceed start chainage.');
  }
  return `${formatPhysicalChainage(physFromM, realignment, 'start')} to ${formatPhysicalChainage(physToM, realignment, 'end')}`;
}

export function isStationInOverlapZone(stationInput, realignment) {
  if (!realignment || !stationInput) return false;
  try {
    const { station_m } = parseStationInput(stationInput);
    return (
      station_m >= realignment.ahead_station_m &&
      station_m <= realignment.back_station_m
    );
  } catch {
    return false;
  }
}
