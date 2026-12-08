import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Masker, Party } from '../privacy/mask.ts'
import { classifyPage, extractFields, type DocFields, type DocType } from './fields.ts'
import { enhance, MIN_READABLE_WORDS, ocrPage, rotate, type OcrWord } from './ocr.ts'
import { pdfImages, pdfText, readPdfBytes } from './pdf.ts'
import { redactPage } from './redact.ts'

// Reads every PDF in the document store: text PDFs through pdf.js, scans through local OCR.
// A bundle (several documents in one file) is split where the page type changes.

export interface PageResult { page: number, type: DocType, text: string, method: 'text' | 'ocr' | 'ocr-enhanced', confidence: number | null,
  rotation: number, words: OcrWord[], width: number, height: number }
export interface DocumentRecord { file: string, sha256: string, pageFrom: number, pageTo: number, type: DocType, method: string, confidence: number | null,
  rotation: number, readable: boolean, fields: DocFields, textMasked: string, sensitive: string[], text: string }

interface Sealer { seal: (s: string) => string, unseal: (s: string) => string }

/** Below this OCR confidence a page is "not readable": its fields are not trusted, and staff are told to open the original. */
export const READABLE_CONFIDENCE = 55

async function pagesOf(db: DatabaseSync, sealer: Sealer, path: string, previewDir: string | null, masker: Masker, refreshPreviews = false): Promise<PageResult[]> {
  const bytes = readPdfBytes(path)
  const text = await pdfText(bytes)
  if (text.every(p => p.text.replace(/\s/g, '').length >= 20)) {
    return text.map(p => ({ page: p.page, type: classifyPage(p.text), text: p.text, method: 'text', confidence: null, rotation: 0, words: [], width: 0, height: 0 }))
  }
  const sha = createHash('sha256').update(bytes).digest('hex')
  const preview = (page: number) => join(previewDir!, `${sha.slice(0, 16)}-p${page}.png`)
  const cached = db.prepare('SELECT sealed FROM ocr_cache WHERE sha256 = ?').get(sha) as { sealed: string } | undefined
  if (cached) {
    const pages = JSON.parse(sealer.unseal(cached.sealed)) as PageResult[]
    // Redraw the previews with the current redaction rules from the cached words: the page is rendered, turned and
    // enhanced exactly as when it was read, so the word boxes still fit.
    if (previewDir && refreshPreviews) {
      const images = await pdfImages(bytes)
      for (const p of pages.filter(x => x.method !== 'text')) {
        let png = images[p.page - 1]!
        if (p.rotation) png = await rotate(png, p.rotation)
        if (p.method === 'ocr-enhanced') png = await enhance(png, 2)
        await redactPage({ text: p.text, confidence: p.confidence ?? 0, rotation: p.rotation, method: p.method, words: p.words, width: p.width, height: p.height, png },
          masker, preview(p.page))
      }
    }
    return pages
  }
  const images = await pdfImages(bytes)
  const pages: PageResult[] = []
  for (const [i, png] of images.entries()) {
    const existing = text[i]?.text ?? ''
    if (existing.replace(/\s/g, '').length >= 20) {
      pages.push({ page: i + 1, type: classifyPage(existing), text: existing, method: 'text', confidence: null, rotation: 0, words: [], width: 0, height: 0 })
      continue
    }
    const ocr = await ocrPage(png)
    pages.push({ page: i + 1, type: classifyPage(ocr.text), text: ocr.text, method: ocr.method as PageResult['method'], confidence: Math.round(ocr.confidence),
      rotation: ocr.rotation, words: ocr.words, width: ocr.width, height: ocr.height })
    if (previewDir) await redactPage(ocr, masker, preview(i + 1))
  }
  db.prepare('INSERT OR REPLACE INTO ocr_cache (sha256, sealed) VALUES (?, ?)').run(sha, sealer.seal(JSON.stringify(pages)))
  return pages
}

const readableWords = (p: PageResult) => p.words.filter(w => w.confidence > 60 && /^[A-Za-z]{3,}[.,:]?$/.test(w.text)).length

/** Personal content on a page that the text alone does not show: an ID card, a signature, handwriting. */
function sensitiveOf(page: PageResult): string[] {
  const found: string[] = []
  if (page.type === 'id_card') found.push('id_card')
  if (/\bsign(?:ed|ature)\b|tandatangan/i.test(page.text)) found.push('signature')
  // Handwriting reads as a run of low-confidence words on an otherwise readable page.
  const weak = page.words.filter(w => w.confidence < 40 && w.text.length > 2).length
  if (page.method !== 'text' && readableWords(page) >= MIN_READABLE_WORDS && weak >= 8) found.push('handwriting')
  if (/\b(?:pls|please)\s+call\b/i.test(page.text)) found.push('handwriting')
  return [...new Set(found)]
}

/** Text that may leave this module: masked, and for OCR pages only the confident words. */
function maskedText(page: PageResult, masker: Masker): string {
  if (page.type === 'id_card') return '[ID card copy: content withheld]'
  const text = page.method === 'text' ? page.text : page.words.filter(w => w.confidence >= 60).map(w => w.text).join(' ')
  return page.method === 'text' ? masker.mask(text).text : masker.maskOcr(text).text
}

export async function readDocuments(db: DatabaseSync, exportDir: string, parties: Party[], masker: Masker, sealer: Sealer,
  options: { previewDir?: string, refreshPreviews?: boolean, onProgress?: (file: string, n: number, total: number) => void } = {}): Promise<DocumentRecord[]> {
  const dir = join(exportDir, 'documents')
  if (options.previewDir) mkdirSync(options.previewDir, { recursive: true })
  const files = readdirSync(dir).filter(f => f.toLowerCase().endsWith('.pdf')).sort()
  const records: DocumentRecord[] = []
  for (const [n, file] of files.entries()) {
    options.onProgress?.(file, n + 1, files.length)
    let pages: PageResult[]
    try {
      pages = await pagesOf(db, sealer, join(dir, file), options.previewDir ?? null, masker, options.refreshPreviews)
    }
    catch (error) {
      records.push({ file, sha256: '', pageFrom: 1, pageTo: 1, type: 'other', method: 'refused', confidence: null, rotation: 0, readable: false,
        fields: {}, textMasked: `[file not read: ${(error as Error).message}]`, sensitive: [], text: '' })
      continue
    }
    // Split a bundle into its documents: a new document starts where the page type changes.
    const groups: PageResult[][] = []
    for (const page of pages) {
      const last = groups.at(-1)
      if (last && (last[0]!.type === page.type || page.type === 'other')) last.push(page)
      else groups.push([page])
    }
    for (const group of groups) {
      const head = group[0]!
      const text = group.map(p => p.text).join('\n')
      const confidence = group.every(p => p.confidence === null) ? null : Math.min(...group.map(p => p.confidence ?? 100))
      const readable = group.every(p => p.method === 'text' || ((p.confidence ?? 0) >= READABLE_CONFIDENCE && readableWords(p) >= MIN_READABLE_WORDS))
      const fileIds = fieldsFromName(file)
      const fields = head.type === 'id_card' ? {} : { ...extractFields(head.type, text, parties) }
      for (const [k, v] of Object.entries(fileIds)) if (!(k in fields)) (fields as Record<string, unknown>)[k] = v
      records.push({ file, sha256: createHash('sha256').update(readFileSync(join(dir, file))).digest('hex'), pageFrom: head.page, pageTo: group.at(-1)!.page, type: head.type, method: head.method, confidence, rotation: head.rotation,
        readable, fields, textMasked: group.map(p => maskedText(p, masker)).join('\n'), sensitive: [...new Set(group.flatMap(sensitiveOf))], text })
    }
  }
  return records
}

/** Identifiers in a file name: BL_<B/L>.pdf, K1_<job>.pdf, PERMIT_<job>.pdf, DO_<B/L>.pdf, INV_<invoice>.pdf, scan_<date>_<time>_<n>.pdf. */
function fieldsFromName(file: string): DocFields {
  const out: DocFields = {}
  const job = file.match(/(?:IM|EX)\d{6}/i)
  if (job) out.jobNo = job[0].toUpperCase()
  const bl = file.match(/(?:MRDN|ORCH|PLCN|TJMR)\d{8}/)
  if (bl) out.blNo = bl[0]
  const inv = file.match(/[SE]I-\d{2}-\d{4}/)
  if (inv) out.invoiceNo = inv[0]
  const scan = file.match(/^scan_(\d{4})(\d{2})(\d{2})_/)
  if (scan) out.received = `${scan[1]}-${scan[2]}-${scan[3]}`
  return out
}

