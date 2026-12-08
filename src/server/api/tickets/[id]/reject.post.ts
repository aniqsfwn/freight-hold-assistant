import { rejectSchema } from '../../../../shared/schemas.ts'
import { reject } from '../../../services/tickets.ts'

export default defineEventHandler(async (event) => {
  const user = await requireRole(event, ['ops', 'supervisor'])
  const { reason } = await readValid(event, rejectSchema)
  try {
    reject(useDb(), user, idParam(event), reason, requestIdOf(event))
    return { ok: true }
  }
  catch (error) {
    asHttpError(error)
  }
})
