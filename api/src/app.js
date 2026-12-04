import express from 'express';
import cors from 'cors';
import { defaultPool } from './db/pool.js';
import { createRequireAuth } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { createAdminRouter } from './routes/admin.js';
import { createAuthRouter } from './routes/auth.js';
import { createDashboardRouter } from './routes/dashboard.js';
import { createRfisRouter } from './routes/rfis.js';

export function createApp({ pool = defaultPool } = {}) {
  const app = express();
  const requireAuth = createRequireAuth(pool);

  app.use(
    cors({
      origin: process.env.CORS_ORIGIN || 'http://localhost:5173',
      credentials: true
    })
  );
  app.use(express.json());
  app.use(express.text({ type: 'text/csv', limit: '2mb' }));

  app.get('/api/health', async (_req, res, next) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true, service: 'rfi-workflow-api' });
    } catch (err) {
      next(err);
    }
  });

  app.use('/api', createAuthRouter(pool, requireAuth));
  app.use('/api', createAdminRouter(pool, requireAuth));
  app.use('/api', createRfisRouter(pool, requireAuth));
  app.use('/api', createDashboardRouter(pool, requireAuth));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();
export default app;
