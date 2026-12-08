// Cleaning rules for the legacy reports: one place for container numbers, dates and amounts.

/** "KMRU 143608 9", "kmru-1436089" and "KMRU1436089" are the same container: KMRU1436089. */
export function containerNo(raw: string | null | undefined): string | null {
  const cleaned = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return /^[A-Z]{4}\d{7}$/.test(cleaned) ? cleaned : null
}

/** ISO 6346 check digit: a typing error in a container number is caught instead of linked wrongly. */
export function containerCheckDigitOk(cntr: string): boolean {
  if (!/^[A-Z]{4}\d{7}$/.test(cntr)) return false
  const value = (ch: string) => {
    if (/\d/.test(ch)) return Number(ch)
    const n = ch.charCodeAt(0) - 55 // A = 10
    return n + Math.floor((n - 1) / 10) // values that are multiples of 11 are skipped: A=10, B=12 ... K=21 (no 11, 22, 33)
  }
  const sum = [...cntr.slice(0, 10)].reduce((s, ch, i) => s + value(ch) * 2 ** i, 0)
  return (sum % 11) % 10 === Number(cntr[10])
}

/** All container numbers in a text, in any of the legacy formats. */
export function containersIn(text: string): string[] {
  const found = new Set<string>()
  for (const m of text.matchAll(/\b[A-Za-z]{4}[ -]?\d{6}[ -]?\d\b/g)) {
    const c = containerNo(m[0])
    if (c) found.add(c)
  }
  return [...found]
}

export const JOB_NO = /\b(?:IM|EX)\d{6}\b/gi
export const BL_NO = /\b(?:MRDN|ORCH|PLCN|TJMR)\d{8}\b/g

/**
 * A date from any of the legacy formats, as YYYY-MM-DD: 20.11.2026, 20.11.26, 20/11/2026, 2026-11-20, 20-Nov,
 * 20 Nov 2026. Day-month order is assumed (Malaysia). A year missing from "20-Nov" comes from the reference year.
 */
export function isoDate(raw: unknown, referenceYear = 2026): string | null {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw.toISOString().slice(0, 10)
  const text = String(raw ?? '').trim()
  if (!text) return null
  let m = text.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]))
  m = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/)
  if (m) return valid(fullYear(m[3]!), Number(m[2]), Number(m[1]))
  m = text.match(/^(\d{1,2})[./](\d{1,2})$/)
  if (m) return valid(referenceYear, Number(m[2]), Number(m[1]))
  m = text.match(/^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*(?:[ -](\d{2,4}))?$/)
  if (m) {
    const month = MONTHS.indexOf(m[2]!.toLowerCase()) + 1
    return month ? valid(m[3] ? fullYear(m[3]) : referenceYear, month, Number(m[1])) : null
  }
  return null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y))

function valid(y: number, mo: number, d: number): string | null {
  const date = new Date(Date.UTC(y, mo - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null
  return date.toISOString().slice(0, 10)
}

/** "1.234,56" -> "1234.56"; "100,00-" -> "-100.00"; "58,298.71" (English style, in documents) -> "58298.71". */
export function amount(raw: string | null | undefined): string | null {
  let text = String(raw ?? '').trim().replace(/\s/g, '')
  if (!text) return null
  const negative = text.endsWith('-') || text.startsWith('-')
  text = text.replace(/^-|-$/g, '')
  if (/^\d{1,3}(\.\d{3})*,\d+$/.test(text) || /^\d+,\d+$/.test(text)) text = text.replace(/\./g, '').replace(',', '.')
  else text = text.replace(/,/g, '')
  if (!/^\d+(\.\d+)?$/.test(text)) return null
  return negative ? `-${text}` : text
}

/** Days from one ISO date to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}
