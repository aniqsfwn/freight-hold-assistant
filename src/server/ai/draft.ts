import type { DatabaseSync } from 'node:sqlite'
import type { JobAnalysis } from '../evidence/analyse.ts'
import type { Masker } from '../privacy/mask.ts'
import type { Intake } from './intake.ts'
import { fill, KeyRejected, loadPrompt, recordCall, spentToday, withRetry, type ChatModel } from './models.ts'

// The draft reply: an evidence pack built by code, worded by the cloud model, checked by code before a person sees it.
// When the model is slow, down, over budget or fails a check, code writes the draft from the same pack instead.

export const DRAFT_PROMPT = 'draft_v1'

export interface Source { id: string, kind: 'evidence' | 'dd' | 'procedure', label: string, ref: string, link?: string, at?: string }
export interface Draft { text: string, sources: Source[], writtenBy: 'ai' | 'template', model: string | null, promptVersion: string | null, problems: string[] }

interface ProcedureLine { code: string, version: number, section: string, page: number, heading: string, text: string, link: string }

/** The current procedure lines a draft may rely on: what to tell the customer, documents needed, charges. */
export function procedureLines(db: DatabaseSync, procedure: string | null, intent: string): ProcedureLine[] {
  const codes = [procedure, intent === 'dd_charges' ? 'POL-01' : null].filter(Boolean) as string[]
  if (!codes.length) return []
  const rows = db.prepare(`SELECT d.code, d.version, d.file, c.section, c.page, c.heading, c.text FROM kb_chunks c JOIN kb_docs d ON d.id = c.doc_id
    WHERE d.status = 'current' AND d.kind = 'procedure' AND d.code IN (${codes.map(() => '?').join(',')})
    AND (c.heading LIKE '%What to tell%' OR c.heading LIKE '%Documents required%' OR c.heading LIKE '%Charges and responsibility%' OR c.heading LIKE '%Who pays%'
      OR c.heading LIKE '%Waivers%')
    ORDER BY d.code, c.id`).all(...codes) as Record<string, string | number>[]
  return rows.map(r => ({ code: String(r.code), version: Number(r.version), section: String(r.section), page: Number(r.page), heading: String(r.heading),
    text: String(r.text), link: `/kb/procedures/${encodeURIComponent(String(r.file))}#page=${r.page}` }))
}

/** Dates as the customer writes them (DD/MM/YYYY), so the model copies them that way. */
const dmy = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : null)
const isoToDmy = (text: string) => text.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3/$2/$1')

export function buildPack(a: JobAnalysis, intake: Intake, procedures: ProcedureLine[]) {
  const sources: Source[] = []
  const evidence = (() => {
    const wanted = new Set(['released', 'customs_released', 'permit_approved', 'discharged', 'gate_out', 'gate_in', 'empty_returned', 'dd_invoice', 'eta', 'etd'])
    const causeRefs = new Set((a.primaryCause?.evidence ?? []).concat(a.causes.flatMap(c => c.evidence)).map(e => e.ref))
    const items = a.timeline.filter(e => causeRefs.has(e.ref) || [...wanted].some(k => e.ref.includes(k)) || e.kind === 'export')
    // One line per fact; the last 14 are enough for a reply and keep the pack small.
    const unique = [...new Map(items.map(e => [`${e.ref}|${e.summary}`, e])).values()].slice(-14)
    return unique.map((e, i) => {
      sources.push({ id: `E${i + 1}`, kind: 'evidence', label: e.summary, ref: e.ref, at: e.at })
      return { id: `E${i + 1}`, date: dmy(e.at), source: e.kind, summary: isoToDmy(e.summary) }
    })
  })()
  const dd = a.charges.lines.some(l => l.chargeableDays > 0) ? {
    total_rm: a.charges.total, chargeable_days: a.charges.chargeableDays,
    rows: a.charges.split.map((s, i) => {
      sources.push({ id: `D${i + 1}`, kind: 'dd', label: `${s.label}: ${s.days} day(s), RM ${s.amount.toFixed(2)} (${s.party})`, ref: 'calculated by the system (POL-01 section 2)' })
      return { id: `D${i + 1}`, cause: s.label, attributed_to: s.party, paid_by: s.paidBy, days: s.days, amount_rm: s.amount.toFixed(2) }
    }),
    notes: a.charges.checks,
  } : null
  const procs = procedures.map((p, i) => {
    sources.push({ id: `P${i + 1}`, kind: 'procedure', label: `${p.code} v${p.version} section ${p.section}, page ${p.page}`, ref: p.heading, link: p.link })
    return { id: `P${i + 1}`, document: `${p.code} v${p.version}`, section: p.section, page: p.page, heading: p.heading.split(' › ').at(-1), text: p.text }
  })
  const c = a.primaryCause
  const payload = {
    job: { reference: a.jobNo, direction: a.direction.toLowerCase(), carrier: a.carrierName, vessel: `${a.vessel}${a.voyage ? ` V.${a.voyage}` : ''}`,
      status: a.statusText, stage: a.stage, containers: a.containers },
    cause: c ? { label: c.label, responsible: c.responsible, paid_by: c.paidBy, since: dmy(c.start), until: dmy(c.end), ongoing: c.ongoing, procedure: c.procedure,
      basis: c.strength === 'stated' ? 'messages about this job' : c.strength === 'broadcast' ? 'a general carrier or terminal notice' : 'an internal remark only' } : null,
    other_causes: a.causes.filter(x => x !== c).map(x => ({ label: x.label, since: dmy(x.start), until: dmy(x.end) })),
    evidence, dd, mismatches: a.mismatches.map(m => ({ field: m.field, detail: m.detail })),
    procedures: procs, missing: a.missing.map(isoToDmy), conflicts: a.conflicts.map(isoToDmy), today: dmy(a.today), customer_language: intake.language,
  }
  return { payload, sources }
}

const PROMISE = /\b(?:guarantee|guaranteed|definitely|will be released (?:on|by|tomorrow|today)|will (?:sail|arrive|be delivered) (?:on|by)|waive(?:d|r)? (?:the|your)|refund|dijamin|pasti|dikecualikan)\b/i
const NUMBER = /\d+(?:[.,]\d+)*/g

function allowedNumbers(payload: unknown): Set<string> {
  const out = new Set<string>()
  const text = JSON.stringify(payload)
  for (const n of text.match(NUMBER) ?? []) {
    const plain = n.replace(/,/g, '')
    out.add(plain)
    out.add(plain.replace(/\.00$/, ''))
    for (const part of n.split(/[.,-]/)) out.add(String(Number(part)))
  }
  // A container number may be written with spaces or a dash ("FQVU 522259-5"): its parts are not new numbers.
  for (const c of text.match(/[A-Z]{4}\d{7}/g) ?? []) {
    const serial = c.slice(4)
    for (const part of [serial, serial.slice(0, 6), serial.slice(6)]) out.add(part)
  }
  for (const d of text.match(/\d{4}-\d{2}-\d{2}/g) ?? []) {
    const [y, m, day] = d.split('-')
    out.add(`${day}/${m}/${y}`)
    out.add(String(Number(day)))
    out.add(String(Number(m)))
  }
  return out
}

export function validateDraft(raw: string, payload: ReturnType<typeof buildPack>['payload'], sources: Source[], masker: Masker): { text: string, used: string[], problems: string[] } {
  const problems: string[] = []
  let data: { reply?: unknown, sources?: unknown }
  try {
    data = JSON.parse(raw)
  }
  catch {
    return { text: '', used: [], problems: ['the AI reply was not JSON'] }
  }
  // Source ids belong in "sources", not in the text the customer reads: any the model put inline are removed.
  const text = typeof data.reply === 'string'
    ? data.reply.replace(/\s*[[(](?:[EDPC]\d+(?:\s*,\s*)?)+[\])]/g, '').replace(/\s+([.,;])/g, '$1').trim()
    : ''
  if (text.length < 20 || text.length > 1500) problems.push('the reply is empty or too long')
  const ids = new Set(sources.map(s => s.id))
  const used = (Array.isArray(data.sources) ? data.sources : []).filter((s): s is string => typeof s === 'string')
  const unknown = used.filter(s => !ids.has(s))
  if (unknown.length) problems.push(`cites unknown sources: ${unknown.join(', ')}`)
  if (/\bC\d+\b/.test(text) || used.some(s => /^C\d+$/.test(s))) problems.push('mentions a closed case in a customer reply')
  if (payload.cause && !used.some(s => /^[ED]\d+$/.test(s))) problems.push('states a cause without citing evidence')
  if (PROMISE.test(text)) problems.push('promises a date, a waiver or a refund')
  if (/\[[A-Z]+(?:_\w+)?\]/.test(text)) problems.push('contains a masked token')
  const personal = masker.mask(text).counts
  if (Object.keys(personal).length) problems.push(`contains personal data (${Object.keys(personal).join(', ')})`)
  const allowed = allowedNumbers(payload)
  const invented = (text.match(NUMBER) ?? []).map(n => n.replace(/,/g, '')).filter(n => !allowed.has(n) && !allowed.has(n.replace(/\.00$/, '')))
  if (invented.length) problems.push(`numbers not in the evidence: ${[...new Set(invented)].join(', ')}`)
  return { text, used, problems }
}

const fmt = (iso: string | null | undefined) => (iso ? iso.split('-').reverse().join('/') : '')

/** The draft code writes on its own, from the same pack: used when the model cannot be used or fails a check. */
export function templateDraft(a: JobAnalysis, intake: Intake, pack: ReturnType<typeof buildPack>): { text: string, used: string[] } {
  const ms = intake.language === 'ms'
  const { payload, sources } = pack
  const c = payload.cause
  const used: string[] = []
  const evidenceFor = () => sources.filter(s => s.kind === 'evidence' && a.primaryCause?.evidence.some(e => e.ref === s.ref)).map(s => s.id).slice(0, 2)
  const parts: string[] = []
  parts.push(ms ? `Kiriman ${a.jobNo} (${payload.job.vessel}): ${a.stage.toLowerCase()}` : `Shipment ${a.jobNo} (${payload.job.vessel}): ${a.stage}`)
  if (c) {
    used.push(...evidenceFor())
    parts.push(ms ? `Sebab: ${c.label.toLowerCase()}, sejak ${fmt(c.since)}${c.ongoing ? ' dan masih belum selesai' : `, selesai pada ${fmt(c.until)}`}.`
      : `The reason is: ${c.label.toLowerCase()}, since ${fmt(c.since)}${c.ongoing ? ', and it is not resolved yet' : `, resolved on ${fmt(c.until)}`}.`)
  }
  else parts.push(ms ? 'Kami sedang menyemak sebabnya dan akan memaklumkan anda.' : 'We are checking the reason and will update you.')
  // What the procedure says the customer may be told, then the documents it says to ask for, as one request.
  const tell = payload.procedures.find(p => /what to tell/i.test(String(p.heading)))
  if (tell && !ms) {
    used.push(tell.id)
    parts.push(tell.text)
  }
  const docs = payload.procedures.filter(p => /documents required/i.test(String(p.heading)) && !/^no /i.test(p.text))
  if (docs.length) {
    used.push(...docs.map(p => p.id))
    const list = docs.map(p => p.text.replace(/\.$/, '').replace(/^./, ch => ch.toLowerCase())).join('; ')
    parts.push(ms ? `Sila hantar: ${list}.` : `Please send: ${list}.`)
  }
  if (payload.dd && intake.intent === 'dd_charges') {
    used.push(...payload.dd.rows.map(r => r.id))
    parts.push(ms ? `Caj D&D: RM ${payload.dd.total_rm} untuk ${payload.dd.chargeable_days} hari melebihi masa percuma (${payload.dd.rows.map(r => `${r.days} hari ${r.cause.toLowerCase()}: ${r.attributed_to}`).join('; ')}).`
      : `D&D: RM ${payload.dd.total_rm} for ${payload.dd.chargeable_days} container-day(s) over free time (${payload.dd.rows.map(r => `${r.days} day(s) ${r.cause.toLowerCase()}: ${r.attributed_to}`).join('; ')}).`)
  }
  if (payload.missing.length || payload.conflicts.length) parts.push(ms ? 'Sebahagian maklumat masih disahkan.' : 'Some details are still being confirmed.')
  return { text: parts.join(' '), used: [...new Set(used)] }
}

export async function writeDraft(db: DatabaseSync, a: JobAnalysis, intake: Intake, question: string, ticketId: number, deps: {
  model: ChatModel | null, masker: Masker, promptDir: string, dailyCapUsd: number }): Promise<Draft> {
  const pack = buildPack(a, intake, procedureLines(db, a.primaryCause?.procedure ?? null, intake.intent))
  const fallback = (problems: string[]): Draft => {
    const t = templateDraft(a, intake, pack)
    return { text: t.text, sources: pack.sources.filter(s => t.used.includes(s.id)), writtenBy: 'template', model: null, promptVersion: null, problems }
  }
  if (!deps.model) return fallback(['no cloud model key is set'])
  if (spentToday(db) >= deps.dailyCapUsd) return fallback(["today's AI spending limit is reached"])
  const prompt = loadPrompt(deps.promptDir, DRAFT_PROMPT)
  const input = fill(prompt.user, { intent: intake.intent, question: deps.masker.mask(question).text.slice(0, 600), payload: pack.payload })
  const started = performance.now()
  try {
    const reply = await withRetry(() => deps.model!.complete(prompt.system, input, true), 45_000, 25_000)
    const checked = validateDraft(reply.text, pack.payload, pack.sources, deps.masker)
    recordCall(db, { purpose: 'draft', ref: `ticket:${ticketId}`, userId: null, promptVersion: prompt.version, model: deps.model.name, local: false, input, reply,
      valid: !checked.problems.length, writtenBy: checked.problems.length ? 'template' : 'ai', problems: checked.problems, seconds: Math.round(performance.now() - started) / 1000 })
    if (checked.problems.length) return fallback([`the AI draft failed the checks: ${checked.problems.join('; ')}`])
    return { text: checked.text, sources: pack.sources.filter(s => checked.used.includes(s.id)), writtenBy: 'ai', model: deps.model.name, promptVersion: prompt.version, problems: [] }
  }
  catch (error) {
    recordCall(db, { purpose: 'draft', ref: `ticket:${ticketId}`, userId: null, promptVersion: prompt.version, model: deps.model.name, local: false, input,
      valid: false, writtenBy: 'template', problems: [(error as Error).message], seconds: Math.round(performance.now() - started) / 1000 })
    return fallback([error instanceof KeyRejected ? 'the AI key was rejected' : 'the AI did not answer in time'])
  }
}
