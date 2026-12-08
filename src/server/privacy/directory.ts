import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readParties } from '../legacy/exports.ts'
import { readTracker } from '../legacy/tracker.ts'
import { Masker } from './mask.ts'
import type { Vault } from './vault.ts'

// The masker every pipeline uses: the party master, plus every person named in mail headers and the tracker,
// so a staff member's name is masked even where it appears alone, in a closed case or a scanned page.

export async function peopleDirectory(exportDir: string): Promise<{ staff: string[], others: string[] }> {
  const staff = new Set<string>()
  const others = new Set<string>()
  const dir = join(exportDir, 'emails')
  for (const file of readdirSync(dir).filter(f => f.endsWith('.eml'))) {
    const headers = readFileSync(join(dir, file), 'latin1').split(/\r?\n\r?\n/)[0] ?? ''
    for (const m of headers.matchAll(/^(?:From|To|Cc):[ \t]*"?([^"<\n]+?)"?[ \t]*<[^@>]+@([\w.-]+)>/gim)) {
      ;(m[2]!.startsWith('selatbestari') ? staff : others).add(m[1]!.trim())
    }
  }
  for (const row of await readTracker(exportDir)) if (row.pic.trim()) staff.add(row.pic.trim())
  // Staff are often written by first name only ("Kelvin", "Meera"): first names of four letters or more count too.
  for (const name of [...staff]) {
    const first = name.split(/\s+/)[0]!
    if (first.length >= 4) staff.add(first)
  }
  return { staff: [...staff], others: [...others].filter(n => !staff.has(n)) }
}

export async function buildMasker(exportDir: string, vault: Vault): Promise<Masker> {
  const masker = new Masker(vault, readParties(exportDir))
  const people = await peopleDirectory(exportDir)
  masker.addPeople('STAFF', people.staff)
  masker.addPeople('PERSON', people.others)
  return masker
}
