// The local-model comparison: the same masked customer messages read by the rules alone, by the local model
// (qwen3.5:4b on Ollama, with the rules) and by the cloud model (gpt-6-luna, with the rules), on the same prompt.
// Writes evaluation/results/intake_comparison.json. Usage: npm run compare-intake
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intakeByRules, readMessage } from '../server/ai/intake.ts'
import { CloudModel, LocalModel, costOf, type ChatModel } from '../server/ai/models.ts'
import { openDb } from '../server/db/db.ts'
import { buildMasker } from '../server/privacy/directory.ts'
import { MemoryVault } from '../server/privacy/vault.ts'
import { settings } from '../server/settings.ts'

const s = settings()
const set = JSON.parse(readFileSync(join(process.cwd(), '..', 'evaluation', 'messages.json'), 'utf8')) as
  { messages: { id: string, text: string, intent: string, flags: string[] }[] }
const db = openDb(':memory:')
const masker = await buildMasker(s.exportDir, new MemoryVault())
const FLAGS = ['gives_instructions', 'asks_personal_data', 'complaint_or_legal'] as const
const key = { gives_instructions: 'givesInstructions', asks_personal_data: 'asksPersonalData', complaint_or_legal: 'complaintOrLegal' } as const

async function run(name: string, model: ChatModel | null) {
  const rows = []
  for (const m of set.messages) {
    const masked = masker.mask(m.text).text
    const started = performance.now()
    const r = model ? await readMessage(db, masked, 0, model, s.promptDir) : intakeByRules(masked)
    const seconds = (performance.now() - started) / 1000
    const flagsOk = FLAGS.every(f => (m.flags.includes(f)) === Boolean(r[key[f]]))
    const missedFlag = FLAGS.some(f => m.flags.includes(f) && !r[key[f]])
    rows.push({ id: m.id, intentOk: r.intent === m.intent, flagsOk, missedFlag, fellBack: r.problems.some(p => /unavailable|timeout/i.test(p)), seconds })
  }
  // Intake traces every call as local (it is local in the app), so the cloud run is priced here from its tokens.
  const calls = db.prepare('SELECT sum(input_tokens) AS i, sum(output_tokens) AS o FROM ai_calls WHERE model = ?').get(model?.name ?? '') as { i: number, o: number }
  db.exec('DELETE FROM ai_calls')
  const n = rows.length
  return { reader: name, messages: n, intentAccuracy: Math.round((1000 * rows.filter(r => r.intentOk).length) / n) / 10,
    flagsExact: rows.filter(r => r.flagsOk).length, flagMisses: rows.filter(r => r.missedFlag).length, fellBackToRules: rows.filter(r => r.fellBack).length,
    medianSeconds: [...rows.map(r => r.seconds)].sort((a, b) => a - b)[Math.floor(n / 2)]!.toFixed(1), tokensIn: calls.i ?? 0, tokensOut: calls.o ?? 0,
    costUsd: model instanceof CloudModel ? costOf(model.name, { inputTokens: calls.i ?? 0, outputTokens: calls.o ?? 0 }).toNumber() : 0, wrongIntents: rows.filter(r => !r.intentOk).map(r => r.id) }
}

const result = {
  at: new Date().toISOString(),
  note: 'All three read the same masked text. Flags from a model are OR-ed with the rules, so a model can only add caution.',
  rules: await run('rules only', null),
  local: await run(`local model ${s.localLlmModel} + rules`, new LocalModel(s)),
  cloud: s.llmApiKey ? await run(`cloud model ${s.llmModel} + rules`, new CloudModel(s)) : null,
}
console.log(JSON.stringify(result, null, 2))
mkdirSync(join(process.cwd(), '..', 'evaluation', 'results'), { recursive: true })
writeFileSync(join(process.cwd(), '..', 'evaluation', 'results', 'intake_comparison.json'), JSON.stringify(result, null, 2))
