import { approveSchema } from '../../../../shared/schemas.ts'
import { approve } from '../../../services/tickets.ts'

// Approve the draft as it is, or with edits, or send a reply typed by hand. Only now can anything reach the customer.
export default defineEventHandler(async (event) => {
  const user = await requireRole(event, ['ops', 'supervisor'])
  const { text } = await readValid(event, approveSchema)
  try {
    approve(useDb(), user, idParam(event), text, requestIdOf(event))
    return { ok: true }
  }
  catch (error) {
    asHttpError(error)
  }
})
