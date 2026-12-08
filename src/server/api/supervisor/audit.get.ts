// The append-only audit trail, newest first. Values are masked tokens or ids, never customer personal data.
export default defineEventHandler(async (event) => {
  await requireRole(event, ['supervisor', 'admin'])
  return { audit: useDb().prepare(`SELECT a.id, a.at, a.action, a.entity, a.entity_id, a.reason, a.request_id, u.name AS actor
    FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 500`).all() }
})
