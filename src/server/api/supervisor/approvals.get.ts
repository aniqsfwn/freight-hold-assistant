// Who approved, edited, rejected or reassigned what, and when (the reply text stays on the ticket).
export default defineEventHandler(async (event) => {
  await requireRole(event, ['supervisor'])
  return { decisions: useDb().prepare(`SELECT d.id, d.ticket_id, d.action, d.changed, d.reason, d.at, u.name AS user_name, u.role,
    t.job_no, t.status FROM decisions d JOIN users u ON u.id = d.user_id JOIN tickets t ON t.id = d.ticket_id ORDER BY d.id DESC LIMIT 300`).all() }
})
