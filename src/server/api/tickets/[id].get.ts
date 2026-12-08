import { audit } from '../../db/audit.ts'
import { analyseJob } from '../../evidence/analyse.ts'
import { similarCases } from '../../kb/search.ts'
import { reveal } from '../../privacy/mask.ts'
import { canSee } from '../../services/tickets.ts'
import { screenVault } from '../../services/runtime.ts'
import { settings } from '../../settings.ts'

// One ticket with everything the reviewer needs: the message, the draft and its sources, the shipment evidence,
// similar closed cases (as history only) and every decision so far. Names are shown to staff, never to the model.
export default defineEventHandler(async (event) => {
  const user = await requireRole(event, ['ops', 'supervisor'])
  const db = useDb()
  const id = idParam(event)
  const t = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id) as Record<string, unknown> | undefined
  if (!t) throw createError({ statusCode: 404, statusMessage: 'No such ticket.' })
  if (!canSee(user, t)) throw createError({ statusCode: 403, statusMessage: 'This ticket is assigned to someone else.' })
  const v = screenVault()
  const s = settings()
  const draft = db.prepare('SELECT * FROM drafts WHERE ticket_id = ? ORDER BY id DESC LIMIT 1').get(id) as Record<string, string> | undefined
  const analysis = t.job_no ? analyseJob(db, String(t.job_no), { exportDir: s.exportDir, today: s.today }) : null
  // Past cases with the same cause and direction: shown as history, never as a rule or as evidence.
  const similar = analysis?.primaryCause ? similarCases(db, analysis.primaryCause.cause, analysis.direction) : []
  const party = t.party_id ? db.prepare('SELECT id, name_token FROM parties WHERE id = ?').get(String(t.party_id)) as { id: string, name_token: string } | undefined : undefined
  audit(db, { actorId: user.id, action: 'ticket_viewed', entity: 'ticket', entityId: String(id), requestId: requestIdOf(event) })
  return toPlain({
    ticket: { ...t, message: reveal(String(t.message), v), messageMasked: t.message },
    customer: party ? { id: party.id, name: v.reveal(party.name_token) } : null,
    draft: draft ? { ...draft, sources: JSON.parse(String(draft.sources)), answer: draft.answer ? JSON.parse(draft.answer) : null } : null,
    analysis, similarCases: similar,
    decisions: db.prepare('SELECT d.*, u.name AS user_name, u.role AS user_role FROM decisions d JOIN users u ON u.id = d.user_id WHERE ticket_id = ? ORDER BY d.id').all(id),
    outbox: db.prepare('SELECT state, attempts, error, created_at, sent_at, telegram_message_id FROM outbox WHERE ticket_id = ?').get(id) ?? null,
    reminder: db.prepare('SELECT sent_at, recipients FROM reminders WHERE ticket_id = ?').get(id) ?? null,
    staff: user.role === 'supervisor' ? db.prepare("SELECT id, name, role FROM users WHERE active = 1 AND role IN ('ops', 'supervisor') ORDER BY name").all() : [],
  })
})
