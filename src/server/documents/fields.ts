import { containerCheckDigitOk, isoDate } from '../legacy/normalise.ts'
import type { Party } from '../privacy/mask.ts'

// Page classification and field extraction for shipping documents, from pdf.js text or OCR text.
// Runs locally on the raw text. Only business fields and party ids leave this module; names stay here.

export type DocType = 'bl' | 'invoice' | 'packing_list' | 'k1' | 'k2' | 'permit' | 'delivery_order' | 'id_card' | 'notice' | 'other'

export interface DocFields {
  blNo?: string, jobNo?: string, vessel?: string, voyage?: string, date?: string, containers?: string[], packages?: number,
  packageUnit?: string, grossKg?: number, netKg?: number, quantity?: number, description?: string, invoiceNo?: string,
  formNo?: string, hsCode?: string, cifMyr?: string, dutyMyr?: string, status?: string, permitNo?: string, permitType?: string,
  doNo?: string, freightTerms?: string, partyIds?: string[], consigneeAsWritten?: string, consigneeId?: string, totalValue?: string,
  currency?: string, received?: string,
}

const TYPES: [DocType, RegExp][] = [
  ['id_card', /IDENTITY CARD|KAD PENGENALAN|MYKAD|WARGANEGARA/i],
  ['bl', /BILL OF LADING|NON-NEGOTIABLE COPY/i],
  ['invoice', /COMMERCIAL INVOICE/i],
  ['packing_list', /PACKING LIST/i],
  ['k1', /FORM\s+K1\b|DECLARATION FORM K1/i],
  ['k2', /FORM\s+K2\b|DECLARATION FORM K2/i],
  ['permit', /^\s*PERMIT\b|PERMIT APPLICATION|APPROVAL CERTIFICATE|EXPORT LICEN[CS]E|IMPORT PERMIT/im],
  ['delivery_order', /DELIVERY ORDER|\bD\/O NO\b/i],
  ['notice', /NOTICE|NOTIFICATION|QUERY|ADVICE|REMINDER|PERINGATAN/i],
]

/** pdf.js and OCR may put several spaces between words ("COMMERCIAL  INVOICE"): one space is enough for the rules. */
const spaced = (text: string) => text.replace(/[ \t]+/g, ' ')

export function classifyPage(raw: string): DocType {
  const text = spaced(raw)
  const head = text.split('\n').slice(0, 8).join('\n')
  return (TYPES.find(([, re]) => re.test(head)) ?? TYPES.find(([, re]) => re.test(text)))?.[0] ?? 'other'
}

const CARRIERS = ['MRDN', 'ORCH', 'PLCN', 'TJMR']
const OCR_DIGIT: Record<string, string> = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6' }
const OCR_LETTER: Record<string, string> = { '0': 'O', '1': 'I', '2': 'Z', '5': 'S', '8': 'B', '6': 'G' }

const distance = (a: string, b: string) => [...a].filter((c, i) => c !== b[i]).length

/** B/L numbers, allowing one misread letter in the carrier prefix ("TIMR" for "TJMR"). */
export function blNumbersIn(text: string): string[] {
  const found = new Set<string>()
  for (const m of text.toUpperCase().matchAll(/\b([A-Z0-9]{4})\s?(2\d{7})\b/g)) {
    const prefix = [...m[1]!].map(ch => OCR_LETTER[ch] ?? ch).join('')
    const carrier = CARRIERS.find(c => distance(c, prefix) <= 1)
    if (carrier) found.add(`${carrier}${m[2]}`)
  }
  return [...found]
}

/** Container numbers, repairing the usual OCR confusions (O/0, I/1) when the check digit then passes. */
export function containersInOcr(text: string): string[] {
  const found = new Set<string>()
  for (const m of text.toUpperCase().matchAll(/\b([A-Z0-9]{4})[ -]?([A-Z0-9]{6})[ -]?([A-Z0-9])\b/g)) {
    const owner = [...m[1]!].map(ch => OCR_LETTER[ch] ?? ch).join('')
    const serial = [...`${m[2]}${m[3]}`].map(ch => OCR_DIGIT[ch] ?? ch).join('')
    const candidate = `${owner}${serial}`
    if (containerCheckDigitOk(candidate)) found.add(candidate)
  }
  return [...found]
}

/** 1,234.5 and 1.234,5 are both 1234.5: documents use either style. */
const number = (s: string | undefined) => {
  if (s === undefined) return undefined
  const european = /^\d{1,3}(\.\d{3})+,\d+$|^\d+,\d{1,2}$/.test(s)
  return Number(european ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, ''))
}
const first = (text: string, re: RegExp) => text.match(re)?.[1]?.trim()

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const COMPANY_END = String.raw`(?:Sdn\.?\s*Bhd\.?|Berhad|Bhd\.?|Enterprise|Trading|Co\.?,?\s*Ltd\.?|Pte\.?\s*Ltd\.?|Ltd\.?|Inc\.?|GmbH|LLC|Pvt\.?\s*Ltd\.?)`
const coreOf = (name: string) => name.replace(new RegExp(String.raw`[\s,]*${COMPANY_END}\s*$`, 'i'), '').trim()

/** The parties named in a text, and, for each, the name exactly as written there (to spot a changed name). */
export function partiesIn(text: string, parties: Party[]): { id: string, asWritten: string, start: number }[] {
  const flat = text.replace(/\s+/g, ' ')
  const out: { id: string, asWritten: string, start: number }[] = []
  for (const p of parties) {
    const core = coreOf(p.name)
    if (core.length < 4) continue
    const re = new RegExp(String.raw`${core.split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(String.raw`\s+`)}(?:\s+[A-Z][\w&.'-]*){0,3}?\s*,?\s*${COMPANY_END}`, 'gi')
    for (const m of flat.matchAll(re)) out.push({ id: p.id, asWritten: m[0], start: m.index ?? 0 })
    if (!out.some(o => o.id === p.id) && new RegExp(String.raw`\b${core.replace(/\s+/g, String.raw`\s+`)}\b`, 'i').test(flat)) {
      out.push({ id: p.id, asWritten: core, start: flat.search(new RegExp(core.replace(/\s+/g, String.raw`\s+`), 'i')) })
    }
  }
  return out.sort((a, b) => a.start - b.start)
}

/** True when two ways of writing a company name differ by more than punctuation, spacing or case (SOP-IMP-07 2.2). */
export function namesDiffer(a: string, b: string): boolean {
  return squash(a) !== squash(b)
}

export function officialName(parties: Party[], id: string): string {
  return parties.find(p => p.id === id)?.name ?? ''
}

export function extractFields(type: DocType, raw: string, parties: Party[]): DocFields {
  const text = spaced(raw)
  const f: DocFields = {}
  const bls = blNumbersIn(text)
  if (bls.length) f.blNo = bls[0]
  const job = text.match(/\b(IM|EX)\s?(26\d{4})\b/i)
  if (job) f.jobNo = `${job[1]!.toUpperCase()}${job[2]}`
  const vv = text.match(/\b(MERIDIAN|ORCHID|PELICAN|TANJUNG)\s+([A-Z]+)\s+V\.?\s?(\d{2}[NSEW])\b/i)
  if (vv) {
    f.vessel = `${vv[1]} ${vv[2]}`.toUpperCase()
    f.voyage = vv[3]!.toUpperCase()
  }
  const containers = containersInOcr(text)
  if (containers.length) f.containers = containers
  const date = first(text, /\b(\d{2}\/\d{2}\/\d{4})\b/)
  if (date) f.date = isoDate(date) ?? undefined
  const received = text.match(/RECEIVED\s+(\d{1,2}\s+[A-Z]{3}\s+\d{4})/i)
  if (received) f.received = isoDate(received[1]!.replace(/\s+/g, ' ')) ?? undefined
  const named = partiesIn(text, parties)
  if (named.length) f.partyIds = [...new Set(named.map(n => n.id))]

  if (type === 'bl') {
    const pk = text.match(/\b(\d[\d,]*)\s+(CARTONS|PACKAGES|PALLETS|ROLLS|CASES|DRUMS|BAGS|PCS|CRATES|BUNDLES|CYLINDERS|COILS|SKIDS)\b/i)
    if (pk) {
      f.packages = number(pk[1])
      f.packageUnit = pk[2]!.toUpperCase()
    }
    f.grossKg = number(first(text, /\b(\d[\d,.]*\d)\s*KGS?\b/i))
    f.description = first(text, /Description of goods:\s*(.+)/i)
    f.freightTerms = first(text, /\b(PREPAID|COLLECT)\b/i)?.toUpperCase()
    consignee(f, text, parties, /CONSIGNEE/i, /NOTIFY/i)
  }
  if (type === 'invoice') {
    f.invoiceNo = first(text, /\b([SE]I-\d{2}-\d{4})\b/)
    const lines = [...text.matchAll(/^(.+?)\s+(\d[\d,]*)\s+(\d+\.\d+)\s+([\d,]+\.\d{2})\s*$/gm)]
    if (lines.length) {
      f.quantity = lines.reduce((s, l) => s + (number(l[2]) ?? 0), 0)
      f.description = lines[0]![1]!.replace(/\s*-\s*type [A-Z]$/i, '').trim()
    }
    const total = text.match(/TOTAL[^:\n]*:\s*([A-Z]{3})\s*([\d,]+\.\d{2})/i)
    if (total) {
      f.currency = total[1]!.toUpperCase()
      f.totalValue = total[2]!.replace(/,/g, '')
    }
    consignee(f, text, parties, /BUYER|CONSIGNEE/i, /Description|Contact/i, 'last')
  }
  if (type === 'packing_list') {
    f.invoiceNo = first(text, /\b([SE]I-\d{2}-\d{4})\b/)
    const totals = text.match(/TOTAL:?\s*(\d[\d,]*)\s*cartons\s*Net\s*([\d,.]+)\s*kg\s*Gross\s*([\d,.]+)\s*kg/i)
    if (totals) {
      f.packages = number(totals[1])
      f.packageUnit = 'CARTONS'
      f.netKg = number(totals[2])
      f.grossKg = number(totals[3])
    }
    consignee(f, text, parties, /CONSIGNEE/i, /Description/i)
  }
  if (type === 'k1' || type === 'k2') {
    f.formNo = first(text, /\b(K[12]\/\d{2}\/PKL\/\d{7})\b/)
    const hs = text.match(/^\s*(\d{8})\s+(.+?)\s+([\d,]+)\s*$/m)
    if (hs) {
      f.hsCode = hs[1]
      f.description = hs[2]!.trim()
      f.quantity = number(hs[3])
    }
    const values = text.match(/([\d,]+\.\d{2})\s+(\d\.\d{4})\s+([\d,]+\.\d{2})/)
    if (values) {
      f.cifMyr = values[1]!.replace(/,/g, '')
      f.dutyMyr = values[3]!.replace(/,/g, '')
    }
    f.status = first(text, /STATUS:?\s*([A-Z /]+)/)?.trim()
    consignee(f, text, parties, /IMPORTER|EXPORTER/i, /VESSEL/i, 'first')
  }
  if (type === 'permit') {
    f.permitNo = first(text, /\b(PRM\d{6})\b/)
    f.permitType = text.split('\n').map(l => l.trim()).filter(Boolean)[1]
    f.hsCode = first(text, /HS\s*(\d{8})/)
    f.description = first(text, /Goods:\s*(.+?)\s+HS/i)
    f.status = first(text, /Status:\s*([A-Z]+)/i)?.toUpperCase()
  }
  if (type === 'delivery_order') {
    f.doNo = first(text, /\b(D[O0]\d{6})\b/)?.replace('D0', 'DO')
  }
  return f
}

/** The consignee block: the party named between the label and the next section, as written. */
function consignee(f: DocFields, text: string, parties: Party[], label: RegExp, until: RegExp, pick: 'first' | 'last' = 'last') {
  const start = text.search(label)
  if (start < 0) return
  const rest = text.slice(start)
  const end = rest.slice(10).search(until)
  const block = end < 0 ? rest : rest.slice(0, end + 10)
  const named = partiesIn(block, parties)
  const chosen = pick === 'first' ? named[0] : named.at(-1)
  if (!chosen) return
  f.consigneeId = chosen.id
  f.consigneeAsWritten = chosen.asWritten
}
