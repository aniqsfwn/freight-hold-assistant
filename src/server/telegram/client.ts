// The Telegram Bot API, with the base address as a setting: the same code talks to the simulator
// (http://127.0.0.1:8082) or to Telegram (https://api.telegram.org). The token is never logged.

export interface Update { update_id: number, message?: { message_id: number, date: number, text?: string, caption?: string,
  chat: { id: number, type?: string }, from?: { id: number, is_bot?: boolean }, [attachment: string]: unknown } }

export class TelegramError extends Error {}

export class TelegramClient {
  private base: string
  private token: string
  constructor(apiBase: string, token: string) {
    this.base = apiBase.replace(/\/+$/, '')
    this.token = token
  }

  private async call<T>(method: string, body: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${this.base}/bot${this.token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
    }
    catch (error) {
      throw new TelegramError(`${method}: ${(error as Error).name}`)
    }
    const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` })) as { ok: boolean, result?: T, description?: string }
    if (!data.ok) throw new TelegramError(`${method}: ${data.description ?? res.status}`)
    return data.result as T
  }

  getMe() {
    return this.call<{ id: number, username?: string }>('getMe', {})
  }

  /**
   * Updates Telegram still holds. Without an offset nothing is confirmed; with one, every update below it is confirmed
   * (and dropped by Telegram), so it is only passed after those updates are stored. timeoutSeconds > 0 is long polling.
   */
  getUpdates(offset: number | undefined, timeoutSeconds = 0) {
    return this.call<Update[]>('getUpdates', { ...(offset === undefined ? {} : { offset }), timeout: timeoutSeconds, allowed_updates: ['message'] },
      (timeoutSeconds + 10) * 1000)
  }

  deleteWebhook() {
    return this.call<boolean>('deleteWebhook', {})
  }

  sendMessage(chatId: string, text: string) {
    return this.call<{ message_id: number }>('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true })
  }
}
