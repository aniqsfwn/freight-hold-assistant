import { closeTicket } from '../../../services/tickets.ts'

export default defineEventHandler(async (event) => {
  const user = await requireRole(event, ['ops', 'supervisor'])
  try {
    closeTicket(useDb(), user, idParam(event), requestIdOf(event))
    return { ok: true }
  }
  catch (error) {
    asHttpError(error)
  }
})
