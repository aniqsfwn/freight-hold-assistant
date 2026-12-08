import { procedureUploadSchema } from '../../../shared/schemas.ts'
import { publishProcedure } from '../../kb/admin.ts'
import { masker } from '../../services/runtime.ts'
import { settings } from '../../settings.ts'

// Upload a new procedure version (PDF, up to 10 MB). The old version is superseded at once.
export default defineEventHandler(async (event) => {
  const admin = await requireRole(event, ['admin'])
  const parts = await readMultipartFormData(event)
  const field = (name: string) => parts?.find(p => p.name === name && !p.filename)?.data.toString('utf8')
  const file = parts?.find(p => p.name === 'file' && p.filename)
  const parsed = procedureUploadSchema.safeParse({ code: field('code'), version: field('version'), title: field('title'), effective: field('effective') })
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: parsed.error.issues[0]?.message ?? 'Please check the form.' })
  if (!file) throw createError({ statusCode: 400, statusMessage: 'Choose a PDF file.' })
  const s = settings()
  try {
    return await publishProcedure(useDb(), admin.id, { ...parsed.data, bytes: new Uint8Array(file.data) },
      { companyDir: s.companyDir, masker: await masker(), embed: s, requestId: requestIdOf(event) })
  }
  catch (error) {
    asHttpError(error)
  }
})
