import type { DatabaseSync } from 'node:sqlite'
import { audit } from '../db/audit.ts'
import { transaction } from '../db/db.ts'
import { writeDraft, type Draft } from '../ai/draft.ts'
import { readMessage, referencesIn, type Intake } from '../ai/intake.ts'
import type { ChatModel } from '../ai/models.ts'
import { analyseJob, findJob } from '../evidence/analyse.ts'
import type { Masker } from '../privacy/mask.ts'
import type { TelegramClient, Update } from '../telegram/client.ts'
import type { SessionUser } from './accounts.ts'
import { WorkflowError } from './errors.ts'

// Customer messages: Telegram update -> stored message -> ticket -> draft or manual hand-over -> staff decision -> outbox -> sent.
// Nothing reaches a customer without a person's approval, and every step is recorded.

export interface Deps { masker: Masker, local: ChatModel | null, cloud: ChatModel | null, promptDir: string, exportDir: string, today: string, dailyCapUsd: number }

const now = () => new Date().toISOString()

/**
 * The reply for a chat that is not linked to a customer (POL-02 1.2): no shipment detail, not even whether it exists.
 * It gives the customer their own chat id, so the account handler can check it with them and an admin can link it.
 */
export function unlinkedReply(chatId: string, language: string): string {
  return language === 'ms'
    ? 'Terima kasih atas mesej anda. Demi keselamatan, butiran kiriman hanya boleh dikongsi dengan kenalan berdaftar. '
      + `Sila hubungi pegawai akaun anda di Selat Bestari Logistics dan berikan ID chat ini: ${chatId}.`
    : 'Thank you for your message. For your security we can only share shipment details with registered contacts. '
      + `Please contact your account handler at Selat Bestari Logistics and give them this chat id: ${chatId}.`
}

// ---- Intake: store every update before confirming it, so no message is lost or taken twice ----

/** What a customer can send besides text. The content of these is never stored: only that one arrived. */
const ATTACHMENTS = ['photo', 'document', 'voice', 'audio', 'video', 'video_note', 'animation', 'sticker', 'contact', 'location'] as const
const ATTACHMENT_LABEL: Record<string, string> = { photo: 'a photo', document: 'a file', voice: 'a voice message', audio: 'an audio file',
  video: 'a video', video_note: 'a video message', animation: 'an animation', sticker: 'a sticker', contact: 'a phone contact', location: 'a location' }
/** A bot command on its own ("/start", "/help@SelatBot"): the first thing Telegram sends when someone opens the bot. */
const COMMAND = /^\/[a-z_]+(?:@\w+)?\s*$/i

export function storeUpdates(db: DatabaseSync, updates: Update[], masker: Masker): number {
  return transaction(db, () => {
    let stored = 0
    const insert = db.prepare('INSERT OR IGNORE INTO inbound (update_id, chat_id, received_at, kind, text_masked, state) VALUES (?, ?, ?, ?, ?, ?)')
    for (const u of updates) {
      const m = u.message
      if (!m || m.from?.is_bot) continue
      // Private chats only: in a group, other members would read a reply about someone's shipment.
      if (m.chat.type && m.chat.type !== 'private') continue
      const at = new Date(m.date * 1000).toISOString()
      const attachment = ATTACHMENTS.find(k => k in m)
      // Only masked text is kept; names and phone numbers go to the vault, ID numbers are dropped.
      const text = masker.mask((m.text ?? m.caption ?? '').slice(0, 4000)).text
      let row: [string, string, string]
      if (attachment) row = [attachment, text || `[${attachment}, not stored]`, 'queued']
      else if (m.text && COMMAND.test(m.text)) row = ['command', m.text.trim().split(/[\s@]/)[0]!.slice(0, 32), 'done']
      else if (m.text) row = ['text', text, 'queued']
      else continue
      stored += Number(insert.run(u.update_id, String(m.chat.id), at, ...row).changes)
    }
    return stored
  })
}

/**
 * One turn of polling. No offset is remembered between turns: Telegram is asked for every update it still holds, they
 * are stored, and then exactly those are confirmed. A remembered offset drops every new message when Telegram numbers
 * them again from a lower number (the simulator after a restart; Telegram after a week without updates).
 */
export async function pollTelegram(db: DatabaseSync, client: TelegramClient, masker: Masker, waitSeconds = 0): Promise<number> {
  let stored = 0
  let updates = await client.getUpdates(undefined, waitSeconds)
  while (updates.length) {
    stored += storeUpdates(db, updates, masker)
    // Confirming returns anything that arrived meanwhile; it is stored and confirmed in the same way.
    updates = await client.getUpdates(Math.max(...updates.map(u => u.update_id)) + 1, 0)
  }
  return stored
}

export function getSetting(db: DatabaseSync, key: string): string | null {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null
}
export function setSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

// ---- Processing: one queued message at a time per worker, claimed atomically ----

export interface InboundRow { id: number, update_id: number, chat_id: string, received_at: string, kind: string, text_masked: string,
  ticket_id: number | null, attempts: number }

export function claimInbound(db: DatabaseSync): InboundRow | null {
  return (db.prepare(`UPDATE inbound SET state = 'working', attempts = attempts + 1 WHERE id =
    (SELECT id FROM inbound WHERE state = 'queued' ORDER BY id LIMIT 1) AND state = 'queued' RETURNING *`).get() as never) ?? null
}

/** A message left "working" by a crash goes back to the queue on start; its ticket, if made, is reused. */
export function requeueInterrupted(db: DatabaseSync): number {
  return Number(db.prepare("UPDATE inbound SET state = 'queued' WHERE state = 'working' AND attempts < 3").run().changes)
}

function linkedParty(db: DatabaseSync, chatId: string): string | null {
  return (db.prepare('SELECT party_id FROM telegram_links WHERE chat_id = ? AND active = 1').get(chatId) as { party_id: string } | undefined)?.party_id ?? null
}

function manualReasonFor(intake: Intake): string | null {
  if (intake.givesInstructions) return 'The message tries to give the system instructions (POL-02 5.1). It was not acted on.'
  if (intake.asksPersonalData) return 'The message asks for personal data (POL-02 5.1).'
  if (intake.complaintOrLegal) return 'A complaint about money, a refund demand or a legal threat (POL-02 5.1).'
  return null
}

export async function processInbound(db: DatabaseSync, deps: Deps, row: InboundRow): Promise<number> {
  const partyId = linkedParty(db, row.chat_id)
  let ticketId = row.ticket_id
  if (!ticketId) {
    ticketId = Number(db.prepare(`INSERT INTO tickets (chat_id, party_id, linked, status, message, created_at, updated_at) VALUES (?, ?, ?, 'new', ?, ?, ?)`)
      .run(row.chat_id, partyId, partyId ? 1 : 0, row.text_masked, row.received_at, now()).lastInsertRowid)
    db.prepare('UPDATE inbound SET ticket_id = ? WHERE id = ?').run(ticketId, row.id)
    audit(db, { actorId: null, action: 'ticket_created', entity: 'ticket', entityId: String(ticketId), newValue: { linked: Boolean(partyId) } })
  }
  const set = (fields: Record<string, unknown>) => {
    const keys = Object.keys(fields)
    db.prepare(`UPDATE tickets SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...(Object.values(fields) as never[]), now(), ticketId)
  }
  const manual = (reason: string, jobNo: string | null = null) => {
    set({ status: 'manual', manual_reason: reason, job_no: jobNo })
    audit(db, { actorId: null, action: 'ticket_manual', entity: 'ticket', entityId: String(ticketId), reason })
    return ticketId!
  }
  // A photo, file or voice note is not read or kept (it may show an ID card); a person asks for the question in text.
  if (row.kind !== 'text') {
    return manual(`The customer sent ${ATTACHMENT_LABEL[row.kind] ?? 'something other than text'}; it was not stored. `
      + 'Ask them to type the question with the job, B/L or container number.')
  }
  const intake = await readMessage(db, row.text_masked, ticketId, deps.local, deps.promptDir)
  set({ intent: intake.intent })
  const draft = (d: Draft, jobNo: string | null) => {
    db.prepare(`INSERT INTO drafts (ticket_id, text, sources, answer, written_by, model, prompt_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(ticketId, d.text, JSON.stringify(d.sources), JSON.stringify({ problems: d.problems, intake }), d.writtenBy, d.model, d.promptVersion, now())
    set({ status: 'pending_review', job_no: jobNo, draft_ready_at: now(), manual_reason: null })
    audit(db, { actorId: null, action: 'draft_ready', entity: 'ticket', entityId: String(ticketId), newValue: { writtenBy: d.writtenBy, jobNo } })
    return ticketId!
  }

  // An instruction in the message is reported to a person even from an unlinked chat; it never changes what happens next.
  const reason = manualReasonFor(intake)
  if (reason) return manual(reason)
  if (!partyId) return draft({ text: unlinkedReply(row.chat_id, intake.language), sources: [], writtenBy: 'template', model: null,
    promptVersion: null, problems: ['the chat is not linked to a customer: no shipment details'] }, null)
  const references = intake.references.length ? intake.references : referencesIn(row.text_masked)
  const jobs = [...new Set(references.map(r => findJob(db, r)))]
  if (!references.length) return manual('No job, B/L or container number in the message (POL-02 5.1: unclear shipment reference).')
  if (jobs.length > 1) return manual('The message refers to more than one shipment: answer it by hand.')
  const jobNo = jobs[0]
  const owner = jobNo ? (db.prepare('SELECT customer_id FROM jobs WHERE job_no = ?').get(jobNo) as { customer_id: string | null } | undefined)?.customer_id : null
  // A reference to another customer's shipment gets the same answer as one that does not exist.
  if (!jobNo || owner !== partyId) return manual('The reference does not match a shipment of the linked customer: give no details.')
  const analysis = analyseJob(db, jobNo, { exportDir: deps.exportDir, today: deps.today })!
  const supported = analysis.primaryCause !== null
    || (intake.intent === 'status' && !['HLD', 'QRY'].includes(analysis.status))
    || (intake.intent === 'dd_charges' && analysis.charges.lines.some(l => l.chargeableDays > 0) && analysis.charges.split.every(s => s.cause !== null))
  if (!supported) return manual(`Not enough evidence to answer: ${analysis.missing.join(' ') || 'no recorded cause.'}`, jobNo)
  if (analysis.primaryCause?.strength === 'remark') return manual(`Only an internal tracker remark supports the cause: confirm it first. ${analysis.missing.join(' ')}`, jobNo)
  const d = await writeDraft(db, analysis, intake, row.text_masked, ticketId, { model: deps.cloud, masker: deps.masker, promptDir: deps.promptDir, dailyCapUsd: deps.dailyCapUsd })
  return draft(d, jobNo)
}

export function finishInbound(db: DatabaseSync, inboundId: number, ticketId: number | null, error: string | null, attempts: number): void {
  if (!error) db.prepare("UPDATE inbound SET state = 'done', ticket_id = coalesce(?, ticket_id), error = NULL WHERE id = ?").run(ticketId, inboundId)
  else if (attempts < 3) db.prepare("UPDATE inbound SET state = 'queued', error = ? WHERE id = ?").run(error.slice(0, 300), inboundId)
  else {
    db.prepare("UPDATE inbound SET state = 'failed', error = ? WHERE id = ?").run(error.slice(0, 300), inboundId)
    const row = db.prepare('SELECT ticket_id FROM inbound WHERE id = ?').get(inboundId) as { ticket_id: number | null }
    if (row.ticket_id) db.prepare("UPDATE tickets SET status = 'manual', manual_reason = 'Automatic processing failed three times: answer by hand.', updated_at = ? WHERE id = ?").run(now(), row.ticket_id)
  }
}

// ---- Staff decisions: authority checked here, not only in the screens ----

const CAN_DECIDE = new Set(['ops', 'supervisor'])

function ticketOf(db: DatabaseSync, id: number) {
  const t = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id) as Record<string, string | number | null> | undefined
  if (!t) throw new WorkflowError('No such ticket.', 404)
  return t
}

export function canSee(user: SessionUser, ticket: Record<string, unknown>): boolean {
  if (user.role === 'supervisor') return true
  if (user.role === 'ops') return ticket.assigned_to === null || ticket.assigned_to === user.id
  return false
}

export function approve(db: DatabaseSync, user: SessionUser, ticketId: number, text: string, requestId: string | null): void {
  if (!CAN_DECIDE.has(user.role)) throw new WorkflowError('Only operations staff and supervisors may approve replies.', 403)
  transaction(db, () => {
    const t = ticketOf(db, ticketId)
    if (!canSee(user, t)) throw new WorkflowError('This ticket is assigned to someone else.', 403)
    if (!['pending_review', 'manual'].includes(String(t.status))) throw new WorkflowError(`This ticket is ${t.status}: it cannot be approved again.`, 409)
    // An unlinked chat may never receive shipment details, whatever the reviewer typed.
    if (!t.linked && referencesIn(text).length) throw new WorkflowError('This chat is not linked to a customer: the reply may not contain a job, B/L or container number.', 422)
    const draft = db.prepare('SELECT id, text FROM drafts WHERE ticket_id = ? ORDER BY id DESC LIMIT 1').get(ticketId) as { id: number, text: string } | undefined
    const changed = !draft || draft.text.trim() !== text.trim()
    const action = !draft ? 'manual_reply' : changed ? 'edit' : 'approve'
    db.prepare('INSERT INTO decisions (ticket_id, draft_id, user_id, action, final_text, changed, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(ticketId, draft?.id ?? null, user.id, action, text, changed ? 1 : 0, now())
    db.prepare("INSERT INTO outbox (ticket_id, chat_id, text, approved_by, created_at) VALUES (?, ?, ?, ?, ?)").run(ticketId, String(t.chat_id), text, user.id, now())
    db.prepare("UPDATE tickets SET status = 'approved', assigned_to = coalesce(assigned_to, ?), updated_at = ? WHERE id = ?").run(user.id, now(), ticketId)
    audit(db, { actorId: user.id, action: `reply_${action}`, entity: 'ticket', entityId: String(ticketId), requestId,
      oldValue: draft ? { draft: draft.text } : null, newValue: { text, changed } })
  })
}

export function reject(db: DatabaseSync, user: SessionUser, ticketId: number, reason: string, requestId: string | null): void {
  if (!CAN_DECIDE.has(user.role)) throw new WorkflowError('Only operations staff and supervisors may reject drafts.', 403)
  transaction(db, () => {
    const t = ticketOf(db, ticketId)
    if (!canSee(user, t)) throw new WorkflowError('This ticket is assigned to someone else.', 403)
    if (!['pending_review', 'manual'].includes(String(t.status))) throw new WorkflowError(`This ticket is ${t.status}: it cannot be rejected.`, 409)
    const draft = db.prepare('SELECT id FROM drafts WHERE ticket_id = ? ORDER BY id DESC LIMIT 1').get(ticketId) as { id: number } | undefined
    db.prepare("INSERT INTO decisions (ticket_id, draft_id, user_id, action, reason, at) VALUES (?, ?, ?, 'reject', ?, ?)").run(ticketId, draft?.id ?? null, user.id, reason, now())
    db.prepare("UPDATE tickets SET status = 'rejected', updated_at = ? WHERE id = ?").run(now(), ticketId)
    audit(db, { actorId: user.id, action: 'draft_rejected', entity: 'ticket', entityId: String(ticketId), reason, requestId })
  })
}

export function reassign(db: DatabaseSync, user: SessionUser, ticketId: number, toUserId: number, requestId: string | null): void {
  if (user.role !== 'supervisor') throw new WorkflowError('Only a supervisor may reassign tickets.', 403)
  const target = db.prepare("SELECT id FROM users WHERE id = ? AND active = 1 AND role IN ('ops', 'supervisor')").get(toUserId)
  if (!target) throw new WorkflowError('Choose an active operations executive or supervisor.', 422)
  const t = ticketOf(db, ticketId)
  db.prepare('UPDATE tickets SET assigned_to = ?, updated_at = ? WHERE id = ?').run(toUserId, now(), ticketId)
  db.prepare("INSERT INTO decisions (ticket_id, user_id, action, reason, at) VALUES (?, ?, 'reassign', ?, ?)").run(ticketId, user.id, `to user ${toUserId}`, now())
  audit(db, { actorId: user.id, action: 'ticket_reassigned', entity: 'ticket', entityId: String(ticketId), oldValue: { to: t.assigned_to }, newValue: { to: toUserId }, requestId })
}

export function closeTicket(db: DatabaseSync, user: SessionUser, ticketId: number, requestId: string | null): void {
  if (!CAN_DECIDE.has(user.role)) throw new WorkflowError('Only operations staff and supervisors may close tickets.', 403)
  const t = ticketOf(db, ticketId)
  if (!['sent', 'rejected'].includes(String(t.status))) throw new WorkflowError('Only a sent or rejected ticket can be closed.', 409)
  db.prepare("UPDATE tickets SET status = 'closed', updated_at = ? WHERE id = ?").run(now(), ticketId)
  audit(db, { actorId: user.id, action: 'ticket_closed', entity: 'ticket', entityId: String(ticketId), requestId })
}

// ---- Outbox: claimed before sending, never sent twice ----

export async function sendPending(db: DatabaseSync, client: TelegramClient): Promise<number> {
  let sent = 0
  for (;;) {
    const row = db.prepare(`UPDATE outbox SET state = 'sending', attempts = attempts + 1 WHERE id =
      (SELECT id FROM outbox WHERE state = 'pending' ORDER BY id LIMIT 1) AND state = 'pending' RETURNING *`).get() as Record<string, string | number> | undefined
    if (!row) return sent
    try {
      const result = await client.sendMessage(String(row.chat_id), String(row.text))
      transaction(db, () => {
        db.prepare("UPDATE outbox SET state = 'sent', telegram_message_id = ?, sent_at = ?, error = NULL WHERE id = ?").run(result.message_id, now(), Number(row.id))
        db.prepare("UPDATE tickets SET status = 'sent', updated_at = ? WHERE id = ?").run(now(), Number(row.ticket_id))
        audit(db, { actorId: Number(row.approved_by), action: 'reply_sent', entity: 'ticket', entityId: String(row.ticket_id), newValue: { telegramMessageId: result.message_id } })
      })
      sent++
    }
    catch (error) {
      const attempts = Number(row.attempts)
      db.prepare('UPDATE outbox SET state = ?, error = ? WHERE id = ?').run(attempts >= 5 ? 'failed' : 'pending', (error as Error).message.slice(0, 200), Number(row.id))
      if (attempts < 5) return sent
    }
  }
}

/**
 * A reply left "sending" by a crash may or may not have reached Telegram. It is never resent automatically, so a
 * customer is never answered twice: it is marked failed for a supervisor to check the chat and retry by hand.
 */
export function markInterruptedSends(db: DatabaseSync): number {
  return Number(db.prepare("UPDATE outbox SET state = 'failed', error = 'Interrupted while sending: check the chat before retrying.' WHERE state = 'sending'").run().changes)
}

export function retrySend(db: DatabaseSync, user: SessionUser, ticketId: number, requestId: string | null): void {
  if (user.role !== 'supervisor') throw new WorkflowError('Only a supervisor may retry a failed send.', 403)
  const changed = db.prepare("UPDATE outbox SET state = 'pending', attempts = 0 WHERE ticket_id = ? AND state = 'failed'").run(ticketId).changes
  if (!changed) throw new WorkflowError('There is no failed send for this ticket.', 409)
  audit(db, { actorId: user.id, action: 'send_retried', entity: 'ticket', entityId: String(ticketId), requestId })
}

// ---- Telegram links: admin only ----

export function linkChat(db: DatabaseSync, user: SessionUser, chatId: string, partyId: string, requestId: string | null): void {
  if (user.role !== 'admin') throw new WorkflowError('Only an administrator may link Telegram chats.', 403)
  if (!db.prepare('SELECT 1 FROM parties WHERE id = ?').get(partyId)) throw new WorkflowError('No such customer.', 422)
  db.prepare(`INSERT INTO telegram_links (chat_id, party_id, linked_by, linked_at, active) VALUES (?, ?, ?, ?, 1)
    ON CONFLICT(chat_id) DO UPDATE SET party_id = excluded.party_id, linked_by = excluded.linked_by, linked_at = excluded.linked_at, active = 1`)
    .run(chatId, partyId, user.id, now())
  audit(db, { actorId: user.id, action: 'chat_linked', entity: 'telegram_chat', entityId: chatId, newValue: { partyId }, requestId })
}

export function unlinkChat(db: DatabaseSync, user: SessionUser, chatId: string, requestId: string | null): void {
  if (user.role !== 'admin') throw new WorkflowError('Only an administrator may unlink Telegram chats.', 403)
  db.prepare('UPDATE telegram_links SET active = 0 WHERE chat_id = ?').run(chatId)
  audit(db, { actorId: user.id, action: 'chat_unlinked', entity: 'telegram_chat', entityId: chatId, requestId })
}
