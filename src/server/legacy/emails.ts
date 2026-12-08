import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readLegacyText } from './files.ts'
import { BL_NO, containersIn, isoDate, JOB_NO } from './normalise.ts'

// The exported mailbox: plain-text .eml files from carriers, customs notifications, customers, hauliers and staff.
// Each message is classified by plain rules (the senders use fixed wording), and its facts are read by code.

export type Cause =
  | 'doc_mismatch' | 'valuation_query' | 'hs_query' | 'customs_exam' | 'import_permit' | 'duty_unpaid' | 'do_hold_freight'
  | 'vessel_delay' | 'congestion' | 'consignee_not_ready' | 'haulier_shortage'
  | 'late_docs' | 'vgm_missing' | 'k2_query' | 'export_permit' | 'rolled' | 'empty_shortage'

export interface Email {
  id: string, sentAt: string, fromRole: string, fromCarrier: string | null, subject: string, body: string, category: string,
  cause: Cause | null, jobs: string[], bls: string[], containers: string[], vessel: string | null, voyage: string | null,
  terminal: string | null, facts: Record<string, string>,
}

const CARRIER_DOMAINS: Record<string, string> = { 'meridian-agency': 'MRDN', 'orchid-agency': 'ORCH', 'pelican-agency': 'PLCN', 'tanjung-agency': 'TJMR' }
const TERMINALS: [RegExp, string][] = [[/westport/i, 'WPT'], [/northport/i, 'NPT']]

interface Rule { category: string, cause?: Cause, test: RegExp, facts?: (body: string) => Record<string, string | null> }

const date = (re: RegExp) => (body: string) => isoDate(body.match(re)?.[1])

// Order matters: the first rule that matches wins. Quoted and forwarded text is part of the body on purpose:
// "RE: K1" messages carry the customs wording in the quote.
const RULES: Rule[] = [
  { category: 'dd_invoice', test: /Please find D&D invoice/i, facts: b => ({
    discharged: date(/Discharge date (\d{2}\/\d{2}\/\d{4})/)(b), emptyReturned: date(/empty return (\d{2}\/\d{2}\/\d{4})/)(b), freeDays: b.match(/free time (\d+) days/i)?.[1] ?? null,
    chargeableDays: b.match(/(\d+) chargeable/i)?.[1] ?? null, totalRm: b.match(/Total RM ([\d,.]+\d)/i)?.[1]?.replace(/,/g, '') ?? null }) },
  { category: 'pre_alert', test: /ETA Port Klang .* Free time \(combined D&D\)/is, facts: b => ({ eta: date(/ETA Port Klang \(.*?\)\)? (\d{2}\/\d{2}\/\d{4})/)(b),
    freeDays: b.match(/is (\d+) days from discharge/)?.[1] ?? null }) },
  { category: 'released', test: /Customs release obtained and D\/O issued/i, facts: b => ({ freeTimeEnds: date(/Free time ends (\S+?)\.?$/m)(b) }) },
  // Before the mismatch rule: a K2 query also says "do not match the invoice", but it is Customs querying the
  // exporter's declaration, not the shipper's documents disagreeing.
  { category: 'k2_query', cause: 'k2_query', test: /K2 export declaration queried/i },
  { category: 'doc_mismatch', cause: 'doc_mismatch', test: /B\/L details do not match the invoice|waiting for the shipper to amend the B\/L/i,
    facts: b => ({ fields: b.match(/\(([^)]*(?:name|weight|quantity|description)[^)]*)\)/i)?.[1] ?? null }) },
  { category: 'valuation_query', cause: 'valuation_query', test: /valuation (unit|query)|declared CIF value is lower/i },
  { category: 'hs_query', cause: 'hs_query', test: /Tariff classification of|queried the HS classification/i, facts: b => ({
    declaredHs: b.match(/declared under HS (\d{8})/)?.[1] ?? null, suggestedHs: b.match(/Customs suggests HS (\d{8})/)?.[1] ?? null }) },
  { category: 'customs_exam', cause: 'customs_exam', test: /selected for physical examination/i, facts: b => ({ examDate: date(/Examination scheduled (\S+?)\.?\s/)(b) }) },
  { category: 'export_permit', cause: 'export_permit', test: /is still pending approval\. K2 cannot be approved/i, facts: b => ({ permit: b.match(/The (.+?) is still pending/)?.[1] ?? null }) },
  { category: 'import_permit', cause: 'import_permit', test: /has not been approved\. Agency requested|Application still processing, no approval number/i,
    facts: b => ({ permit: b.match(/The (.+?) for .+? has not been approved/)?.[1] ?? null }) },
  { category: 'duty_unpaid', cause: 'duty_unpaid', test: /Import duty and SST payable|not received funds/i },
  { category: 'do_hold', cause: 'do_hold_freight', test: /cannot be released\. Ocean freight|freight under B\/L .* is unpaid|D\/O pending, outstanding charges at origin/i },
  { category: 'vessel_delay', cause: 'vessel_delay', test: /is delayed due to/i, facts: b => ({ reason: b.match(/delayed due to (.+?)\. Revised/)?.[1] ?? null,
    revisedEta: date(/Revised ETA Port Klang: (\S+)/)(b), previousEta: date(/\(previously (\S+?)\)/)(b) }) },
  { category: 'congestion', cause: 'congestion', test: /yard utilisation|vessel bunching/i, facts: b => ({ delayDays: b.match(/delays of up to (\d+) days/)?.[1] ?? null }) },
  { category: 'consignee_not_ready', cause: 'consignee_not_ready', test: /warehouse is full until|Gudang penuh/i, facts: b => ({ until: date(/full until (\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)/)(b) }) },
  { category: 'haulier_shortage', cause: 'haulier_shortage', test: /no trailer available/i, facts: b => ({ earliestPickup: date(/Earliest pickup (\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)/)(b) }) },
  { category: 'free_time_warning', test: /note free time ends/i, facts: b => ({ freeTimeEnds: date(/free time ends (\S+?)\.?\s/)(b) }) },
  { category: 'cutoff_docs', cause: 'late_docs', test: /We still do not have the final invoice/i, facts: b => ({ cutoff: date(/Vessel cut-off is (\S+?)\.?\s/)(b) }) },
  { category: 'missed_cutoff', cause: 'late_docs', test: /documents received after the cut-off/i, facts: b => ({ nextSailing: date(/next vessel (\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)/)(b) }) },
  { category: 'vgm_missing', cause: 'vgm_missing', test: /not received the VGM/i },
  { category: 'rolled', cause: 'rolled', test: /rolled to the next sailing/i, facts: b => ({ reason: b.match(/due to (space constraint)/i)?.[1] ?? null,
    nextSailing: date(/next sailing (\S+?)\.?\s/)(b) }) },
  { category: 'booking_cutoff', test: /did not make cut-off for/i, facts: b => ({ nextSailing: date(/next available sailing (\S+?)\.?\s/)(b) }) },
  { category: 'empty_shortage', cause: 'empty_shortage', test: /no empty .* available/i, facts: b => ({ until: date(/until (\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)/)(b) }) },
  { category: 'dd_explain', test: /D&D of RM|attached the carrier D&D invoice/i, facts: b => ({ amountRm: b.match(/D&D of RM ([\d,]+)/)?.[1]?.replace(/,/g, '') ?? null }) },
  { category: 'shipment_advice', test: /We have opened the job for your/i, facts: b => ({ goods: b.match(/shipment: (.+?), [\d,]+ units/)?.[1] ?? null,
    units: b.match(/, ([\d,]+) units/)?.[1]?.replace(/,/g, '') ?? null }) },
  { category: 'customer_chase', test: /any update on|update status kontena|advise ETA of delivery|pls check this one|gate out time\?|Any news on/i },
  { category: 'attachment_only', test: /see attached/i },
  { category: 'noise', test: /lunch|public holidays|for maintenance|revised terminal handling charges|can you quote/i },
]

function header(raw: string, name: string): string {
  return raw.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'mi'))?.[1]?.trim() ?? ''
}

function roleOf(fromHeader: string, customerDomains: Set<string>): { role: string, carrier: string | null } {
  const domain = fromHeader.match(/@([\w.-]+)>?/)?.[1]?.toLowerCase().replace(/\.example$/, '') ?? ''
  if (!domain) return { role: /SMK/i.test(fromHeader) ? 'customs' : 'other', carrier: null }
  if (domain === 'selatbestari') return { role: 'staff', carrier: null }
  if (CARRIER_DOMAINS[domain]) return { role: 'carrier', carrier: CARRIER_DOMAINS[domain]! }
  if (domain === 'terminalops') return { role: 'terminal', carrier: null }
  if (domain === 'depot-klang') return { role: 'depot', carrier: null }
  if (domain === 'srirakyat') return { role: 'haulier', carrier: null }
  if (customerDomains.has(domain)) return { role: 'customer', carrier: null }
  return { role: 'other', carrier: null }
}

/** Every message in the export folder, parsed and classified; the raw text stays in this process. */
export function readEmails(exportDir: string, customerDomains: Set<string>): Email[] {
  const dir = join(exportDir, 'emails')
  return readdirSync(dir).filter(f => f.endsWith('.eml')).sort().map((file) => {
    const raw = readLegacyText(join(dir, file)).replace(/\r\n/g, '\n')
    const subject = header(raw, 'Subject')
    const body = raw.split(/\r?\n\r?\n/).slice(1).join('\n\n')
    const sent = new Date(header(raw, 'Date'))
    const { role, carrier } = roleOf(header(raw, 'From'), customerDomains)
    const text = `${subject}\n${body}`
    const rule = RULES.find(r => r.test.test(body)) ?? RULES.find(r => r.test.test(subject))
    const vesselVoyage = text.match(/\b(MERIDIAN|ORCHID|PELICAN|TANJUNG) ([A-Z]+)(?: V\.| )(\d{2}[NSEW])\b/)
    const facts = Object.fromEntries(Object.entries(rule?.facts?.(body) ?? {}).filter(([, v]) => v !== null && v !== undefined)) as Record<string, string>
    return {
      id: file.replace(/\.eml$/, ''), sentAt: Number.isNaN(sent.getTime()) ? file.slice(0, 8).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') : localDate(sent),
      fromRole: role, fromCarrier: carrier, subject, body, category: rule?.category ?? 'unclassified', cause: rule?.cause ?? null,
      jobs: [...new Set([...text.matchAll(JOB_NO)].map(m => m[0].toUpperCase()))], bls: [...new Set(text.match(BL_NO) ?? [])],
      containers: containersIn(text), vessel: vesselVoyage ? `${vesselVoyage[1]} ${vesselVoyage[2]}` : null, voyage: vesselVoyage?.[3] ?? null,
      terminal: TERMINALS.find(([re]) => re.test(text))?.[1] ?? null, facts,
    }
  })
}

/** The date in Malaysia (UTC+8), which is the business date of the message. */
function localDate(d: Date): string {
  return new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 10)
}

/** The customer named after the vessel in subjects such as "Update please PELICAN BAY V.26S / Delta Rimba Sdn Bhd". */
export function subjectCustomerName(subject: string): string | null {
  return subject.match(/\b(?:MERIDIAN|ORCHID|PELICAN|TANJUNG) [A-Z]+ V\.\d{2}[NSEW] \/ (.+?)(?: - .*)?$/)?.[1]?.trim() ?? null
}
