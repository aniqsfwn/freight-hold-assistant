import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db/db.ts'
import { readDocuments, type DocumentRecord } from '../documents/ingest.ts'
import { namesDiffer, officialName } from '../documents/fields.ts'
import { causeOfRemark, CAUSES, isCause } from '../evidence/causes.ts'
import { readEmails, subjectCustomerName, type Email } from '../legacy/emails.ts'
import { CARRIER_NAMES, partyByName, readCharges, readContainers, readCustoms, readJobList, readParties, readPermits, type ContainerRow,
  type Issue, type JobRow } from '../legacy/exports.ts'
import { addDays } from '../legacy/normalise.ts'
import { readTracker } from '../legacy/tracker.ts'
import type { Masker, Party } from '../privacy/mask.ts'
import { buildMasker } from '../privacy/directory.ts'
import { DbVault, sealer } from '../privacy/vault.ts'

// The import: legacy exports, mailbox and document store into the app database, cleaned, linked and masked.
// Re-runnable: every imported table is rebuilt; tickets, users and the audit log are untouched.

export interface IngestOptions { exportDir: string, vaultKey: string, previewDir?: string, refreshPreviews?: boolean, log?: (message: string) => void }

const IMPORTED = ['parties', 'jobs', 'containers', 'charges', 'customs', 'permits', 'tracker_rows', 'emails', 'email_links', 'documents', 'mismatches', 'events']

export async function ingest(db: DatabaseSync, options: IngestOptions): Promise<Record<string, number>> {
  const started = performance.now()
  const log = options.log ?? (() => {})
  const issues: Issue[] = []
  const vault = new DbVault(db, options.vaultKey)
  const parties = readParties(options.exportDir)
  const masker = await buildMasker(options.exportDir, vault)

  log('reading the exports')
  const jobs = readJobList(options.exportDir, parties, issues)
  const containers = readContainers(options.exportDir, issues)
  const charges = readCharges(options.exportDir, issues)
  const customs = readCustoms(options.exportDir)
  const permits = readPermits(options.exportDir)
  const tracker = await readTracker(options.exportDir)
  const customerDomains = new Set(parties.filter(p => p.type === 'LOCAL').map(p => (p.email.split('@')[1] ?? '').replace(/\.example$/, '')))
  const emails = readEmails(options.exportDir, customerDomains)

  log('linking the emails')
  const jobByNo = new Map(jobs.map(j => [j.jobNo, j]))
  const jobByBl = new Map(jobs.map(j => [j.blNo, j]))
  const voyages = learnVoyages(emails, jobs, jobByBl, containers)
  const terminals = learnTerminals(emails, jobByBl, jobByNo, containers)
  const emailLinks = emails.map(e => ({ email: e, links: linkEmail(e, { jobs, jobByNo, jobByBl, containers, voyages, terminals, parties }) }))

  log('reading the documents (OCR for scans; cached after the first run)')
  const documents = await readDocuments(db, options.exportDir, parties, masker, sealer(options.vaultKey, 'ocr-cache'), {
    previewDir: options.previewDir, refreshPreviews: options.refreshPreviews, onProgress: (file, n, total) => { if (n % 25 === 0 || n === total) log(`  document ${n}/${total}`) } })
  const docLinks = documents.map(d => ({ doc: d, ...linkDocument(d, { jobByNo, jobByBl, containers, documents }) }))
  // The documents of one scanned bundle belong together: an invoice scanned with its B/L takes the B/L's job.
  for (const d of docLinks.filter(x => !x.jobNo && x.doc.type !== 'id_card')) {
    const sibling = docLinks.find(o => o !== d && o.doc.file === d.doc.file && o.jobNo)
    if (sibling) Object.assign(d, { jobNo: sibling.jobNo, via: 'same scanned bundle' })
  }

  log('writing the database')
  const counts = transaction(db, () => {
    for (const table of IMPORTED) db.exec(`DELETE FROM ${table}`)
    const insertParty = db.prepare('INSERT INTO parties (id, ptype, country, name_token, sole_proprietor) VALUES (?, ?, ?, ?, ?)')
    for (const p of parties) insertParty.run(p.id, p.type, p.country, vault.tokenFor('CUSTOMER', p.name, p.id), p.nric ? 1 : 0)
    const insertJob = db.prepare(`INSERT INTO jobs (job_no, direction, customer_id, bl_no, carrier, vessel, voyage, eta, status, terminal, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LEGACY_JOB_LIST.txt')`)
    for (const j of jobs) insertJob.run(j.jobNo, j.direction, j.customerId, j.blNo, j.blNo.slice(0, 4), j.vessel, voyages.get(j.jobNo) ?? null, j.eta, j.status, terminals.get(j.jobNo) ?? null)
    const insertContainer = db.prepare(`INSERT OR IGNORE INTO containers (cntr_no, job_no, size, ctype, seal, discharged, gate_out, gate_in, empty_returned, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'LEGACY_CONTAINER_LIST.csv')`)
    for (const c of containers) insertContainer.run(c.cntrNo, c.jobNo, c.size, c.ctype, c.seal, c.discharged, c.gateOut, c.gateIn, c.emptyReturned)
    const insertCharge = db.prepare(`INSERT OR IGNORE INTO charges (job_no, line, code, description, currency, amount, rate, invoice, posted, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'LEGACY_CHARGES.csv')`)
    for (const c of charges) insertCharge.run(c.jobNo, c.line, c.code, c.description, c.currency, c.amount, c.rate, c.invoice, c.posted)
    const insertCustoms = db.prepare(`INSERT INTO customs (job_no, form_type, form_no, submitted, status, approved, hs_code, cif_myr, duty_myr, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SE16_CUSREF.txt')`)
    for (const c of customs) insertCustoms.run(c.jobNo, c.formType, c.formNo, c.submitted, c.status, c.approved, c.hsCode, c.cifMyr, c.dutyMyr)
    const insertPermit = db.prepare(`INSERT INTO permits (job_no, permit_type, permit_no, applied, approved, status, source) VALUES (?, ?, ?, ?, ?, ?, 'SE16_PRMMST.txt')`)
    for (const p of permits) insertPermit.run(p.jobNo, p.permitType, p.permitNo, p.applied, p.approved, p.status)
    const insertTracker = db.prepare(`INSERT INTO tracker_rows (sheet, row_no, job_no, bl_no, containers, eta, status, remarks, pic_token)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const t of tracker) {
      insertTracker.run(t.sheet, t.rowNo, t.jobNo, t.blNo, t.containers.join(' '), t.eta, t.status, masker.mask(t.remarks).text,
        t.pic ? vault.tokenFor('STAFF', t.pic) : null)
    }

    const insertEmail = db.prepare(`INSERT INTO emails (id, sent_at, from_role, from_token, subject, body, category, vessel, voyage, terminal)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const insertLink = db.prepare('INSERT OR IGNORE INTO email_links (email_id, job_no, via) VALUES (?, ?, ?)')
    for (const { email: e, links } of emailLinks) {
      insertEmail.run(e.id, e.sentAt, e.fromCarrier ? `carrier:${e.fromCarrier}` : e.fromRole, null, masker.mask(e.subject).text,
        masker.mask(e.body).text, e.category, e.vessel, e.voyage, e.terminal)
      for (const l of links) insertLink.run(e.id, l.jobNo, l.via)
    }

    const insertDoc = db.prepare(`INSERT INTO documents (file, sha256, page_from, page_to, doc_type, method, confidence, rotation, readable, job_no, link_via, fields,
      text_masked, sensitive) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const docIds = new Map<DocumentRecord, number>()
    for (const { doc: d, jobNo, via } of docLinks) {
      const r = insertDoc.run(d.file, d.sha256 || null, d.pageFrom, d.pageTo, d.type, d.method, d.confidence, d.rotation, d.readable ? 1 : 0, jobNo, via,
        JSON.stringify(publicFields(d)), d.textMasked, JSON.stringify(d.sensitive))
      docIds.set(d, Number(r.lastInsertRowid))
    }
    const mismatchCount = writeMismatches(db, docLinks, docIds, parties, jobByNo)
    const eventCount = writeEvents(db, { jobs, containers, customs, permits, tracker, emailLinks, docLinks, docIds, masker })
    db.prepare('INSERT INTO import_runs (counts, seconds) VALUES (?, ?)').run(JSON.stringify({ issues: issues.length }), Math.round(performance.now() - started) / 1000)
    const run = Number((db.prepare('SELECT max(id) AS id FROM import_runs').get() as { id: number }).id)
    const insertIssue = db.prepare('INSERT INTO import_issues (run_id, kind, message, source) VALUES (?, ?, ?, ?)')
    for (const i of issues) insertIssue.run(run, i.kind, i.message, i.source)
    return { parties: parties.length, jobs: jobs.length, containers: containers.length, charges: charges.length, customs: customs.length,
      permits: permits.length, tracker: tracker.length, emails: emails.length, emailsLinked: emailLinks.filter(e => e.links.length).length,
      documents: documents.length, documentsLinked: docLinks.filter(d => d.jobNo).length, mismatches: mismatchCount, events: eventCount, issues: issues.length }
  })
  return counts
}

interface LinkContext { jobs: JobRow[], jobByNo: Map<string, JobRow>, jobByBl: Map<string, JobRow>, containers: ContainerRow[],
  voyages: Map<string, string>, terminals: Map<string, string>, parties: Party[] }

/** The job a container belonged to on a date: containers are reused, so the nearest movement window wins. */
function jobOfContainer(cntr: string, date: string, containers: ContainerRow[], jobByNo: Map<string, JobRow>): string | null {
  const uses = containers.filter(c => c.cntrNo === cntr)
  if (uses.length <= 1) return uses[0]?.jobNo ?? null
  const anchor = (c: ContainerRow) => c.discharged ?? c.gateOut ?? jobByNo.get(c.jobNo)?.eta ?? date
  return uses.map(c => ({ job: c.jobNo, gap: Math.abs(Date.parse(anchor(c)) - Date.parse(date)) })).sort((a, b) => a.gap - b.gap)[0]!.job
}

function learnVoyages(emails: Email[], jobs: JobRow[], jobByBl: Map<string, JobRow>, containers: ContainerRow[]): Map<string, string> {
  const voyages = new Map<string, string>()
  const jobByNo = new Map(jobs.map(j => [j.jobNo, j]))
  for (const e of emails.filter(e => e.voyage && ['shipment_advice', 'pre_alert', 'booking_cutoff', 'rolled'].includes(e.category))) {
    const ids = [...e.jobs, ...e.bls.map(b => jobByBl.get(b)?.jobNo), ...e.containers.map(c => jobOfContainer(c, e.sentAt, containers, jobByNo))]
    for (const id of ids) if (id && !voyages.has(id) && jobByNo.get(id)?.vessel === e.vessel) voyages.set(id, e.voyage!)
  }
  return voyages
}

function learnTerminals(emails: Email[], jobByBl: Map<string, JobRow>, jobByNo: Map<string, JobRow>, containers: ContainerRow[]): Map<string, string> {
  const terminals = new Map<string, string>()
  for (const e of emails.filter(e => e.terminal && ['pre_alert', 'released', 'customs_exam'].includes(e.category))) {
    const ids = [...e.jobs, ...e.bls.map(b => jobByBl.get(b)?.jobNo), ...e.containers.map(c => jobOfContainer(c, e.sentAt, containers, jobByNo))]
    for (const id of ids) if (id && !terminals.has(id)) terminals.set(id, e.terminal!)
  }
  return terminals
}

export function linkEmail(e: Email, ctx: LinkContext): { jobNo: string, via: string }[] {
  const links = new Map<string, string>()
  const add = (job: string | null | undefined, via: string) => {
    if (job && ctx.jobByNo.has(job) && !links.has(job)) links.set(job, via)
  }
  for (const j of e.jobs) add(j, 'job number')
  for (const b of e.bls) add(ctx.jobByBl.get(b)?.jobNo, 'B/L number')
  for (const c of e.containers) add(jobOfContainer(c, e.sentAt, ctx.containers, ctx.jobByNo), 'container number')
  if (!links.size && e.voyage) {
    const onVoyage = ctx.jobs.filter(j => j.vessel === e.vessel && ctx.voyages.get(j.jobNo) === e.voyage)
    const customerName = subjectCustomerName(e.subject)
    if (customerName) {
      const party = partyByName(ctx.parties, customerName)
      for (const j of onVoyage.filter(j => j.customerId === party?.id)) add(j.jobNo, 'vessel, voyage and customer')
    }
    // A vessel delay notice concerns every job on that voyage.
    else if (e.category === 'vessel_delay') for (const j of onVoyage) add(j.jobNo, 'vessel and voyage')
  }
  // A yard congestion advisory concerns import boxes at that terminal while it lasts.
  if (e.category === 'congestion' && e.terminal) {
    const until = addDays(e.sentAt, Number(e.facts.delayDays ?? 3))
    for (const c of ctx.containers) {
      const job = ctx.jobByNo.get(c.jobNo)
      if (job?.direction !== 'IMPORT' || ctx.terminals.get(c.jobNo) !== e.terminal || !c.discharged) continue
      if (c.discharged <= until && (!c.gateOut || c.gateOut >= e.sentAt)) add(c.jobNo, 'terminal and date (advisory)')
    }
  }
  return [...links].map(([jobNo, via]) => ({ jobNo, via }))
}

function linkDocument(d: DocumentRecord, ctx: { jobByNo: Map<string, JobRow>, jobByBl: Map<string, JobRow>, containers: ContainerRow[],
  documents: DocumentRecord[] }): { jobNo: string | null, via: string | null } {
  const f = d.fields
  if (f.jobNo && ctx.jobByNo.has(f.jobNo)) return { jobNo: f.jobNo, via: 'job number' }
  if (f.blNo && ctx.jobByBl.has(f.blNo)) return { jobNo: ctx.jobByBl.get(f.blNo)!.jobNo, via: 'B/L number' }
  for (const c of f.containers ?? []) {
    const job = jobOfContainer(c, f.date ?? f.received ?? '2026-11-20', ctx.containers, ctx.jobByNo)
    if (job) return { jobNo: job, via: 'container number' }
  }
  if (f.invoiceNo) {
    const sibling = ctx.documents.find(o => o !== d && o.fields.invoiceNo === f.invoiceNo && (o.fields.blNo || o.fields.jobNo))
    const job = sibling?.fields.jobNo ?? (sibling?.fields.blNo ? ctx.jobByBl.get(sibling.fields.blNo)?.jobNo : undefined)
    if (job) return { jobNo: job, via: 'invoice number (via the packing list or invoice)' }
  }
  return { jobNo: null, via: null }
}

/** The fields that may be shown and given to the model: no names as written, only party ids. */
function publicFields(d: DocumentRecord) {
  const rest = { ...d.fields }
  delete rest.consigneeAsWritten
  return d.readable ? rest : { ...rest, unreliable: true }
}

/**
 * Document mismatches (SOP-IMP-07): consignee name, gross weight, package count, quantity and description, between B/L,
 * invoice, packing list and declaration. Within 1 % weight or punctuation-only name differences are not mismatches.
 */
function writeMismatches(db: DatabaseSync, docLinks: { doc: DocumentRecord, jobNo: string | null }[], docIds: Map<DocumentRecord, number>,
  parties: Party[], jobByNo: Map<string, JobRow>): number {
  const insert = db.prepare('INSERT INTO mismatches (job_no, field, doc_a, doc_b, value_a, value_b, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
  let n = 0
  const byJob = new Map<string, DocumentRecord[]>()
  for (const { doc, jobNo } of docLinks) if (jobNo && doc.readable && ['bl', 'invoice', 'packing_list', 'k1', 'k2'].includes(doc.type)) byJob.set(jobNo, [...(byJob.get(jobNo) ?? []), doc])
  for (const [jobNo, docs] of byJob) {
    const job = jobByNo.get(jobNo)!
    const official = job.customerId ? officialName(parties, job.customerId) : ''
    const of = (t: string) => docs.filter(d => d.type === t)
    // Consignee name: for an import, each document against the customer's registered name; for every job, the B/L
    // against the invoice and the packing list (the consignee of an export is the overseas buyer).
    for (const d of docs) {
      const written = d.fields.consigneeAsWritten
      if (written && official && d.fields.consigneeId === job.customerId && namesDiffer(written, official)) {
        const extra = written.replace(/\s+/g, ' ').split(' ').filter(w => !official.toLowerCase().split(/\s+/).includes(w.toLowerCase()))
        insert.run(jobNo, 'consignee name', docIds.get(d) ?? null, null, `name differs from the registered name (extra or changed words: ${extra.join(' ') || 'spelling'})`,
          'registered name', `${label(d.type)} names the consignee differently from the customer record.`)
        n++
      }
    }
    for (const bl of of('bl')) {
      for (const other of [...of('invoice'), ...of('packing_list')]) {
        const a = bl.fields.consigneeAsWritten
        const b = other.fields.consigneeAsWritten
        if (!a || !b || bl.fields.consigneeId === job.customerId) continue
        if (bl.fields.consigneeId !== other.fields.consigneeId || namesDiffer(a, b)) {
          insert.run(jobNo, 'consignee name', docIds.get(bl) ?? null, docIds.get(other) ?? null, 'as written on the B/L', `as written on the ${label(other.type).toLowerCase()}`,
            `The B/L and the ${label(other.type).toLowerCase()} name the consignee differently.`)
          n++
        }
      }
    }
    const pairs: [string, string, 'grossKg' | 'packages' | 'quantity', string, number][] = [
      ['bl', 'packing_list', 'grossKg', 'gross weight', 0.01], ['bl', 'packing_list', 'packages', 'package count', 0],
      ['invoice', 'k1', 'quantity', 'quantity', 0], ['invoice', 'k2', 'quantity', 'quantity', 0], ['invoice', 'packing_list', 'quantity', 'quantity', 0],
    ]
    for (const [ta, tb, field, name, tolerance] of pairs) {
      for (const a of of(ta)) {
        for (const b of of(tb)) {
          const va = a.fields[field]
          const vb = b.fields[field]
          if (va === undefined || vb === undefined || !Number.isFinite(va) || !Number.isFinite(vb)) continue
          if (Math.abs(va - vb) > Math.max(va, vb) * tolerance) {
            // A scanned value that differs only by a dropped digit or a misplaced decimal point is more likely an OCR slip;
            // an invoice quantity is the sum of its item lines, and OCR may miss a line.
            const scanned = a.method !== 'text' || b.method !== 'text'
            const digits = (x: number) => String(x).replace(/\D/g, '')
            const slip = scanned && (field === 'quantity' || digits(va).includes(digits(vb)) || digits(vb).includes(digits(va)))
            insert.run(jobNo, slip ? `${name} (uncertain)` : name, docIds.get(a) ?? null, docIds.get(b) ?? null, String(va), String(vb),
              `${label(a.type)} ${name} ${va} vs ${label(b.type)} ${vb}${tolerance ? ' (more than 1 %)' : ''}.`
              + (slip ? ' Possibly an OCR misreading of the scan: check the original before telling the customer.' : ''))
            n++
          }
        }
      }
    }
    const descriptions = docs.filter(d => d.fields.description && ['bl', 'invoice', 'k1', 'k2'].includes(d.type))
    for (let i = 1; i < descriptions.length; i++) {
      const a = descriptions[0]!
      const b = descriptions[i]!
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      if (!norm(a.fields.description!).includes(norm(b.fields.description!)) && !norm(b.fields.description!).includes(norm(a.fields.description!))) {
        const scanned = a.method !== 'text' || b.method !== 'text'
        insert.run(jobNo, scanned ? 'description (uncertain)' : 'description', docIds.get(a) ?? null, docIds.get(b) ?? null, a.fields.description ?? null,
          b.fields.description ?? null, `${label(a.type)} and ${label(b.type)} describe the goods differently.${scanned ? ' One is a scan: check the original.' : ''}`)
        n++
      }
    }
  }
  return n
}

const LABELS: Record<string, string> = { bl: 'B/L', invoice: 'Invoice', packing_list: 'Packing list', k1: 'K1', k2: 'K2', permit: 'Permit',
  delivery_order: 'Delivery order', id_card: 'ID card copy', notice: 'Notice', other: 'Document' }
export const label = (type: string) => LABELS[type] ?? type

/** The timeline: one event per dated fact, each pointing at its source (file, row, field or message). */
function writeEvents(db: DatabaseSync, s: {
  jobs: JobRow[], containers: ContainerRow[], customs: ReturnType<typeof readCustoms>, permits: ReturnType<typeof readPermits>,
  tracker: Awaited<ReturnType<typeof readTracker>>, emailLinks: { email: Email, links: { jobNo: string }[] }[],
  docLinks: { doc: DocumentRecord, jobNo: string | null }[], docIds: Map<DocumentRecord, number>, masker: Masker,
}): number {
  const insert = db.prepare('INSERT INTO events (job_no, at, kind, cause, party, source_kind, source_ref, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  let n = 0
  const add = (job: string, at: string | null | undefined, kind: string, cause: string | null, sourceKind: string, ref: string, summary: string) => {
    if (!at) return
    insert.run(job, at, kind, cause, cause && isCause(cause) ? CAUSES[cause].responsible : null, sourceKind, ref, summary)
    n++
  }
  const direction = new Map(s.jobs.map(j => [j.jobNo, j.direction]))
  for (const j of s.jobs) add(j.jobNo, j.eta, j.direction === 'IMPORT' ? 'eta' : 'etd', null, 'export', `LEGACY_JOB_LIST.txt › ${j.jobNo} › ETA/ETD`,
    `${j.direction === 'IMPORT' ? 'Planned arrival' : 'Planned departure'} ${j.vessel} (${CARRIER_NAMES[j.blNo.slice(0, 4)] ?? j.blNo.slice(0, 4)}); status ${j.status}`)
  for (const c of s.containers) {
    const ref = (f: string) => `LEGACY_CONTAINER_LIST.csv › ${c.jobNo} › ${c.cntrNo} › ${f}`
    add(c.jobNo, c.discharged, 'discharged', null, 'export', ref('DISCH'), `${c.cntrNo} (${c.size}ft) discharged`)
    add(c.jobNo, c.gateOut, 'gate_out', null, 'export', ref('GATE OUT'), direction.get(c.jobNo) === 'EXPORT' ? `Empty ${c.cntrNo} picked up` : `${c.cntrNo} left the port`)
    add(c.jobNo, c.gateIn, 'gate_in', null, 'export', ref('GATE IN'), direction.get(c.jobNo) === 'EXPORT' ? `${c.cntrNo} gated in full at the port` : `${c.cntrNo} gated in`)
    add(c.jobNo, c.emptyReturned, 'empty_returned', null, 'export', ref('EMPTY RTN'), `Empty ${c.cntrNo} returned to the depot`)
  }
  for (const c of s.customs) {
    const ref = (f: string) => `SE16_CUSREF.txt › ${c.jobNo} › ${f}`
    add(c.jobNo, c.submitted, 'declaration_submitted', null, 'export', ref('SUBMITDT'), `${c.formType} ${c.formNo} submitted (current status ${c.status})`)
    add(c.jobNo, c.approved, 'customs_released', null, 'export', ref('APPRDT'), `${c.formType} approved / released by Customs`)
  }
  for (const p of s.permits) {
    const ref = (f: string) => `SE16_PRMMST.txt › ${p.jobNo} › ${f}`
    const cause = p.jobNo.startsWith('IM') ? 'import_permit' : 'export_permit'
    add(p.jobNo, p.applied, 'permit_applied', null, 'export', ref('APPLDT'), `${p.permitType} ${p.permitNo} applied (status ${p.status})`)
    add(p.jobNo, p.approved, 'permit_approved', null, 'export', ref('APPRDT'), `${p.permitType} ${p.permitNo} approved`)
    if (!p.approved && p.status === 'PND') add(p.jobNo, p.applied, 'permit_pending', cause, 'export', ref('STATUS'), `${p.permitType} still pending (no approval date)`)
  }
  for (const t of s.tracker) {
    if (!t.remarks) continue
    const cause = causeOfRemark(t.remarks, t.jobNo.startsWith('IM') ? 'IMPORT' : 'EXPORT')
    add(t.jobNo, t.eta, 'tracker_remark', cause, 'tracker', `Ops_Tracker.xlsx › ${t.sheet} › row ${t.rowNo} › remarks`,
      `Tracker remark: "${s.masker.mask(t.remarks).text}"${cause ? '' : ' (names no cause)'}`)
  }
  for (const { email: e, links } of s.emailLinks) {
    for (const { jobNo } of links) {
      const summary = emailSummary(e)
      add(jobNo, e.sentAt, e.category, e.cause, 'email', `emails/${e.id}.eml`, s.masker.mask(summary).text)
    }
  }
  for (const { doc: d, jobNo } of s.docLinks) {
    if (!jobNo) continue
    const at = d.fields.received ?? d.fields.date
    const pages = d.pageFrom === d.pageTo ? `p${d.pageFrom}` : `p${d.pageFrom}-${d.pageTo}`
    add(jobNo, at, `document_${d.type}`, null, 'document', `documents/${d.file} › ${pages}`,
      `${label(d.type)} ${d.method === 'text' ? '(text PDF)' : `(scan, OCR ${d.confidence ?? '?'}%${d.readable ? '' : ', not readable: check the original'})`}`)
  }
  return n
}

function emailSummary(e: Email): string {
  const f = e.facts
  switch (e.category) {
    case 'dd_invoice': return `Carrier D&D invoice: discharge ${f.discharged}, empty return ${f.emptyReturned}, free ${f.freeDays} days, ${f.chargeableDays} chargeable days, RM ${f.totalRm}`
    case 'pre_alert': return `Pre-alert: ETA ${f.eta}, free time ${f.freeDays} days from discharge`
    case 'released': return `Customs release obtained and D/O issued; free time ends ${f.freeTimeEnds ?? '?'}`
    case 'vessel_delay': return `Vessel delay (${f.reason}); revised ETA ${f.revisedEta} (was ${f.previousEta})`
    case 'congestion': return `Terminal congestion advisory: delays up to ${f.delayDays} days`
    case 'consignee_not_ready': return `Consignee asked to hold delivery: warehouse full until ${f.until ?? '?'}`
    case 'haulier_shortage': return `Haulier: no trailer available; earliest pickup ${f.earliestPickup ?? '?'}`
    case 'rolled': return `Carrier rolled the cargo (${f.reason ?? 'reason not given'}) to the next sailing ${f.nextSailing ?? '?'}`
    case 'booking_cutoff': return `Carrier: containers did not make the cut-off; next sailing ${f.nextSailing ?? '?'}`
    case 'missed_cutoff': return `Documents arrived after the cut-off; next vessel ${f.nextSailing ?? '?'}`
    case 'cutoff_docs': return `Cut-off ${f.cutoff ?? '?'}: invoice, packing list and shipping instruction still missing`
    case 'hs_query': return `Customs queried the HS classification (declared ${f.declaredHs ?? '?'}, suggested ${f.suggestedHs ?? '?'})`
    case 'customs_exam': return `Selected for physical examination on ${f.examDate ?? '?'}`
    case 'doc_mismatch': return `Document mismatch: B/L does not match invoice / packing list${f.fields ? ` (${f.fields})` : ''}`
    case 'empty_shortage': return `Depot: no empty container available until ${f.until ?? '?'}`
    case 'free_time_warning': return `Free time warning: ends ${f.freeTimeEnds ?? '?'}`
    case 'dd_explain': return `D&D explanation sent to the customer${f.amountRm ? `: RM ${f.amountRm}` : ''}`
    case 'shipment_advice': return `Job opened: ${f.goods ?? 'goods'}${f.units ? `, ${f.units} units` : ''}`
    case 'customer_chase': return `Customer asked for an update: "${e.subject}"`
    default: return `${e.subject}`
  }
}
