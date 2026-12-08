import { join } from 'node:path'
import { csvRecords, parseCsv, parseSe16, readLegacyText } from './files.ts'
import { amount, containerCheckDigitOk, containerNo, isoDate } from './normalise.ts'
import type { Party } from '../privacy/mask.ts'
import { partiesFrom } from '../privacy/mask.ts'

// Readers for the legacy exports. Each returns clean rows and the problems it found; nothing is dropped silently.

export interface Issue { kind: string, message: string, source: string }
export interface JobRow { jobNo: string, direction: 'IMPORT' | 'EXPORT', customerId: string | null, blNo: string, vessel: string, eta: string | null, status: string }
export interface ContainerRow { cntrNo: string, jobNo: string, size: string, ctype: string, seal: string, discharged: string | null,
  gateOut: string | null, gateIn: string | null, emptyReturned: string | null }
export interface ChargeRow { jobNo: string, line: number, code: string, description: string, currency: string, amount: string,
  rate: string, invoice: string, posted: string | null }
export interface CustomsRow { jobNo: string, formType: string, formNo: string, submitted: string | null, status: string, approved: string | null,
  hsCode: string, cifMyr: string | null, dutyMyr: string | null }
export interface PermitRow { jobNo: string, permitType: string, permitNo: string, applied: string | null, approved: string | null, status: string }
export interface TariffRow { carrier: string, carrierName: string, importFreeDays: number, exportFreeDays: number, tierDays: number | null,
  rate20: string, rate40: string, validFrom: string }

export const CARRIER_NAMES: Record<string, string> = { MRDN: 'Meridian Line', ORCH: 'Orchid Container Line', PLCN: 'Pelican Shipping', TJMR: 'Tanjung Marine' }

export function readParties(exportDir: string): Party[] {
  return partiesFrom(parseSe16(readLegacyText(join(exportDir, 'SE16_PTYMST.txt'))))
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** The party whose name starts with the (possibly cut-off) name in a report. Ambiguous or unknown: null. */
export function partyByName(parties: Party[], name: string): Party | null {
  const key = squash(name)
  if (key.length < 4) return null
  const exact = parties.filter(p => squash(p.name) === key)
  if (exact.length === 1) return exact[0]!
  const prefix = parties.filter(p => squash(p.name).startsWith(key))
  return prefix.length === 1 ? prefix[0]! : null
}

/** LEGACY_JOB_LIST.txt: fixed-width pages with repeated headers and subtotal lines. */
export function readJobList(exportDir: string, parties: Party[], issues: Issue[]): JobRow[] {
  const source = 'LEGACY_JOB_LIST.txt'
  const jobs: JobRow[] = []
  for (const line of readLegacyText(join(exportDir, source)).split(/\r?\n/)) {
    const m = line.match(/^((?:IM|EX)\d{6})\s+([IE])\s+(.+?)\s+((?:MRDN|ORCH|PLCN|TJMR)\d{8})\s+(.+?)\s+(\d{2}\.\d{2}\.\d{4})\s+([A-Z]{3})\s*$/i)
    if (!m) {
      if (/^(IM|EX)\d/i.test(line.trim())) issues.push({ kind: 'unreadable_line', message: 'A job line could not be read.', source })
      continue
    }
    const party = partyByName(parties, m[3]!)
    if (!party) issues.push({ kind: 'unknown_customer', message: `The customer of ${m[1]} matches no single party.`, source })
    jobs.push({ jobNo: m[1]!.toUpperCase(), direction: m[2] === 'I' ? 'IMPORT' : 'EXPORT', customerId: party?.id ?? null, blNo: m[4]!,
      vessel: m[5]!.trim(), eta: isoDate(m[6]), status: m[7]!.toUpperCase() })
  }
  return jobs
}

/** LEGACY_CONTAINER_LIST.csv: semicolons, page breaks, mixed container formats, dd.mm.yy dates. */
export function readContainers(exportDir: string, issues: Issue[]): ContainerRow[] {
  const source = 'LEGACY_CONTAINER_LIST.csv'
  const rows: ContainerRow[] = []
  for (const r of parseCsv(readLegacyText(join(exportDir, source)), ';')) {
    if (!/^(IM|EX)\d{6}$/i.test((r[0] ?? '').trim())) continue
    const cntr = containerNo(r[1])
    if (!cntr) {
      issues.push({ kind: 'bad_container', message: `A container number of ${r[0]} could not be read.`, source })
      continue
    }
    if (!containerCheckDigitOk(cntr)) issues.push({ kind: 'check_digit', message: `${cntr} fails the ISO 6346 check digit.`, source })
    rows.push({ cntrNo: cntr, jobNo: r[0]!.trim().toUpperCase(), size: (r[2] ?? '').trim(), ctype: (r[3] ?? '').trim(), seal: (r[4] ?? '').trim(),
      discharged: isoDate(r[5]), gateOut: isoDate(r[6]), gateIn: isoDate(r[7]), emptyReturned: isoDate(r[8]) })
  }
  return rows
}

/** LEGACY_CHARGES.csv: comma decimals, trailing minus for credits, TOTAL lines that are checked, not stored. */
export function readCharges(exportDir: string, issues: Issue[]): ChargeRow[] {
  const source = 'LEGACY_CHARGES.csv'
  const rows: ChargeRow[] = []
  const totals = new Map<string, string>()
  for (const r of parseCsv(readLegacyText(join(exportDir, source)), ';')) {
    const first = (r[0] ?? '').trim()
    const total = first.match(/^TOTAL\s+((?:IM|EX)\d{6})$/i)
    if (total) {
      totals.set(total[1]!.toUpperCase(), amount(r[5]) ?? '')
      continue
    }
    if (!/^(IM|EX)\d{6}$/i.test(first)) continue
    const value = amount(r[5])
    if (value === null) {
      issues.push({ kind: 'bad_amount', message: `An amount of ${first} could not be read.`, source })
      continue
    }
    rows.push({ jobNo: first.toUpperCase(), line: Number(r[1]), code: (r[2] ?? '').trim(), description: (r[3] ?? '').trim(), currency: (r[4] ?? '').trim(),
      amount: value, rate: (r[6] ?? '').trim(), invoice: (r[7] ?? '').trim(), posted: isoDate(r[8]) })
  }
  for (const [job, expected] of totals) {
    // The report total is in MYR: foreign-currency lines count at their exchange rate.
    const sum = rows.filter(r => r.jobNo === job).reduce((s, r) => s + Math.round(Number(r.amount) * Number(r.rate.replace(',', '.') || '1') * 100), 0)
    if (expected && Math.abs(sum - Math.round(Number(expected) * 100)) > 5) {
      issues.push({ kind: 'total_mismatch', message: `The charge lines of ${job} do not add up to the report total.`, source })
    }
  }
  return rows
}

export function readCustoms(exportDir: string): CustomsRow[] {
  return parseSe16(readLegacyText(join(exportDir, 'SE16_CUSREF.txt'))).map(r => ({
    jobNo: (r.JOBNO ?? '').toUpperCase(), formType: r.FORMTYPE ?? '', formNo: r.FORMNO ?? '', submitted: isoDate(r.SUBMITDT),
    status: r.CUSSTATUS ?? '', approved: isoDate(r.APPRDT), hsCode: r.HSCODE ?? '', cifMyr: amount(r.CIFMYR), dutyMyr: amount(r.DUTYMYR),
  }))
}

export function readPermits(exportDir: string): PermitRow[] {
  return parseSe16(readLegacyText(join(exportDir, 'SE16_PRMMST.txt'))).map(r => ({
    jobNo: (r.JOBNO ?? '').toUpperCase(), permitType: r.PRMTYPE ?? '', permitNo: r.PRMNO ?? '', applied: isoDate(r.APPLDT),
    approved: isoDate(r.APPRDT), status: r.STATUS ?? '',
  }))
}

/** REF_carrier_free_time_and_tariff.csv: two tier rows per carrier, and a note line on port storage. */
export function readTariff(exportDir: string): TariffRow[] {
  return csvRecords(readLegacyText(join(exportDir, 'REF_carrier_free_time_and_tariff.csv')))
    .filter(r => /^[A-Z]{4}$/.test(r.carrier_code ?? ''))
    .map(r => ({ carrier: r.carrier_code!, carrierName: r.carrier ?? '', importFreeDays: Number(r.import_combined_free_days),
      exportFreeDays: Number(r.export_empty_detention_free_days), tierDays: /^\d+$/.test(r.tier_days ?? '') ? Number(r.tier_days) : null,
      rate20: r.rate_20ft_RM_per_day ?? '', rate40: r.rate_40ft_RM_per_day ?? '', validFrom: r.valid_from ?? '' }))
}

export function readHsReference(exportDir: string): Record<string, string>[] {
  return csvRecords(readLegacyText(join(exportDir, 'REF_hs_codes_and_permits.csv')))
}

export function readTerminals(exportDir: string): Record<string, string>[] {
  return csvRecords(readLegacyText(join(exportDir, 'REF_terminals.csv')))
}
