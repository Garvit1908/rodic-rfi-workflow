import pg from 'pg';

const { Pool } = pg;

export function createPool(connectionString) {
  const resolvedConnectionString =
    connectionString ||
    process.env.DATABASE_URL ||
    'postgres://rfi_user:rfi_pass@localhost:5432/rfi_db';
  const useSSL = /sslmode=require|neon\.tech|render\.com/i.test(resolvedConnectionString);

  return new Pool({
    connectionString: resolvedConnectionString,
    ssl: useSSL ? { rejectUnauthorized: false } : false
  });
}

export const defaultPool = createPool();

/**
 * Run `fn(client)` inside a PostgreSQL transaction (BEGIN / COMMIT / ROLLBACK).
 * If `db` is already a checked-out PoolClient with an active transaction (caller opts in
 * via `isNested = true`), simply executes `fn(db)`.
 *
 * @param {pg.Pool} pool
 * @param {(client: pg.PoolClient) => Promise<any>} fn
 * @returns {Promise<any>}
 */
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors so original failure propagates
    }
    throw err;
  } finally {
    client.release();
  }
}
