import express from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { withTransaction } from '../db/pool.js';
import { requireRole } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/errors.js';
import { recordAuditLog } from '../services/audit.js';
import { USER_ROLES } from '../services/stateMachine.js';
import {
  formatChainage,
  formatRealignmentMeta,
  parseChainage
} from '../utils/chainage.js';

const chainageValueSchema = z.union([z.number(), z.string().trim().min(1)]);

const createPackageSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(160),
  start_m: chainageValueSchema.optional(),
  end_m: chainageValueSchema.optional()
});

const updatePackageSchema = z
  .object({
    code: z.string().trim().min(1).max(32).optional(),
    name: z.string().trim().min(1).max(160).optional(),
    start_m: chainageValueSchema.optional(),
    end_m: chainageValueSchema.optional()
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update'
  });

const updateLayerSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    curing_hours: z.number().int().min(0).max(8760).optional(),
    sequence_order: z.number().int().min(1).max(100).optional()
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field (name, curing_hours, sequence_order) must be provided'
  });

const createUserSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(255),
  password: z.string().min(6).max(128),
  role: z.enum(USER_ROLES)
});

function formatPackageRow(row, realignmentRow = null) {
  const realignMeta = formatRealignmentMeta(row, realignmentRow);
  return {
    ...row,
    start_chainage: formatChainage(row.start_m),
    end_chainage: formatChainage(row.end_m),
    ...realignMeta
  };
}

function parseBounds(startInput, endInput, fallbackStart = 0, fallbackEnd = 20000) {
  let start_m = fallbackStart;
  let end_m = fallbackEnd;
  try {
    if (startInput !== undefined) {
      start_m = parseChainage(startInput);
    }
    if (endInput !== undefined) {
      end_m = parseChainage(endInput);
    }
  } catch (err) {
    throw new AppError(err.message, 400);
  }
  if (end_m <= start_m) {
    throw new AppError(
      `Invalid package bounds: end (${formatChainage(end_m)}) must exceed start (${formatChainage(start_m)}).`,
      400
    );
  }
  return { start_m, end_m };
}

export function createAdminRouter(pool, requireAuth) {
  const router = express.Router();

  // Reference endpoints (all authenticated roles)
  router.get(
    '/packages',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const [pkgRes, realignRes] = await Promise.all([
        pool.query(
          'SELECT id, code, name, start_m, end_m, created_at, updated_at FROM packages ORDER BY id ASC'
        ),
        pool.query(
          'SELECT id, package_id, back_station_m, ahead_station_m, note FROM package_realignments'
        )
      ]);
      const realignByPkg = new Map(realignRes.rows.map((r) => [r.package_id, r]));
      res.json({
        packages: pkgRes.rows.map((row) =>
          formatPackageRow(row, realignByPkg.get(row.id) ?? null)
        )
      });
    })
  );

  router.get(
    '/layers',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const result = await pool.query(
        'SELECT id, code, name, sequence_order, curing_hours, created_at FROM layers ORDER BY sequence_order ASC'
      );
      res.json({ layers: result.rows });
    })
  );

  router.get(
    '/engineers',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const result = await pool.query(
        "SELECT id, name, email, role FROM users WHERE role = 'engineer' ORDER BY id ASC"
      );
      res.json({ engineers: result.rows });
    })
  );

  // Admin package management
  router.post(
    '/admin/packages',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const body = createPackageSchema.parse(req.body);
      const { start_m, end_m } = parseBounds(body.start_m, body.end_m, 0, 20000);

      const created = await withTransaction(pool, async (client) => {
        const result = await client.query(
          `INSERT INTO packages (code, name, start_m, end_m)
           VALUES ($1, $2, $3, $4)
           RETURNING id, code, name, start_m, end_m, created_at, updated_at`,
          [body.code.toUpperCase(), body.name, start_m, end_m]
        );
        const pkg = result.rows[0];

        await recordAuditLog(client, {
          entityType: 'package',
          entityId: pkg.id,
          actorId: req.user.id,
          action: 'PACKAGE_CREATED',
          oldValue: null,
          newValue: {
            code: pkg.code,
            name: pkg.name,
            start_m: pkg.start_m,
            end_m: pkg.end_m
          }
        });
        return pkg;
      });

      res.status(201).json({ package: formatPackageRow(created, null) });
    })
  );

  router.patch(
    '/admin/packages/:id',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const pkgId = Number(req.params.id);
      if (!Number.isInteger(pkgId) || pkgId <= 0) {
        throw new AppError('Invalid package id', 400);
      }
      const body = updatePackageSchema.parse(req.body);

      const { updated, realignment } = await withTransaction(pool, async (client) => {
        const existingRes = await client.query(
          'SELECT id, code, name, start_m, end_m FROM packages WHERE id = $1 FOR UPDATE',
          [pkgId]
        );
        if (existingRes.rowCount === 0) {
          throw new AppError('Package not found', 404);
        }
        const existing = existingRes.rows[0];

        const { start_m, end_m } = parseBounds(
          body.start_m,
          body.end_m,
          existing.start_m,
          existing.end_m
        );
        const nextCode = body.code ? body.code.toUpperCase() : existing.code;
        const nextName = body.name ?? existing.name;

        const updateRes = await client.query(
          `UPDATE packages
           SET code = $1, name = $2, start_m = $3, end_m = $4
           WHERE id = $5
           RETURNING id, code, name, start_m, end_m, created_at, updated_at`,
          [nextCode, nextName, start_m, end_m, pkgId]
        );
        const pkg = updateRes.rows[0];

        const realignRes = await client.query(
          'SELECT id, package_id, back_station_m, ahead_station_m, note FROM package_realignments WHERE package_id = $1',
          [pkgId]
        );

        await recordAuditLog(client, {
          entityType: 'package',
          entityId: pkg.id,
          actorId: req.user.id,
          action: 'PACKAGE_UPDATED',
          oldValue: {
            code: existing.code,
            name: existing.name,
            start_m: existing.start_m,
            end_m: existing.end_m
          },
          newValue: {
            code: pkg.code,
            name: pkg.name,
            start_m: pkg.start_m,
            end_m: pkg.end_m
          }
        });

        return { updated: pkg, realignment: realignRes.rows[0] ?? null };
      });

      res.json({ package: formatPackageRow(updated, realignment) });
    })
  );

  // Admin layer management
  router.patch(
    '/admin/layers/:id',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const layerId = Number(req.params.id);
      if (!Number.isInteger(layerId) || layerId <= 0) {
        throw new AppError('Invalid layer id', 400);
      }
      const body = updateLayerSchema.parse(req.body);

      const updated = await withTransaction(pool, async (client) => {
        const existingRes = await client.query(
          'SELECT id, code, name, sequence_order, curing_hours FROM layers WHERE id = $1 FOR UPDATE',
          [layerId]
        );
        if (existingRes.rowCount === 0) {
          throw new AppError('Layer not found', 404);
        }
        const existing = existingRes.rows[0];

        const nextName = body.name ?? existing.name;
        const nextCuringHours = body.curing_hours ?? existing.curing_hours;
        const nextOrder = body.sequence_order ?? existing.sequence_order;

        const updateRes = await client.query(
          `UPDATE layers
           SET name = $1, curing_hours = $2, sequence_order = $3
           WHERE id = $4
           RETURNING id, code, name, sequence_order, curing_hours, created_at`,
          [nextName, nextCuringHours, nextOrder, layerId]
        );
        const layer = updateRes.rows[0];

        await recordAuditLog(client, {
          entityType: 'layer',
          entityId: layer.id,
          actorId: req.user.id,
          action: 'LAYER_UPDATED',
          oldValue: {
            name: existing.name,
            curing_hours: existing.curing_hours,
            sequence_order: existing.sequence_order
          },
          newValue: {
            name: layer.name,
            curing_hours: layer.curing_hours,
            sequence_order: layer.sequence_order
          }
        });

        return layer;
      });

      res.json({ layer: updated });
    })
  );

  // Admin user management
  router.get(
    '/admin/users',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (_req, res) => {
      const result = await pool.query(
        'SELECT id, name, email, role, created_at, updated_at FROM users ORDER BY id ASC'
      );
      res.json({ users: result.rows });
    })
  );

  router.post(
    '/admin/users',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const body = createUserSchema.parse(req.body);
      const normalizedEmail = body.email.toLowerCase();
      const passwordHash = await bcrypt.hash(body.password, 10);

      const created = await withTransaction(pool, async (client) => {
        const result = await client.query(
          `INSERT INTO users (name, email, password_hash, role)
           VALUES ($1, $2, $3, $4)
           RETURNING id, name, email, role, created_at, updated_at`,
          [body.name, normalizedEmail, passwordHash, body.role]
        );
        const user = result.rows[0];

        await recordAuditLog(client, {
          entityType: 'user',
          entityId: user.id,
          actorId: req.user.id,
          action: 'USER_CREATED',
          oldValue: null,
          newValue: {
            name: user.name,
            email: user.email,
            role: user.role
          }
        });

        return user;
      });

      res.status(201).json({ user: created });
    })
  );

  return router;
}
