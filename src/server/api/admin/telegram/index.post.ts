import { linkChatSchema } from '../../../../shared/schemas.ts'
import { linkChat } from '../../../services/tickets.ts'

export default defineEventHandler(async (event) => {
  const admin = await requireRole(event, ['admin'])
  const { chatId, partyId } = await readValid(event, linkChatSchema)
  try {
    linkChat(useDb(), admin, chatId, partyId, requestIdOf(event))
    return { ok: true }
  }
  catch (error) {
    asHttpError(error)
  }
})
