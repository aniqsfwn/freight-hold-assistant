import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS } from './migrations.ts'

let shared: DatabaseSync | null = null

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  migrate(db)
  return db
}

function migrate(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`)
  const done = new Set((db.prepare('SELECT id FROM schema_migrations').all() as { id: number }[]).map(r => r.id))
  for (const m of MIGRATIONS.filter(m => !done.has(m.id))) {
    transaction(db, () => {
      db.exec(m.sql)
      db.prepare('INSERT INTO schema_migrations (id, name) VALUES (?, ?)').run(m.id, m.name)
    })
  }
}

export function migrationLevel(db: DatabaseSync): number {
  const row = db.prepare('SELECT max(id) AS id FROM schema_migrations').get() as { id: number | null }
  return row.id ?? 0
}

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  }
  catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** The app's one connection, opened on first use from the configured path. */
export function sharedDb(path: string): DatabaseSync {
  shared ??= openDb(path)
  return shared
}

export function closeSharedDb(): void {
  shared?.close()
  shared = null
}
