import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db/db.ts'
import type { Masker } from '../privacy/mask.ts'
import { readCase, readCaseIndex, readProcedures, type KbChunk, type KbDoc } from './parse.ts'

// Builds the search index of procedures and closed cases. Text is masked before it is stored, indexed or embedded.

export async function indexKnowledge(db: DatabaseSync, companyDir: string, masker: Masker): Promise<{ procedures: number, cases: number, chunks: number }> {
  const procedures = await readProcedures(companyDir)
  const cases: Awaited<ReturnType<typeof readCase>>[] = []
  for (const row of readCaseIndex(companyDir)) cases.push(await readCase(companyDir, row, masker))
  return transaction(db, () => {
    db.exec("DELETE FROM kb_fts; DELETE FROM kb_chunks; DELETE FROM kb_docs;")
    let chunks = 0
    for (const { doc, chunks: parts } of [...procedures.map(p => ({ ...p, chunks: p.chunks.map(c => ({ ...c, text: masker.mask(c.text).text })) })), ...cases]) {
      chunks += writeDoc(db, doc, parts)
    }
    return { procedures: procedures.length, cases: cases.length, chunks }
  })
}

export function writeDoc(db: DatabaseSync, doc: KbDoc, chunks: KbChunk[]): number {
  const r = db.prepare('INSERT INTO kb_docs (kind, code, version, title, status, effective, file, pages, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(doc.kind, doc.code, doc.version, doc.title, doc.status, doc.effective, doc.file, doc.pages, JSON.stringify(doc.meta))
  const docId = Number(r.lastInsertRowid)
  const insert = db.prepare('INSERT INTO kb_chunks (doc_id, section, heading, page, text) VALUES (?, ?, ?, ?, ?)')
  const fts = db.prepare('INSERT INTO kb_fts (rowid, text, heading) VALUES (?, ?, ?)')
  for (const c of chunks) {
    const id = Number(insert.run(docId, c.section, c.heading, c.page, c.text).lastInsertRowid)
    fts.run(id, c.text, c.heading)
  }
  return chunks.length
}

/** Embeddings from the local model (Ollama): the masked chunk text never leaves this computer. */
export async function embed(texts: string[], s: { localLlmUrl: string, embeddingModel: string }, timeoutMs = 60_000): Promise<number[][]> {
  const res = await fetch(`${s.localLlmUrl}/api/embed`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: s.embeddingModel, input: texts }), signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`embedding model answered ${res.status}`)
  const data = await res.json() as { embeddings?: number[][] }
  if (!data.embeddings || data.embeddings.length !== texts.length) throw new Error('embedding model gave no embeddings')
  return data.embeddings
}

export const toBlob = (v: number[]) => {
  const norm = Math.hypot(...v) || 1
  return Buffer.from(new Float32Array(v.map(x => x / norm)).buffer)
}
export const fromBlob = (b: Uint8Array) => new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4)

/** Embeds every chunk that has none yet, in small batches. Returns how many were embedded. */
export async function embedPending(db: DatabaseSync, s: { localLlmUrl: string, embeddingModel: string }, log: (m: string) => void = () => {}): Promise<number> {
  const rows = db.prepare('SELECT id, heading, text FROM kb_chunks WHERE embedding IS NULL ORDER BY id').all() as { id: number, heading: string, text: string }[]
  const update = db.prepare('UPDATE kb_chunks SET embedding = ? WHERE id = ?')
  let done = 0
  for (let i = 0; i < rows.length; i += 16) {
    const batch = rows.slice(i, i + 16)
    const vectors = await embed(batch.map(r => `${r.heading}\n${r.text}`), s)
    batch.forEach((r, j) => update.run(toBlob(vectors[j]!), r.id))
    done += batch.length
    if (done % 160 === 0 || done === rows.length) log(`embedded ${done}/${rows.length}`)
  }
  return done
}
