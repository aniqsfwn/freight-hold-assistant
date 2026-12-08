import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import Decimal from 'decimal.js'

// Model access: the cloud model (masked data only) and the local model (Ollama). Every call has a deadline,
// one retry, a recorded cost and a trace row that names the prompt version.

export interface ModelReply { text: string, inputTokens: number, outputTokens: number, model: string }
export interface ChatModel { name: string, complete(system: string, user: string, json: boolean): Promise<ModelReply> }

export class KeyRejected extends Error {}

// Standard tier, USD per 1M tokens (input, output), read 2026-12-07 from https://developers.openai.com/api/docs/pricing
export const MODEL_PRICES: Record<string, [string, string]> = { 'gpt-6-luna': ['0.10', '0.50'], 'gpt-4.1-mini': ['0.40', '1.60'] }
// Unknown models are priced high on purpose, so the daily cap errs on the safe side. Local models cost nothing per call.
const UNKNOWN_PRICES: [string, string] = ['2.00', '8.00']

export function costOf(model: string, reply: { inputTokens: number, outputTokens: number }, local = false): Decimal {
  if (local) return new Decimal(0)
  const [pin, pout] = MODEL_PRICES[model] ?? UNKNOWN_PRICES
  return new Decimal(reply.inputTokens).times(pin).plus(new Decimal(reply.outputTokens).times(pout)).div(1_000_000).toDecimalPlaces(6)
}

export class CloudModel implements ChatModel {
  name: string
  private key: string
  private baseUrl: string
  private attemptMs: number
  constructor(s: { llmApiKey: string, llmModel: string, llmBaseUrl: string }, attemptMs = 20_000) {
    this.name = s.llmModel
    this.key = s.llmApiKey
    this.baseUrl = s.llmBaseUrl
    this.attemptMs = attemptMs
  }
  async complete(system: string, user: string, json: boolean): Promise<ModelReply> {
    const { default: OpenAI, AuthenticationError, PermissionDeniedError } = await import('openai')
    const client = new OpenAI({ apiKey: this.key, baseURL: this.baseUrl || undefined, timeout: this.attemptMs, maxRetries: 0 })
    try {
      const reply = await client.chat.completions.create({ model: this.name, ...(json ? { response_format: { type: 'json_object' as const } } : {}),
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }] })
      return { text: reply.choices[0]?.message.content ?? '', inputTokens: reply.usage?.prompt_tokens ?? 0, outputTokens: reply.usage?.completion_tokens ?? 0, model: this.name }
    }
    catch (error) {
      if (error instanceof AuthenticationError || error instanceof PermissionDeniedError) throw new KeyRejected('rejected')
      throw error
    }
  }
}

/** The local model through Ollama's chat API. Used where the input may still hold personal data. */
export class LocalModel implements ChatModel {
  name: string
  private url: string
  private attemptMs: number
  constructor(s: { localLlmUrl: string, localLlmModel: string }, attemptMs = 60_000) {
    this.name = s.localLlmModel
    this.url = s.localLlmUrl
    this.attemptMs = attemptMs
  }
  async complete(system: string, user: string, json: boolean): Promise<ModelReply> {
    const res = await fetch(`${this.url}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(this.attemptMs),
      // A short context and a capped answer keep a 4B model fast on a CPU; keep_alive avoids reloading it per message.
      body: JSON.stringify({ model: this.name, stream: false, think: false, keep_alive: '30m', ...(json ? { format: 'json' } : {}),
        options: { temperature: 0, num_ctx: 2048, num_predict: 160 },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) })
    if (!res.ok) throw new Error(`local model answered ${res.status}`)
    const data = await res.json() as { message?: { content?: string }, prompt_eval_count?: number, eval_count?: number }
    return { text: data.message?.content ?? '', inputTokens: data.prompt_eval_count ?? 0, outputTokens: data.eval_count ?? 0, model: this.name }
  }
}

/** Two attempts within one overall deadline, so a caller never waits longer than promised. */
export async function withRetry<T>(call: () => Promise<T>, totalMs: number, attemptMs: number): Promise<T> {
  const deadline = Date.now() + totalMs
  for (let attempt = 1; ; attempt++) {
    const remaining = deadline - Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([call(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('AI timeout')), Math.min(remaining, attemptMs))
      })])
    }
    catch (error) {
      if (error instanceof KeyRejected || attempt >= 2 || deadline - Date.now() < 2_000) throw error
      await new Promise(r => setTimeout(r, 500))
    }
    finally {
      clearTimeout(timer)
    }
  }
}

export interface Prompt { version: string, system: string, user: string }

/** prompts/<name>.md with "## System" and "## User" parts; the file name is the version recorded with every call. */
export function loadPrompt(dir: string, version: string): Prompt {
  const text = readFileSync(join(dir, `${version}.md`), 'utf8')
  return { version, system: text.split('## System')[1]!.split('## User')[0]!.trim(), user: text.split('## User')[1]!.trim() }
}

/** Fills {name} placeholders; "<" is escaped so no data can close a <data> block and pose as instructions. */
export function fill(template: string, values: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = values[k]
    return (typeof v === 'string' ? v : JSON.stringify(v ?? null)).replace(/</g, '\\u003c')
  })
}

export interface CallRecord { purpose: string, ref: string | null, userId: number | null, promptVersion: string, model: string, local: boolean,
  input: string, reply?: ModelReply, valid: boolean, writtenBy: string, problems: string[], seconds: number }

/** One trace row per model call: masked input and output, tokens, cost, prompt version, outcome. */
export function recordCall(db: DatabaseSync, r: CallRecord): void {
  const cost = r.reply ? costOf(r.model, r.reply, r.local) : null
  db.prepare(`INSERT INTO ai_calls (at, user_id, purpose, ref, model, prompt_version, input_tokens, output_tokens, seconds, cost_usd, valid, written_by,
    problems, input, output) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(new Date().toISOString(), r.userId, r.purpose, r.ref, r.model, r.promptVersion, r.reply?.inputTokens ?? 0, r.reply?.outputTokens ?? 0, r.seconds,
      cost?.toString() ?? null, r.valid ? 1 : 0, r.writtenBy, JSON.stringify(r.problems), r.input, r.reply?.text ?? null)
}

/** Today's cloud spending, for the daily cap. */
export function spentToday(db: DatabaseSync): number {
  const today = new Date().toISOString().slice(0, 10)
  return (db.prepare("SELECT coalesce(sum(cast(cost_usd AS REAL)), 0) AS s FROM ai_calls WHERE substr(at, 1, 10) = ?").get(today) as { s: number }).s
}
