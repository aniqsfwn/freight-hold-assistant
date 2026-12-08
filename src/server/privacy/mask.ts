import { BANK_ACCOUNT, CALL_NAME, CARD, DISPLAY_NAME, EMAIL, GREETING_NAME, HEADER_NAME, IC_NUMBER, LABELLED_NAME, LINKED_NAME, NAME_LINE, NOT_A_NAME, PASSPORT, PHONE,
  SIGN_OFF, TITLED_NAME, VEHICLE, LABELLED_PHONE, COMPANY_WORDS } from './patterns.ts'
import type { Vault } from './vault.ts'

// The privacy gateway for text. Everything a model, a search index or a log receives passes through mask() first.

export interface Party {
  id: string, name: string, type: string, country: string, address: string, regNo: string, nric: string,
  contact: string, phone: string, email: string,
}

/** The masked text, how many values of each kind were replaced, and the original strings (for redacting images; never logged). */
export interface Masked { text: string, counts: Record<string, number>, found: string[] }

/** What to do with each structured field before a model sees the record. Fields not listed are dropped. */
export type FieldPolicy = Record<string, 'keep' | `token:${string}`>

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Spaces in a known value match any run of spaces or line breaks, and case is ignored. */
const flexible = (s: string) => escape(s.trim()).replace(/\s+/g, String.raw`\s+`)
/** Digits of a phone number with any separators between them. */
const digitsFlexible = (phone: string) => {
  const digits = phone.replace(/\D/g, '')
  const local = digits.startsWith('60') ? digits.slice(2) : digits
  return String.raw`(?:\+?60[\s-]?|0)?` + [...local.replace(/^0/, '')].join(String.raw`[\s-]?`)
}
const COMPANY_SUFFIX = /\s*(?:,?\s*(?:Sdn\.?\s*Bhd\.?|Berhad|Bhd|Enterprise|Trading|Co\.?,?\s*Ltd\.?|Pte\.?\s*Ltd\.?|Ltd\.?|Inc\.?|GmbH|LLC))+\s*$/i

interface Known { pattern: RegExp, kind: string, id: string, value: string }

export class Masker {
  private known: Known[] = []
  /** Single words of known people's names, for OCR text (see maskOcr). */
  private nameParts = new Set<string>()
  private vault: Vault
  constructor(vault: Vault, parties: Party[] = []) {
    this.vault = vault
    const add = (kind: string, id: string, value: string, pattern?: string) => {
      if (!value || value.trim().length < 3) return
      this.known.push({ kind, id, value, pattern: new RegExp(String.raw`(?<![\w@])${pattern ?? flexible(value)}(?![\w@])`, 'gi') })
    }
    for (const p of parties) {
      add('CUSTOMER', p.id, p.name)
      const core = p.name.replace(COMPANY_SUFFIX, '').trim()
      if (core !== p.name && core.length >= 6) add('CUSTOMER', p.id, core)
      add('CONTACT', p.id, p.contact)
      for (const part of p.contact.split(/\s+/)) {
        if (part.length >= 4 && /^[A-Z][a-z'’-]+$/.test(part) && !/^(?:binti|bin)$/i.test(part)) this.nameParts.add(part.toLowerCase())
      }
      const beforeLink = p.contact.split(/\s+(?:bin|binti|bte|bt|a\/l|a\/p|s\/o|d\/o)\s+/i)[0] ?? ''
      if (beforeLink !== p.contact && beforeLink.split(/\s+/).length >= 2) add('CONTACT', p.id, beforeLink)
      add('ADDRESS', p.id, p.address)
      add('EMAIL', p.id, p.email)
      if (p.phone.replace(/\D/g, '').length >= 8) add('PHONE', p.id, p.phone, digitsFlexible(p.phone))
      if (p.regNo) add('REGNO', p.id, p.regNo)
    }
    // Longest first, so "Farah Najwa binti Kamal" wins over "Farah Najwa".
    this.known.sort((a, b) => b.value.length - a.value.length)
  }

  /**
   * Adds people known from other sources (staff names, mail senders), so they are masked even where no rule would catch
   * them. A trading name built on a person's name ("Mazlan Haulage") counts as a person; only plain company names
   * (Sdn Bhd, a shipping line, Customs) are left out.
   */
  addPeople(kind: 'STAFF' | 'PERSON', names: string[]): void {
    for (const name of names) {
      const value = name.trim()
      if (value.length < 4 || COMPANY_WORDS.test(value)) continue
      this.known.push({ kind, id: '', value, pattern: new RegExp(String.raw`(?<![\w@\[])${flexible(value)}(?![\w@\]])`, 'gi') })
      for (const part of value.split(/\s+/)) if (part.length >= 4 && /^[A-Z][a-z'’-]+$/.test(part) && !NOT_A_NAME.test(part)) this.nameParts.add(part.toLowerCase())
    }
    this.known.sort((a, b) => b.value.length - a.value.length)
  }

  /**
   * For OCR text, which damages words: after the normal rules, any word that is part of a known person's name is masked
   * (an "Emma" read as "mma" still leaves the surname), and so is any number after a phone label, however OCR spaced it.
   */
  maskOcr(input: string): Masked {
    const result = this.mask(input)
    const phone = (value: string) => {
      result.found.push(value)
      result.counts.PHONE = (result.counts.PHONE ?? 0) + 1
      return '[PHONE]'
    }
    let text = result.text.replace(LABELLED_PHONE, phone)
    // OCR may drop the "+" of an international number: space-separated digit groups with 10+ digits are a phone
    // number (amounts, HS codes, dates and form numbers never look like this).
    text = text.replace(/(?<![\w/.,-])\d{1,4}(?:[ -]\d{2,4}){2,4}(?![\w/.,-])/g, value => (value.replace(/\D/g, '').length >= 10 ? phone(value) : value))
    text = text.replace(/\b[A-Za-z][a-z'’-]{3,}\b/g, (word) => {
      if (!this.nameParts.has(word.toLowerCase())) return word
      result.found.push(word)
      result.counts.PERSON = (result.counts.PERSON ?? 0) + 1
      return '[PERSON]'
    })
    return { ...result, text }
  }

  mask(input: string | null | undefined): Masked {
    const counts: Record<string, number> = {}
    const found: string[] = []
    const hit = (kind: string, value: string) => {
      counts[kind] = (counts[kind] ?? 0) + 1
      found.push(value)
    }
    let text = String(input ?? '')
    // Identity numbers first: they are never kept, not even in the vault.
    for (const [re, kind] of [[IC_NUMBER, 'IC'], [PASSPORT, 'PASSPORT'], [CARD, 'CARD'], [BANK_ACCOUNT, 'ACCOUNT']] as const) {
      text = text.replace(re, value => (hit(kind, value), `[${kind}]`))
    }
    for (const k of this.known) {
      text = text.replace(k.pattern, value => (hit(k.kind, value), this.vault.tokenFor(k.kind, k.value, k.id || undefined)))
    }
    const token = (kind: string) => (value: string) => (hit(kind, value), this.vault.tokenFor(kind, value))
    // Names in mail headers are masked everywhere in the message, so the signature gets the same token.
    for (const name of headerNames(text)) {
      text = text.replace(new RegExp(String.raw`(?<![\w\[])${flexible(name)}(?![\w\]])`, 'g'), token('PERSON'))
    }
    text = text.replace(EMAIL, token('EMAIL'))
    // A bare number needs 9 digits to count as a phone number, so 8-digit HS codes stay as they are.
    text = text.replace(PHONE, value => value.replace(/\D/g, '').length >= (value.startsWith('+') ? 8 : 9) ? token('PHONE')(value) : value)
    text = text.replace(VEHICLE, token('VEHICLE'))
    text = text.replace(LINKED_NAME, token('PERSON'))
    text = text.replace(TITLED_NAME, token('PERSON'))
    text = text.replace(LABELLED_NAME, value => NOT_A_NAME.test(value) ? value : token('PERSON')(value))
    text = text.replace(CALL_NAME, value => NOT_A_NAME.test(value) ? value : token('PERSON')(value))
    text = text.replace(GREETING_NAME, value => NOT_A_NAME.test(value) ? value : token('PERSON')(value))
    text = this.maskSignatures(text, token('PERSON'))
    return { text, counts, found }
  }

  /** The first line after "Regards", "Terima kasih" and the like, when it looks like a person's name. */
  private maskSignatures(text: string, replace: (value: string) => string): string {
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (!SIGN_OFF.test(lines[i]!.trim())) continue
      const next = lines.findIndex((l, j) => j > i && l.trim() !== '')
      if (next < 0 || next > i + 2) continue
      const candidate = lines[next]!.trim()
      if (NAME_LINE.test(candidate) && !NOT_A_NAME.test(candidate)) lines[next] = lines[next]!.replace(candidate, replace(candidate))
    }
    return lines.join('\n')
  }

  /** A structured record reduced to the fields the policy allows, with personal fields replaced by tokens. */
  maskRecord(record: Record<string, string>, policy: FieldPolicy, id: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [field, rule] of Object.entries(policy)) {
      const value = record[field] ?? ''
      if (rule === 'keep') out[field] = this.mask(value).text
      else if (value) out[field] = this.vault.tokenFor(rule.slice('token:'.length), value, id)
    }
    return out
  }
}

function headerNames(text: string): string[] {
  const names = new Set<string>()
  for (const header of text.matchAll(HEADER_NAME)) {
    for (const m of header[1]!.matchAll(DISPLAY_NAME)) {
      const name = m[1]!.trim()
      if (name && !name.startsWith('[') && /[A-Za-z]{2}/.test(name) && !NOT_A_NAME.test(name)) names.add(name)
    }
  }
  return [...names].sort((a, b) => b.length - a.length)
}

/** The rows of the party master as parties. */
export function partiesFrom(rows: Record<string, string>[]): Party[] {
  return rows.map(r => ({ id: r.PARTYID ?? '', name: r.NAME ?? '', type: r.PTYPE ?? '', country: r.COUNTRY ?? '', address: r.ADDR ?? '',
    regNo: r.REGNO ?? '', nric: r.NRIC ?? '', contact: r.CONTACT ?? '', phone: r.PHONE ?? '', email: r.EMAIL ?? '' }))
    .filter(p => p.id)
}

/** Tokens in a text, so that a reply can be re-identified for staff only. */
export const TOKEN = /\[(?:CUSTOMER|CONTACT|ADDRESS|EMAIL|PHONE|REGNO|PERSON|STAFF|VEHICLE)_[\w]+\]/g

export function reveal(text: string, vault: Vault): string {
  return text.replace(TOKEN, t => vault.reveal(t) ?? t)
}
