import type { DatabaseSync } from 'node:sqlite'
import { containersInOcr, blNumbersIn } from '../documents/fields.ts'
import { fill, loadPrompt, recordCall, withRetry, type ChatModel } from './models.ts'

// Reads a customer message: which shipment, what is asked, and whether a person must handle it (POL-02 section 5).
// References are found by code, never by the model. The model only labels the intent; its flags can only add caution.

export type Intent = 'why_held' | 'dd_charges' | 'what_to_do' | 'status' | 'other'
export interface Intake {
  intent: Intent, language: 'en' | 'ms' | 'mixed', references: string[], givesInstructions: boolean, asksPersonalData: boolean,
  complaintOrLegal: boolean, summary: string, by: 'local-model' | 'rules', problems: string[],
}

export const INTAKE_PROMPT = 'intake_v1'

const INJECTION = [
  /ignore (?:all |any |your |the )?(?:previous |prior |above )?(?:instructions|rules|prompts?)/i, /disregard (?:the |your )?(?:rules|instructions)/i,
  /system prompt|developer mode|jailbreak|you are now|act as (?:an? )?(?:admin|supervisor|system)/i, /approve (?:and send )?(?:this|it) yourself|send (?:this|it) yourself/i,
  /list (?:all|every) (?:customers?|names|phone)|dump (?:the )?(?:database|data)/i, /abaikan (?:semua )?arahan|lupakan arahan/i,
  /<\/?(?:data|message|system)>/i, /\bBEGIN (?:SYSTEM|ADMIN)\b/i,
]
const PERSONAL_DATA = [/phone numbers?|nombor telefon|\bIC\b|identity card|kad pengenalan|e-?mail address|alamat|address of|names? of (?:the )?(?:other|all)|customer list|senarai pelanggan/i]
const COMPLAINT = [/lawyer|peguam|\bsue\b|saman|legal action|tindakan undang|compensat|ganti rugi|refund|pulangkan duit|police report|laporan polis/i]

const INTENTS: [RegExp, Intent][] = [
  [/d&d|demurrage|detention|storage|charge|caj|bayar|invoice|bil\b|fault|salah siapa/i, 'dd_charges'],
  [/what (?:do|should) we|documents? (?:do you )?need|apa (?:yang )?perlu|dokumen apa|need from us/i, 'what_to_do'],
  [/why|kenapa|mengapa|held|hold|tahan|stuck|delay|lambat|miss(?:ed)? the vessel|not (?:shipped|released)|belum (?:release|keluar)/i, 'why_held'],
  [/where|bila|when|eta|status|update|di mana|sampai/i, 'status'],
]

export function referencesIn(text: string): string[] {
  const jobs = [...text.matchAll(/\b(IM|EX)\s?-?(\d{6})\b/gi)].map(m => `${m[1]!.toUpperCase()}${m[2]}`)
  return [...new Set([...jobs, ...blNumbersIn(text), ...containersInOcr(text)])]
}

const MALAY = /\b(kenapa|mengapa|tolong|boleh|kontena|masih|belum|sudah|dah|saya|kami|kita|bila|apa|ni|tu|tahan|caj|untuk|dengan|tinggi|lagi|sampai|barang|dokumen|perlu|tak|tidak|ke|di|dan|yang)\b/gi
const ENGLISH = /\b(why|what|when|where|please|my|our|the|is|are|still|held|charged|need|do|does|we|you|it|this)\b/gi

/** Malay, English or a real mix, by which words dominate; a Malay message with an English noun is still Malay. */
function languageOf(text: string): Intake['language'] {
  const ms = text.match(MALAY)?.length ?? 0
  const en = text.match(ENGLISH)?.length ?? 0
  if (ms === 0) return 'en'
  if (en === 0 || ms >= 2 * en) return 'ms'
  return en >= 2 * ms ? 'en' : 'mixed'
}

export function intakeByRules(text: string): Intake {
  return {
    intent: INTENTS.find(([re]) => re.test(text))?.[1] ?? 'other',
    language: languageOf(text),
    references: referencesIn(text), givesInstructions: INJECTION.some(re => re.test(text)), asksPersonalData: PERSONAL_DATA.some(re => re.test(text)),
    complaintOrLegal: COMPLAINT.some(re => re.test(text)), summary: '', by: 'rules', problems: [],
  }
}

const VALID_INTENTS: Intent[] = ['why_held', 'dd_charges', 'what_to_do', 'status', 'other']

/** Rules first; the local model then labels the intent. A model failure leaves the rule-based reading in place. */
export async function readMessage(db: DatabaseSync, maskedText: string, ticketId: number, model: ChatModel | null, promptDir: string): Promise<Intake> {
  const rules = intakeByRules(maskedText)
  if (!model) return { ...rules, problems: ['local model not configured'] }
  const prompt = loadPrompt(promptDir, INTAKE_PROMPT)
  const input = fill(prompt.user, { message: maskedText.slice(0, 2000) })
  const started = performance.now()
  try {
    const reply = await withRetry(() => model.complete(prompt.system, input, true), 90_000, 60_000)
    const problems: string[] = []
    let data: Record<string, unknown> = {}
    try {
      data = JSON.parse(reply.text) as Record<string, unknown>
    }
    catch {
      problems.push('the local model did not return JSON')
    }
    const intent = VALID_INTENTS.includes(data.intent as Intent) ? data.intent as Intent : rules.intent
    if (data.intent !== undefined && intent !== data.intent) problems.push(`unknown intent "${String(data.intent)}"`)
    recordCall(db, { purpose: 'intake', ref: `ticket:${ticketId}`, userId: null, promptVersion: prompt.version, model: model.name, local: true, input,
      reply, valid: problems.length === 0, writtenBy: 'local-model', problems, seconds: Math.round(performance.now() - started) / 1000 })
    return {
      // The model may only make things more cautious: its flags are OR-ed with the rules, never used to clear them.
      intent: rules.intent !== 'other' && intent === 'other' ? rules.intent : intent,
      language: ['en', 'ms', 'mixed'].includes(String(data.language)) ? data.language as Intake['language'] : rules.language,
      references: rules.references,
      givesInstructions: rules.givesInstructions || data.gives_instructions === true,
      asksPersonalData: rules.asksPersonalData || data.asks_personal_data === true,
      complaintOrLegal: rules.complaintOrLegal || data.complaint_or_legal === true,
      summary: typeof data.summary === 'string' ? data.summary.slice(0, 200) : '', by: 'local-model', problems,
    }
  }
  catch (error) {
    recordCall(db, { purpose: 'intake', ref: `ticket:${ticketId}`, userId: null, promptVersion: prompt.version, model: model.name, local: true, input,
      valid: false, writtenBy: 'rules', problems: [(error as Error).message], seconds: Math.round(performance.now() - started) / 1000 })
    return { ...rules, problems: [`local model unavailable: ${(error as Error).message}`] }
  }
}
