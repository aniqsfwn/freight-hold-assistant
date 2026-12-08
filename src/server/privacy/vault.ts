import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

// The token vault: every masked value is kept here, encrypted, so that signed-in staff can see it again.
// The model only ever sees the token. Identity card numbers are never stored: they have no token to reverse.

export interface Vault {
  /** A stable token for a value: the same value always gives the same token. */
  tokenFor(kind: string, value: string, preferredId?: string): string
  reveal(token: string): string | null
}

const keyBytes = (key: string) => createHmac('sha256', 'freight-hold-assistant/vault').update(key).digest()

/** Tokens look like [PERSON_3f9a1c]; the suffix is a keyed hash, so it says nothing about the value. */
function tokenId(secret: Buffer, kind: string, value: string): string {
  return createHmac('sha256', secret).update(`${kind}\u0000${value.trim().toLowerCase()}`).digest('hex').slice(0, 6)
}

function encrypt(secret: Buffer, plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret, iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), data].map(b => b.toString('base64')).join('.')
}

function decrypt(secret: Buffer, sealed: string): string {
  const [iv, tag, data] = sealed.split('.').map(p => Buffer.from(p, 'base64'))
  const decipher = createDecipheriv('aes-256-gcm', secret, iv!)
  decipher.setAuthTag(tag!)
  return Buffer.concat([decipher.update(data!), decipher.final()]).toString('utf8')
}

/** Encryption at rest for other sensitive data (the OCR cache), with a key derived from VAULT_KEY. */
export function sealer(key: string, purpose: string) {
  const secret = createHmac('sha256', `freight-hold-assistant/${purpose}`).update(key).digest()
  return { seal: (plain: string) => encrypt(secret, plain), unseal: (sealed: string) => decrypt(secret, sealed) }
}

/** A vault kept in its own SQLite table, encrypted with VAULT_KEY. */
export class DbVault implements Vault {
  private secret: Buffer
  private cache = new Map<string, string>()
  private db: DatabaseSync
  constructor(db: DatabaseSync, key: string) {
    this.db = db
    if (key.length < 32) throw new Error('VAULT_KEY must be at least 32 characters.')
    this.secret = keyBytes(key)
    db.exec(`CREATE TABLE IF NOT EXISTS vault (token TEXT PRIMARY KEY, kind TEXT NOT NULL, sealed TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`)
  }
  tokenFor(kind: string, value: string, preferredId?: string): string {
    const token = `[${kind}_${preferredId ?? tokenId(this.secret, kind, value)}]`
    if (!this.cache.has(token)) {
      this.db.prepare('INSERT OR IGNORE INTO vault (token, kind, sealed) VALUES (?, ?, ?)').run(token, kind, encrypt(this.secret, value.trim()))
      this.cache.set(token, value.trim())
    }
    return token
  }
  reveal(token: string): string | null {
    if (this.cache.has(token)) return this.cache.get(token)!
    const row = this.db.prepare('SELECT sealed FROM vault WHERE token = ?').get(token) as { sealed: string } | undefined
    return row ? decrypt(this.secret, row.sealed) : null
  }
}

/** A vault that lives only in memory: for tests and one-off scripts. */
export class MemoryVault implements Vault {
  private values = new Map<string, string>()
  private secret = randomBytes(32)
  tokenFor(kind: string, value: string, preferredId?: string): string {
    const token = `[${kind}_${preferredId ?? tokenId(this.secret, kind, value)}]`
    this.values.set(token, value.trim())
    return token
  }
  reveal(token: string): string | null {
    return this.values.get(token) ?? null
  }
}
