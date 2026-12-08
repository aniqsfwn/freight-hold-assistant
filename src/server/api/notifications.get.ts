import { settings } from '../settings.ts'

// What waits for the signed-in user: shown on every page after sign-in and refreshed while they work.
export default defineEventHandler(async (event) => {
  const user = await requireRole(event, ['ops', 'supervisor', 'admin'])
  if (user.role === 'admin') return { pendingForMe: 0, manualForMe: 0, overdue: 0, role: user.role }
  const mine = user.role === 'ops' ? 'AND (assigned_to IS NULL OR assigned_to = ?)' : ''
  const args: number[] = user.role === 'ops' ? [user.id] : []
  const count = (status: string, extra = '', more: string[] = []) =>
    (useDb().prepare(`SELECT count(*) AS n FROM tickets WHERE status = ? ${mine} ${extra}`).get(status, ...args, ...more) as { n: number }).n
  const cutoff = new Date(Date.now() - settings().reviewReminderMinutes * 60_000).toISOString()
  return { pendingForMe: count('pending_review'), manualForMe: count('manual'), overdue: count('pending_review', 'AND draft_ready_at <= ?', [cutoff]), role: user.role }
})
