import { audit } from '../../db/audit.ts'

export default defineEventHandler(async (event) => {
  const session = await getUserSession(event)
  const id = (session.user as { id?: number } | undefined)?.id ?? null
  if (id) audit(useDb(), { actorId: id, action: 'logout', entity: 'user', entityId: String(id), requestId: requestIdOf(event) })
  await clearUserSession(event)
  return { ok: true }
})
