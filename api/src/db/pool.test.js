import { describe, expect, it } from 'vitest';
import { createPool } from './pool.js';

describe('createPool SSL configuration', () => {
  it.each([
    'postgres://user:pass@db.example.com/app?sslmode=require',
    'postgres://user:pass@ep.example.neon.tech/app',
    'postgres://user:pass@db.example.render.com/app'
  ])('enables SSL for %s', async (connectionString) => {
    const pool = createPool(connectionString);
    expect(pool.options.ssl).toEqual({ rejectUnauthorized: false });
    await pool.end();
  });

  it('disables SSL for local Docker Postgres', async () => {
    const pool = createPool('postgres://rfi_user:rfi_pass@localhost:5432/rfi_db');
    expect(pool.options.ssl).toBe(false);
    await pool.end();
  });
});
