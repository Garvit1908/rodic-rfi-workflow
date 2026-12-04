import jwt from 'jsonwebtoken';
import { AppError } from './errors.js';

const JWT_ALGORITHM = 'HS256';
const JWT_EXPIRES_IN = '8h';

function getJwtSecret() {
  return process.env.JWT_SECRET || 'dev_jwt_secret_change_in_prod';
}

export function signAuthToken(user) {
  return jwt.sign(
    {
      sub: String(user.id),
      email: user.email,
      role: user.role
    },
    getJwtSecret(),
    {
      algorithm: JWT_ALGORITHM,
      expiresIn: JWT_EXPIRES_IN
    }
  );
}

export function verifyAuthToken(token) {
  return jwt.verify(token, getJwtSecret(), {
    algorithms: [JWT_ALGORITHM]
  });
}

export function createRequireAuth(pool) {
  return async (req, _res, next) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw new AppError('Authentication token required', 401);
      }

      const token = authHeader.slice('Bearer '.length).trim();
      if (!token) {
        throw new AppError('Authentication token required', 401);
      }

      let decoded;
      try {
        decoded = verifyAuthToken(token);
      } catch {
        throw new AppError('Invalid or expired authentication token', 401);
      }

      const userId = Number(decoded.sub);
      if (!Number.isInteger(userId) || userId <= 0) {
        throw new AppError('Invalid token subject', 401);
      }

      const result = await pool.query(
        'SELECT id, name, email, role FROM users WHERE id = $1',
        [userId]
      );

      if (result.rowCount === 0) {
        throw new AppError('Authenticated user no longer exists', 401);
      }

      req.user = result.rows[0];
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required', 401));
    }
    if (!roles.includes(req.user.role)) {
      return next(
        new AppError(
          `Forbidden: role "${req.user.role}" cannot perform this action. Required role: ${roles.join(' or ')}.`,
          403
        )
      );
    }
    return next();
  };
}
