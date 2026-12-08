import { beforeEach, describe, expect, it } from '../src/test-kit.ts'
import type { DatabaseSync } from 'node:sqlite'
import { openDb } from '../src/server/db/db.ts'
import { validateDraft } from '../src/server/ai/draft.ts'
import { Masker } from '../src/server/privacy/mask.ts'
import { MemoryVault } from '../src/server/privacy/vault.ts'
import type { SessionUser } from '../src/server/services/accounts.ts'
import { sendDueReminders, type Mailer } from '../src/server/services/reminders.ts'
import { approve, claimInbound, linkChat, markInterruptedSends, pollTelegram, processInbound, reject, sendPending, storeUpdates, unlinkedReply,
  type Deps } from '../src/server/services/tickets.ts'
import type { TelegramClient, Update } from '../src/server/telegram/client.ts'

const OPS: SessionUser = { id: 1, email: 'ops@test.example', name: 'Ops', role: 'ops' }
const ADMIN: SessionUser = { id: 2, email: 'admin@test.example', name: 'Admin', role: 'admin' }
const SUPERVISOR: SessionUser = { id: 3, email: 'sup@test.example', name: 'Sup', role: 'supervisor' }

let db: DatabaseSync
beforeEach(() => {
  db = openDb(':memory:')
  for (const u of [OPS, ADMIN, SUPERVISOR]) db.prepare('INSERT INTO users (id, email, name, role, password_hash) VALUES (?, ?, ?, ?, ?)').run(u.id, u.email, u.name, u.role, 'x')
  db.prepare("INSERT INTO parties (id, ptype, country, name_token) VALUES ('P9001', 'LOCAL', 'MY', '[CUSTOMER_P9001]')").run()
})

function ticket(status: string, linked = 1, draft = 'Shipment IM260001 is held for a customs valuation query.') {
  const id = Number(db.prepare(`INSERT INTO tickets (chat_id, party_id, linked, status, message, created_at, updated_at, draft_ready_at)
    VALUES ('700', ?, ?, ?, 'why?', ?, ?, ?)`).run(linked ? 'P9001' : null, linked, status, new Date().toISOString(), new Date().toISOString(),
    new Date(Date.now() - 3 * 3_600_000).toISOString()).lastInsertRowid)
  db.prepare("INSERT INTO drafts (ticket_id, text, sources, written_by, created_at) VALUES (?, ?, '[]', 'ai', ?)").run(id, draft, new Date().toISOString())
  return id
}

describe('nothing reaches a customer without a person', () => {
  it('records an approval, the edit and the approver, and queues one reply', () => {
    const id = ticket('pending_review')
    approve(db, OPS, id, 'Shipment IM260001 is held for a customs valuation query. Please send the proof of payment.', null)
    const d = db.prepare('SELECT action, changed, user_id FROM decisions WHERE ticket_id = ?').get(id)
    expect(d).toMatchObject({ action: 'edit', changed: 1, user_id: OPS.id })
    expect(db.prepare("SELECT count(*) AS n FROM outbox WHERE ticket_id = ? AND state = 'pending'").get(id)).toMatchObject({ n: 1 })
    expect(() => approve(db, OPS, id, 'again', null)).toThrow(/cannot be approved again/)
  })
  it('refuses an administrator, whatever the screen shows', () => {
    const id = ticket('pending_review')
    expect(() => approve(db, ADMIN, id, 'text', null)).toThrow(/Only operations staff and supervisors/)
    expect(() => reject(db, ADMIN, id, 'no reason', null)).toThrow(/Only operations staff and supervisors/)
  })
  it('never lets shipment details go to an unlinked chat', () => {
    const id = ticket('pending_review', 0)
    expect(() => approve(db, OPS, id, 'Your container KMRU1436089 is held.', null)).toThrow(/not linked/)
  })
  it('only an administrator links chats', () => {
    expect(() => linkChat(db, OPS, '700', 'P9001', null)).toThrow(/Only an administrator/)
    linkChat(db, ADMIN, '700', 'P9001', null)
    expect(db.prepare('SELECT party_id FROM telegram_links WHERE chat_id = ?').get('700')).toMatchObject({ party_id: 'P9001' })
  })
})

describe('no message lost or answered twice', () => {
  const masker = new Masker(new MemoryVault())
  const message = (id: number, date: number, extra: Record<string, unknown> = { text: 'Hi, IM260001?' }): Update =>
    ({ update_id: id, message: { message_id: id, date, chat: { id: 700, type: 'private' }, ...extra } })

  it('stores each update once; the same number at another time is a new message', () => {
    expect(storeUpdates(db, [message(41, 1_790_000_000)], masker)).toBe(1)
    expect(storeUpdates(db, [message(41, 1_790_000_000)], masker)).toBe(0)
    expect(storeUpdates(db, [message(41, 1_790_000_500)], masker)).toBe(1)
  })

  it('keeps every message when Telegram numbers updates again from a lower number', async () => {
    // A fake Bot API with Telegram's rule: an offset confirms (drops) every update below it.
    let held: Update[] = [message(1041, 1_790_000_000)]
    const client = { getUpdates: async (offset?: number) => {
      if (offset !== undefined) held = held.filter(u => u.update_id >= offset)
      return held
    } } as unknown as TelegramClient
    expect(await pollTelegram(db, client, masker)).toBe(1)
    held = [message(1001, 1_790_000_100)]
    expect(await pollTelegram(db, client, masker)).toBe(1)
    expect(held).toHaveLength(0)
    expect(db.prepare("SELECT count(*) AS n FROM inbound WHERE state = 'queued'").get()).toMatchObject({ n: 2 })
  })

  it('makes no ticket for /start, ignores group chats and keeps no photo', async () => {
    storeUpdates(db, [
      message(50, 1_790_000_000, { text: '/start' }),
      { update_id: 51, message: { message_id: 51, date: 1_790_000_000, text: 'IM260001?', chat: { id: -100, type: 'group' } } },
      message(52, 1_790_000_000, { photo: [{ file_id: 'x' }], caption: 'see my IC' }),
    ], masker)
    const rows = db.prepare('SELECT kind, state, chat_id FROM inbound ORDER BY id').all()
    expect(rows).toEqual([expect.objectContaining({ kind: 'command', state: 'done' }), expect.objectContaining({ kind: 'photo', state: 'queued' })])
    const deps: Deps = { masker, local: null, cloud: null, promptDir: '', exportDir: '', today: '2026-11-20', dailyCapUsd: 0 }
    const ticketId = await processInbound(db, deps, claimInbound(db)!)
    expect(db.prepare('SELECT status, manual_reason FROM tickets WHERE id = ?').get(ticketId))
      .toMatchObject({ status: 'manual', manual_reason: expect.stringContaining('sent a photo; it was not stored') })
  })

  it('gives an unlinked chat its own chat id and nothing else', () => {
    expect(unlinkedReply('700123', 'en')).toContain('chat id: 700123')
    expect(unlinkedReply('700123', 'ms')).toContain('ID chat ini: 700123')
  })
  it('sends an approved reply once, and never resends one interrupted mid-send', async () => {
    const id = ticket('pending_review')
    approve(db, OPS, id, 'Shipment IM260001 is held for a customs valuation query.', null)
    const sent: string[] = []
    const client = { sendMessage: async (_chat: string, text: string) => (sent.push(text), { message_id: 9 }) } as unknown as TelegramClient
    await sendPending(db, client)
    await sendPending(db, client)
    expect(sent).toHaveLength(1)
    expect(db.prepare('SELECT status FROM tickets WHERE id = ?').get(id)).toMatchObject({ status: 'sent' })
    const other = ticket('pending_review')
    approve(db, OPS, other, 'Another reply text.', null)
    db.prepare("UPDATE outbox SET state = 'sending' WHERE ticket_id = ?").run(other)
    expect(markInterruptedSends(db)).toBe(1)
    await sendPending(db, client)
    expect(sent).toHaveLength(1)
  })
})

describe('review reminders', () => {
  it('emails the reviewers and supervisor once per ticket, also after a restart', async () => {
    ticket('pending_review')
    const mails: string[][] = []
    const mailer: Mailer = { send: async to => void mails.push(to) }
    await sendDueReminders(db, mailer, { reviewReminderMinutes: 120, appBaseUrl: 'http://app' })
    await sendDueReminders(db, mailer, { reviewReminderMinutes: 120, appBaseUrl: 'http://app' })
    expect(mails).toHaveLength(1)
    expect(mails[0]).toEqual(expect.arrayContaining([OPS.email, SUPERVISOR.email]))
  })
})

describe('the AI draft is checked before a person sees it', () => {
  const payload = { cause: { label: 'Customs query on declared value' }, dd: { total_rm: '1530.00', rows: [{ days: 9 }] }, evidence: [{ date: '2026-06-17' }] }
  const sources = [{ id: 'E1', kind: 'evidence' as const, label: 'x', ref: 'emails/1.eml' }, { id: 'D1', kind: 'dd' as const, label: 'y', ref: 'code' }]
  const masker = new Masker(new MemoryVault())
  const check = (reply: object) => validateDraft(JSON.stringify(reply), payload as never, sources, masker).problems
  it('accepts a reply that only uses the evidence', () => {
    expect(check({ reply: 'Customs is checking the declared value since 17/06/2026. D&D is RM 1530.00 for 9 days.', sources: ['E1', 'D1'] })).toEqual([])
  })
  it('catches invented numbers, unknown sources, promises and closed cases', () => {
    expect(check({ reply: 'D&D is RM 2000 and will be waived.', sources: ['E1'] }).join(' ')).toMatch(/numbers not in the evidence.*2000/)
    expect(check({ reply: 'Customs is checking the declared value.', sources: ['E9'] }).join(' ')).toMatch(/unknown sources/)
    expect(check({ reply: 'It will be released tomorrow, guaranteed.', sources: ['E1'] }).join(' ')).toMatch(/promises/)
    expect(check({ reply: 'As in case C1, customs is checking the value.', sources: ['E1', 'C1'] }).join(' ')).toMatch(/closed case/)
  })
})
