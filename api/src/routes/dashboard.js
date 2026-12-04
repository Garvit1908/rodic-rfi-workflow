import express from 'express';
import { z } from 'zod';
import { withTransaction } from '../db/pool.js';
import { requireRole } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/errors.js';
import { recordAuditLog } from '../services/audit.js';
import {
  findMissingStretches,
  mergeIntervals,
  totalApprovedKm
} from '../services/chainageIntervals.js';
import {
  formatChainage,
  formatPhysicalChainage,
  formatRealignmentMeta,
  metresToKm,
  physicalToStation
} from '../utils/chainage.js';

const OPEN_RFI_STATUSES = new Set(['Draft', 'Submitted', 'Scheduled', 'Inspected']);
const STATUS_PRIORITY = Object.freeze({
  not_started: 1,
  rejected: 2,
  under_inspection: 3,
  approved: 4
});

function parsePackageId(rawId) {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid package id', 400);
  }
  return id;
}

async function getPackageOrThrow(db, pkgId) {
  const [pkgRes, realignRes] = await Promise.all([
    db.query('SELECT id, code, name, start_m, end_m FROM packages WHERE id = $1', [pkgId]),
    db.query(
      'SELECT id, package_id, back_station_m, ahead_station_m, note FROM package_realignments WHERE package_id = $1',
      [pkgId]
    )
  ]);

  if (pkgRes.rowCount === 0) {
    throw new AppError('Package not found', 404);
  }
  const pkg = pkgRes.rows[0];
  const realignmentRow = realignRes.rows[0] ?? null;
  const realignMeta = formatRealignmentMeta(pkg, realignmentRow);

  return {
    ...pkg,
    start_chainage: formatChainage(pkg.start_m),
    end_chainage: formatChainage(pkg.end_m),
    total_km: realignMeta.length_km,
    ...realignMeta
  };
}

function parseIsoDateOnly(value, label = 'date') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AppError(`Invalid ${label} "${value}". Expected YYYY-MM-DD.`, 400);
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw new AppError(`Invalid calendar ${label} "${value}".`, 400);
  }
  return value;
}

function normalizeMonthDate(rawMonth) {
  const str = String(rawMonth ?? '').trim();
  if (/^\d{4}-\d{2}$/.test(str)) {
    return parseIsoDateOnly(`${str}-01`, 'month_date');
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    parseIsoDateOnly(str, 'month_date');
    return `${str.slice(0, 7)}-01`;
  }
  throw new AppError(
    `Invalid month_date "${str}". Expected YYYY-MM or YYYY-MM-DD.`,
    400
  );
}

function monthBoundsUtc(monthDateStr) {
  const [y, m] = monthDateStr.split('-').map(Number);
  const startMs = Date.UTC(y, m - 1, 1);
  const nextMonthStartMs = Date.UTC(y, m, 1);
  const endDateStr = new Date(nextMonthStartMs - 86400000).toISOString().slice(0, 10);
  const label = new Date(startMs).toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  });
  return { startMs, nextMonthStartMs, endDateStr, label };
}

function parseCsvPlans(csvText) {
  const lines = csvText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    throw new AppError('CSV plan payload is empty', 400);
  }

  const firstCols = lines[0].split(',').map((c) => c.trim().toLowerCase());
  const hasHeader =
    firstCols.includes('layer') ||
    firstCols.includes('layer_code') ||
    firstCols.includes('layer_id') ||
    firstCols.includes('planned_km');

  const dataLines = hasHeader ? lines.slice(1) : lines;
  const headerMap = hasHeader
    ? {
        layer: Math.max(
          firstCols.indexOf('layer_code'),
          firstCols.indexOf('layer_id'),
          firstCols.indexOf('layer')
        ),
        month: Math.max(firstCols.indexOf('month_date'), firstCols.indexOf('month')),
        km: Math.max(firstCols.indexOf('planned_km'), firstCols.indexOf('km'))
      }
    : { layer: 0, month: 1, km: 2 };

  if (headerMap.layer < 0 || headerMap.month < 0 || headerMap.km < 0) {
    throw new AppError(
      'CSV header must include layer_code (or layer_id), month_date, and planned_km',
      400
    );
  }

  return dataLines.map((line, idx) => {
    const cols = line.split(',').map((c) => c.trim());
    if (cols.length < 3) {
      throw new AppError(`CSV row ${idx + 1} must have at least 3 columns`, 400);
    }
    return {
      layer: cols[headerMap.layer],
      month_date: cols[headerMap.month],
      planned_km: Number(cols[headerMap.km])
    };
  });
}

const planItemSchema = z.object({
  layer_id: z.coerce.number().int().positive().optional(),
  layer_code: z.string().trim().min(1).optional(),
  layer: z.union([z.number(), z.string().trim().min(1)]).optional(),
  month_date: z.string().trim().min(1),
  planned_km: z.coerce.number().finite().min(0)
});

function computeDaysBehind(monthRows, actualKm, todayDateStr) {
  if (monthRows.length === 0) {
    return { planned_km_to_date: 0, days_behind: 0 };
  }

  const [ty, tm, td] = todayDateStr.split('-').map(Number);
  const todayMs = Date.UTC(ty, tm - 1, td);

  const segments = [];
  let prevCum = 0;
  for (const row of monthRows) {
    const bounds = monthBoundsUtc(row.month_date);
    const currCum = row.cumulative_planned_km;
    segments.push({
      startMs: bounds.startMs,
      endMs: bounds.nextMonthStartMs,
      prevCum,
      currCum
    });
    prevCum = currCum;
  }

  let plannedToDate = 0;
  if (todayMs <= segments[0].startMs) {
    plannedToDate = 0;
  } else if (todayMs >= segments[segments.length - 1].endMs) {
    plannedToDate = segments[segments.length - 1].currCum;
  } else {
    for (const seg of segments) {
      if (todayMs >= seg.startMs && todayMs <= seg.endMs) {
        const frac = (todayMs - seg.startMs) / (seg.endMs - seg.startMs);
        plannedToDate = seg.prevCum + (seg.currCum - seg.prevCum) * frac;
        break;
      }
    }
  }
  plannedToDate = Number(plannedToDate.toFixed(3));

  if (actualKm >= plannedToDate - 1e-6) {
    return { planned_km_to_date: plannedToDate, days_behind: 0 };
  }

  let matchedDateMs = todayMs;
  if (actualKm <= 0) {
    const firstNonZero = segments.find((s) => s.currCum > s.prevCum);
    matchedDateMs = firstNonZero ? firstNonZero.startMs : todayMs;
  } else {
    for (const seg of segments) {
      if (seg.currCum > seg.prevCum && actualKm <= seg.currCum) {
        const clamped = Math.max(actualKm, seg.prevCum);
        const frac = (clamped - seg.prevCum) / (seg.currCum - seg.prevCum);
        matchedDateMs = seg.startMs + frac * (seg.endMs - seg.startMs);
        break;
      }
    }
  }

  const daysBehind = Math.max(0, Math.round((todayMs - matchedDateMs) / 86400000));
  return { planned_km_to_date: plannedToDate, days_behind: daysBehind };
}

function buildStripSegmentsForLayer(pkgPhysStart, pkgPhysEnd, realignment, approvedRows, rfiRows) {
  const entries = [];
  const rfiById = new Map();

  for (const r of rfiRows) {
    rfiById.set(r.id, {
      id: r.id,
      display_number: r.display_number,
      revision: r.revision,
      status: r.status,
      at_risk: Boolean(r.at_risk),
      at_risk_reason: r.at_risk_reason ?? null,
      from_m: r.from_m,
      to_m: r.to_m,
      from_section: r.from_section,
      to_section: r.to_section,
      phys_from_m: r.phys_from_m,
      phys_to_m: r.phys_to_m,
      from_chainage: formatPhysicalChainage(r.phys_from_m, realignment, 'start'),
      to_chainage: formatPhysicalChainage(r.phys_to_m, realignment, 'end')
    });
  }

  // Active (non-revoked) approved stretches carry top priority
  for (const s of approvedRows) {
    const pFrom = Math.max(pkgPhysStart, Math.min(pkgPhysEnd, s.phys_from_m));
    const pTo = Math.max(pkgPhysStart, Math.min(pkgPhysEnd, s.phys_to_m));
    if (pFrom < pTo) {
      entries.push({
        from_m: pFrom,
        to_m: pTo,
        status: 'approved',
        priority: STATUS_PRIORITY.approved,
        rfiId: s.rfi_id
      });
    }
  }

  for (const r of rfiRows) {
    const pFrom = Math.max(pkgPhysStart, Math.min(pkgPhysEnd, r.phys_from_m));
    const pTo = Math.max(pkgPhysStart, Math.min(pkgPhysEnd, r.phys_to_m));
    if (pFrom >= pTo) continue;

    if (OPEN_RFI_STATUSES.has(r.status)) {
      entries.push({
        from_m: pFrom,
        to_m: pTo,
        status: 'under_inspection',
        priority: STATUS_PRIORITY.under_inspection,
        rfiId: r.id
      });
    } else if (
      r.status === 'Rejected' ||
      r.status === 'Partly approved' ||
      r.status === 'Revoked'
    ) {
      entries.push({
        from_m: pFrom,
        to_m: pTo,
        status: 'rejected',
        priority: STATUS_PRIORITY.rejected,
        rfiId: r.id
      });
    }
  }

  const breakpointSet = new Set([pkgPhysStart, pkgPhysEnd]);
  if (
    realignment &&
    realignment.jump_phys_m > pkgPhysStart &&
    realignment.jump_phys_m < pkgPhysEnd
  ) {
    breakpointSet.add(realignment.jump_phys_m);
  }
  for (const e of entries) {
    breakpointSet.add(e.from_m);
    breakpointSet.add(e.to_m);
  }
  const breakpoints = Array.from(breakpointSet).sort((a, b) => a - b);

  const elementary = [];
  for (let i = 0; i < breakpoints.length - 1; i += 1) {
    const segStart = breakpoints[i];
    const segEnd = breakpoints[i + 1];
    if (segStart >= segEnd) continue;

    let bestStatus = 'not_started';
    let bestPriority = STATUS_PRIORITY.not_started;
    const coveringIds = new Set();

    for (const e of entries) {
      if (e.from_m <= segStart && e.to_m >= segEnd) {
        coveringIds.add(e.rfiId);
        if (e.priority > bestPriority) {
          bestPriority = e.priority;
          bestStatus = e.status;
        }
      }
    }

    const sortedIds = Array.from(coveringIds).sort((a, b) => a - b);
    elementary.push({
      phys_from_m: segStart,
      phys_to_m: segEnd,
      status: bestStatus,
      rfiIds: sortedIds,
      key: `${bestStatus}:${sortedIds.join(',')}`
    });
  }

  // Coalesce adjacent elementary segments sharing status + RFIs (except across realignment jump)
  const jumpM = realignment?.jump_phys_m ?? null;
  const merged = [];
  for (const seg of elementary) {
    const prev = merged[merged.length - 1];
    const crossesJump = jumpM !== null && seg.phys_from_m === jumpM;
    if (prev && prev.key === seg.key && prev.phys_to_m === seg.phys_from_m && !crossesJump) {
      prev.phys_to_m = seg.phys_to_m;
    } else {
      merged.push({ ...seg });
    }
  }

  return merged.map((seg) => {
    const startSt = physicalToStation(seg.phys_from_m, realignment, 'start');
    const endSt = physicalToStation(seg.phys_to_m, realignment, 'end');
    const rfis = seg.rfiIds.map((id) => rfiById.get(id)).filter(Boolean);
    return {
      from_m: startSt.station_m,
      to_m: endSt.station_m,
      from_section: startSt.section,
      to_section: endSt.section,
      phys_from_m: seg.phys_from_m,
      phys_to_m: seg.phys_to_m,
      from_chainage: formatPhysicalChainage(seg.phys_from_m, realignment, 'start'),
      to_chainage: formatPhysicalChainage(seg.phys_to_m, realignment, 'end'),
      length_m: seg.phys_to_m - seg.phys_from_m,
      length_km: metresToKm(seg.phys_to_m - seg.phys_from_m),
      status: seg.status,
      has_at_risk: rfis.some((r) => r.at_risk),
      rfis
    };
  });
}

export function createDashboardRouter(pool, requireAuth) {
  const router = express.Router();

  // 1. Package progress (strictly from active non-revoked rfi_approved_stretches, optional ?asOf=YYYY-MM-DD)
  router.get(
    '/packages/:id/progress',
    requireAuth,
    asyncHandler(async (req, res) => {
      const pkgId = parsePackageId(req.params.id);
      const pkg = await getPackageOrThrow(pool, pkgId);

      const asOf = req.query.asOf ? parseIsoDateOnly(String(req.query.asOf), 'asOf') : null;

      const [layersRes, stretchesRes] = await Promise.all([
        pool.query(
          'SELECT id, code, name, sequence_order, curing_hours FROM layers ORDER BY sequence_order ASC'
        ),
        pool.query(
          `SELECT id, rfi_id, layer_id, phys_from_m, phys_to_m, approved_at
           FROM rfi_approved_stretches
           WHERE package_id = $1
             AND is_revoked = FALSE
             AND ($2::date IS NULL OR approved_at < ($2::date + INTERVAL '1 day'))
           ORDER BY phys_from_m ASC, phys_to_m ASC`,
          [pkg.id, asOf]
        )
      ]);

      const stretchesByLayer = new Map();
      for (const row of stretchesRes.rows) {
        if (!stretchesByLayer.has(row.layer_id)) {
          stretchesByLayer.set(row.layer_id, []);
        }
        stretchesByLayer.get(row.layer_id).push(row);
      }

      const layers = layersRes.rows.map((layer) => {
        const rawStretches = stretchesByLayer.get(layer.id) || [];
        const merged = mergeIntervals(rawStretches);
        const kmDone = totalApprovedKm(merged);
        const percentComplete =
          pkg.total_km > 0 ? Number(((kmDone / pkg.total_km) * 100).toFixed(1)) : 0;

        return {
          layer_id: layer.id,
          layer_code: layer.code,
          layer_name: layer.name,
          sequence_order: layer.sequence_order,
          curing_hours: layer.curing_hours,
          km_done: kmDone,
          total_km: pkg.total_km,
          percent_complete: percentComplete,
          approved_stretches: merged.map((s) => {
            const startSt = physicalToStation(s.from_m, pkg.realignment, 'start');
            const endSt = physicalToStation(s.to_m, pkg.realignment, 'end');
            return {
              from_m: startSt.station_m,
              to_m: endSt.station_m,
              from_section: startSt.section,
              to_section: endSt.section,
              phys_from_m: s.from_m,
              phys_to_m: s.to_m,
              from_chainage: formatPhysicalChainage(s.from_m, pkg.realignment, 'start'),
              to_chainage: formatPhysicalChainage(s.to_m, pkg.realignment, 'end'),
              length_km: metresToKm(s.to_m - s.from_m)
            };
          })
        };
      });

      res.json({ package: pkg, as_of: asOf, layers });
    })
  );

  // 2. Strip view (contiguous segments across physical chainage per layer)
  router.get(
    '/packages/:id/strip-view',
    requireAuth,
    asyncHandler(async (req, res) => {
      const pkgId = parsePackageId(req.params.id);
      const pkg = await getPackageOrThrow(pool, pkgId);

      const [layersRes, approvedRes, rfisRes] = await Promise.all([
        pool.query(
          'SELECT id, code, name, sequence_order, curing_hours FROM layers ORDER BY sequence_order ASC'
        ),
        pool.query(
          `SELECT id, rfi_id, layer_id, phys_from_m, phys_to_m, approved_at
           FROM rfi_approved_stretches
           WHERE package_id = $1 AND is_revoked = FALSE
           ORDER BY phys_from_m ASC`,
          [pkg.id]
        ),
        pool.query(
          `SELECT id, display_number, revision, layer_id, status,
                  at_risk, at_risk_reason,
                  from_m, to_m, from_section, to_section, phys_from_m, phys_to_m
           FROM rfis
           WHERE package_id = $1
           ORDER BY phys_from_m ASC, revision ASC`,
          [pkg.id]
        )
      ]);

      const approvedByLayer = new Map();
      for (const s of approvedRes.rows) {
        if (!approvedByLayer.has(s.layer_id)) approvedByLayer.set(s.layer_id, []);
        approvedByLayer.get(s.layer_id).push(s);
      }

      const rfisByLayer = new Map();
      for (const r of rfisRes.rows) {
        if (!rfisByLayer.has(r.layer_id)) rfisByLayer.set(r.layer_id, []);
        rfisByLayer.get(r.layer_id).push(r);
      }

      const layers = layersRes.rows.map((layer) => {
        const layerApproved = approvedByLayer.get(layer.id) || [];
        const layerRfis = rfisByLayer.get(layer.id) || [];
        return {
          layer_id: layer.id,
          layer_code: layer.code,
          layer_name: layer.name,
          sequence_order: layer.sequence_order,
          km_done: totalApprovedKm(layerApproved),
          segments: buildStripSegmentsForLayer(
            pkg.phys_start_m,
            pkg.phys_end_m,
            pkg.realignment,
            layerApproved,
            layerRfis
          )
        };
      });

      res.json({ package: pkg, layers });
    })
  );

  // 3. Upload/upsert monthly planned km (project_manager or admin; JSON or CSV)
  router.post(
    '/packages/:id/plans',
    requireAuth,
    requireRole('project_manager', 'admin'),
    asyncHandler(async (req, res) => {
      const pkgId = parsePackageId(req.params.id);
      const pkg = await getPackageOrThrow(pool, pkgId);

      let rawItems;
      if (typeof req.body === 'string') {
        rawItems = parseCsvPlans(req.body);
      } else if (typeof req.body?.csv === 'string') {
        rawItems = parseCsvPlans(req.body.csv);
      } else if (Array.isArray(req.body)) {
        rawItems = req.body;
      } else if (Array.isArray(req.body?.plans)) {
        rawItems = req.body.plans;
      } else {
        throw new AppError(
          'Expected JSON { plans: [...] }, array [...], or CSV text',
          400
        );
      }

      if (rawItems.length === 0) {
        throw new AppError('At least one monthly plan row is required', 400);
      }

      const parsedItems = rawItems.map((item) => planItemSchema.parse(item));

      const layersRes = await pool.query(
        'SELECT id, code, name FROM layers ORDER BY sequence_order ASC'
      );
      const layerById = new Map(layersRes.rows.map((l) => [l.id, l]));
      const layerByKey = new Map();
      for (const l of layersRes.rows) {
        layerByKey.set(l.code.toLowerCase(), l);
        layerByKey.set(l.name.toLowerCase(), l);
      }

      const normalizedRows = parsedItems.map((item, idx) => {
        let layer = null;
        if (item.layer_id !== undefined) {
          layer = layerById.get(item.layer_id) || null;
        } else if (item.layer_code !== undefined) {
          layer = layerByKey.get(item.layer_code.toLowerCase()) || null;
        } else if (item.layer !== undefined) {
          const maybeNum = Number(item.layer);
          layer = Number.isInteger(maybeNum)
            ? layerById.get(maybeNum) || null
            : layerByKey.get(String(item.layer).toLowerCase()) || null;
        }

        if (!layer) {
          throw new AppError(`plans[${idx}]: unknown layer reference`, 400);
        }

        const month_date = normalizeMonthDate(item.month_date);
        return {
          layer_id: layer.id,
          layer_code: layer.code,
          month_date,
          planned_km: Number(item.planned_km.toFixed(3))
        };
      });

      const upserted = await withTransaction(pool, async (client) => {
        const saved = [];
        for (const row of normalizedRows) {
          const upsertRes = await client.query(
            `INSERT INTO monthly_plans (package_id, layer_id, month_date, planned_km)
             VALUES ($1, $2, $3::date, $4)
             ON CONFLICT (package_id, layer_id, month_date)
             DO UPDATE SET planned_km = EXCLUDED.planned_km
             RETURNING id, package_id, layer_id, month_date::text AS month_date, planned_km::float8 AS planned_km`,
            [pkg.id, row.layer_id, row.month_date, row.planned_km]
          );
          saved.push({ ...upsertRes.rows[0], layer_code: row.layer_code });
        }

        await recordAuditLog(client, {
          entityType: 'package',
          entityId: pkg.id,
          actorId: req.user.id,
          action: 'PLAN_UPSERTED',
          oldValue: null,
          newValue: {
            package_code: pkg.code,
            upserted_count: saved.length,
            plans: saved
          }
        });

        return saved;
      });

      res.status(200).json({
        package_id: pkg.id,
        upserted_count: upserted.length,
        plans: upserted
      });
    })
  );

  // 4. Planned vs Actual cumulative km over time + days behind per layer
  router.get(
    '/packages/:id/planned-vs-actual',
    requireAuth,
    asyncHandler(async (req, res) => {
      const pkgId = parsePackageId(req.params.id);
      const pkg = await getPackageOrThrow(pool, pkgId);

      const [dateRes, layersRes, plansRes, stretchesRes] = await Promise.all([
        pool.query('SELECT CURRENT_DATE::text AS today'),
        pool.query(
          'SELECT id, code, name, sequence_order FROM layers ORDER BY sequence_order ASC'
        ),
        pool.query(
          `SELECT
             layer_id,
             to_char(date_trunc('month', month_date), 'YYYY-MM-DD') AS month_date,
             planned_km::float8 AS planned_km
           FROM monthly_plans
           WHERE package_id = $1
           ORDER BY month_date ASC`,
          [pkg.id]
        ),
        pool.query(
          `SELECT
             layer_id,
             phys_from_m,
             phys_to_m,
             to_char(approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS approved_date,
             to_char(date_trunc('month', approved_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS approved_month
           FROM rfi_approved_stretches
           WHERE package_id = $1 AND is_revoked = FALSE
           ORDER BY approved_at ASC`,
          [pkg.id]
        )
      ]);

      const todayStr = dateRes.rows[0].today;
      const currentMonthStart = `${todayStr.slice(0, 7)}-01`;

      const plansByLayer = new Map();
      for (const row of plansRes.rows) {
        if (!plansByLayer.has(row.layer_id)) plansByLayer.set(row.layer_id, new Map());
        plansByLayer.get(row.layer_id).set(row.month_date, Number(row.planned_km));
      }

      const stretchesByLayer = new Map();
      for (const row of stretchesRes.rows) {
        if (!stretchesByLayer.has(row.layer_id)) stretchesByLayer.set(row.layer_id, []);
        stretchesByLayer.get(row.layer_id).push(row);
      }

      const layers = layersRes.rows.map((layer) => {
        const planMap = plansByLayer.get(layer.id) || new Map();
        const layerStretches = stretchesByLayer.get(layer.id) || [];

        const monthSet = new Set(planMap.keys());
        for (const s of layerStretches) {
          monthSet.add(s.approved_month);
        }
        const months = Array.from(monthSet).sort();

        let cumPlanned = 0;
        let prevCumActual = 0;
        const series = months.map((monthDate) => {
          const monthlyPlanned = Number((planMap.get(monthDate) ?? 0).toFixed(3));
          cumPlanned = Number((cumPlanned + monthlyPlanned).toFixed(3));

          const bounds = monthBoundsUtc(monthDate);
          const isFutureMonth = monthDate > currentMonthStart;

          let actualMonthly = null;
          let cumActual = null;
          if (!isFutureMonth) {
            const stretchesUpToMonth = layerStretches.filter(
              (s) => s.approved_date <= bounds.endDateStr
            );
            cumActual = totalApprovedKm(stretchesUpToMonth);
            actualMonthly = Number(Math.max(0, cumActual - prevCumActual).toFixed(3));
            prevCumActual = cumActual;
          }

          return {
            month_date: monthDate,
            month_label: bounds.label,
            planned_km: monthlyPlanned,
            cumulative_planned_km: cumPlanned,
            actual_km: actualMonthly,
            cumulative_actual_km: cumActual
          };
        });

        const currentActualKm = totalApprovedKm(layerStretches);
        const { planned_km_to_date, days_behind } = computeDaysBehind(
          series,
          currentActualKm,
          todayStr
        );

        return {
          layer_id: layer.id,
          layer_code: layer.code,
          layer_name: layer.name,
          sequence_order: layer.sequence_order,
          total_planned_km: cumPlanned,
          planned_km_to_date,
          actual_km: currentActualKm,
          days_behind,
          series
        };
      });

      res.json({ package: pkg, as_of: todayStr, layers });
    })
  );

  // 5. Stuck stretches (>30d approved without next layer started + RFIs waiting >48h)
  router.get(
    '/packages/:id/stuck-stretches',
    requireAuth,
    asyncHandler(async (req, res) => {
      const pkgId = parsePackageId(req.params.id);
      const pkg = await getPackageOrThrow(pool, pkgId);

      const [layersRes, oldApprovedRes, nextLayerOpenRes, nextLayerApprovedRes, waitingRes] =
        await Promise.all([
          pool.query(
            'SELECT id, code, name, sequence_order FROM layers ORDER BY sequence_order ASC'
          ),
          pool.query(
            `SELECT
               s.id, s.rfi_id, s.layer_id, s.phys_from_m, s.phys_to_m, s.approved_at,
               r.display_number AS rfi_display_number,
               FLOOR(EXTRACT(EPOCH FROM (NOW() - s.approved_at)) / 86400.0)::int AS days_since_approval
             FROM rfi_approved_stretches s
             JOIN rfis r ON r.id = s.rfi_id
             WHERE s.package_id = $1
               AND s.is_revoked = FALSE
               AND s.approved_at < NOW() - INTERVAL '30 days'
             ORDER BY s.approved_at ASC, s.phys_from_m ASC`,
            [pkg.id]
          ),
          pool.query(
            `SELECT layer_id, phys_from_m, phys_to_m
             FROM rfis
             WHERE package_id = $1
               AND status IN ('Draft', 'Submitted', 'Scheduled', 'Inspected')`,
            [pkg.id]
          ),
          pool.query(
            `SELECT layer_id, phys_from_m, phys_to_m
             FROM rfi_approved_stretches
             WHERE package_id = $1 AND is_revoked = FALSE`,
            [pkg.id]
          ),
          pool.query(
            `SELECT
               r.id,
               r.display_number,
               r.status,
               r.at_risk,
               r.at_risk_reason,
               r.from_m,
               r.to_m,
               r.from_section,
               r.to_section,
               r.phys_from_m,
               r.phys_to_m,
               r.submitted_at,
               r.scheduled_for,
               l.id AS layer_id,
               l.code AS layer_code,
               l.name AS layer_name,
               u.name AS assigned_engineer_name,
               ROUND((EXTRACT(EPOCH FROM (NOW() - r.submitted_at)) / 3600.0)::numeric, 1)::float8 AS waiting_hours
             FROM rfis r
             JOIN layers l ON l.id = r.layer_id
             LEFT JOIN users u ON u.id = r.assigned_engineer_id
             WHERE r.package_id = $1
               AND r.status IN ('Submitted', 'Scheduled')
               AND r.submitted_at < NOW() - INTERVAL '48 hours'
             ORDER BY waiting_hours DESC, r.id ASC`,
            [pkg.id]
          )
        ]);

      const layers = layersRes.rows;
      const coverageByLayer = new Map();
      for (const row of [...nextLayerOpenRes.rows, ...nextLayerApprovedRes.rows]) {
        if (!coverageByLayer.has(row.layer_id)) coverageByLayer.set(row.layer_id, []);
        coverageByLayer.get(row.layer_id).push({
          from_m: row.phys_from_m,
          to_m: row.phys_to_m
        });
      }

      const oldApprovedByLayer = new Map();
      for (const row of oldApprovedRes.rows) {
        if (!oldApprovedByLayer.has(row.layer_id)) oldApprovedByLayer.set(row.layer_id, []);
        oldApprovedByLayer.get(row.layer_id).push(row);
      }

      const unstartedNextLayer = [];
      for (let i = 0; i < layers.length - 1; i += 1) {
        const currentLayer = layers[i];
        const nextLayer = layers[i + 1];
        const oldStretches = oldApprovedByLayer.get(currentLayer.id) || [];
        const nextCovered = coverageByLayer.get(nextLayer.id) || [];

        for (const stretch of oldStretches) {
          const gaps = findMissingStretches(
            { from_m: stretch.phys_from_m, to_m: stretch.phys_to_m },
            nextCovered
          );
          for (const gap of gaps) {
            const startSt = physicalToStation(gap.from_m, pkg.realignment, 'start');
            const endSt = physicalToStation(gap.to_m, pkg.realignment, 'end');
            unstartedNextLayer.push({
              package_id: pkg.id,
              layer_id: currentLayer.id,
              layer_code: currentLayer.code,
              layer_name: currentLayer.name,
              next_layer_id: nextLayer.id,
              next_layer_code: nextLayer.code,
              next_layer_name: nextLayer.name,
              rfi_id: stretch.rfi_id,
              rfi_display_number: stretch.rfi_display_number,
              from_m: startSt.station_m,
              to_m: endSt.station_m,
              from_section: startSt.section,
              to_section: endSt.section,
              phys_from_m: gap.from_m,
              phys_to_m: gap.to_m,
              from_chainage: formatPhysicalChainage(gap.from_m, pkg.realignment, 'start'),
              to_chainage: formatPhysicalChainage(gap.to_m, pkg.realignment, 'end'),
              length_km: metresToKm(gap.to_m - gap.from_m),
              approved_at: stretch.approved_at,
              days_since_approval: stretch.days_since_approval
            });
          }
        }
      }

      const waitingInspection = waitingRes.rows.map((r) => ({
        ...r,
        from_chainage: formatPhysicalChainage(r.phys_from_m, pkg.realignment, 'start'),
        to_chainage: formatPhysicalChainage(r.phys_to_m, pkg.realignment, 'end'),
        length_km: metresToKm(r.phys_to_m - r.phys_from_m),
        waiting_hours: Number(r.waiting_hours)
      }));

      res.json({
        package: pkg,
        unstarted_next_layer: unstartedNextLayer,
        waiting_inspection: waitingInspection
      });
    })
  );

  return router;
}
