import Decimal from 'decimal.js'
import type { TariffRow } from '../legacy/exports.ts'
import { daysBetween } from '../legacy/normalise.ts'

// Demurrage, detention and port storage, calculated in code (POL-01 2.4), never by the model.

export interface ContainerCharge {
  cntrNo: string, size: string, kind: 'import_dd' | 'export_detention' | 'port_storage', from: string, to: string, toIsToday: boolean,
  totalDays: number, freeDays: number, chargeableDays: number, amount: Decimal, tiers: { days: number, rate: Decimal }[]
}

export const PORT_STORAGE_FREE_DAYS = 4 // TAR-01 v3 section 4.1
const STORAGE_RATE: Record<string, number> = { '20': 30, '40': 60 }

/** Days are counted from the start date to the end date (TAR-01 1.2: free time starts on the day of discharge). */
export function tieredCharge(tariff: TariffRow[], carrier: string, size: string, chargeableDays: number) {
  const rows = tariff.filter(t => t.carrier === carrier)
  const first = rows.find(t => t.tierDays !== null)
  const after = rows.find(t => t.tierDays === null)
  if (!first || !after) throw new Error(`No tariff for carrier ${carrier}`)
  const rate = (t: TariffRow) => new Decimal(size === '20' ? t.rate20 : t.rate40)
  const inFirst = Math.min(chargeableDays, first.tierDays!)
  const tiers = [{ days: inFirst, rate: rate(first) }, { days: Math.max(0, chargeableDays - inFirst), rate: rate(after) }].filter(t => t.days > 0)
  return { tiers, amount: tiers.reduce((s, t) => s.plus(t.rate.times(t.days)), new Decimal(0)) }
}

export function importCharge(tariff: TariffRow[], carrier: string, c: { cntrNo: string, size: string, discharged: string | null,
  emptyReturned: string | null }, today: string): ContainerCharge | null {
  if (!c.discharged) return null
  const free = tariff.find(t => t.carrier === carrier)?.importFreeDays ?? 0
  const to = c.emptyReturned ?? today
  const totalDays = Math.max(0, daysBetween(c.discharged, to))
  const chargeableDays = Math.max(0, totalDays - free)
  const { tiers, amount } = tieredCharge(tariff, carrier, c.size, chargeableDays)
  return { cntrNo: c.cntrNo, size: c.size, kind: 'import_dd', from: c.discharged, to, toIsToday: !c.emptyReturned, totalDays, freeDays: free, chargeableDays, amount, tiers }
}

export function exportDetention(tariff: TariffRow[], carrier: string, c: { cntrNo: string, size: string, gateOut: string | null,
  gateIn: string | null }, today: string): ContainerCharge | null {
  if (!c.gateOut) return null
  const free = tariff.find(t => t.carrier === carrier)?.exportFreeDays ?? 0
  const to = c.gateIn ?? today
  const totalDays = Math.max(0, daysBetween(c.gateOut, to))
  const chargeableDays = Math.max(0, totalDays - free)
  const { tiers, amount } = tieredCharge(tariff, carrier, c.size, chargeableDays)
  return { cntrNo: c.cntrNo, size: c.size, kind: 'export_detention', from: c.gateOut, to, toIsToday: !c.gateIn, totalDays, freeDays: free, chargeableDays, amount, tiers }
}

/** Port storage for an export box that waited at the port for a later vessel (TAR-01 v3 4.1), up to that sailing, as the job system bills it. */
export function portStorage(c: { cntrNo: string, size: string, gateIn: string | null }, sailed: string | null): ContainerCharge | null {
  if (!c.gateIn || !sailed) return null
  const to = sailed
  const totalDays = Math.max(0, daysBetween(c.gateIn, to))
  const chargeableDays = Math.max(0, totalDays - PORT_STORAGE_FREE_DAYS)
  const rate = new Decimal(STORAGE_RATE[c.size] ?? STORAGE_RATE['40']!)
  return { cntrNo: c.cntrNo, size: c.size, kind: 'port_storage', from: c.gateIn, to, toIsToday: false, totalDays, freeDays: PORT_STORAGE_FREE_DAYS,
    chargeableDays, amount: rate.times(chargeableDays), tiers: chargeableDays ? [{ days: chargeableDays, rate }] : [] }
}

export interface Hold { cause: string, label: string, party: string, paidBy: string, start: string, end: string, days: number }
export interface Split { cause: string | null, label: string, party: string, paidBy: string, days: number, amount: Decimal }

/**
 * POL-01 section 2: the days caused by a hold are the smaller of the chargeable days and the days of the hold; the amount
 * for a cause is the total times the days caused, divided by the chargeable days. With several holds each is
 * counted in the order given, each from the days still left. Days no recorded hold explains are shown as such, never guessed.
 */
export function splitByCause(charge: ContainerCharge, holds: Hold[]): Split[] {
  const out: Split[] = []
  let left = charge.chargeableDays
  if (!left) return out
  for (const h of holds) {
    const days = Math.min(left, h.days)
    if (days <= 0) continue
    out.push({ cause: h.cause, label: h.label, party: h.party, paidBy: h.paidBy, days, amount: charge.amount.times(days).div(charge.chargeableDays) })
    left -= days
  }
  if (left > 0) {
    out.push({ cause: null, label: 'Not explained by any recorded hold', party: 'Unknown: check before answering', paidBy: 'To be decided by a supervisor',
      days: left, amount: charge.amount.times(left).div(charge.chargeableDays) })
  }
  return out
}
