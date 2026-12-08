import { z } from 'zod'
import { settings } from '../../settings.ts'

const query = z.object({ status: z.enum(['all', 'new', 'pending_review', 'manual', 'approved', 'sent', 'rejected', 'closed', 'overdue']).optional() })

// The ticket list: an operations executive sees their own and unassigned tickets; a supervisor sees all of them.
export default defineEventHandler(async (event) => {
  const user = await requireRole(event, ['ops', 'supervisor'])
  const { status = 'all' } = queryValid(event, query)
  const where: string[] = []
  const args: unknown[] = []
  if (user.role === 'ops') {
    where.push('(t.assigned_to IS NULL OR t.assigned_to = ?)')
    args.push(user.id)
  }
  if (status === 'overdue') {
    where.push("t.status = 'pending_review' AND t.draft_ready_at <= ?")
    args.push(new Date(Date.now() - settings().reviewReminderMinutes * 60_000).toISOString())
  }
  else if (status !== 'all') {
    where.push('t.status = ?')
    args.push(status)
  }
  const rows = useDb().prepare(`SELECT t.id, t.status, t.intent, t.job_no, t.linked, t.manual_reason, t.created_at, t.updated_at, t.draft_ready_at,
    t.assigned_to, u.name AS assignee, (SELECT written_by FROM drafts d WHERE d.ticket_id = t.id ORDER BY d.id DESC LIMIT 1) AS written_by
    FROM tickets t LEFT JOIN users u ON u.id = t.assigned_to ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.id DESC LIMIT 200`).all(...args as never[])
  const limit = settings().reviewReminderMinutes
  return { tickets: rows.map(r => ({ ...r, overdue: r.status === 'pending_review' && r.draft_ready_at
    ? (Date.now() - Date.parse(String(r.draft_ready_at))) / 60_000 > limit : false })) }
})
