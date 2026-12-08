import type { DatabaseSync } from 'node:sqlite'
import Decimal from 'decimal.js'
import { CARRIER_NAMES, readTariff, type TariffRow } from '../legacy/exports.ts'
import { addDays, daysBetween } from '../legacy/normalise.ts'
import { CAUSES, isCause } from './causes.ts'
import { exportDetention, importCharge, portStorage, splitByCause, type ContainerCharge, type Hold, type Split } from './dd.ts'

// Shipment retrieval: for one job, the most likely cause of the hold or delay, the timeline, the evidence and the D&D,
// all worked out by code from the imported records. The model only words this; it never adds to it.

export interface EvidenceRef { kind: string, ref: string, at: string, summary: string }
export interface CauseFinding {
  cause: string, label: string, responsible: string, paidBy: string, procedure: string, start: string, end: string | null,
  ongoing: boolean, holdDays: number, strength: 'stated' | 'broadcast' | 'remark', evidence: EvidenceRef[],
}
export interface JobAnalysis {
  jobNo: string, direction: 'IMPORT' | 'EXPORT', customerId: string | null, blNo: string, carrier: string, carrierName: string, vessel: string,
  voyage: string | null, eta: string | null, status: string, statusText: string, terminal: string | null, containers: string[],
  stage: string, primaryCause: CauseFinding | null, causes: CauseFinding[], timeline: EvidenceRef[],
  charges: { lines: ContainerCharge[], split: Split[], total: string, chargeableDays: number, billed: { code: string, amount: string, ref: string }[],
    carrierInvoices: EvidenceRef[], checks: string[] },
  mismatches: { field: string, detail: string, refs: string[] }[],
  documents: { id: number, type: string, ref: string, method: string, readable: boolean, sensitive: string[] }[],
  missing: string[], conflicts: string[], today: string,
}

const STATUS: Record<string, string> = { OPN: 'open (not yet arrived or not yet declared)', HLD: 'on hold', QRY: 'query from Customs', REL: 'released',
  CLS: 'closed', BKD: 'booked (export, not yet sailed)', ARR: 'arrived', SUB: 'declaration submitted' }

let tariffCache: { dir: string, rows: TariffRow[] } | null = null
function tariffOf(exportDir: string): TariffRow[] {
  if (tariffCache?.dir !== exportDir) tariffCache = { dir: exportDir, rows: readTariff(exportDir) }
  return tariffCache.rows
}

interface EventRow { job_no: string, at: string, kind: string, cause: string | null, party: string | null, source_kind: string, source_ref: string, summary: string }

const ref = (e: EventRow): EvidenceRef => ({ kind: e.source_kind, ref: e.source_ref, at: e.at, summary: e.summary })

/** Links that came from a broadcast (a terminal advisory, a vessel notice) rather than a message about this job. */
function broadcastRefs(db: DatabaseSync, jobNo: string): Set<string> {
  const rows = db.prepare(`SELECT email_id FROM email_links WHERE job_no = ? AND via IN ('terminal and date (advisory)', 'vessel and voyage')`).all(jobNo) as { email_id: string }[]
  return new Set(rows.map(r => `emails/${r.email_id}.eml`))
}

/** When a hold ended: the first resolving fact after it started. Null while it is still on. */
function endOf(cause: string, start: string, events: EventRow[], facts: Record<string, string>): string | null {
  const after = (kinds: string[]) => events.find(e => kinds.includes(e.kind) && e.at >= start)?.at ?? null
  switch (cause) {
    case 'valuation_query': case 'hs_query': case 'customs_exam': case 'duty_unpaid': case 'doc_mismatch':
      return after(['customs_released', 'released'])
    case 'import_permit': return after(['permit_approved', 'customs_released', 'released'])
    case 'do_hold_freight': return after(['released', 'gate_out'])
    case 'consignee_not_ready': return facts.until ?? after(['gate_out'])
    case 'haulier_shortage': return facts.earliestPickup ?? after(['gate_out'])
    case 'congestion': return [addDays(start, Number(facts.delayDays ?? 3)), after(['gate_out'])].filter(Boolean).sort()[0] ?? null
    case 'vessel_delay': return facts.revisedEta ?? null
    // An export box cannot gate in until the documents, VGM, K2 or licence are in: the hold lasts until gate-in.
    case 'late_docs': case 'vgm_missing': case 'k2_query': case 'export_permit':
      return after(['gate_in']) ?? facts.nextSailing ?? after(['customs_released'])
    case 'rolled': return facts.nextSailing ?? null
    case 'empty_shortage': return facts.until ?? after(['gate_out'])
    default: return null
  }
}

function emailFacts(db: DatabaseSync, sourceRef: string): Record<string, string> {
  // Facts are re-read from the masked summary text kept with the event; dates are all that is needed here.
  const row = db.prepare('SELECT summary FROM events WHERE source_ref = ? LIMIT 1').get(sourceRef) as { summary: string } | undefined
  const s = row?.summary ?? ''
  const pick = (re: RegExp) => s.match(re)?.[1]
  const facts: Record<string, string> = {}
  for (const [key, re] of [['until', /until (\d{4}-\d{2}-\d{2})/], ['earliestPickup', /earliest pickup (\d{4}-\d{2}-\d{2})/], ['delayDays', /up to (\d+) days/],
    ['revisedEta', /revised ETA (\d{4}-\d{2}-\d{2})/], ['nextSailing', /next (?:sailing|vessel) (\d{4}-\d{2}-\d{2})/]] as const) {
    const v = pick(re)
    if (v) facts[key] = v
  }
  return facts
}

export function analyseJob(db: DatabaseSync, jobNo: string, opts: { exportDir: string, today: string }): JobAnalysis | null {
  const job = db.prepare('SELECT * FROM jobs WHERE job_no = ?').get(jobNo.toUpperCase()) as Record<string, string | null> | undefined
  if (!job) return null
  const direction = job.direction as 'IMPORT' | 'EXPORT'
  const carrier = String(job.carrier)
  const events = db.prepare('SELECT * FROM events WHERE job_no = ? ORDER BY at, id').all(String(job.job_no)) as unknown as EventRow[]
  const containers = db.prepare('SELECT * FROM containers WHERE job_no = ? ORDER BY cntr_no').all(String(job.job_no)) as Record<string, string | null>[]
  const broadcast = broadcastRefs(db, String(job.job_no))
  const missing: string[] = []
  const conflicts: string[] = []

  // Causes: each from its first to last piece of evidence, its end from the facts that resolved it.
  const byCause = new Map<string, EventRow[]>()
  for (const e of events) if (e.cause && isCause(e.cause)) byCause.set(e.cause, [...(byCause.get(e.cause) ?? []), e])
  const causes: CauseFinding[] = [...byCause].map(([cause, evs]) => {
    const info = CAUSES[cause as keyof typeof CAUSES]
    const stated = evs.filter(e => e.source_kind === 'email' && !broadcast.has(e.source_ref))
    const strength: CauseFinding['strength'] = stated.length ? 'stated' : evs.some(e => e.source_kind === 'email') ? 'broadcast' : 'remark'
    const basis = stated.length ? stated : evs
    const start = basis[0]!.at
    const facts = Object.assign({}, ...basis.filter(e => e.source_kind === 'email').map(e => emailFacts(db, e.source_ref))) as Record<string, string>
    const end = endOf(cause, start, events, facts)
    const ongoing = !end && !['CLS'].includes(String(job.status))
    const until = end ?? opts.today
    return { cause, label: info.label, responsible: info.responsible, paidBy: info.paidBy, procedure: info.procedure, start, end, ongoing,
      holdDays: Math.max(0, daysBetween(start, until > opts.today ? opts.today : until)), strength, evidence: evs.map(ref) }
  }).sort((a, b) => a.start.localeCompare(b.start))

  // Port storage needs the date the box actually sailed: the later sailing named by the carrier.
  const sailed = events.filter(e => ['rolled', 'booking_cutoff', 'missed_cutoff'].includes(e.kind)).map(e => e.summary.match(/(\d{4}-\d{2}-\d{2})\s*$/)?.[1])
    .filter((d): d is string => Boolean(d)).sort().at(-1) ?? null

  const tariff = tariffOf(opts.exportDir)
  const lines: ContainerCharge[] = []
  for (const c of containers) {
    const base = { cntrNo: String(c.cntr_no), size: String(c.size) }
    const charge = direction === 'IMPORT'
      ? importCharge(tariff, carrier, { ...base, discharged: c.discharged ?? null, emptyReturned: c.empty_returned ?? null }, opts.today)
      : exportDetention(tariff, carrier, { ...base, gateOut: c.gate_out ?? null, gateIn: c.gate_in ?? null }, opts.today)
    if (charge) lines.push(charge)
    if (direction === 'EXPORT') {
      const storage = portStorage({ ...base, gateIn: c.gate_in ?? null }, sailed)
      if (storage && storage.chargeableDays > 0) lines.push(storage)
    }
  }
  // Holds stated for this job are counted first, then broadcast notices, then remarks; within each, the earliest first.
  const order = { stated: 0, broadcast: 1, remark: 2 }
  const holds: Hold[] = causes.filter(c => CAUSES[c.cause as keyof typeof CAUSES].createsCharges)
    .sort((a, b) => order[a.strength] - order[b.strength] || a.start.localeCompare(b.start))
    .map(c => ({ cause: c.cause, label: c.label, party: c.responsible, paidBy: c.paidBy, start: c.start, end: c.end ?? opts.today, days: c.holdDays }))
  const splitAll = lines.filter(l => l.chargeableDays > 0).flatMap(l => splitByCause(l, l.kind === 'port_storage' ? holds.filter(h => ['rolled', 'late_docs', 'vgm_missing', 'k2_query', 'export_permit'].includes(h.cause)) : holds))
  const split = mergeSplits(splitAll)
  const billed = (db.prepare("SELECT line, code, amount FROM charges WHERE job_no = ? AND code IN ('DEM', 'DET', 'STO', 'CRD') ORDER BY line").all(String(job.job_no)) as { line: number, code: string, amount: string }[])
    .map(b => ({ code: b.code, amount: b.amount, ref: `LEGACY_CHARGES.csv › ${job.job_no} › line ${b.line}` }))
  const total = lines.reduce((s, l) => s.plus(l.amount), new Decimal(0))
  const checks: string[] = []
  const billedTotal = billed.filter(b => b.code !== 'CRD').reduce((s, b) => s.plus(b.amount), new Decimal(0))
  if (billed.length && !billedTotal.equals(total) && !lines.some(l => l.toIsToday)) {
    checks.push(`The calculated amount (RM ${total.toFixed(2)}) differs from the amount billed in the job system (RM ${billedTotal.toFixed(2)}): check before answering.`)
  }
  if (billed.some(b => b.code === 'CRD')) checks.push('A credit note (waiver) was posted against this job: see the charges.')
  if (lines.some(l => l.toIsToday && l.chargeableDays > 0)) checks.push(`Charges are still running: counted up to today (${opts.today}).`)
  if (sailed && sailed > opts.today && lines.some(l => l.kind === 'port_storage')) checks.push(`Port storage is counted up to the next sailing on ${sailed} named by the carrier, as the job system bills it.`)
  const etd = job.eta ?? ''
  if (direction === 'EXPORT' && !sailed && containers.some(c => c.gate_in && etd && String(c.gate_in) > etd)) {
    missing.push('The box gated in after the planned sailing, but no message names the next sailing: port storage cannot be calculated from the records. Ask the carrier for the new vessel.')
  }
  const invoices = events.filter(e => e.kind === 'dd_invoice').map(ref)
  for (const inv of invoices) {
    const amount = inv.summary.match(/RM ([\d.]+)/)?.[1]
    const ddTotal = lines.filter(l => l.kind !== 'port_storage').reduce((s, l) => s.plus(l.amount), new Decimal(0))
    if (amount && !new Decimal(amount).equals(ddTotal)) conflicts.push(`Carrier D&D invoice says RM ${amount}; the tariff calculation gives RM ${ddTotal.toFixed(2)}.`)
  }

  // Which cause matters most: one stated for this job beats a broadcast notice or a tracker remark; an unresolved
  // hold on an open job beats a resolved one; then the one with the most D&D days, then the longest.
  const daysOf = (cause: string) => split.filter(s => s.cause === cause).reduce((n, s) => n + s.days, 0)
  const rank = (c: CauseFinding) => [c.strength === 'stated' ? 0 : c.strength === 'broadcast' ? 1 : 2, c.ongoing ? 0 : 1, -daysOf(c.cause), -c.holdDays] as const
  const primary = [...causes].sort((a, b) => {
    const ra = rank(a)
    const rb = rank(b)
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!
    return 0
  })[0] ?? null

  const vague = events.filter(e => e.kind === 'tracker_remark' && !e.cause)
  if (!causes.length) {
    if (['HLD', 'QRY'].includes(String(job.status))) missing.push(`The job system says ${STATUS[String(job.status)]}, but no email, document or remark says why. Do not give a reason: ask Customs, the carrier or the handler.`)
    else missing.push('No recorded hold or delay for this job.')
    for (const v of vague) missing.push(`The tracker only says ${v.summary.replace(/^Tracker remark: /, '').replace(/ \(names no cause\)$/, '')}, which names no cause.`)
  }
  if (primary?.strength === 'remark') missing.push('The cause rests on a tracker remark only: confirm it with Customs, the carrier or the handler before telling the customer.')
  const remarkCauses = causes.filter(c => c.strength === 'remark').map(c => c.cause)
  const statedCauses = causes.filter(c => c.strength === 'stated').map(c => c.cause)
  if (remarkCauses.length && statedCauses.length && remarkCauses.some(c => !statedCauses.includes(c))) {
    conflicts.push(`The tracker remark suggests ${remarkCauses.map(c => CAUSES[c as keyof typeof CAUSES].label.toLowerCase()).join(', ')}, but the messages show ${statedCauses.map(c => CAUSES[c as keyof typeof CAUSES].label.toLowerCase()).join(', ')}.`)
  }
  const unexplained = split.find(s => s.cause === null)
  if (unexplained) missing.push(`${unexplained.days} chargeable day(s) are not explained by any recorded hold.`)

  const mismatches = (db.prepare('SELECT * FROM mismatches WHERE job_no = ?').all(String(job.job_no)) as Record<string, string | number | null>[])
    .map(m => ({ field: String(m.field), detail: String(m.detail), refs: [m.doc_a, m.doc_b].filter(Boolean).map(id => `document ${id}`) }))
  const documents = (db.prepare('SELECT id, doc_type, file, page_from, page_to, method, readable, sensitive FROM documents WHERE job_no = ? ORDER BY id').all(String(job.job_no)) as Record<string, string | number>[])
    .map(d => ({ id: Number(d.id), type: String(d.doc_type), ref: `documents/${d.file} › p${d.page_from}${d.page_to !== d.page_from ? `-${d.page_to}` : ''}`,
      method: String(d.method), readable: d.readable === 1, sensitive: JSON.parse(String(d.sensitive ?? '[]')) as string[] }))
  for (const d of documents.filter(d => !d.readable)) missing.push(`${d.ref} could not be read reliably (poor scan): open the original before relying on it.`)

  return {
    jobNo: String(job.job_no), direction, customerId: job.customer_id ?? null, blNo: String(job.bl_no), carrier, carrierName: CARRIER_NAMES[carrier] ?? carrier,
    vessel: String(job.vessel), voyage: job.voyage ?? null, eta: job.eta ?? null, status: String(job.status), statusText: STATUS[String(job.status)] ?? String(job.status),
    terminal: job.terminal ?? null, containers: containers.map(c => String(c.cntr_no)), stage: stageOf(direction, containers, events, opts.today),
    primaryCause: primary, causes, timeline: events.map(ref),
    charges: { lines, split, total: total.toFixed(2), chargeableDays: lines.reduce((n, l) => n + l.chargeableDays, 0), billed, carrierInvoices: invoices, checks },
    mismatches, documents, missing, conflicts, today: opts.today,
  }
}

function mergeSplits(splits: Split[]): Split[] {
  const merged = new Map<string, Split>()
  for (const s of splits) {
    const key = s.cause ?? 'none'
    const m = merged.get(key)
    if (m) {
      m.days += s.days
      m.amount = m.amount.plus(s.amount)
    }
    else merged.set(key, { ...s })
  }
  return [...merged.values()].map(s => ({ ...s, amount: s.amount.toDecimalPlaces(2) }))
}

/** Where the shipment is now, in plain words, from the container movements. */
function stageOf(direction: string, containers: Record<string, string | null>[], events: EventRow[], today: string): string {
  if (!containers.length) return 'No containers recorded yet.'
  if (direction === 'IMPORT') {
    if (containers.every(c => c.empty_returned)) return 'Delivered; all empties returned.'
    if (containers.every(c => c.gate_out)) return 'Delivered from the port; empty return pending.'
    if (containers.some(c => c.discharged)) return events.some(e => e.kind === 'released' || e.kind === 'customs_released') ? 'Released, waiting for collection from the port.' : 'Discharged at the port, not yet released.'
    return `Not yet discharged (today is ${today}).`
  }
  if (containers.every(c => c.gate_in)) return 'Gated in at the port.'
  if (containers.some(c => c.gate_out)) return 'Empty picked up; not yet gated in at the port.'
  return 'Booked; empty not yet picked up.'
}

/** The job a customer reference points at: a job number, a B/L or a container number. */
export function findJob(db: DatabaseSync, reference: string): string | null {
  const value = reference.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (/^(IM|EX)\d{6}$/.test(value)) return (db.prepare('SELECT job_no FROM jobs WHERE job_no = ?').get(value) as { job_no: string } | undefined)?.job_no ?? null
  if (/^(MRDN|ORCH|PLCN|TJMR)\d{8}$/.test(value)) return (db.prepare('SELECT job_no FROM jobs WHERE bl_no = ?').get(value) as { job_no: string } | undefined)?.job_no ?? null
  if (/^[A-Z]{4}\d{7}$/.test(value)) {
    // A container can be reused: the job where it is still out, else the latest.
    return (db.prepare(`SELECT c.job_no FROM containers c JOIN jobs j ON j.job_no = c.job_no WHERE c.cntr_no = ?
      ORDER BY (c.empty_returned IS NULL) DESC, j.eta DESC LIMIT 1`).get(value) as { job_no: string } | undefined)?.job_no ?? null
  }
  return null
}
