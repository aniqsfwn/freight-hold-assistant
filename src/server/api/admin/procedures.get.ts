export default defineEventHandler(async (event) => {
  await requireRole(event, ['admin', 'supervisor', 'ops'])
  return { procedures: useDb().prepare("SELECT code, version, title, status, effective, file, pages FROM kb_docs WHERE kind = 'procedure' ORDER BY code, version DESC").all() }
})
