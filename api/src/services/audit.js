/**
 * Append an immutable entry to `audit_logs`.
 *
 * @param {import('pg').Pool | import('pg').PoolClient} db
 * @param {{
 *   entityType: string,
 *   entityId: number,
 *   actorId: number | null,
 *   action: string,
 *   oldValue?: unknown,
 *   newValue?: unknown
 * }} entry
 */
export async function recordAuditLog(
  db,
  { entityType, entityId, actorId, action, oldValue = null, newValue = null }
) {
  const result = await db.query(
    `INSERT INTO audit_logs (entity_type, entity_id, actor_id, action, old_value, new_value)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
     RETURNING id, entity_type, entity_id, actor_id, action, old_value, new_value, created_at`,
    [
      entityType,
      entityId,
      actorId ?? null,
      action,
      oldValue === null || oldValue === undefined ? null : JSON.stringify(oldValue),
      newValue === null || newValue === undefined ? null : JSON.stringify(newValue)
    ]
  );
  return result.rows[0];
}
