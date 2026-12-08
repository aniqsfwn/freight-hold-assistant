import type { DatabaseSync } from 'node:sqlite'
import { embed, fromBlob } from './index.ts'

// Search over procedures and closed cases: keyword (SQLite FTS5, BM25) and meaning (local embeddings), fused by
// reciprocal rank. Superseded procedure versions are never returned. Below the threshold the answer is "no match".

export interface Hit {
  chunkId: number, kind: 'procedure' | 'case', code: string, version: number | null, title: string, section: string, heading: string,
  page: number, text: string, link: string, score: number, quality?: string, notes?: string[],
}

interface Row { id: number, doc_id: number, section: string, heading: string, page: number, text: string, kind: 'procedure' | 'case', code: string,
  version: number | null, title: string, status: string, file: string, meta: string, embedding: Uint8Array | null }

const BASE = `SELECT c.id, c.doc_id, c.section, c.heading, c.page, c.text, c.embedding, d.kind, d.code, d.version, d.title, d.status, d.file, d.meta
  FROM kb_chunks c JOIN kb_docs d ON d.id = c.doc_id WHERE d.status = 'current'`

/** The link that opens the document at the cited page: the procedure PDF itself, or the masked case view. */
export function linkFor(row: { kind: string, code: string, file: string, page: number }): string {
  return row.kind === 'procedure' ? `/kb/procedures/${encodeURIComponent(row.file)}#page=${row.page}` : `/kb/cases/${encodeURIComponent(row.code)}#page-${row.page}`
}

function toHit(r: Row, score: number): Hit {
  const meta = JSON.parse(r.meta || '{}') as { quality?: string, notes?: string[] }
  return { chunkId: r.id, kind: r.kind, code: r.code, version: r.version, title: r.title, section: r.section, heading: r.heading, page: r.page,
    text: r.text, link: linkFor(r), score, quality: meta.quality, notes: meta.notes }
}

/** FTS5 query from free text: words only, OR-ed, so punctuation in a question cannot break the query syntax. */
export function ftsQuery(text: string): string {
  const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'what', 'why', 'how', 'do', 'does', 'my', 'our', 'we', 'i', 'to', 'of', 'for', 'in', 'on',
    'and', 'or', 'it', 'be', 'can', 'with', 'this', 'that', 'who', 'when', 'which', 'should', 'yang', 'dan', 'ini', 'itu', 'saya', 'kami'])
  const words = [...new Set((text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).filter(w => !STOP.has(w)))].slice(0, 24)
  return words.map(w => `"${w}"`).join(' OR ')
}

export function keywordSearch(db: DatabaseSync, query: string, kinds: ('procedure' | 'case')[], limit = 20): Hit[] {
  const q = ftsQuery(query)
  if (!q) return []
  const rows = db.prepare(`${BASE} AND c.id IN (SELECT rowid FROM kb_fts WHERE kb_fts MATCH ? ORDER BY bm25(kb_fts) LIMIT 200)`).all(q) as unknown as Row[]
  const rank = new Map((db.prepare('SELECT rowid, bm25(kb_fts) AS s FROM kb_fts WHERE kb_fts MATCH ? ORDER BY s LIMIT 200').all(q) as { rowid: number, s: number }[])
    .map((r, i) => [r.rowid, { i, s: r.s }]))
  return rows.filter(r => kinds.includes(r.kind)).sort((a, b) => rank.get(a.id)!.i - rank.get(b.id)!.i).slice(0, limit).map(r => toHit(r, -rank.get(r.id)!.s))
}

export async function semanticSearch(db: DatabaseSync, query: string, kinds: ('procedure' | 'case')[], s: { localLlmUrl: string, embeddingModel: string },
  limit = 20, timeoutMs = 20_000): Promise<Hit[]> {
  const [vector] = await embed([query], s, timeoutMs)
  const norm = Math.hypot(...vector!) || 1
  const q = vector!.map(x => x / norm)
  const rows = db.prepare(`${BASE} AND c.embedding IS NOT NULL`).all() as unknown as Row[]
  return rows.filter(r => kinds.includes(r.kind)).map((r) => {
    const v = fromBlob(r.embedding!)
    let dot = 0
    for (let i = 0; i < v.length; i++) dot += v[i]! * q[i]!
    return { r, dot }
  }).sort((a, b) => b.dot - a.dot).slice(0, limit).map(({ r, dot }) => toHit(r, dot))
}

export interface SearchResult { hits: Hit[], mode: 'hybrid' | 'keyword', noMatch: boolean, note?: string }

/**
 * Minimum cosine similarity for a meaning match to count. Calibrated on the evaluation questions: answerable ones
 * scored 0.549 and above, unrelated ones (annual leave, a flight booking) 0.45 and below.
 */
export const MIN_SIMILARITY = 0.5

/**
 * Hybrid search. With the embedding model available, meaning decides which extracts qualify (similarity at or above
 * the threshold) and keywords only re-rank them (reciprocal rank fusion), so a shared common word cannot pull an
 * unrelated section to the top. Without the model, keyword search answers, needing two matching words per extract.
 */
export async function search(db: DatabaseSync, query: string, opts: { kinds?: ('procedure' | 'case')[], limit?: number, embedTimeoutMs?: number,
  settings: { localLlmUrl: string, embeddingModel: string } }): Promise<SearchResult> {
  const kinds = opts.kinds ?? ['procedure', 'case']
  const limit = opts.limit ?? 5
  const keyword = keywordSearch(db, query, kinds, 30)
  let semantic: Hit[] | null = null
  let note: string | undefined
  try {
    semantic = (await semanticSearch(db, query, kinds, opts.settings, 30, opts.embedTimeoutMs)).filter(h => h.score >= MIN_SIMILARITY)
  }
  catch {
    note = 'The local embedding model is not available, so only keyword search was used.'
  }
  if (!semantic) {
    const words = ftsQuery(query).split(' OR ').map(w => w.replace(/"/g, ''))
    const hits = keyword.filter(h => words.filter(w => h.text.toLowerCase().includes(w)).length >= 2).slice(0, limit)
    return { hits, mode: 'keyword', noMatch: hits.length === 0, note }
  }
  const keywordRank = new Map(keyword.map((h, i) => [h.chunkId, i]))
  const hits = semantic.map((h, i) => ({ hit: h, score: 2 / (60 + i) + (keywordRank.has(h.chunkId) ? 1 / (60 + keywordRank.get(h.chunkId)!) : 0) }))
    .sort((a, b) => b.score - a.score).slice(0, limit).map(e => ({ ...e.hit, score: Number(e.score.toFixed(4)) }))
  return { hits, mode: note ? 'keyword' : 'hybrid', noMatch: hits.length === 0, note }
}

/**
 * Closed cases with the same cause and direction: history only. Complete cases first, then cases with warnings, newest
 * first within each, so a case that shows bad practice is never the first example and always carries its warning.
 */
export function similarCases(db: DatabaseSync, cause: string, direction: string, limit = 3): Hit[] {
  const rows = db.prepare(`SELECT c.id, c.doc_id, c.section, c.heading, c.page, c.text, c.embedding, d.kind, d.code, d.version, d.title, d.status, d.file, d.meta
    FROM kb_docs d JOIN kb_chunks c ON c.doc_id = d.id AND c.section = '4'
    WHERE d.kind = 'case' AND json_extract(d.meta, '$.cause') = ? AND json_extract(d.meta, '$.direction') = ?
    ORDER BY CASE json_extract(d.meta, '$.quality') WHEN 'complete' THEN 0 WHEN 'incomplete' THEN 1 ELSE 2 END, d.effective DESC LIMIT ?`)
    .all(cause, direction.toUpperCase(), limit) as unknown as Row[]
  return rows.map(r => toHit(r, 1))
}
