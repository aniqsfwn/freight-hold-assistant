import { retrySend } from '../../../services/tickets.ts'

export default defineEventHandler(async (event) => {
  const user = await requireRole(event, ['supervisor'])
  try {
    retrySend(useDb(), user, idParam(event), requestIdOf(event))
    return { ok: true }
  }
  catch (error) {
    asHttpError(error)
  }
})
