import { AppError } from '../middleware/errors.js';
import {
  formatPhysicalRange,
  getPackagePhysicalBounds,
  resolveRangeWithRealignment
} from '../utils/chainage.js';
import {
  ChainageValidationError,
  assertLowerLayerApproved,
  assertNoOverlaps,
  isGapFillBetweenApproved,
  validateRangeWithinPackage
} from './chainageIntervals.js';

const MIN_RFI_LENGTH_M = 100;

/**
 * Validate package bounds (with realignment physical distances), lower-layer approval
 * coverage, Variant A curing time, same-layer overlap rules, and Variant D minimum
 * length (100 m with bounded gap-fill exception) inside an active transaction.
 *
 * @param {import('pg').PoolClient} client
 * @param {{
 *   packageId: number,
 *   layerId: number,
 *   fromM: number | string,
 *   toM: number | string,
 *   fromSection?: number | null,
 *   toSection?: number | null,
 *   excludeRfiId?: number | null
 * }} params
 */
export async function validateRfiEligibility(
  client,
  {
    packageId,
    layerId,
    fromM,
    toM,
    fromSection = null,
    toSection = null,
    excludeRfiId = null
  }
) {
  // Serialize same-package, same-layer validations and numbering inside this transaction
  await client.query('SELECT pg_advisory_xact_lock($1, $2)', [packageId, layerId]);

  const pkgRes = await client.query(
    'SELECT id, code, name, start_m, end_m FROM packages WHERE id = $1',
    [packageId]
  );
  if (pkgRes.rowCount === 0) {
    throw new AppError('Package not found', 404);
  }
  const pkg = pkgRes.rows[0];

  const realignRes = await client.query(
    'SELECT id, package_id, back_station_m, ahead_station_m, note FROM package_realignments WHERE package_id = $1',
    [pkg.id]
  );
  const realignment = realignRes.rows[0] ?? null;

  const layerRes = await client.query(
    'SELECT id, code, name, sequence_order, curing_hours FROM layers WHERE id = $1',
    [layerId]
  );
  if (layerRes.rowCount === 0) {
    throw new AppError('Layer not found', 404);
  }
  const layer = layerRes.rows[0];

  // Resolve station + section into monotonic physical coordinates
  let resolved;
  try {
    resolved = resolveRangeWithRealignment(
      {
        from_m: fromM,
        to_m: toM,
        from_section: fromSection,
        to_section: toSection
      },
      realignment
    );
  } catch (err) {
    throw new ChainageValidationError(err.message, {
      statusCode: 400,
      code: 'INVALID_CHAINAGE'
    });
  }

  const { from_m, to_m, from_section, to_section, phys_from_m, phys_to_m } = resolved;
  const bounds = getPackagePhysicalBounds(pkg, realignment);

  // (a) Package physical bounds validation
  validateRangeWithinPackage(
    phys_from_m,
    phys_to_m,
    bounds.phys_start_m,
    bounds.phys_end_m,
    realignment
  );

  // (b) & (c) Lower-layer active approved coverage + Variant A curing time
  if (layer.sequence_order > 1) {
    const lowerLayerRes = await client.query(
      `SELECT id, code, name, sequence_order, curing_hours
       FROM layers
       WHERE sequence_order < $1
       ORDER BY sequence_order DESC
       LIMIT 1`,
      [layer.sequence_order]
    );

    if (lowerLayerRes.rowCount > 0) {
      const lowerLayer = lowerLayerRes.rows[0];

      const lowerApprovedRes = await client.query(
        `SELECT
           id,
           rfi_id,
           phys_from_m,
           phys_to_m,
           approved_at,
           EXTRACT(EPOCH FROM ((approved_at + ($3 * INTERVAL '1 hour')) - NOW())) AS remaining_curing_seconds
         FROM rfi_approved_stretches
         WHERE package_id = $1
           AND layer_id = $2
           AND is_revoked = FALSE
         ORDER BY phys_from_m ASC, phys_to_m ASC`,
        [pkg.id, lowerLayer.id, lowerLayer.curing_hours]
      );

      assertLowerLayerApproved(
        { from_m: phys_from_m, to_m: phys_to_m },
        lowerApprovedRes.rows,
        lowerLayer.name,
        realignment
      );

      if (lowerLayer.curing_hours > 0) {
        const uncured = [];
        for (const stretch of lowerApprovedRes.rows) {
          const overlapFrom = Math.max(phys_from_m, stretch.phys_from_m);
          const overlapTo = Math.min(phys_to_m, stretch.phys_to_m);
          const remainingSec = Number(stretch.remaining_curing_seconds);

          if (overlapFrom < overlapTo && remainingSec > 0) {
            const remainingHours = Number((remainingSec / 3600).toFixed(1));
            uncured.push({
              from_m: overlapFrom,
              to_m: overlapTo,
              range: formatPhysicalRange(overlapFrom, overlapTo, realignment),
              approved_at: stretch.approved_at,
              curing_hours: lowerLayer.curing_hours,
              remaining_hours: remainingHours
            });
          }
        }

        if (uncured.length > 0) {
          const first = uncured[0];
          const detailsText = uncured
            .map((u) => `${u.range} (${u.remaining_hours}h remaining)`)
            .join(', ');
          throw new ChainageValidationError(
            `Curing time not complete for ${lowerLayer.name} on ${detailsText}. Requires ${lowerLayer.curing_hours}h curing wait (${first.remaining_hours}h remaining).`,
            {
              statusCode: 400,
              code: 'CURING_TIME_NOT_COMPLETE',
              details: {
                layer: lowerLayer.name,
                curing_hours: lowerLayer.curing_hours,
                uncured_stretches: uncured
              }
            }
          );
        }
      }
    }
  }

  // (d) Same-layer overlap rule: check ONLY open RFIs + active (non-revoked) approved stretches
  const openRfisRes = await client.query(
    `SELECT id AS rfi_id, display_number, status, phys_from_m, phys_to_m
     FROM rfis
     WHERE package_id = $1
       AND layer_id = $2
       AND status IN ('Draft', 'Submitted', 'Scheduled', 'Inspected')
       AND ($3::int IS NULL OR id <> $3)`,
    [pkg.id, layer.id, excludeRfiId]
  );

  const approvedStretchesRes = await client.query(
    `SELECT s.rfi_id, r.display_number, 'Approved' AS status, s.phys_from_m, s.phys_to_m
     FROM rfi_approved_stretches s
     JOIN rfis r ON r.id = s.rfi_id
     WHERE s.package_id = $1
       AND s.layer_id = $2
       AND s.is_revoked = FALSE
       AND ($3::int IS NULL OR s.rfi_id <> $3)`,
    [pkg.id, layer.id, excludeRfiId]
  );

  assertNoOverlaps(
    { from_m: phys_from_m, to_m: phys_to_m },
    [...openRfisRes.rows, ...approvedStretchesRes.rows],
    { excludeRfiId, realignment }
  );

  // (e) Variant D: Minimum 100 m length unless filling a gap < 100 m bounded by approved stretches
  const lengthM = phys_to_m - phys_from_m;
  if (lengthM < MIN_RFI_LENGTH_M) {
    const fillsBoundedGap = isGapFillBetweenApproved(
      { from_m: phys_from_m, to_m: phys_to_m },
      approvedStretchesRes.rows,
      MIN_RFI_LENGTH_M
    );
    if (!fillsBoundedGap) {
      throw new ChainageValidationError(
        `RFI length must be at least 100 m (got ${lengthM} m), unless filling a gap shorter than 100 m between approved stretches.`,
        {
          statusCode: 400,
          code: 'MIN_LENGTH_NOT_MET',
          details: {
            length_m: lengthM,
            minimum_length_m: MIN_RFI_LENGTH_M,
            phys_from_m,
            phys_to_m
          }
        }
      );
    }
  }

  return {
    pkg,
    realignment,
    layer,
    from_m,
    to_m,
    from_section,
    to_section,
    phys_from_m,
    phys_to_m
  };
}
