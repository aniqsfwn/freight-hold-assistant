import type { DatabaseSync } from 'node:sqlite'
import { fill, loadPrompt, recordCall, spentToday, withRetry, type ChatModel } from '../ai/models.ts'
import { search, type Hit } from '../kb/search.ts'
import type { Masker } from '../privacy/mask.ts'
import type { SessionUser } from './accounts.ts'

// The staff chatbot: procedures and closed cases with citations, and tickets within the user's role. It only reads.

export const CHAT_PROMPT = 'chat_v2'
export const NO_MATCH = 'No matching procedure or case.'

export interface Citation { id: string, kind: 'procedure' | 'case', document: string, section: string, page: number, link: string, quality?: string, notes?: string[], text: string }
export interface ChatAnswer { answer: string, citations: Citation[], tickets: TicketLine[], writtenBy: 'ai' | 'search' | 'rules', notes: string[] }
interface TicketLine { id: number, status: string, intent: string | null, job: string | null, handler: string, waitingMinutes: number | null, overdue: boolean }

const ABOUT_TICKETS = /\bticket|overdue|pending|waiting|who is handling|assigned|my queue|status of #?\d+|tiket/i

/** Tickets the user may see: a supervisor all, an operations executive their own and unassigned ones, an administrator none. */
export function visibleTickets(db: DatabaseSync, user: SessionUser, reminderMinutes: number): TicketLine[] {
  if (user.role === 'admin') return []
  const rows = db.prepare(`SELECT id, status, intent, job_no, assigned_to, draft_ready_at, created_at FROM tickets
    WHERE status NOT IN ('closed') ${user.role === 'ops' ? 'AND (assigned_to IS NULL OR assigned_to = ?)' : ''} ORDER BY id DESC LIMIT 40`)
    .all(...(user.role === 'ops' ? [user.id] : [])) as Record<string, string | number | null>[]
  return rows.map((r) => {
    const waiting = r.status === 'pending_review' && r.draft_ready_at ? Math.round((Date.now() - Date.parse(String(r.draft_ready_at))) / 60_000) : null
    // Staff names are not sent to the model: the handler is a token the page turns back into a name.
    return { id: Number(r.id), status: String(r.status), intent: (r.intent as string | null) ?? null, job: (r.job_no as string | null) ?? null,
      handler: r.assigned_to === null ? 'unassigned' : r.assigned_to === user.id ? 'you' : `[USER_${r.assigned_to}]`, waitingMinutes: waiting,
      overdue: waiting !== null && waiting > reminderMinutes }
  })
}

function citationsOf(hits: Hit[]): Citation[] {
  let p = 0
  let c = 0
  return hits.map(h => ({ id: h.kind === 'procedure' ? `P${++p}` : `C${++c}`, kind: h.kind, document: h.kind === 'procedure' ? `${h.code} v${h.version}` : h.code,
    section: h.section, page: h.page, link: h.link, quality: h.quality, notes: h.notes, text: h.text }))
}

export async function askChatbot(db: DatabaseSync, user: SessionUser, question: string, deps: { model: ChatModel | null, masker: Masker, promptDir: string,
  reminderMinutes: number, dailyCapUsd: number, search: { localLlmUrl: string, embeddingModel: string } }): Promise<ChatAnswer> {
  const masked = deps.masker.mask(question).text
  const wantsTickets = ABOUT_TICKETS.test(masked)
  const tickets = wantsTickets ? visibleTickets(db, user, deps.reminderMinutes) : []
  const notes: string[] = []
  if (wantsTickets && user.role === 'admin') notes.push('Administrators do not see tickets.')
  // Procedures and cases are searched apart: the many short case notes would otherwise crowd out the procedure that answers.
  const [procedures, cases] = await Promise.all([search(db, masked, { kinds: ['procedure'], limit: 4, settings: deps.search }),
    search(db, masked, { kinds: ['case'], limit: 2, settings: deps.search })])
  for (const n of new Set([procedures.note, cases.note])) if (n) notes.push(n)
  const citations = citationsOf([...procedures.hits, ...cases.hits])
  if (!citations.length && !tickets.length) return { answer: NO_MATCH, citations: [], tickets: [], writtenBy: 'rules', notes }
  const fallback = (why: string): ChatAnswer => ({
    answer: citations.length ? `The AI answer is not available (${why}). The closest extracts are listed below.` : `${tickets.length} ticket(s) you may see are listed below.`,
    citations, tickets, writtenBy: 'search', notes: [...notes, why] })
  if (!deps.model) return fallback('no cloud model key is set')
  if (spentToday(db) >= deps.dailyCapUsd) return fallback("today's AI spending limit is reached")
  const prompt = loadPrompt(deps.promptDir, CHAT_PROMPT)
  const payload = {
    procedures: citations.filter(c => c.kind === 'procedure').map(c => ({ id: c.id, document: c.document, section: c.section, page: c.page, text: c.text })),
    cases: citations.filter(c => c.kind === 'case').map(c => ({ id: c.id, case: c.document, section: c.section, text: c.text, quality: c.quality, notes: c.notes })),
    tickets: tickets.slice(0, 25),
  }
  const input = fill(prompt.user, { role: user.role === 'ops' ? 'operations executive' : user.role, question: masked.slice(0, 600), payload })
  const started = performance.now()
  try {
    const reply = await withRetry(() => deps.model!.complete(prompt.system, input, true), 40_000, 25_000)
    let data: { answer?: unknown, sources?: unknown } = {}
    const problems: string[] = []
    try {
      data = JSON.parse(reply.text)
    }
    catch {
      problems.push('not JSON')
    }
    const answer = typeof data.answer === 'string' ? data.answer.trim() : ''
    const ids = new Set(citations.map(c => c.id))
    const cited = [...answer.matchAll(/\[([PC]\d+)\]/g)].map(m => m[1]!)
    // Only extract ids are checked here; ticket numbers may be listed as sources too.
    const unknown = [...new Set([...cited, ...(Array.isArray(data.sources) ? data.sources.map(String) : [])])].filter(id => /^[PC]\d+$/.test(id) && !ids.has(id))
    if (!answer) problems.push('empty answer')
    if (unknown.length) problems.push(`cites unknown extracts ${unknown.join(', ')}`)
    if (Object.keys(deps.masker.mask(answer.replace(/\[USER_\d+\]/g, '')).counts).length) problems.push('contains personal data')
    recordCall(db, { purpose: 'chat', ref: null, userId: user.id, promptVersion: prompt.version, model: deps.model.name, local: false, input, reply,
      valid: !problems.length, writtenBy: problems.length ? 'search' : 'ai', problems, seconds: Math.round(performance.now() - started) / 1000 })
    if (problems.length) return fallback(`the AI answer failed the checks: ${problems.join('; ')}`)
    const used = new Set(cited)
    return { answer, citations: citations.filter(c => used.has(c.id)), tickets, writtenBy: 'ai', notes }
  }
  catch (error) {
    recordCall(db, { purpose: 'chat', ref: null, userId: user.id, promptVersion: prompt.version, model: deps.model.name, local: false, input, valid: false,
      writtenBy: 'search', problems: [(error as Error).message], seconds: Math.round(performance.now() - started) / 1000 })
    return fallback('the AI did not answer in time')
  }
}
