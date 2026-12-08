import { settings } from '../settings.ts'
import { createUser } from '../services/accounts.ts'
import { smtpMailer, sendDueReminders } from '../services/reminders.ts'
import { db, deps, masker, telegram, telegramStatus } from '../services/runtime.ts'
import { claimInbound, finishInbound, markInterruptedSends, pollTelegram, processInbound, requeueInterrupted, sendPending } from '../services/tickets.ts'

// The background work of the server: Telegram polling, the message queue, the outbox and the review reminders.
// Each loop runs one at a time; a failure is logged and retried on the next turn, so the server keeps serving pages.

const WORKERS = 2

function log(fields: Record<string, unknown>) {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...fields }))
}

function every(name: string, ms: number, work: () => Promise<unknown>) {
  let busy = false
  const run = async () => {
    if (busy) return
    busy = true
    try {
      await work()
    }
    catch (error) {
      // Errors are logged by kind only: a message can hold customer text, a URL can hold the bot token.
      log({ level: 'warn', loop: name, error: (error as Error).name, message: (error as Error).message.replace(/bot[^/\s]+/g, 'bot<token>').slice(0, 160) })
    }
    finally {
      busy = false
    }
  }
  setTimeout(run, 1000)
  return setInterval(run, ms)
}

export default defineNitroPlugin(async (nitro) => {
  const s = settings()
  if (!s.vaultKey || !s.exportDir) {
    log({ level: 'error', message: 'VAULT_KEY and EXPORT_DIR must be set; the worker is not started.' })
    return
  }
  const database = db()
  if (s.adminEmail && s.adminPassword && !(database.prepare("SELECT 1 FROM users WHERE role = 'admin'").get())) {
    await createUser(database, null, { email: s.adminEmail, name: 'Administrator', role: 'admin', password: s.adminPassword })
    log({ level: 'info', message: 'first administrator created from ADMIN_EMAIL' })
  }
  const requeued = requeueInterrupted(database)
  const interrupted = markInterruptedSends(database)
  if (requeued || interrupted) log({ level: 'info', message: 'recovered after restart', requeued, interruptedSends: interrupted })
  if (!s.workerEnabled) return
  const gateway = await masker()

  const client = telegram()
  const timers: ReturnType<typeof setInterval>[] = []
  if (!client) log({ level: 'warn', message: 'TELEGRAM_BOT_TOKEN is not set for the Telegram Bot API: Telegram is off.' })
  if (client) {
    // Check the token before polling, so a wrong or missing token shows at once (and on /api/health), not as silence.
    try {
      const me = await client.getMe()
      Object.assign(telegramStatus, { state: 'connected', bot: me.username ?? null })
      log({ level: 'info', message: 'telegram connected', bot: me.username ?? null, api: new URL(s.telegramApiBase).host })
    }
    catch (error) {
      Object.assign(telegramStatus, { state: 'failed', bot: null })
      log({ level: 'error', message: 'telegram getMe failed: check TELEGRAM_API_BASE and TELEGRAM_BOT_TOKEN', error: (error as Error).message.replace(/bot[^/\s]+/g, 'bot<token>').slice(0, 160) })
    }
    // Polling and webhooks exclude each other at Telegram: remove any webhook left from another setup.
    await client.deleteWebhook().catch(() => {})
    timers.push(every('telegram', s.telegramPollSeconds * 1000, () => pollTelegram(database, client, gateway, s.telegramWaitSeconds)))
    timers.push(every('outbox', 3000, () => sendPending(database, client)))
  }
  for (let i = 0; i < WORKERS; i++) {
    timers.push(every(`queue-${i}`, 1500, async () => {
      const d = await deps()
      for (let row = claimInbound(database); row; row = claimInbound(database)) {
        try {
          const ticket = await processInbound(database, d, row)
          finishInbound(database, row.id, ticket, null, row.attempts)
          log({ level: 'info', message: 'message processed', ticket })
        }
        catch (error) {
          finishInbound(database, row.id, null, (error as Error).message, row.attempts)
          log({ level: 'warn', message: 'message failed', inbound: row.id, error: (error as Error).name })
        }
      }
    }))
  }
  const mailer = await smtpMailer(s)
  timers.push(every('reminders', 30_000, () => sendDueReminders(database, mailer, s)))
  nitro.hooks.hook('close', () => timers.forEach(clearInterval))
})

