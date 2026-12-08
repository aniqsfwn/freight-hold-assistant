import { hash, verify } from '@node-rs/argon2'
import type { DatabaseSync } from 'node:sqlite'
import { audit } from '../db/audit.ts'
import type { NewUser, Role } from '../../shared/schemas.ts'
import { WorkflowError } from './errors.ts'

// Staff accounts: argon2id passwords, lock after repeated failures, every change audited.

export const MAX_FAILURES = 5
export const LOCK_MINUTES = 15

export interface SessionUser { id: number, email: string, name: string, role: Role }
interface UserRow { id: number, email: string, name: string, role: Role, password_hash: string, active: number, failed_logins: number,
  locked_until: string | null, created_at: string, password_changed_at: string | null }

// A fixed dummy hash keeps the timing of "no such user" close to "wrong password".
const DUMMY_HASH = '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$4v0iSeFhTZxN+4VxuX9eYb0dLx2XxV6eQh6n2bE3y0M'

export const hashPassword = (password: string) => hash(password)
const toSessionUser = (row: UserRow): SessionUser => ({ id: row.id, email: row.email, name: row.name, role: row.role })

export function publicUser(row: UserRow) {
  return { ...toSessionUser(row), active: row.active === 1, locked: Boolean(row.locked_until && row.locked_until > new Date().toISOString()), createdAt: row.created_at }
}

export async function createUser(db: DatabaseSync, actorId: number | null, user: NewUser, requestId: string | null = null): Promise<SessionUser> {
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(user.email.toLowerCase())) throw new WorkflowError('An account with this email exists.', 409)
  const result = db.prepare('INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)')
    .run(user.email.toLowerCase(), user.name, user.role, await hashPassword(user.password))
  const id = Number(result.lastInsertRowid)
  audit(db, { actorId, action: 'account_created', entity: 'user', entityId: String(id), requestId, newValue: { role: user.role } })
  return toSessionUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow)
}

export function listUsers(db: DatabaseSync) {
  return (db.prepare('SELECT * FROM users ORDER BY role, name').all() as unknown as UserRow[]).map(publicUser)
}

/** The account behind a session, or null if it is disabled, or its password or role changed after the session began. */
export function activeUser(db: DatabaseSync, id: number, loggedInAt: string | undefined, sessionRole?: string): SessionUser | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(id) as unknown as UserRow | undefined
  if (!row) return null
  if (row.password_changed_at && !(loggedInAt && loggedInAt > row.password_changed_at)) return null
  if (sessionRole && sessionRole !== row.role) return null
  return toSessionUser(row)
}

export async function updateUser(db: DatabaseSync, actorId: number, id: number, change: { active?: boolean, role?: Role, password?: string },
  requestId: string | null): Promise<void> {
  const before = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow | undefined
  if (!before) throw new WorkflowError('No such account.', 404)
  if (id === actorId && (change.active === false || (change.role && change.role !== 'admin'))) {
    throw new WorkflowError('You cannot disable your own account or remove your own administrator role.', 409)
  }
  if (change.active !== undefined) {
    db.prepare('UPDATE users SET active = ?, failed_logins = 0, locked_until = NULL WHERE id = ?').run(change.active ? 1 : 0, id)
    audit(db, { actorId, action: change.active ? 'account_enabled' : 'account_disabled', entity: 'user', entityId: String(id), requestId })
  }
  if (change.role && change.role !== before.role) {
    // A role change ends the user's sessions (activeUser compares the role), so new authority starts with a new sign-in.
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(change.role, id)
    audit(db, { actorId, action: 'role_changed', entity: 'user', entityId: String(id), oldValue: { role: before.role }, newValue: { role: change.role }, requestId })
  }
  if (change.password) {
    db.prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL, password_changed_at = ? WHERE id = ?')
      .run(await hashPassword(change.password), new Date().toISOString(), id)
    audit(db, { actorId, action: 'password_reset', entity: 'user', entityId: String(id), requestId })
  }
}

export type LoginResult = { ok: true, user: SessionUser } | { ok: false, message: string }

export async function attemptLogin(db: DatabaseSync, email: string, password: string, requestId: string): Promise<LoginResult> {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase()) as unknown as UserRow | undefined
  const fail = (message: string, userId: number | null): LoginResult => {
    audit(db, { actorId: userId, action: 'login_failed', entity: 'user', entityId: userId ? String(userId) : null, requestId })
    return { ok: false, message }
  }
  const now = new Date()
  if (!row) {
    await verify(DUMMY_HASH, password).catch(() => false)
    return fail('Wrong email or password.', null)
  }
  if (row.locked_until && row.locked_until > now.toISOString()) {
    return fail(`This account is locked after too many wrong passwords. Try again after ${row.locked_until.slice(11, 16)} UTC or ask the administrator.`, row.id)
  }
  const good = row.active === 1 && await verify(row.password_hash, password).catch(() => false)
  if (!good) {
    const failures = row.failed_logins + 1
    const lock = failures >= MAX_FAILURES ? new Date(now.getTime() + LOCK_MINUTES * 60_000).toISOString() : null
    db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(lock ? 0 : failures, lock, row.id)
    // A disabled account gets the same answer as a wrong password, so the message never confirms an email exists.
    return fail('Wrong email or password.', row.id)
  }
  db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(row.id)
  audit(db, { actorId: row.id, action: 'login', entity: 'user', entityId: String(row.id), requestId })
  return { ok: true, user: toSessionUser(row) }
}
