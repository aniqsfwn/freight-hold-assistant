import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { settings } from '../../../settings.ts'

// A company procedure PDF (no personal data), for signed-in staff. The browser's viewer opens it at #page=N.
export default defineEventHandler(async (event) => {
  await requireRole(event, ['ops', 'supervisor', 'admin'])
  const file = basename(decodeURIComponent(String(getRouterParam(event, 'file') ?? '')))
  const doc = useDb().prepare("SELECT file, status FROM kb_docs WHERE kind = 'procedure' AND file = ?").get(file) as { file: string, status: string } | undefined
  if (!doc) throw createError({ statusCode: 404, statusMessage: 'No such procedure.' })
  const dir = join(settings().companyDir, 'procedures')
  setResponseHeader(event, 'Content-Type', 'application/pdf')
  setResponseHeader(event, 'Content-Disposition', `inline; filename="${doc.file}"`)
  setResponseHeader(event, 'Cache-Control', 'private, max-age=300')
  return readFileSync(join(dir, doc.file))
})
