import { readFileSync } from 'node:fs'

// The legacy reports are cp1252; anything that is valid UTF-8 is read as UTF-8 instead.
export function readLegacyText(path: string): string {
  const bytes = readFileSync(path)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

/** An SE16 table download: a title block, then one tab-separated header row and data rows. */
export function parseSe16(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/)
  const headerAt = lines.findIndex(l => l.split('\t').length > 2)
  if (headerAt < 0) return []
  const header = lines[headerAt]!.split('\t').map(h => h.trim())
  return lines.slice(headerAt + 1)
    .filter(l => l.split('\t').length === header.length)
    .map(l => Object.fromEntries(l.split('\t').map((v, i) => [header[i]!, v.trim()])))
}

/** A semicolon or comma CSV with quoted fields; enough for the legacy and reference files. */
export function parseCsv(text: string, separator = ','): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      }
      else if (ch === '"') quoted = false
      else field += ch
    }
    else if (ch === '"') quoted = true
    else if (ch === separator) {
      row.push(field)
      field = ''
    }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    }
    else field += ch
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter(r => r.some(v => v.trim() !== ''))
}

/** CSV rows as records keyed by the header row. */
export function csvRecords(text: string, separator = ','): Record<string, string>[] {
  const [header, ...rows] = parseCsv(text, separator)
  if (!header) return []
  return rows.map(r => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()])))
}
