import { chatSchema } from '../../shared/schemas.ts'
import { reveal } from '../privacy/mask.ts'
import { askChatbot } from '../services/chatbot.ts'
import { deps, screenVault } from '../services/runtime.ts'
import { settings } from '../settings.ts'

const PER_USER_PER_MINUTE = 10

// The staff chatbot. It reads; it cannot approve, send or change anything.
export default defineEventHandler(async (event) => {
  const user = await requireRole(event, ['ops', 'supervisor', 'admin'])
  const limit = allow(`chat:${user.id}`, PER_USER_PER_MINUTE, 60_000)
  if (!limit.ok) {
    setResponseHeader(event, 'Retry-After', limit.retryAfter)
    throw createError({ statusCode: 429, statusMessage: 'Too many questions in a minute. Please wait a moment.' })
  }
  const { question } = await readValid(event, chatSchema)
  const s = settings()
  const d = await deps()
  const result = await askChatbot(useDb(), user, question, { model: d.cloud, masker: d.masker, promptDir: s.promptDir, reminderMinutes: s.reviewReminderMinutes,
    dailyCapUsd: s.dailyCostCapUsd, search: s })
  // Handler tokens become names again for the signed-in user only.
  const names = new Map((useDb().prepare('SELECT id, name FROM users').all() as { id: number, name: string }[]).map(u => [`[USER_${u.id}]`, u.name]))
  const back = (text: string) => reveal(text, screenVault()).replace(/\[USER_\d+\]/g, t => names.get(t) ?? t)
  return { ...result, answer: back(result.answer), tickets: result.tickets.map(t => ({ ...t, handler: back(t.handler) })) }
})
