import type { H3Event } from 'h3'
import type { ZodType } from 'zod'
import type { Role } from '../../shared/schemas.ts'
import { activeUser, type SessionUser } from '../services/accounts.ts'
import { WorkflowError } from '../services/errors.ts'
import { db } from '../services/runtime.ts'
import { settings } from '../settings.ts'

export const useDb = () => db()

export const requestIdOf = (event: H3Event): string => String(event.context.requestId ?? '')

/** The client's address; behind a trusted reverse proxy (TRUST_PROXY=true) the forwarded one. */
export const clientIp = (event: H3Event): string => getRequestIP(event, { xForwardedFor: settings().trustProxy }) ?? 'unknown'

/**
 * The signed-in user, re-read from the database so a disabled account, a reset password or a changed role stops the
 * session at once; 401 or 403 otherwise. Every API route calls this: hiding a button is never the only check.
 */
export async function requireRole(event: H3Event, roles: readonly Role[]): Promise<SessionUser> {
  const session = await getUserSession(event)
  const sessionUser = session.user as { id?: number, role?: string } | undefined
  const user = sessionUser?.id ? activeUser(useDb(), sessionUser.id, (session as { loggedInAt?: string }).loggedInAt, sessionUser.role) : null
  if (!user) {
    await clearUserSession(event)
    throw createError({ statusCode: 401, statusMessage: 'Please sign in.' })
  }
  if (!roles.includes(user.role)) throw createError({ statusCode: 403, statusMessage: 'Your role cannot do this.' })
  event.context.userId = user.id
  return user
}

export async function readValid<T>(event: H3Event, schema: ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await readBody(event).catch(() => null))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Please check the form.',
      data: { errors: parsed.error.issues.map(i => ({ field: i.path.join('.'), message: i.message })) } })
  }
  return parsed.data
}

export function queryValid<T>(event: H3Event, schema: ZodType<T>): T {
  const parsed = schema.safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid request.' })
  return parsed.data
}

export function asHttpError(error: unknown): never {
  if (error instanceof WorkflowError) throw createError({ statusCode: error.status, statusMessage: error.message })
  throw error
}

export function idParam(event: H3Event): number {
  const id = Number(getRouterParam(event, 'id'))
  if (!Number.isInteger(id) || id <= 0) throw createError({ statusCode: 400, statusMessage: 'Invalid id.' })
  return id
}

export function log(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...fields }))
}

/** Decimals become strings so money never turns into a floating-point number on the way to the page. */
export function toPlain(value: unknown): unknown {
  if (value && typeof value === 'object' && 'toFixed' in value && 'plus' in value) return (value as { toFixed: (n: number) => string }).toFixed(2)
  if (Array.isArray(value)) return value.map(toPlain)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toPlain(v)]))
  return value
}
