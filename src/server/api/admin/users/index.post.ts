import { newUserSchema } from '../../../../shared/schemas.ts'
import { createUser } from '../../../services/accounts.ts'

export default defineEventHandler(async (event) => {
  const admin = await requireRole(event, ['admin'])
  const input = await readValid(event, newUserSchema)
  try {
    return { user: await createUser(useDb(), admin.id, input, requestIdOf(event)) }
  }
  catch (error) {
    asHttpError(error)
  }
})
