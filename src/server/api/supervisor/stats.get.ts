import { CAUSES } from '../../evidence/causes.ts'

// For supervisors: how fast drafts are reviewed and replies sent, drafts versus manual hand-overs, edits, and the most
// common causes of holds across all jobs and across customer questions.
export default defineEventHandler(async (event) => {
  await requireRole(event, ['supervisor'])
  const db = useDb()
  const minutes = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 60_000
  const sent = db.prepare(`SELECT t.created_at, t.draft_ready_at, d.at AS decided_at, o.sent_at FROM tickets t JOIN decisions d ON d.ticket_id = t.id
    AND d.action IN ('approve', 'edit', 'manual_reply') JOIN outbox o ON o.ticket_id = t.id WHERE o.state = 'sent'`).all() as Record<string, string>[]
  const median = (xs: number[]) => {
    if (!xs.length) return null
    const s = [...xs].sort((a, b) => a - b)
    return Math.round(s[Math.floor(s.length / 2)]! * 10) / 10
  }
  const byStatus = db.prepare('SELECT status, count(*) AS n FROM tickets GROUP BY status').all()
  const decisions = db.prepare('SELECT action, count(*) AS n FROM decisions GROUP BY action').all()
  const writers = db.prepare(`SELECT written_by, count(*) AS n FROM drafts GROUP BY written_by`).all()
  const ticketCauses = db.prepare(`SELECT e.cause, count(DISTINCT t.id) AS n FROM tickets t JOIN events e ON e.job_no = t.job_no
    WHERE e.cause IS NOT NULL GROUP BY e.cause ORDER BY n DESC`).all() as { cause: string, n: number }[]
  const jobCauses = db.prepare(`SELECT cause, count(DISTINCT job_no) AS n FROM events WHERE cause IS NOT NULL GROUP BY cause ORDER BY n DESC`).all() as { cause: string, n: number }[]
  const label = (c: string) => CAUSES[c as keyof typeof CAUSES]?.label ?? c
  return {
    responseMinutes: {
      toDraft: median(sent.filter(r => r.draft_ready_at).map(r => minutes(r.created_at!, r.draft_ready_at!))),
      toDecision: median(sent.map(r => minutes(r.draft_ready_at ?? r.created_at!, r.decided_at!))),
      toSent: median(sent.map(r => minutes(r.created_at!, r.sent_at!))),
      replies: sent.length,
    },
    byStatus, decisions, writers,
    commonCausesInQuestions: ticketCauses.map(c => ({ ...c, label: label(c.cause) })),
    commonCausesInJobs: jobCauses.map(c => ({ ...c, label: label(c.cause) })),
    aiCalls: db.prepare(`SELECT purpose, model, prompt_version, count(*) AS calls, sum(valid) AS valid, sum(input_tokens) AS input_tokens,
      sum(output_tokens) AS output_tokens, round(sum(cast(cost_usd AS REAL)), 6) AS cost_usd FROM ai_calls GROUP BY purpose, model, prompt_version`).all(),
  }
})
