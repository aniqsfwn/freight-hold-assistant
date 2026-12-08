// Prints a data file through the privacy gateway, so a developer can read its shape
// without seeing personal data. Usage: node scripts/peek.ts <file> [maxChars]
import { join } from 'node:path'
import { parseSe16, readLegacyText } from '../server/legacy/files.ts'
import { Masker, partiesFrom } from '../server/privacy/mask.ts'
import { MemoryVault } from '../server/privacy/vault.ts'

const exportDir = process.env.EXPORT_DIR ?? ''
const [file, maxChars] = process.argv.slice(2)
if (!exportDir || !file) {
  console.error('Set EXPORT_DIR and give a file: node scripts/peek.ts <file> [maxChars]')
  process.exit(1)
}
const parties = partiesFrom(parseSe16(readLegacyText(join(exportDir, 'SE16_PTYMST.txt'))))
const masker = new Masker(new MemoryVault(), parties)
const { text, counts } = masker.mask(readLegacyText(file))
console.log(text.slice(0, Number(maxChars ?? 4000)))
// A known personal value still in the output is a gateway failure: count it, never print it.
const leftovers = parties.flatMap(p => [p.name, p.contact, p.phone, p.email, p.nric, p.address])
  .filter(v => v && v.length >= 5 && text.toLowerCase().includes(v.toLowerCase())).length
console.error(`\n[peek] masked: ${JSON.stringify(counts)}; known personal values left: ${leftovers}`)
