import { loginSchema } from '../../../shared/schemas.ts'
import { attemptLogin } from '../../services/accounts.ts'

const FAILURES_PER_ADDRESS = 20
const WINDOW_MS = 15 * 60_000

// Only failed sign-ins count, so many colleagues behind one proxy can still sign in; each account also locks itself.
export default defineEventHandler(async (event) => {
  const key = `login-fail:${clientIp(event)}`
  if (recent(key, WINDOW_MS) >= FAILURES_PER_ADDRESS) {
    setResponseHeader(event, 'Retry-After', 900)
    throw createError({ statusCode: 429, statusMessage: 'Too many failed sign-ins from this address. Try again in 15 minutes.' })
  }
  const { email, password } = await readValid(event, loginSchema)
  const result = await attemptLogin(useDb(), email, password, requestIdOf(event))
  if (!result.ok) {
    record(key)
    throw createError({ statusCode: 401, statusMessage: result.message })
  }
  await setUserSession(event, { user: result.user, loggedInAt: new Date().toISOString() })
  return { user: result.user }
})
