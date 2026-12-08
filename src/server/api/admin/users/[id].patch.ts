import { updateUserSchema } from '../../../../shared/schemas.ts'
import { updateUser } from '../../../services/accounts.ts'

export default defineEventHandler(async (event) => {
  const admin = await requireRole(event, ['admin'])
  const change = await readValid(event, updateUserSchema)
  try {
    await updateUser(useDb(), admin.id, idParam(event), change, requestIdOf(event))
    return { ok: true }
  }
  catch (error) {
    asHttpError(error)
  }
})
