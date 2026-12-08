import type { DatabaseSync } from 'node:sqlite'
import { CloudModel, LocalModel } from '../ai/models.ts'
import { sharedDb } from '../db/db.ts'
import type { Masker } from '../privacy/mask.ts'
import { buildMasker } from '../privacy/directory.ts'
import { DbVault, type Vault } from '../privacy/vault.ts'
import { settings } from '../settings.ts'
import { TelegramClient } from '../telegram/client.ts'
import type { Deps } from './tickets.ts'

// The objects the server shares: one database connection, one vault, one masker, the models and the bot client.

let maskerPromise: Promise<Masker> | null = null

export const db = (): DatabaseSync => sharedDb(settings().dbPath)
export const vault = () => new DbVault(db(), settings().vaultKey)

/** The vault staff screens read from. With MASKED_SCREENS=true nothing is re-identified and the tokens stay on screen. */
export const screenVault = (): Vault => settings().maskedScreens
  ? { tokenFor: () => { throw new Error('the screen vault only reads') }, reveal: () => null }
  : vault()

export function masker(): Promise<Masker> {
  maskerPromise ??= buildMasker(settings().exportDir, vault())
  return maskerPromise
}

/** Whether the bot answered getMe at start: shown on the health check, so a wrong token is noticed at once. */
export const telegramStatus: { state: 'off' | 'connected' | 'failed', bot: string | null } = { state: 'off', bot: null }

export function telegram(): TelegramClient | null {
  const s = settings()
  // The simulator accepts any token; the real Bot API needs TELEGRAM_BOT_TOKEN.
  const token = s.telegramBotToken || (s.telegramApiBase.includes('api.telegram.org') ? '' : 'simulator')
  return token ? new TelegramClient(s.telegramApiBase, token) : null
}

export async function deps(): Promise<Deps> {
  const s = settings()
  return {
    masker: await masker(),
    local: s.localLlmModel ? new LocalModel(s) : null,
    cloud: s.llmApiKey ? new CloudModel(s) : null,
    promptDir: s.promptDir, exportDir: s.exportDir, today: s.today, dailyCapUsd: s.dailyCostCapUsd,
  }
}
