import { reassignSchema } from '../../../../shared/schemas.ts'
import { reassign } from '../../../services/tickets.ts'

export default defineEventHandler(async (event) => {
  const user = await requireRole(event, ['supervisor'])
  const { userId } = await readValid(event, reassignSchema)
  try {
    reassign(useDb(), user, idParam(event), userId, requestIdOf(event))
    return { ok: true }
  }
  catch (error) {
    asHttpError(error)
  }
})
