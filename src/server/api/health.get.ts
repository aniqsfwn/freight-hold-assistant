import { telegramStatus } from '../services/runtime.ts'

// For load balancers and the load test: no data, no sign-in. The Telegram state is "connected", "failed" or "off".
export default defineEventHandler(() => {
  useDb().prepare('SELECT 1').get()
  return { ok: true, telegram: telegramStatus.state }
})
