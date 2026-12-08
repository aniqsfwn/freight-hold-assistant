import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { csvRecords } from '../legacy/files.ts'
import { isoDate } from '../legacy/normalise.ts'
import { pdfText, readPdfBytes } from '../documents/pdf.ts'
import type { Masker } from '../privacy/mask.ts'

// The company's own files: procedures (with a version register) and closed cases, cut into cited chunks.

export interface KbDoc { kind: 'procedure' | 'case', code: string, version: number | null, title: string, status: 'current' | 'superseded',
  effective: string | null, file: string, pages: number, meta: Record<string, unknown> }
export interface KbChunk { section: string, heading: string, page: number, text: string }

const BOILERPLATE = /Fictional document for a training exercise|^Selat Bestari Logistics \||Page \d+ of \d+/

/** Numbered sections ("3. Actions") and subsections ("3.4 ..."): one chunk per subsection, or per section without any. */
export function sectionChunks(pages: { page: number, text: string }[], prefix: string): KbChunk[] {
  const chunks: KbChunk[] = []
  let heading = ''
  let headingNo = ''
  let current: KbChunk | null = null
  let sectionBody: KbChunk | null = null
  const flush = () => {
    if (current?.text.trim()) chunks.push(current)
    current = null
  }
  for (const { page, text } of pages) {
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\s{2,}/g, ' ').trim()
      if (!line || BOILERPLATE.test(line)) continue
      const top = line.match(/^(\d{1,2})\.\s+(.+)$/)
      const sub = line.match(/^(\d{1,2}\.\d{1,2})\s+(.+)$/)
      if (sub) {
        flush()
        if (sectionBody?.text.trim()) chunks.push(sectionBody)
        sectionBody = null
        current = { section: sub[1]!, heading: `${prefix} › ${headingNo}. ${heading}`, page, text: sub[2]! }
      }
      else if (top) {
        flush()
        if (sectionBody?.text.trim()) chunks.push(sectionBody)
        headingNo = top[1]!
        heading = top[2]!
        sectionBody = { section: headingNo, heading: `${prefix} › ${headingNo}. ${heading}`, page, text: '' }
      }
      else if (current) current.text += ` ${line}`
      else if (sectionBody) sectionBody.text += `${sectionBody.text ? '\n' : ''}${line}`
    }
  }
  flush()
  if (sectionBody && (sectionBody as KbChunk).text.trim()) chunks.push(sectionBody)
  return chunks
}

export async function readProcedures(companyDir: string): Promise<{ doc: KbDoc, chunks: KbChunk[] }[]> {
  const dir = join(companyDir, 'procedures')
  const register = csvRecords(readFileSync(join(dir, 'PROCEDURE_REGISTER.csv'), 'utf8'))
  const out: { doc: KbDoc, chunks: KbChunk[] }[] = []
  for (const r of register) {
    const pages = await pdfText(readPdfBytes(join(dir, r.file!)))
    const doc: KbDoc = { kind: 'procedure', code: r.doc_code!, version: Number(r.version), title: r.title ?? '', file: r.file!,
      status: /current/i.test(r.status ?? '') ? 'current' : 'superseded', effective: isoDate(r.effective_date), pages: pages.length, meta: {} }
    out.push({ doc, chunks: sectionChunks(pages, `${doc.code} v${doc.version} ${doc.title}`) })
  }
  return out
}

/**
 * Practice in a closed case that the current procedures forbid. A case that shows it is still shown as history,
 * with this warning, and never as an example to follow.
 */
const BAD_PRACTICE: [RegExp, string][] = [
  [/promis\w* (?:a |the )?(?:waiver|refund|release|delivery|date)|would definitely be (?:released|delivered|shipped)|janji/i, 'promised a release date, waiver or refund (POL-02 3.1, 3.2)'],
  [/agreed to waive|waived? (?:the )?D&D (?:by phone|without)|waived? without (?:supervisor|approval)/i, 'agreed a waiver without a supervisor (POL-01 4.1, 4.3)'],
  [/saw it (?:the )?next (?:morning|day)|replied (?:\d+ )?days? later|lambat balas|no reply for/i, 'slow response to a query (SOP-IMP-01 3.1: same working day)'],
  [/estimat\w* (?:the )?VGM|VGM (?:was )?estimated|anggar/i, 'estimated a VGM for the exporter (SOP-EXP-01 4.3)'],
  [/another company'?s permit|permit (?:of|from) another/i, "used another company's permit (SOP-IMP-04 3.4)"],
  [/\b(?:we|handler|company)\s+advanced\b|paid (?:the )?duty (?:for|on behalf of) the customer/i, 'advanced duty without credit approval (SOP-IMP-05 3.2)'],
  [/another customer'?s|sent (?:the )?(?:IC|identity card)|data incident/i, "sent another customer's or personal data (POL-02 3.4)"],
  [/gated? in without (?:the )?(?:licence|permit|K2)/i, 'gated in without the licence (SOP-EXP-02 4.3)'],
]

export function caseQuality(text: string): { quality: 'complete' | 'incomplete' | 'bad_practice', notes: string[] } {
  const notes: string[] = []
  for (const [re, note] of BAD_PRACTICE) if (re.test(text)) notes.push(note)
  const incomplete = /not recorded|tidak direkod|TBC|to be confirmed|\?\?\?/i.test(text) || !/5\.\s*Outcome/i.test(text) || !/3\.\s*Cause found/i.test(text)
  if (incomplete) notes.push('incomplete record')
  return { quality: notes.some(n => n !== 'incomplete record') ? 'bad_practice' : incomplete ? 'incomplete' : 'complete', notes }
}

/** The cause a closed case records, from its fixed "3. Cause found" wording; used to show similar cases by cause. */
const CASE_CAUSES: [RegExp, string][] = [
  [/vessel arrived later/i, 'vessel_delay'], [/terminal was congested/i, 'congestion'], [/delivery order because freight was unpaid/i, 'do_hold_freight'],
  [/documents did not agree/i, 'doc_mismatch'], [/selected for physical examination/i, 'customs_exam'], [/warehouse could not receive/i, 'consignee_not_ready'],
  [/Duty and tax had not been paid/i, 'duty_unpaid'], [/questioned the tariff code/i, 'hs_query'], [/declared value/i, 'valuation_query'],
  [/import permit or agency approval/i, 'import_permit'], [/Verified gross mass/i, 'vgm_missing'], [/export licence or certificate/i, 'export_permit'],
  [/no empty containers/i, 'empty_shortage'], [/rolled the cargo/i, 'rolled'], [/after the vessel cut-off/i, 'late_docs'],
  [/No trailer or driver/i, 'haulier_shortage'], [/queried the export declaration/i, 'k2_query'],
]

export function caseCause(text: string): string | null {
  const found = text.match(/3\.\s*Cause found\s*\n([\s\S]*?)(?:\n\d\.\s|$)/)?.[1] ?? text
  return CASE_CAUSES.find(([re]) => re.test(found))?.[1] ?? null
}

/** A closed case, masked before it is cut into chunks: personal data never reaches the index. */
export async function readCase(companyDir: string, row: Record<string, string>, masker: Masker): Promise<{ doc: KbDoc, chunks: KbChunk[] }> {
  const pages = await pdfText(readPdfBytes(join(companyDir, 'closed_cases', row.file!)))
  const masked = pages.map(p => ({ page: p.page, text: masker.mask(p.text).text }))
  // The header table wraps names over several lines, which no text rule can mask reliably. It is dropped and
  // rebuilt from the case index: the customer as a token, the handler always as [STAFF].
  for (const p of masked) {
    const start = p.text.search(/^Job\s+Direction/m)
    const end = p.text.search(/^1\.\s/m)
    if (start < 0 || end < start) continue
    const customer = p.text.slice(start, end).match(/\[CUSTOMER_P\d+\]/)?.[0] ?? '[CUSTOMER]'
    const header = `Job ${row.job_no} | ${row.direction} | carrier ${row.carrier} | customer ${customer} | closed ${row.closed_date} | handler [STAFF]\n`
    p.text = p.text.slice(0, start) + header + p.text.slice(end)
  }
  const full = masked.map(p => p.text).join('\n')
  const { quality, notes } = caseQuality(full)
  const doc: KbDoc = { kind: 'case', code: row.case_id!, version: null, title: `Closed case ${row.case_id} (${row.direction?.toLowerCase()}, ${row.carrier})`,
    status: 'current', effective: row.closed_date ?? null, file: row.file!, pages: pages.length,
    meta: { direction: row.direction, carrier: row.carrier, jobNo: row.job_no, cause: caseCause(full), quality, notes, pages: masked } }
  return { doc, chunks: sectionChunks(masked, doc.title) }
}

export function readCaseIndex(companyDir: string): Record<string, string>[] {
  return csvRecords(readFileSync(join(companyDir, 'closed_cases', 'CASE_INDEX.csv'), 'utf8'))
}
