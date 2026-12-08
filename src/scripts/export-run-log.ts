// Writes the masked AI call trace to ../logs/run_log.jsonl for the repository: what each model received and returned,
// with tokens, cost and prompt version. Inputs and outputs are already masked when they are recorded.
// Usage: npm run export-run-log [-- 50]   (the last N calls; default 40)
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb } from '../server/db/db.ts'
import { settings } from '../server/settings.ts'

const limit = Number(process.argv[2] ?? 40)
const db = openDb(settings().dbPath)
const rows = db.prepare(`SELECT at, purpose, model, prompt_version, input_tokens, output_tokens, seconds, cost_usd, valid, written_by, problems, input, output
  FROM ai_calls ORDER BY id DESC LIMIT ?`).all(limit).reverse()
const dir = join(process.cwd(), '..', 'logs')
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'run_log.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
console.log(`[run log] ${rows.length} masked AI calls written to logs/run_log.jsonl`)
db.close()
