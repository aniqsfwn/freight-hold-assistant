import { unlinkChat } from '../../../services/tickets.ts'

export default defineEventHandler(async (event) => {
  const admin = await requireRole(event, ['admin'])
  const chat = String(getRouterParam(event, 'chat') ?? '')
  if (!/^-?\d{1,20}$/.test(chat)) throw createError({ statusCode: 400, statusMessage: 'Invalid chat id.' })
  try {
    unlinkChat(useDb(), admin, chat, requestIdOf(event))
    return { ok: true }
  }
  catch (error) {
    asHttpError(error)
  }
})
