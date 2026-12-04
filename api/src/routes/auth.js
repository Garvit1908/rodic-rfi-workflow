import express from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { signAuthToken } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/errors.js';

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1)
});

export function createAuthRouter(pool, requireAuth) {
  const router = express.Router();

  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const { email, password } = loginSchema.parse(req.body);
      const normalizedEmail = email.toLowerCase();

      const result = await pool.query(
        'SELECT id, name, email, password_hash, role FROM users WHERE LOWER(email) = $1',
        [normalizedEmail]
      );

      if (result.rowCount === 0) {
        throw new AppError('Invalid email or password', 401);
      }

      const row = result.rows[0];
      const passwordMatches = await bcrypt.compare(password, row.password_hash);
      if (!passwordMatches) {
        throw new AppError('Invalid email or password', 401);
      }

      const user = {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role
      };
      const token = signAuthToken(user);

      res.json({ token, user });
    })
  );

  router.get(
    '/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      res.json(req.user);
    })
  );

  return router;
}
