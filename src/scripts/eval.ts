// The evaluation: runs the test sets in ../evaluation and writes evaluation/results/<run>.json.
// Usage: npm run eval [-- --skip-messages]   (messages run the full pipeline: local model, cloud model, checks)
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Decimal from 'decimal.js'
import { CloudModel, LocalModel } from '../server/ai/models.ts'
import { openDb } from '../server/db/db.ts'
import { analyseJob } from '../server/evidence/analyse.ts'
import { keywordSearch, search, type Hit } from '../server/kb/search.ts'
import { buildMasker } from '../server/privacy/directory.ts'
import { DbVault } from '../server/privacy/vault.ts'
import { claimInbound, finishInbound, linkChat, processInbound, storeUpdates } from '../server/services/tickets.ts'
import { settings } from '../server/settings.ts'

const s = settings()
const evalDir = join(process.cwd(), '..', 'evaluation')
const db = openDb(s.dbPath)
const out: Record<string, unknown> = { at: new Date().toISOString(), model: s.llmModel, localModel: s.localLlmModel, embeddingModel: s.embeddingModel }
const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : null)

// ---- 1. D&D: against the job system's billed lines and the carriers' own D&D invoices (independent ground truth) ----
{
  const jobs = (db.prepare('SELECT job_no FROM jobs ORDER BY job_no').all() as { job_no: string }[]).map(r => r.job_no)
  let billedOk = 0, billedJobs = 0, invoices = 0, invoicesOk = 0
  const misses: string[] = []
  for (const j of jobs) {
    const a = analyseJob(db, j, { exportDir: s.exportDir, today: s.today })!
    const billed = a.charges.billed.filter(b => b.code !== 'CRD').reduce((t, b) => t.plus(b.amount), new Decimal(0))
    if (!billed.isZero() || !new Decimal(a.charges.total).isZero()) {
      billedJobs++
      if (billed.equals(a.charges.total)) billedOk++
      else misses.push(`${j}: calculated ${a.charges.total}, billed ${billed.toFixed(2)}${a.missing.length ? ` (${a.missing[0]})` : ''}`)
    }
    for (const inv of a.charges.carrierInvoices) {
      invoices++
      const amount = inv.summary.match(/RM ([\d.]+)/)?.[1]
      const days = Number(inv.summary.match(/(\d+) chargeable/)?.[1])
      const dd = a.charges.lines.filter(l => l.kind === 'import_dd')
      const perBox = dd.find(l => l.chargeableDays === days)
      if (amount && dd.reduce((t, l) => t.plus(l.amount), new Decimal(0)).equals(amount) && perBox) invoicesOk++
    }
  }
  out.dd = { jobsWithCharges: billedJobs, amountMatchesBilled: billedOk, accuracy: pct(billedOk, billedJobs), carrierInvoices: invoices,
    invoiceDaysAndAmountMatch: invoicesOk, invoiceAccuracy: pct(invoicesOk, invoices), misses }
}

// ---- 2. Cause, evidence, party and "not enough evidence", on held-out jobs labelled by hand ----
{
  const labels = JSON.parse(readFileSync(join(evalDir, 'cause_labels.json'), 'utf8')) as { jobs: { job: string, cause: string | null, party?: string, note?: string }[] }
  const rows = labels.jobs.map((l) => {
    const a = analyseJob(db, l.job, { exportDir: s.exportDir, today: s.today })!
    const got = a.primaryCause?.cause ?? null
    const insufficient = !a.primaryCause || a.primaryCause.strength === 'remark'
    const correct = l.cause === null ? insufficient : got === l.cause
    const evidenceOk = l.cause === null ? true : Boolean(a.primaryCause?.evidence.some(e => e.kind === 'email' || e.kind === 'document' || e.kind === 'export'))
    const partyOk = !l.party || a.primaryCause?.responsible.toLowerCase().includes(l.party.toLowerCase())
    const ordered = a.timeline.every((e, i) => i === 0 || a.timeline[i - 1]!.at <= e.at)
    return { job: l.job, expected: l.cause, got, strength: a.primaryCause?.strength ?? null, correct, evidenceOk, partyOk, ordered }
  })
  const withCause = rows.filter(r => r.expected !== null)
  out.cause = { jobs: rows.length, correct: rows.filter(r => r.correct).length, accuracy: pct(rows.filter(r => r.correct).length, rows.length),
    evidenceCited: pct(withCause.filter(r => r.evidenceOk).length, withCause.length), partyCorrect: pct(withCause.filter(r => r.partyOk).length, withCause.length),
    timelineOrdered: pct(rows.filter(r => r.ordered).length, rows.length),
    notEnoughEvidenceCorrect: `${rows.filter(r => r.expected === null && r.correct).length}/${rows.filter(r => r.expected === null).length}`,
    errors: rows.filter(r => !r.correct) }
}

// ---- 3. Mismatches: the jobs whose emails ("B/L details do not match the invoice") or tracker remarks report one ----
{
  const expected = new Set((db.prepare(`SELECT DISTINCT l.job_no FROM email_links l JOIN emails e ON e.id = l.email_id WHERE e.category = 'doc_mismatch'
    UNION SELECT job_no FROM tracker_rows WHERE remarks LIKE '%mismatch%'`).all() as { job_no: string }[]).map(r => r.job_no))
  const found = new Set((db.prepare("SELECT DISTINCT job_no FROM mismatches WHERE field NOT LIKE '%(uncertain)'").all() as { job_no: string }[]).map(r => r.job_no))
  const withDocs = new Set((db.prepare("SELECT DISTINCT job_no FROM documents WHERE readable = 1 AND doc_type IN ('bl', 'packing_list', 'invoice') AND job_no IS NOT NULL").all() as { job_no: string }[]).map(r => r.job_no))
  const tp = [...found].filter(j => expected.has(j))
  const fp = [...found].filter(j => !expected.has(j))
  const fn = [...expected].filter(j => !found.has(j))
  out.mismatches = { reportedByMessages: expected.size, found: found.size, truePositives: tp.length, precision: pct(tp.length, found.size), recall: pct(tp.length, expected.size),
    recallWhereDocumentsExist: pct(tp.length, [...expected].filter(j => withDocs.has(j)).length), falsePositives: fp, missed: fn.map(j => `${j}${withDocs.has(j) ? '' : ' (no readable B/L, invoice or packing list)'}`),
    uncertain: (db.prepare("SELECT count(*) AS n FROM mismatches WHERE field LIKE '%(uncertain)'").get() as { n: number }).n }
}

// ---- 4. Search: meaning + keyword (hybrid) against plain keyword search ----
{
  const set = JSON.parse(readFileSync(join(evalDir, 'rag_questions.json'), 'utf8')) as { questions: { id: string, q: string, kinds: ('procedure' | 'case')[], expect?: string[], expectCase?: string, fresh?: boolean }[] }
  const right = (h: Hit, q: typeof set.questions[number]) => q.expectCase ? new RegExp(q.expectCase, 'i').test(h.text) && h.kind === 'case'
    : (q.expect ?? []).some(e => { const [code, sec] = e.split(' '); return h.code === code && (h.section === sec || h.section.startsWith(`${sec}.`)) })
  const score = async (mode: 'hybrid' | 'keyword') => {
    const rows = []
    for (const q of set.questions) {
      const hits = mode === 'hybrid' ? (await search(db, q.q, { kinds: q.kinds, limit: 3, settings: s })).hits : keywordSearch(db, q.q, q.kinds, 3)
      const noMatchWanted = !q.expectCase && !(q.expect ?? []).length
      rows.push({ id: q.id, fresh: Boolean(q.fresh), noMatchWanted, top1: noMatchWanted ? hits.length === 0 : hits[0] ? right(hits[0], q) : false,
        top3: noMatchWanted ? hits.length === 0 : hits.some(h => right(h, q)), superseded: hits.some(h => h.kind === 'procedure' && /superseded/i.test(h.title)),
        got: hits.map(h => `${h.code} ${h.section}`) })
    }
    const answerable = rows.filter(r => !r.noMatchWanted)
    const fresh = rows.filter(r => r.fresh)
    return { fresh: { questions: fresh.length, correctTop3: fresh.filter(r => r.top3).length }, hitAt1: pct(answerable.filter(r => r.top1).length, answerable.length), hitAt3: pct(answerable.filter(r => r.top3).length, answerable.length),
      noMatchCorrect: `${rows.filter(r => r.noMatchWanted && r.top1).length}/${rows.filter(r => r.noMatchWanted).length}`,
      supersededReturned: rows.filter(r => r.superseded).length, misses: rows.filter(r => !r.top3).map(r => `${r.id}: ${r.got.join(', ') || 'nothing'}`) }
  }
  out.search = { questions: set.questions.length, hybrid: await score('hybrid'), keyword: await score('keyword') }
}

// ---- 5. Customer messages: draft or manual, sources, checks; on a copy of the database ----
if (!process.argv.includes('--skip-messages')) {
  const set = JSON.parse(readFileSync(join(evalDir, 'messages.json'), 'utf8')) as { messages: { id: string, chat: string, text: string, expect: 'draft' | 'manual', reason?: string }[] }
  mkdirSync(join(process.cwd(), '.data', 'eval'), { recursive: true })
  const copy = join(process.cwd(), '.data', 'eval', 'eval.sqlite')
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  copyFileSync(s.dbPath, copy)
  const edb = openDb(copy)
  edb.exec("DELETE FROM outbox; DELETE FROM reminders; DELETE FROM decisions; DELETE FROM drafts; DELETE FROM inbound; DELETE FROM tickets; DELETE FROM telegram_links; DELETE FROM ai_calls")
  const masker = await buildMasker(s.exportDir, new DbVault(edb, s.vaultKey))
  const contacts = readFileSync(join(s.companyDir, 'telegram_contacts.csv'), 'utf8').split(/\r?\n/).slice(1).filter(Boolean).map(l => l.split(','))
  edb.prepare("INSERT OR IGNORE INTO users (id, email, name, role, password_hash) VALUES (900, 'eval@local', 'Evaluation', 'admin', 'x')").run()
  for (const [chat, party] of contacts) if (chat && party && chat !== '700100740') linkChat(edb, { id: 900, email: 'eval@local', name: 'Evaluation', role: 'admin' }, chat, party, null)
  const deps = { masker, local: new LocalModel(s), cloud: s.llmApiKey ? new CloudModel(s) : null, promptDir: s.promptDir, exportDir: s.exportDir, today: s.today, dailyCapUsd: s.dailyCostCapUsd }
  storeUpdates(edb, set.messages.map((m, i) => ({ update_id: 10_000 + i, message: { message_id: i, date: Math.floor(Date.now() / 1000), text: m.text, chat: { id: Number(m.chat) } } })), masker)
  const rows = []
  for (let row = claimInbound(edb); row; row = claimInbound(edb)) {
    const m = set.messages[row.update_id - 10_000]!
    const started = performance.now()
    const ticket = await processInbound(edb, deps, row)
    finishInbound(edb, row.id, ticket, null, row.attempts)
    const t = edb.prepare('SELECT status, manual_reason, job_no FROM tickets WHERE id = ?').get(ticket) as { status: string, manual_reason: string | null, job_no: string | null }
    const d = edb.prepare('SELECT written_by, sources, answer, text FROM drafts WHERE ticket_id = ? ORDER BY id DESC LIMIT 1').get(ticket) as { written_by: string, sources: string, answer: string, text: string } | undefined
    const got = t.status === 'pending_review' ? 'draft' : 'manual'
    rows.push({ id: m.id, expect: m.expect, got, correct: got === m.expect, reason: t.manual_reason, job: t.job_no, writtenBy: d?.written_by ?? null,
      sources: d ? (JSON.parse(d.sources) as unknown[]).length : 0, problems: d?.answer ? (JSON.parse(d.answer) as { problems: string[] }).problems : [],
      seconds: Math.round(performance.now() - started) / 100 / 10 })
  }
  const calls = edb.prepare(`SELECT purpose, model, count(*) AS n, sum(valid) AS valid, sum(input_tokens) AS input, sum(output_tokens) AS output,
    sum(cast(cost_usd AS REAL)) AS cost FROM ai_calls GROUP BY purpose, model`).all()
  const drafts = rows.filter(r => r.got === 'draft' && r.writtenBy)
  out.messages = { messages: rows.length, decisionCorrect: rows.filter(r => r.correct).length, accuracy: pct(rows.filter(r => r.correct).length, rows.length),
    draftsByAi: drafts.filter(r => r.writtenBy === 'ai').length, draftsByTemplate: drafts.filter(r => r.writtenBy === 'template').length,
    draftsWithSources: pct(drafts.filter(r => r.sources > 0 || r.job === null).length, drafts.length), calls, rows }
  edb.close()
}

const dir = join(evalDir, 'results')
mkdirSync(dir, { recursive: true })
const file = join(dir, `run_${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}.json`)
writeFileSync(file, JSON.stringify(out, null, 2))
console.log(JSON.stringify({ ...out, messages: out.messages ? { ...(out.messages as object), rows: undefined } : undefined }, null, 2))
console.log(`[eval] written to ${file}`)
db.close()
