export const RFI_STATUSES = Object.freeze([
  'Draft',
  'Submitted',
  'Scheduled',
  'Inspected',
  'Approved',
  'Rejected',
  'Partly approved',
  'Revoked'
]);

export const USER_ROLES = Object.freeze([
  'admin',
  'contractor',
  'engineer',
  'project_manager'
]);

const VALID_STATUS_SET = new Set(RFI_STATUSES);
const VALID_ROLE_SET = new Set(USER_ROLES);

/**
 * Authoritative server-side transition map:
 *   currentStatus -> { targetStatus -> allowedRoles[] }
 */
export const TRANSITION_RULES = Object.freeze({
  Draft: Object.freeze({
    Submitted: Object.freeze(['contractor'])
  }),
  Submitted: Object.freeze({
    Scheduled: Object.freeze(['engineer'])
  }),
  Scheduled: Object.freeze({
    Inspected: Object.freeze(['engineer'])
  }),
  Inspected: Object.freeze({
    Approved: Object.freeze(['engineer']),
    Rejected: Object.freeze(['engineer']),
    'Partly approved': Object.freeze(['engineer'])
  }),
  Approved: Object.freeze({}),
  Rejected: Object.freeze({}),
  'Partly approved': Object.freeze({}),
  Revoked: Object.freeze({})
});

export class StateMachineError extends Error {
  /**
   * @param {string} message
   * @param {number} statusCode
   * @param {string} [code]
   */
  constructor(message, statusCode, code = 'STATE_TRANSITION_ERROR') {
    super(message);
    this.name = 'StateMachineError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Format display_number so it always satisfies `chk_rfis_display_number` in db/schema.sql:
 *   revision === 0 -> base_rfi_number
 *   revision > 0   -> `${base_rfi_number}/R${revision}`
 *
 * @param {string} baseRfiNumber
 * @param {number} revision
 * @returns {string}
 */
export function formatRevisionDisplayNumber(baseRfiNumber, revision) {
  if (typeof baseRfiNumber !== 'string' || baseRfiNumber.trim() === '') {
    throw new StateMachineError(
      'base_rfi_number must be a non-empty string.',
      400,
      'INVALID_RFI_NUMBER'
    );
  }
  if (!Number.isInteger(revision) || revision < 0) {
    throw new StateMachineError(
      `Invalid revision (${revision}). Expected a non-negative integer.`,
      400,
      'INVALID_REVISION'
    );
  }
  const base = baseRfiNumber.trim().replace(/\/R\d+$/, '');
  return revision === 0 ? base : `${base}/R${revision}`;
}

/**
 * Validate a direct status transition and role check without throwing.
 * Returns `{ valid: true, from, to, allowedRoles }` or
 * `{ valid: false, status: 400 | 403, reason }`.
 *
 * @param {string} currentStatus
 * @param {string} targetStatus
 * @param {string} actorRole
 * @returns {{
 *   valid: boolean,
 *   status?: number,
 *   reason?: string,
 *   from?: string,
 *   to?: string,
 *   allowedRoles?: readonly string[]
 * }}
 */
export function validateTransition(currentStatus, targetStatus, actorRole) {
  if (!VALID_STATUS_SET.has(currentStatus)) {
    return {
      valid: false,
      status: 400,
      reason: `Unknown current RFI status "${currentStatus}".`
    };
  }

  if (!VALID_STATUS_SET.has(targetStatus)) {
    return {
      valid: false,
      status: 400,
      reason: `Unknown target RFI status "${targetStatus}".`
    };
  }

  const allowedTargets = TRANSITION_RULES[currentStatus];
  const allowedRoles = allowedTargets[targetStatus];

  if (!allowedRoles) {
    if (currentStatus === 'Rejected' && targetStatus === 'Submitted') {
      return {
        valid: false,
        status: 400,
        reason:
          'Cannot transition a Rejected RFI directly to Submitted; resubmit it as a new revision (.../R1).'
      };
    }

    const nextOptions = Object.keys(allowedTargets);
    const nextHint =
      nextOptions.length > 0
        ? `Allowed next status(es) from "${currentStatus}": ${nextOptions.join(', ')}.`
        : `"${currentStatus}" is a terminal status with no direct transitions.`;

    return {
      valid: false,
      status: 400,
      reason: `Invalid status transition from "${currentStatus}" to "${targetStatus}". ${nextHint}`
    };
  }

  if (!VALID_ROLE_SET.has(actorRole) || !allowedRoles.includes(actorRole)) {
    return {
      valid: false,
      status: 403,
      reason: `Role "${actorRole}" is not allowed to transition an RFI from "${currentStatus}" to "${targetStatus}". Required role: ${allowedRoles.join(', ')}.`
    };
  }

  return {
    valid: true,
    from: currentStatus,
    to: targetStatus,
    allowedRoles
  };
}

/**
 * Assert that a status transition is valid for `actorRole`, throwing `StateMachineError`
 * with HTTP status 400 (invalid transition) or 403 (unauthorized role) otherwise.
 *
 * @param {string} currentStatus
 * @param {string} targetStatus
 * @param {string} actorRole
 * @returns {{ from: string, to: string, allowedRoles: readonly string[] }}
 */
export function assertTransition(currentStatus, targetStatus, actorRole) {
  const result = validateTransition(currentStatus, targetStatus, actorRole);
  if (!result.valid) {
    throw new StateMachineError(
      result.reason,
      result.status,
      result.status === 403 ? 'FORBIDDEN_ROLE' : 'INVALID_TRANSITION'
    );
  }
  return {
    from: result.from,
    to: result.to,
    allowedRoles: result.allowedRoles
  };
}

/**
 * Validate resubmitting a Rejected RFI as a new revision in `Submitted` status.
 *
 * @param {{
 *   id?: number,
 *   base_rfi_number: string,
 *   revision?: number,
 *   status: string,
 *   package_id?: number,
 *   layer_id?: number,
 *   from_m?: number,
 *   to_m?: number,
 *   description?: string
 * }} rfi
 * @param {string} actorRole
 * @param {number} [nextRevision]
 * @returns {{
 *   valid: boolean,
 *   status?: number,
 *   reason?: string,
 *   revisionData?: {
 *     base_rfi_number: string,
 *     revision: number,
 *     display_number: string,
 *     parent_rfi_id: number | null,
 *     status: 'Submitted'
 *   }
 * }}
 */
export function validateResubmission(rfi, actorRole, nextRevision) {
  if (!rfi || typeof rfi !== 'object') {
    return {
      valid: false,
      status: 400,
      reason: 'RFI record is required for resubmission.'
    };
  }

  if (rfi.status !== 'Rejected') {
    return {
      valid: false,
      status: 400,
      reason: `Only Rejected RFIs can be resubmitted as a new revision. Current status is "${rfi.status}".`
    };
  }

  if (actorRole !== 'contractor') {
    return {
      valid: false,
      status: 403,
      reason: `Role "${actorRole}" is not allowed to resubmit a Rejected RFI. Required role: contractor.`
    };
  }

  const currentRevision = rfi.revision ?? 0;
  const resolvedNextRevision = nextRevision ?? currentRevision + 1;

  if (!Number.isInteger(resolvedNextRevision) || resolvedNextRevision <= currentRevision) {
    return {
      valid: false,
      status: 400,
      reason: `Next revision (${resolvedNextRevision}) must be an integer greater than current revision (${currentRevision}).`
    };
  }

  const baseNumber = String(rfi.base_rfi_number || '').trim().replace(/\/R\d+$/, '');
  if (!baseNumber) {
    return {
      valid: false,
      status: 400,
      reason: 'RFI is missing a valid base_rfi_number.'
    };
  }

  return {
    valid: true,
    revisionData: {
      base_rfi_number: baseNumber,
      revision: resolvedNextRevision,
      display_number: formatRevisionDisplayNumber(baseNumber, resolvedNextRevision),
      parent_rfi_id: rfi.id ?? null,
      status: 'Submitted'
    }
  };
}

/**
 * Assert that a Rejected RFI can be resubmitted by `actorRole` and return the new
 * revision metadata (`base_rfi_number`, `revision`, `display_number`, `parent_rfi_id`, `status`).
 *
 * @param {object} rfi
 * @param {string} actorRole
 * @param {number} [nextRevision]
 */
export function assertResubmission(rfi, actorRole, nextRevision) {
  const result = validateResubmission(rfi, actorRole, nextRevision);
  if (!result.valid) {
    throw new StateMachineError(
      result.reason,
      result.status,
      result.status === 403 ? 'FORBIDDEN_ROLE' : 'INVALID_RESUBMISSION'
    );
  }
  return result.revisionData;
}

/**
 * Return allowed next statuses from `currentStatus`, optionally filtered for `actorRole`.
 *
 * @param {string} currentStatus
 * @param {string} [actorRole]
 * @returns {string[]}
 */
export function getAllowedTransitions(currentStatus, actorRole) {
  const targets = TRANSITION_RULES[currentStatus];
  if (!targets) {
    return [];
  }
  return Object.entries(targets)
    .filter(([, roles]) => !actorRole || roles.includes(actorRole))
    .map(([status]) => status);
}
