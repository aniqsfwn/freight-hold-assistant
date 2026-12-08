import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { settings } from '../../settings.ts'

// The redacted preview of a scanned page (never the original): ID cards blacked out, personal words boxed.
export default defineEventHandler(async (event) => {
  await requireRole(event, ['ops', 'supervisor'])
  const row = useDb().prepare('SELECT sha256, page_from, method FROM documents WHERE id = ?').get(idParam(event)) as { sha256: string | null, page_from: number, method: string } | undefined
  if (!row?.sha256 || row.method === 'text') throw createError({ statusCode: 404, statusMessage: 'No redacted preview for this document (text PDFs are shown as masked text).' })
  const page = Number(getQuery(event).page ?? row.page_from)
  const dir = resolve(settings().previewDir)
  const file = join(dir, `${row.sha256.slice(0, 16)}-p${Number.isInteger(page) && page > 0 ? page : 1}.png`)
  if (!file.startsWith(dir) || !existsSync(file)) throw createError({ statusCode: 404, statusMessage: 'Preview not found.' })
  setResponseHeader(event, 'Content-Type', 'image/png')
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  return readFileSync(file)
})
