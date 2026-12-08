// A closed case, as masked pages: the link target of a case citation. The original PDF is never served.
export default defineEventHandler(async (event) => {
  await requireRole(event, ['ops', 'supervisor', 'admin'])
  const code = String(getRouterParam(event, 'code') ?? '')
  if (!/^CC-\d{4}-\d{3}$/.test(code)) throw createError({ statusCode: 400, statusMessage: 'Invalid case number.' })
  const doc = useDb().prepare("SELECT code, title, effective, meta FROM kb_docs WHERE kind = 'case' AND code = ?").get(code) as Record<string, string> | undefined
  if (!doc) throw createError({ statusCode: 404, statusMessage: 'No such case.' })
  const meta = JSON.parse(String(doc.meta)) as { pages?: { page: number, text: string }[], quality?: string, notes?: string[], direction?: string, carrier?: string, jobNo?: string }
  return { code: doc.code, title: doc.title, closed: doc.effective, quality: meta.quality, notes: meta.notes, pages: meta.pages ?? [] }
})
