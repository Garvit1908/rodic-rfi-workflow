import express from 'express';
import { z } from 'zod';
import { withTransaction } from '../db/pool.js';
import { requireRole } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/errors.js';
import { recordAuditLog } from '../services/audit.js';
import { mergeIntervals, splitPartialApproval } from '../services/chainageIntervals.js';
import { validateRfiEligibility } from '../services/rfiValidation.js';
import {
  RFI_STATUSES,
  assertResubmission,
  assertTransition,
  formatRevisionDisplayNumber
} from '../services/stateMachine.js';
import {
  formatPhysicalChainage,
  formatPhysicalRange,
  metresToKm,
  physicalToStation,
  resolveRangeWithRealignment
} from '../utils/chainage.js';

const TARGET_STATUS_ALLOWED_ROLES = Object.freeze({
  Submitted: ['contractor'],
  Scheduled: ['engineer'],
  Inspected: ['engineer'],
  Approved: ['engineer'],
  Rejected: ['engineer'],
  'Partly approved': ['engineer']
});

const chainageValueSchema = z.union([z.number(), z.string().trim().min(1)]);
const sectionValueSchema = z.coerce.number().int().min(0).max(1).nullable().optional();

const createRfiSchema = z.object({
  package_id: z.coerce.number().int().positive(),
  layer_id: z.coerce.number().int().positive(),
  from_m: chainageValueSchema.optional(),
  to_m: chainageValueSchema.optional(),
  from_chainage: chainageValueSchema.optional(),
  to_chainage: chainageValueSchema.optional(),
  from_section: sectionValueSchema,
  to_section: sectionValueSchema,
  description: z.string().trim().max(2000).optional().default(''),
  status: z.enum(['Draft', 'Submitted']).optional().default('Submitted'),
  assigned_engineer_id: z.coerce.number().int().positive().nullable().optional()
});

const resubmitSchema = z
  .object({
    description: z.string().trim().max(2000).optional(),
    from_m: chainageValueSchema.optional(),
    to_m: chainageValueSchema.optional(),
    from_chainage: chainageValueSchema.optional(),
    to_chainage: chainageValueSchema.optional(),
    from_section: sectionValueSchema,
    to_section: sectionValueSchema,
    assigned_engineer_id: z.coerce.number().int().positive().nullable().optional()
  })
  .optional()
  .default({});

const RFI_SELECT_SQL = `
  SELECT
    r.*,
    p.code AS package_code,
    p.name AS package_name,
    p.start_m AS package_start_m,
    p.end_m AS package_end_m,
    pr.back_station_m AS realign_back_station_m,
    pr.ahead_station_m AS realign_ahead_station_m,
    l.code AS layer_code,
    l.name AS layer_name,
    l.sequence_order AS layer_sequence_order,
    l.curing_hours AS curing_hours,
    cu.name AS created_by_name,
    eu.name AS assigned_engineer_name,
    du.name AS decided_by_name,
    CASE
      WHEN r.status IN ('Submitted', 'Scheduled') AND r.submitted_at IS NOT NULL
      THEN ROUND((EXTRACT(EPOCH FROM (NOW() - r.submitted_at)) / 3600.0)::numeric, 1)::float8
      ELSE NULL
    END AS waiting_hours
  FROM rfis r
  JOIN packages p ON p.id = r.package_id
  LEFT JOIN package_realignments pr ON pr.package_id = p.id
  JOIN layers l ON l.id = r.layer_id
  JOIN users cu ON cu.id = r.created_by
  LEFT JOIN users eu ON eu.id = r.assigned_engineer_id
  LEFT JOIN users du ON du.id = r.decided_by
`;

function extractRealignment(row) {
  if (
    row.realign_back_station_m === null ||
    row.realign_back_station_m === undefined
  ) {
    return null;
  }
  return {
    back_station_m: row.realign_back_station_m,
    ahead_station_m: row.realign_ahead_station_m
  };
}

function formatRfiRow(row) {
  const realignment = extractRealignment(row);
  const waitingHours =
    row.waiting_hours === null || row.waiting_hours === undefined
      ? null
      : Number(row.waiting_hours);
  const lengthM = row.phys_to_m - row.phys_from_m;

  const {
    realign_back_station_m: _rb,
    realign_ahead_station_m: _ra,
    ...rest
  } = row;

  return {
    ...rest,
    from_chainage: formatPhysicalChainage(row.phys_from_m, realignment, 'start'),
    to_chainage: formatPhysicalChainage(row.phys_to_m, realignment, 'end'),
    length_m: lengthM,
    length_km: metresToKm(lengthM),
    waiting_hours: waitingHours,
    is_overdue: waitingHours !== null && waitingHours > 48
  };
}

function parsePositiveId(rawId, label = 'RFI id') {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError(`Invalid ${label}`, 400);
  }
  return id;
}

function resolveRangeInputs(body, fallbackFromM, fallbackToM, fallbackFromSec, fallbackToSec) {
  const rawFrom = body.from_m ?? body.from_chainage ?? fallbackFromM;
  const rawTo = body.to_m ?? body.to_chainage ?? fallbackToM;
  if (rawFrom === undefined || rawTo === undefined) {
    throw new AppError(
      'from_m (or from_chainage) and to_m (or to_chainage) are required',
      400
    );
  }
  const fromSection = body.from_section ?? fallbackFromSec ?? null;
  const toSection = body.to_section ?? fallbackToSec ?? null;
  return { fromInput: rawFrom, toInput: rawTo, fromSection, toSection };
}

function parsePartialApprovedRanges(body, realignment) {
  const rawRanges = body.approvedRanges ?? body.approved_ranges;
  let items;
  if (Array.isArray(rawRanges) && rawRanges.length > 0) {
    items = rawRanges;
  } else {
    const singleFrom = body.approved_from_m ?? body.approved_from;
    const singleTo = body.approved_to_m ?? body.approved_to;
    if (singleFrom === undefined || singleTo === undefined) {
      throw new AppError(
        'Partial approval requires approvedRanges (or approved_from + approved_to)',
        400
      );
    }
    items = [
      {
        from_m: singleFrom,
        to_m: singleTo,
        from_section: body.approved_from_section ?? null,
        to_section: body.approved_to_section ?? null
      }
    ];
  }

  return items.map((item, idx) => {
    if (item?.phys_from_m !== undefined && item?.phys_to_m !== undefined) {
      try {
        const resolved = resolveRangeWithRealignment(
          { phys_from_m: item.phys_from_m, phys_to_m: item.phys_to_m },
          realignment
        );
        return { from_m: resolved.phys_from_m, to_m: resolved.phys_to_m };
      } catch (err) {
        throw new AppError(`approvedRanges[${idx}]: ${err.message}`, 400);
      }
    }

    const fromVal = item?.from_m ?? item?.from_chainage ?? item?.from;
    const toVal = item?.to_m ?? item?.to_chainage ?? item?.to;
    if (fromVal === undefined || toVal === undefined) {
      throw new AppError(`approvedRanges[${idx}] must specify from_m and to_m`, 400);
    }
    try {
      const resolved = resolveRangeWithRealignment(
        {
          from_m: fromVal,
          to_m: toVal,
          from_section: item.from_section ?? null,
          to_section: item.to_section ?? null
        },
        realignment
      );
      return { from_m: resolved.phys_from_m, to_m: resolved.phys_to_m };
    } catch (err) {
      throw new AppError(`approvedRanges[${idx}]: ${err.message}`, 400);
    }
  });
}

async function fetchEnrichedRfi(db, rfiId) {
  const res = await db.query(`${RFI_SELECT_SQL} WHERE r.id = $1`, [rfiId]);
  return res.rowCount > 0 ? formatRfiRow(res.rows[0]) : null;
}

async function getPackageRealignment(db, packageId) {
  const res = await db.query(
    'SELECT id, package_id, back_station_m, ahead_station_m, note FROM package_realignments WHERE package_id = $1',
    [packageId]
  );
  return res.rows[0] ?? null;
}

export function createRfisRouter(pool, requireAuth) {
  const router = express.Router();

  // List RFIs with filters
  router.get(
    '/rfis',
    requireAuth,
    asyncHandler(async (req, res) => {
      const conditions = [];
      const values = [];

      if (req.query.package_id !== undefined && req.query.package_id !== '') {
        values.push(parsePositiveId(req.query.package_id, 'package_id'));
        conditions.push(`r.package_id = $${values.length}`);
      }
      if (req.query.layer_id !== undefined && req.query.layer_id !== '') {
        values.push(parsePositiveId(req.query.layer_id, 'layer_id'));
        conditions.push(`r.layer_id = $${values.length}`);
      }
      if (req.query.status !== undefined && req.query.status !== '') {
        if (!RFI_STATUSES.includes(req.query.status)) {
          throw new AppError(`Invalid status filter "${req.query.status}"`, 400);
        }
        values.push(req.query.status);
        conditions.push(`r.status = $${values.length}`);
      }
      if (req.query.assigned_engineer_id !== undefined && req.query.assigned_engineer_id !== '') {
        values.push(parsePositiveId(req.query.assigned_engineer_id, 'assigned_engineer_id'));
        conditions.push(`r.assigned_engineer_id = $${values.length}`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const result = await pool.query(
        `${RFI_SELECT_SQL} ${whereClause} ORDER BY r.created_at DESC, r.id DESC`,
        values
      );

      res.json({ rfis: result.rows.map(formatRfiRow) });
    })
  );

  // Full RFI details with approved stretches, parent/child revisions, and audit logs
  router.get(
    '/rfis/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const rfiId = parsePositiveId(req.params.id);
      const rfi = await fetchEnrichedRfi(pool, rfiId);
      if (!rfi) {
        throw new AppError('RFI not found', 404);
      }

      const realignment = await getPackageRealignment(pool, rfi.package_id);

      const [stretchesRes, parentRes, childrenRes, auditRes] = await Promise.all([
        pool.query(
          `SELECT s.*, u.name AS revoked_by_name
           FROM rfi_approved_stretches s
           LEFT JOIN users u ON u.id = s.revoked_by
           WHERE s.rfi_id = $1
           ORDER BY s.phys_from_m ASC`,
          [rfiId]
        ),
        rfi.parent_rfi_id
          ? pool.query(
              'SELECT id, display_number, revision, status, from_m, to_m, from_section, to_section, phys_from_m, phys_to_m, at_risk, at_risk_reason FROM rfis WHERE id = $1',
              [rfi.parent_rfi_id]
            )
          : Promise.resolve({ rows: [] }),
        pool.query(
          `SELECT id, display_number, revision, status, from_m, to_m, from_section, to_section, phys_from_m, phys_to_m, at_risk, at_risk_reason, created_at
           FROM rfis
           WHERE base_rfi_number = $1 AND id <> $2
           ORDER BY revision ASC`,
          [rfi.base_rfi_number, rfiId]
        ),
        pool.query(
          `SELECT
             a.id, a.entity_type, a.entity_id, a.actor_id, a.action,
             a.old_value, a.new_value, a.created_at,
             u.name AS actor_name, u.email AS actor_email, u.role AS actor_role
           FROM audit_logs a
           LEFT JOIN users u ON u.id = a.actor_id
           WHERE a.entity_type = 'rfi' AND a.entity_id = $1
           ORDER BY a.created_at ASC, a.id ASC`,
          [rfiId]
        )
      ]);

      res.json({
        rfi,
        approved_stretches: stretchesRes.rows.map((s) => ({
          ...s,
          from_chainage: formatPhysicalChainage(s.phys_from_m, realignment, 'start'),
          to_chainage: formatPhysicalChainage(s.phys_to_m, realignment, 'end'),
          length_km: metresToKm(s.phys_to_m - s.phys_from_m)
        })),
        parent_rfi: parentRes.rows[0]
          ? {
              ...parentRes.rows[0],
              from_chainage: formatPhysicalChainage(
                parentRes.rows[0].phys_from_m,
                realignment,
                'start'
              ),
              to_chainage: formatPhysicalChainage(
                parentRes.rows[0].phys_to_m,
                realignment,
                'end'
              )
            }
          : null,
        revisions: childrenRes.rows.map((c) => ({
          ...c,
          from_chainage: formatPhysicalChainage(c.phys_from_m, realignment, 'start'),
          to_chainage: formatPhysicalChainage(c.phys_to_m, realignment, 'end')
        })),
        audit_logs: auditRes.rows
      });
    })
  );

  // Dedicated audit log endpoint for an RFI
  router.get(
    '/rfis/:id/audit',
    requireAuth,
    asyncHandler(async (req, res) => {
      const rfiId = parsePositiveId(req.params.id);
      const exists = await pool.query('SELECT id, display_number FROM rfis WHERE id = $1', [
        rfiId
      ]);
      if (exists.rowCount === 0) {
        throw new AppError('RFI not found', 404);
      }

      const auditRes = await pool.query(
        `SELECT
           a.id, a.entity_type, a.entity_id, a.actor_id, a.action,
           a.old_value, a.new_value, a.created_at,
           u.name AS actor_name, u.email AS actor_email, u.role AS actor_role
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.entity_type = 'rfi' AND a.entity_id = $1
         ORDER BY a.created_at ASC, a.id ASC`,
        [rfiId]
      );

      res.json({
        rfi_id: rfiId,
        display_number: exists.rows[0].display_number,
        audit_logs: auditRes.rows
      });
    })
  );

  // Create RFI (contractor only; Draft or Submitted)
  router.post(
    '/rfis',
    requireAuth,
    requireRole('contractor'),
    asyncHandler(async (req, res) => {
      const rawStatus = req.body?.status;
      if (rawStatus !== undefined && rawStatus !== 'Draft' && rawStatus !== 'Submitted') {
        throw new AppError(
          `Contractors can only create RFIs in Draft or Submitted status (received "${rawStatus}")`,
          400
        );
      }

      const body = createRfiSchema.parse(req.body);
      const { fromInput, toInput, fromSection, toSection } = resolveRangeInputs(body);

      const createdId = await withTransaction(pool, async (client) => {
        const {
          pkg,
          layer,
          from_m,
          to_m,
          from_section,
          to_section,
          phys_from_m,
          phys_to_m
        } = await validateRfiEligibility(client, {
          packageId: body.package_id,
          layerId: body.layer_id,
          fromM: fromInput,
          toM: toInput,
          fromSection,
          toSection
        });

        const seqRes = await client.query(
          `SELECT COALESCE(
             MAX((regexp_match(base_rfi_number, '([0-9]+)$'))[1]::int),
             0
           ) AS max_seq
           FROM rfis
           WHERE package_id = $1 AND layer_id = $2`,
          [pkg.id, layer.id]
        );
        const nextSeq = Number(seqRes.rows[0].max_seq) + 1;
        const baseRfiNumber = `${pkg.code}/${layer.code}/${String(nextSeq).padStart(4, '0')}`;
        const displayNumber = formatRevisionDisplayNumber(baseRfiNumber, 0);

        const submittedAt = body.status === 'Submitted' ? new Date() : null;
        const insertRes = await client.query(
          `INSERT INTO rfis (
             base_rfi_number, revision, display_number, parent_rfi_id,
             package_id, layer_id,
             from_m, to_m, from_section, to_section, phys_from_m, phys_to_m,
             description, status, version, created_by, assigned_engineer_id, submitted_at
           )
           VALUES ($1, 0, $2, NULL, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1, $13, $14, $15)
           RETURNING *`,
          [
            baseRfiNumber,
            displayNumber,
            pkg.id,
            layer.id,
            from_m,
            to_m,
            from_section,
            to_section,
            phys_from_m,
            phys_to_m,
            body.description,
            body.status,
            req.user.id,
            body.assigned_engineer_id ?? null,
            submittedAt
          ]
        );
        const rfi = insertRes.rows[0];

        await recordAuditLog(client, {
          entityType: 'rfi',
          entityId: rfi.id,
          actorId: req.user.id,
          action: body.status === 'Submitted' ? 'RFI_CREATED_AND_SUBMITTED' : 'RFI_CREATED',
          oldValue: null,
          newValue: {
            display_number: rfi.display_number,
            package_id: rfi.package_id,
            layer_id: rfi.layer_id,
            from_m: rfi.from_m,
            to_m: rfi.to_m,
            from_section: rfi.from_section,
            to_section: rfi.to_section,
            phys_from_m: rfi.phys_from_m,
            phys_to_m: rfi.phys_to_m,
            status: rfi.status,
            version: rfi.version
          }
        });

        return rfi.id;
      });

      const rfi = await fetchEnrichedRfi(pool, createdId);
      res.status(201).json({ rfi });
    })
  );

  // Execute state transition with optimistic concurrency locking (FOR UPDATE + version)
  router.post(
    '/rfis/:id/transition',
    requireAuth,
    asyncHandler(async (req, res) => {
      const rfiId = parsePositiveId(req.params.id);
      const body = req.body || {};
      const targetStatus = body.target_status ?? body.targetStatus ?? body.status;

      if (!targetStatus || !RFI_STATUSES.includes(targetStatus)) {
        throw new AppError(
          `Invalid or missing target_status "${targetStatus ?? ''}"`,
          400
        );
      }

      const rawExpectedVersion =
        body.expectedVersion ?? body.expected_version ?? body.version;

      const outcome = await withTransaction(pool, async (client) => {
        const lockRes = await client.query(
          'SELECT * FROM rfis WHERE id = $1 FOR UPDATE',
          [rfiId]
        );
        if (lockRes.rowCount === 0) {
          throw new AppError('RFI not found', 404);
        }
        const rfi = lockRes.rows[0];

        const allowedRolesForTarget = TARGET_STATUS_ALLOWED_ROLES[targetStatus] || [];
        const actorAuthorizedForTarget = allowedRolesForTarget.includes(req.user.role);

        if (rawExpectedVersion !== undefined) {
          const parsedVersion = Number(rawExpectedVersion);
          if (!Number.isInteger(parsedVersion) || parsedVersion < 1) {
            throw new AppError('expectedVersion must be a positive integer', 400);
          }
          if (parsedVersion !== rfi.version && actorAuthorizedForTarget) {
            throw new AppError(
              'This RFI was already updated by another engineer. Please refresh.',
              409
            );
          }
        } else if (req.user.role === 'engineer' && actorAuthorizedForTarget) {
          assertTransition(rfi.status, targetStatus, req.user.role);
          throw new AppError('expectedVersion is required for engineer transitions', 400);
        }

        assertTransition(rfi.status, targetStatus, req.user.role);

        const realignment = await getPackageRealignment(client, rfi.package_id);

        const oldSnapshot = {
          status: rfi.status,
          version: rfi.version,
          from_m: rfi.from_m,
          to_m: rfi.to_m,
          phys_from_m: rfi.phys_from_m,
          phys_to_m: rfi.phys_to_m,
          assigned_engineer_id: rfi.assigned_engineer_id,
          rejection_reason: rfi.rejection_reason
        };

        if (rfi.status === 'Draft' && targetStatus === 'Submitted') {
          await validateRfiEligibility(client, {
            packageId: rfi.package_id,
            layerId: rfi.layer_id,
            fromM: rfi.from_m,
            toM: rfi.to_m,
            fromSection: rfi.from_section,
            toSection: rfi.to_section,
            excludeRfiId: rfi.id
          });
        }

        const assignedEngineerId =
          body.assigned_engineer_id ??
          rfi.assigned_engineer_id ??
          (req.user.role === 'engineer' ? req.user.id : null);

        if (targetStatus === 'Submitted') {
          await client.query(
            `UPDATE rfis
             SET status = 'Submitted',
                 submitted_at = COALESCE(submitted_at, NOW()),
                 assigned_engineer_id = $2,
                 version = version + 1
             WHERE id = $1`,
            [rfi.id, assignedEngineerId]
          );
        } else if (targetStatus === 'Scheduled') {
          let scheduledFor = null;
          if (body.scheduled_for) {
            const parsedDate = new Date(body.scheduled_for);
            if (Number.isNaN(parsedDate.getTime())) {
              throw new AppError('Invalid scheduled_for datetime', 400);
            }
            scheduledFor = parsedDate.toISOString();
          }
          await client.query(
            `UPDATE rfis
             SET status = 'Scheduled',
                 scheduled_at = NOW(),
                 scheduled_for = COALESCE($2::timestamptz, scheduled_for, NOW()),
                 assigned_engineer_id = $3,
                 version = version + 1
             WHERE id = $1`,
            [rfi.id, scheduledFor, assignedEngineerId]
          );
        } else if (targetStatus === 'Inspected') {
          await client.query(
            `UPDATE rfis
             SET status = 'Inspected',
                 inspected_at = NOW(),
                 inspection_notes = COALESCE($2, inspection_notes),
                 assigned_engineer_id = $3,
                 version = version + 1
             WHERE id = $1`,
            [rfi.id, body.inspection_notes ?? null, assignedEngineerId]
          );
        } else if (targetStatus === 'Approved') {
          const decidedRes = await client.query(
            `UPDATE rfis
             SET status = 'Approved',
                 decided_at = NOW(),
                 decided_by = $2,
                 assigned_engineer_id = $3,
                 inspection_notes = COALESCE($4, inspection_notes),
                 version = version + 1
             WHERE id = $1
             RETURNING decided_at`,
            [rfi.id, req.user.id, assignedEngineerId, body.inspection_notes ?? null]
          );

          await client.query(
            `INSERT INTO rfi_approved_stretches (
               rfi_id, package_id, layer_id,
               from_m, to_m, from_section, to_section, phys_from_m, phys_to_m,
               approved_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              rfi.id,
              rfi.package_id,
              rfi.layer_id,
              rfi.from_m,
              rfi.to_m,
              rfi.from_section,
              rfi.to_section,
              rfi.phys_from_m,
              rfi.phys_to_m,
              decidedRes.rows[0].decided_at
            ]
          );
        } else if (targetStatus === 'Rejected') {
          const rejectionReason = String(body.rejection_reason ?? '').trim();
          if (!rejectionReason) {
            throw new AppError('rejection_reason is required when rejecting an RFI', 400);
          }

          await client.query(
            `UPDATE rfis
             SET status = 'Rejected',
                 decided_at = NOW(),
                 decided_by = $2,
                 assigned_engineer_id = $3,
                 inspection_notes = COALESCE($4, inspection_notes),
                 rejection_reason = $5,
                 version = version + 1
             WHERE id = $1`,
            [
              rfi.id,
              req.user.id,
              assignedEngineerId,
              body.inspection_notes ?? null,
              rejectionReason
            ]
          );
        } else if (targetStatus === 'Partly approved') {
          const requestedApproved = parsePartialApprovedRanges(body, realignment);
          const { approvedStretches, rejectedStretches } = splitPartialApproval(
            { from_m: rfi.phys_from_m, to_m: rfi.phys_to_m },
            requestedApproved,
            realignment
          );

          const rejectionReason =
            String(body.rejection_reason ?? '').trim() ||
            'Partial approval: rejected remainder requires rectification and resubmission.';

          const decidedRes = await client.query(
            `UPDATE rfis
             SET status = 'Partly approved',
                 decided_at = NOW(),
                 decided_by = $2,
                 assigned_engineer_id = $3,
                 inspection_notes = COALESCE($4, inspection_notes),
                 rejection_reason = $5,
                 version = version + 1
             WHERE id = $1
             RETURNING decided_at`,
            [
              rfi.id,
              req.user.id,
              assignedEngineerId,
              body.inspection_notes ?? null,
              rejectionReason
            ]
          );

          const approvedAt = decidedRes.rows[0].decided_at;
          for (const stretch of approvedStretches) {
            const startSt = physicalToStation(stretch.from_m, realignment, 'start');
            const endSt = physicalToStation(stretch.to_m, realignment, 'end');
            await client.query(
              `INSERT INTO rfi_approved_stretches (
                 rfi_id, package_id, layer_id,
                 from_m, to_m, from_section, to_section, phys_from_m, phys_to_m,
                 approved_at
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
              [
                rfi.id,
                rfi.package_id,
                rfi.layer_id,
                startSt.station_m,
                endSt.station_m,
                startSt.section,
                endSt.section,
                stretch.from_m,
                stretch.to_m,
                approvedAt
              ]
            );
          }

          const revRes = await client.query(
            'SELECT revision FROM rfis WHERE base_rfi_number = $1 FOR UPDATE',
            [rfi.base_rfi_number]
          );
          const maxRevision = revRes.rows.reduce(
            (max, row) => Math.max(max, row.revision),
            0
          );

          const createdChildren = [];
          for (let idx = 0; idx < rejectedStretches.length; idx += 1) {
            const rej = rejectedStretches[idx];
            const startSt = physicalToStation(rej.from_m, realignment, 'start');
            const endSt = physicalToStation(rej.to_m, realignment, 'end');
            const nextRevision = maxRevision + 1 + idx;
            const childDisplayNumber = formatRevisionDisplayNumber(
              rfi.base_rfi_number,
              nextRevision
            );

            const childRes = await client.query(
              `INSERT INTO rfis (
                 base_rfi_number, revision, display_number, parent_rfi_id,
                 package_id, layer_id,
                 from_m, to_m, from_section, to_section, phys_from_m, phys_to_m,
                 description, status, version, created_by, assigned_engineer_id,
                 decided_at, decided_by, rejection_reason
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'Rejected', 1, $14, $15, $16, $17, $18)
               RETURNING *`,
              [
                rfi.base_rfi_number,
                nextRevision,
                childDisplayNumber,
                rfi.id,
                rfi.package_id,
                rfi.layer_id,
                startSt.station_m,
                endSt.station_m,
                startSt.section,
                endSt.section,
                rej.from_m,
                rej.to_m,
                rfi.description,
                rfi.created_by,
                assignedEngineerId,
                approvedAt,
                req.user.id,
                rejectionReason
              ]
            );
            const child = childRes.rows[0];
            createdChildren.push(child);

            await recordAuditLog(client, {
              entityType: 'rfi',
              entityId: child.id,
              actorId: req.user.id,
              action: 'RFI_SPLIT_REJECTED_CREATED',
              oldValue: null,
              newValue: {
                display_number: child.display_number,
                parent_rfi_id: rfi.id,
                from_m: child.from_m,
                to_m: child.to_m,
                phys_from_m: child.phys_from_m,
                phys_to_m: child.phys_to_m,
                status: child.status,
                rejection_reason: child.rejection_reason
              }
            });
          }

          await recordAuditLog(client, {
            entityType: 'rfi',
            entityId: rfi.id,
            actorId: req.user.id,
            action: 'RFI_PARTLY_APPROVED',
            oldValue: oldSnapshot,
            newValue: {
              status: 'Partly approved',
              version: rfi.version + 1,
              approved_stretches: approvedStretches,
              rejected_revisions: createdChildren.map((c) => ({
                id: c.id,
                display_number: c.display_number,
                phys_from_m: c.phys_from_m,
                phys_to_m: c.phys_to_m
              }))
            }
          });

          return {
            rfiId: rfi.id,
            realignment,
            approvedStretches,
            rejectedRevisionIds: createdChildren.map((c) => c.id)
          };
        }

        const actionMap = {
          Submitted: 'RFI_SUBMITTED',
          Scheduled: 'RFI_SCHEDULED',
          Inspected: 'RFI_INSPECTED',
          Approved: 'RFI_APPROVED',
          Rejected: 'RFI_REJECTED'
        };

        await recordAuditLog(client, {
          entityType: 'rfi',
          entityId: rfi.id,
          actorId: req.user.id,
          action: actionMap[targetStatus] || 'RFI_TRANSITIONED',
          oldValue: oldSnapshot,
          newValue: {
            status: targetStatus,
            version: rfi.version + 1,
            assigned_engineer_id: assignedEngineerId,
            rejection_reason:
              targetStatus === 'Rejected' ? String(body.rejection_reason ?? '').trim() : null
          }
        });

        return {
          rfiId: rfi.id,
          realignment,
          approvedStretches: null,
          rejectedRevisionIds: []
        };
      });

      const updatedRfi = await fetchEnrichedRfi(pool, outcome.rfiId);
      const responsePayload = { rfi: updatedRfi };

      if (outcome.approvedStretches) {
        responsePayload.approved_stretches = outcome.approvedStretches.map((s) => {
          const startSt = physicalToStation(s.from_m, outcome.realignment, 'start');
          const endSt = physicalToStation(s.to_m, outcome.realignment, 'end');
          return {
            from_m: startSt.station_m,
            to_m: endSt.station_m,
            from_section: startSt.section,
            to_section: endSt.section,
            phys_from_m: s.from_m,
            phys_to_m: s.to_m,
            from_chainage: formatPhysicalChainage(s.from_m, outcome.realignment, 'start'),
            to_chainage: formatPhysicalChainage(s.to_m, outcome.realignment, 'end'),
            length_km: metresToKm(s.to_m - s.from_m)
          };
        });
      }

      if (outcome.rejectedRevisionIds.length > 0) {
        const children = await Promise.all(
          outcome.rejectedRevisionIds.map((cid) => fetchEnrichedRfi(pool, cid))
        );
        responsePayload.rejected_revisions = children;
      }

      res.json(responsePayload);
    })
  );

  // Variant B: Revoke an approved RFI (or sub-range) and cascade "at risk" to upper layers
  router.post(
    '/rfis/:id/revoke',
    requireAuth,
    requireRole('engineer'),
    asyncHandler(async (req, res) => {
      const rfiId = parsePositiveId(req.params.id);
      const body = req.body || {};

      const rawExpectedVersion =
        body.expectedVersion ?? body.expected_version ?? body.version;
      if (rawExpectedVersion === undefined) {
        throw new AppError('expectedVersion is required to revoke an approval', 400);
      }
      const expectedVersion = Number(rawExpectedVersion);
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
        throw new AppError('expectedVersion must be a positive integer', 400);
      }

      const reason = String(body.reason ?? body.revocation_reason ?? '').trim();
      if (!reason) {
        throw new AppError('Revocation reason is required', 400);
      }

      const outcome = await withTransaction(pool, async (client) => {
        const lockRes = await client.query(
          'SELECT * FROM rfis WHERE id = $1 FOR UPDATE',
          [rfiId]
        );
        if (lockRes.rowCount === 0) {
          throw new AppError('RFI not found', 404);
        }
        const rfi = lockRes.rows[0];

        if (expectedVersion !== rfi.version) {
          throw new AppError(
            'This RFI was already updated by another engineer. Please refresh.',
            409
          );
        }

        const layerRes = await client.query(
          'SELECT id, code, name, sequence_order FROM layers WHERE id = $1',
          [rfi.layer_id]
        );
        const revokedLayer = layerRes.rows[0];
        const realignment = await getPackageRealignment(client, rfi.package_id);

        const activeStretchesRes = await client.query(
          `SELECT * FROM rfi_approved_stretches
           WHERE rfi_id = $1 AND is_revoked = FALSE
           ORDER BY phys_from_m ASC
           FOR UPDATE`,
          [rfi.id]
        );
        if (activeStretchesRes.rowCount === 0) {
          throw new AppError('RFI has no active approved stretches to revoke', 400);
        }

        // Resolve optional sub-range to revoke, or revoke all active stretches
        let subRange = null;
        const hasPhysSub =
          body.phys_from_m !== undefined && body.phys_to_m !== undefined;
        const hasStationSub =
          (body.from_m !== undefined || body.from_chainage !== undefined) &&
          (body.to_m !== undefined || body.to_chainage !== undefined);

        if (hasPhysSub || hasStationSub) {
          try {
            subRange = resolveRangeWithRealignment(
              hasPhysSub
                ? { phys_from_m: body.phys_from_m, phys_to_m: body.phys_to_m }
                : {
                    from_m: body.from_m ?? body.from_chainage,
                    to_m: body.to_m ?? body.to_chainage,
                    from_section: body.from_section ?? null,
                    to_section: body.to_section ?? null
                  },
              realignment
            );
          } catch (err) {
            throw new AppError(err.message, 400);
          }

          if (
            subRange.phys_from_m < rfi.phys_from_m ||
            subRange.phys_to_m > rfi.phys_to_m
          ) {
            throw new AppError(
              `Revocation sub-range ${formatPhysicalRange(subRange.phys_from_m, subRange.phys_to_m, realignment)} must lie within RFI range (${formatPhysicalRange(rfi.phys_from_m, rfi.phys_to_m, realignment)})`,
              400
            );
          }
        }

        const revokedStretches = [];
        if (!subRange) {
          const updRes = await client.query(
            `UPDATE rfi_approved_stretches
             SET is_revoked = TRUE,
                 revoked_at = NOW(),
                 revoked_by = $2,
                 revocation_reason = $3
             WHERE rfi_id = $1 AND is_revoked = FALSE
             RETURNING *`,
            [rfi.id, req.user.id, reason]
          );
          revokedStretches.push(...updRes.rows);
        } else {
          const overlapping = activeStretchesRes.rows.filter(
            (s) =>
              Math.max(subRange.phys_from_m, s.phys_from_m) <
              Math.min(subRange.phys_to_m, s.phys_to_m)
          );
          if (overlapping.length === 0) {
            throw new AppError(
              'Specified sub-range does not overlap any active approved stretch on this RFI',
              400
            );
          }

          for (const stretch of overlapping) {
            const ovFrom = Math.max(subRange.phys_from_m, stretch.phys_from_m);
            const ovTo = Math.min(subRange.phys_to_m, stretch.phys_to_m);

            if (ovFrom === stretch.phys_from_m && ovTo === stretch.phys_to_m) {
              const updRes = await client.query(
                `UPDATE rfi_approved_stretches
                 SET is_revoked = TRUE,
                     revoked_at = NOW(),
                     revoked_by = $2,
                     revocation_reason = $3
                 WHERE id = $1
                 RETURNING *`,
                [stretch.id, req.user.id, reason]
              );
              revokedStretches.push(updRes.rows[0]);
            } else {
              // Convert existing stretch row to represent the revoked piece, and insert active remainder(s)
              const ovStart = physicalToStation(ovFrom, realignment, 'start');
              const ovEnd = physicalToStation(ovTo, realignment, 'end');
              const updRes = await client.query(
                `UPDATE rfi_approved_stretches
                 SET from_m = $2, to_m = $3, from_section = $4, to_section = $5,
                     phys_from_m = $6, phys_to_m = $7,
                     is_revoked = TRUE, revoked_at = NOW(), revoked_by = $8, revocation_reason = $9
                 WHERE id = $1
                 RETURNING *`,
                [
                  stretch.id,
                  ovStart.station_m,
                  ovEnd.station_m,
                  ovStart.section,
                  ovEnd.section,
                  ovFrom,
                  ovTo,
                  req.user.id,
                  reason
                ]
              );
              revokedStretches.push(updRes.rows[0]);

              const remainders = [];
              if (stretch.phys_from_m < ovFrom) {
                remainders.push([stretch.phys_from_m, ovFrom]);
              }
              if (ovTo < stretch.phys_to_m) {
                remainders.push([ovTo, stretch.phys_to_m]);
              }
              for (const [remFrom, remTo] of remainders) {
                const rStart = physicalToStation(remFrom, realignment, 'start');
                const rEnd = physicalToStation(remTo, realignment, 'end');
                await client.query(
                  `INSERT INTO rfi_approved_stretches (
                     rfi_id, package_id, layer_id,
                     from_m, to_m, from_section, to_section, phys_from_m, phys_to_m,
                     approved_at, is_revoked
                   )
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE)`,
                  [
                    rfi.id,
                    rfi.package_id,
                    rfi.layer_id,
                    rStart.station_m,
                    rEnd.station_m,
                    rStart.section,
                    rEnd.section,
                    remFrom,
                    remTo,
                    stretch.approved_at
                  ]
                );
              }
            }
          }
        }

        const remainingRes = await client.query(
          'SELECT COUNT(*)::int AS cnt FROM rfi_approved_stretches WHERE rfi_id = $1 AND is_revoked = FALSE',
          [rfi.id]
        );
        const remainingActiveCount = remainingRes.rows[0].cnt;
        const nextStatus =
          remainingActiveCount === 0 &&
          (rfi.status === 'Approved' || rfi.status === 'Partly approved')
            ? 'Revoked'
            : rfi.status;

        await client.query(
          `UPDATE rfis
           SET status = $2,
               version = version + 1
           WHERE id = $1`,
          [rfi.id, nextStatus]
        );

        // Cascade "at risk" to EVERY overlapping upper-layer RFI (not Rejected/Revoked)
        const upperRfisRes = await client.query(
          `SELECT r.*, l.sequence_order
           FROM rfis r
           JOIN layers l ON l.id = r.layer_id
           WHERE r.package_id = $1
             AND l.sequence_order > $2
             AND r.status NOT IN ('Rejected', 'Revoked')
           ORDER BY l.sequence_order ASC, r.phys_from_m ASC
           FOR UPDATE OF r`,
          [rfi.package_id, revokedLayer.sequence_order]
        );

        const revokedIntervals = revokedStretches.map((s) => ({
          from_m: s.phys_from_m,
          to_m: s.phys_to_m
        }));
        const flaggedAtRiskIds = [];

        for (const upper of upperRfisRes.rows) {
          const overlaps = [];
          for (const rv of revokedIntervals) {
            const ovFrom = Math.max(upper.phys_from_m, rv.from_m);
            const ovTo = Math.min(upper.phys_to_m, rv.to_m);
            if (ovFrom < ovTo) {
              overlaps.push({ from_m: ovFrom, to_m: ovTo });
            }
          }
          if (overlaps.length === 0) continue;

          const mergedOverlaps = mergeIntervals(overlaps);
          const rangeText = mergedOverlaps
            .map((iv) => formatPhysicalRange(iv.from_m, iv.to_m, realignment))
            .join(', ');
          const atRiskReason = `Lower layer ${revokedLayer.name} approval revoked on ${rangeText}: ${reason}`;

          await client.query(
            'UPDATE rfis SET at_risk = TRUE, at_risk_reason = $2 WHERE id = $1',
            [upper.id, atRiskReason]
          );
          flaggedAtRiskIds.push(upper.id);

          await recordAuditLog(client, {
            entityType: 'rfi',
            entityId: upper.id,
            actorId: req.user.id,
            action: 'RFI_FLAGGED_AT_RISK',
            oldValue: {
              at_risk: upper.at_risk,
              at_risk_reason: upper.at_risk_reason
            },
            newValue: {
              at_risk: true,
              at_risk_reason: atRiskReason,
              revoked_rfi_id: rfi.id,
              revoked_rfi_display_number: rfi.display_number
            }
          });
        }

        await recordAuditLog(client, {
          entityType: 'rfi',
          entityId: rfi.id,
          actorId: req.user.id,
          action: 'RFI_APPROVAL_REVOKED',
          oldValue: {
            status: rfi.status,
            version: rfi.version
          },
          newValue: {
            status: nextStatus,
            version: rfi.version + 1,
            reason,
            revoked_stretches: revokedStretches.map((s) => ({
              id: s.id,
              phys_from_m: s.phys_from_m,
              phys_to_m: s.phys_to_m
            })),
            flagged_at_risk_rfi_ids: flaggedAtRiskIds
          }
        });

        return {
          rfiId: rfi.id,
          realignment,
          revokedStretches,
          flaggedAtRiskIds
        };
      });

      const updatedRfi = await fetchEnrichedRfi(pool, outcome.rfiId);
      const flaggedRfis = await Promise.all(
        outcome.flaggedAtRiskIds.map((id) => fetchEnrichedRfi(pool, id))
      );

      res.json({
        rfi: updatedRfi,
        revoked_stretches: outcome.revokedStretches.map((s) => ({
          ...s,
          from_chainage: formatPhysicalChainage(s.phys_from_m, outcome.realignment, 'start'),
          to_chainage: formatPhysicalChainage(s.phys_to_m, outcome.realignment, 'end'),
          length_km: metresToKm(s.phys_to_m - s.phys_from_m)
        })),
        flagged_at_risk_rfis: flaggedRfis
      });
    })
  );

  // Resubmit a Rejected RFI as the next sequential revision (contractor only)
  router.post(
    '/rfis/:id/resubmit',
    requireAuth,
    asyncHandler(async (req, res) => {
      const rfiId = parsePositiveId(req.params.id);
      const body = resubmitSchema.parse(req.body);

      const createdRevisionId = await withTransaction(pool, async (client) => {
        const lockRes = await client.query(
          'SELECT * FROM rfis WHERE id = $1 FOR UPDATE',
          [rfiId]
        );
        if (lockRes.rowCount === 0) {
          throw new AppError('RFI not found', 404);
        }
        const rfi = lockRes.rows[0];

        const revRes = await client.query(
          'SELECT revision FROM rfis WHERE base_rfi_number = $1 FOR UPDATE',
          [rfi.base_rfi_number]
        );
        const maxRevision = revRes.rows.reduce(
          (max, row) => Math.max(max, row.revision),
          0
        );

        const revisionData = assertResubmission(rfi, req.user.role, maxRevision + 1);
        const { fromInput, toInput, fromSection, toSection } = resolveRangeInputs(
          body,
          rfi.from_m,
          rfi.to_m,
          rfi.from_section,
          rfi.to_section
        );

        const {
          from_m,
          to_m,
          from_section,
          to_section,
          phys_from_m,
          phys_to_m
        } = await validateRfiEligibility(client, {
          packageId: rfi.package_id,
          layerId: rfi.layer_id,
          fromM: fromInput,
          toM: toInput,
          fromSection,
          toSection
        });

        const nextDescription = body.description ?? rfi.description;
        const assignedEngineerId =
          body.assigned_engineer_id !== undefined
            ? body.assigned_engineer_id
            : rfi.assigned_engineer_id;

        const insertRes = await client.query(
          `INSERT INTO rfis (
             base_rfi_number, revision, display_number, parent_rfi_id,
             package_id, layer_id,
             from_m, to_m, from_section, to_section, phys_from_m, phys_to_m,
             description, status, version, created_by, assigned_engineer_id, submitted_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'Submitted', 1, $14, $15, NOW())
           RETURNING *`,
          [
            revisionData.base_rfi_number,
            revisionData.revision,
            revisionData.display_number,
            revisionData.parent_rfi_id,
            rfi.package_id,
            rfi.layer_id,
            from_m,
            to_m,
            from_section,
            to_section,
            phys_from_m,
            phys_to_m,
            nextDescription,
            req.user.id,
            assignedEngineerId
          ]
        );
        const created = insertRes.rows[0];

        await recordAuditLog(client, {
          entityType: 'rfi',
          entityId: created.id,
          actorId: req.user.id,
          action: 'RFI_RESUBMITTED',
          oldValue: {
            parent_rfi_id: rfi.id,
            parent_display_number: rfi.display_number,
            parent_status: rfi.status
          },
          newValue: {
            display_number: created.display_number,
            revision: created.revision,
            from_m: created.from_m,
            to_m: created.to_m,
            from_section: created.from_section,
            to_section: created.to_section,
            phys_from_m: created.phys_from_m,
            phys_to_m: created.phys_to_m,
            status: created.status
          }
        });

        return created.id;
      });

      const createdRfi = await fetchEnrichedRfi(pool, createdRevisionId);
      res.status(201).json({ rfi: createdRfi });
    })
  );

  return router;
}
