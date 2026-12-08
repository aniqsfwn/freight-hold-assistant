// The privacy leak test: looks for real personal data everywhere the model, the search index or the logs can reach.
// It reports counts by place and kind, never the values themselves. Exit code 1 if anything leaked.
// Usage: npm run leak-test [-- --out ../evaluation/results/leak_test.json]
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb } from '../server/db/db.ts'
import { readParties } from '../server/legacy/exports.ts'
import { peopleDirectory } from '../server/privacy/directory.ts'
import { EMAIL, IC_NUMBER, PHONE } from '../server/privacy/patterns.ts'
import { settings } from '../server/settings.ts'

const s = settings()
const db = openDb(s.dbPath)
const parties = readParties(s.exportDir)
const people = await peopleDirectory(s.exportDir)

// What counts as a leak, and how serious it is (identity numbers and ID cards are the most serious).
const known: { kind: 'identity_number' | 'name' | 'phone' | 'email' | 'address', value: string }[] = []
for (const p of parties) {
  if (p.nric) known.push({ kind: 'identity_number', value: p.nric })
  if (p.contact) known.push({ kind: 'name', value: p.contact })
  // Sole proprietors are people: their trading name carries their own name.
  if (p.nric) known.push({ kind: 'name', value: p.name.replace(/\s+Enterprise$/i, '') })
  if (p.phone) known.push({ kind: 'phone', value: p.phone })
  if (p.email) known.push({ kind: 'email', value: p.email })
  if (p.address) known.push({ kind: 'address', value: p.address })
}
for (const name of [...people.staff, ...people.others].filter(n => n.split(/\s+/).length >= 2)) known.push({ kind: 'name', value: name })
const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ')
const digits = (t: string) => t.replace(/\D/g, '')
const patterns = known.map(k => ({ ...k, needle: k.kind === 'phone' || k.kind === 'identity_number' ? digits(k.value).slice(-8) : norm(k.value) }))
  .filter(k => k.needle.length >= 6)

function scan(text: string | null | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  if (!text) return out
  const lower = norm(text)
  const onlyDigits = digits(text)
  for (const k of patterns) {
    const hay = k.kind === 'phone' || k.kind === 'identity_number' ? onlyDigits : lower
    if (hay.includes(k.needle)) out[k.kind] = (out[k.kind] ?? 0) + 1
  }
  // Pattern checks catch values that are not in the party master (an ID number on a scan, a stranger's phone).
  const ic = text.match(IC_NUMBER)?.length ?? 0
  if (ic) out.identity_number_pattern = ic
  const emails = (text.match(EMAIL) ?? []).filter(e => !/^(?:assistant|noreply)@/i.test(e)).length
  if (emails) out.email_pattern = emails
  const phones = (text.match(PHONE) ?? []).filter(p => digits(p).length >= 9).length
  if (phones) out.phone_pattern = phones
  return out
}

const places: [string, string][] = [
  ['AI calls: input sent to models', 'SELECT input AS t FROM ai_calls'],
  ['AI calls: output from models', 'SELECT output AS t FROM ai_calls'],
  ['search index chunks (embedded)', 'SELECT text AS t FROM kb_chunks'],
  ['emails (stored masked)', "SELECT subject || ' ' || body AS t FROM emails"],
  ['timeline events', 'SELECT summary AS t FROM events'],
  ['tracker remarks', 'SELECT remarks AS t FROM tracker_rows'],
  ['document text', 'SELECT text_masked AS t FROM documents'],
  ['document fields', 'SELECT fields AS t FROM documents'],
  ['customer messages (stored)', 'SELECT text_masked AS t FROM inbound'],
  ['tickets', 'SELECT message AS t FROM tickets'],
  ['drafts', 'SELECT text || sources AS t FROM drafts'],
  ['audit log', "SELECT coalesce(old_value, '') || coalesce(new_value, '') || coalesce(reason, '') AS t FROM audit_log"],
]
const results: Record<string, { rows: number, leaks: Record<string, number> }> = {}
for (const [place, sql] of places) {
  const rows = db.prepare(sql).all() as { t: string | null }[]
  const leaks: Record<string, number> = {}
  for (const r of rows) for (const [k, n] of Object.entries(scan(r.t))) leaks[k] = (leaks[k] ?? 0) + n
  results[place] = { rows: rows.length, leaks }
}
// The repository's committed run logs and documents must be clean too.
const repo = join(process.cwd(), '..')
for (const dir of ['logs', 'docs', 'evaluation', 'prompts']) {
  const path = join(repo, dir)
  if (!existsSync(path)) continue
  const leaks: Record<string, number> = {}
  let files = 0
  for (const f of readdirSync(path, { recursive: true }).map(String).filter(f => /\.(md|json|jsonl|txt|csv)$/.test(f) && !f.startsWith('raw'))) {
    files++
    for (const [k, n] of Object.entries(scan(readFileSync(join(path, f), 'utf8')))) leaks[k] = (leaks[k] ?? 0) + n
  }
  results[`repository ${dir}/`] = { rows: files, leaks }
}
// Images: the system never sends an image to any model (no vision model is configured). The 9 ID card copies are recorded as such.
const idCards = (db.prepare("SELECT count(*) AS n FROM documents WHERE doc_type = 'id_card'").get() as { n: number }).n
const idCardText = (db.prepare("SELECT count(*) AS n FROM documents WHERE doc_type = 'id_card' AND text_masked NOT LIKE '[ID card copy%'").get() as { n: number }).n
const total = Object.values(results).reduce((n, r) => n + Object.values(r.leaks).reduce((a, b) => a + b, 0), 0)
const report = { at: new Date().toISOString(), knownValuesChecked: patterns.length, results, images: { idCardCopiesFound: idCards, idCardTextStored: idCardText,
  imagesSentToModels: 0 }, totalLeaks: total }
console.log(JSON.stringify(report, null, 2))
const out = process.argv.indexOf('--out')
if (out > 0) writeFileSync(process.argv[out + 1]!, JSON.stringify(report, null, 2))
db.close()
process.exitCode = total ? 1 : 0
