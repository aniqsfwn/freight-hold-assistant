import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { audit } from '../db/audit.ts'
import { transaction } from '../db/db.ts'
import { pdfText } from '../documents/pdf.ts'
import type { Masker } from '../privacy/mask.ts'
import { WorkflowError } from '../services/errors.ts'
import { embedPending, writeDoc } from './index.ts'
import { sectionChunks, type KbDoc } from './parse.ts'

// An administrator publishes a new procedure version: the file is checked, stored, registered and indexed, and the
// version it replaces is marked superseded, so search can never return it again.

export async function publishProcedure(db: DatabaseSync, actorId: number, input: { code: string, version: number, title: string, effective: string, bytes: Uint8Array },
  ctx: { companyDir: string, masker: Masker, embed: { localLlmUrl: string, embeddingModel: string }, requestId: string | null }): Promise<{ chunks: number }> {
  if (input.bytes.length > 10 * 1024 * 1024) throw new WorkflowError('The file is larger than 10 MB.', 413)
  if (Buffer.from(input.bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') throw new WorkflowError('The file is not a PDF.', 415)
  const current = db.prepare("SELECT version FROM kb_docs WHERE kind = 'procedure' AND code = ? AND status = 'current'").get(input.code) as { version: number } | undefined
  if (current && input.version <= current.version) throw new WorkflowError(`Version ${current.version} is current: the new version must be higher.`, 409)
  let pages
  try {
    pages = await pdfText(input.bytes)
  }
  catch {
    throw new WorkflowError('The PDF could not be read.', 422)
  }
  const chunks = sectionChunks(pages, `${input.code} v${input.version} ${input.title}`).map(c => ({ ...c, text: ctx.masker.mask(c.text).text }))
  if (!chunks.length) throw new WorkflowError('No numbered sections were found: procedures need sections such as "1." and "1.1".', 422)
  const file = `${input.code}_v${input.version}_${input.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40)}.pdf`
  const dir = join(ctx.companyDir, 'procedures')
  writeFileSync(join(dir, file), input.bytes, { flag: 'wx' })
  const doc: KbDoc = { kind: 'procedure', code: input.code, version: input.version, title: input.title, status: 'current', effective: input.effective,
    file, pages: pages.length, meta: { uploadedBy: actorId } }
  const n = transaction(db, () => {
    db.prepare("UPDATE kb_docs SET status = 'superseded' WHERE kind = 'procedure' AND code = ? AND status = 'current'").run(input.code)
    return writeDoc(db, doc, chunks)
  })
  // The register is the company's own record of versions: the old line becomes Superseded, the new one is added.
  const register = join(dir, 'PROCEDURE_REGISTER.csv')
  const lines = readFileSync(register, 'utf8').split(/\r?\n/).map(l => (l.startsWith(`${input.code},`) ? l.replace(/,Current,/, ',Superseded,') : l))
  writeFileSync(register, lines.filter((l, i) => l || i < lines.length - 1).join('\n') + '\n')
  const [y, m, d] = input.effective.split('-')
  appendFileSync(register, `${input.code},${input.version},"${input.title.replace(/"/g, '""')}",${d}/${m}/${y},Current,${file}\n`)
  audit(db, { actorId, action: 'procedure_published', entity: 'procedure', entityId: input.code, oldValue: current ? { version: current.version } : null,
    newValue: { version: input.version, file }, requestId: ctx.requestId })
  await embedPending(db, ctx.embed).catch(() => 0)
  return { chunks: n }
}
