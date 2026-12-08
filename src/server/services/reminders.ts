import type { DatabaseSync } from 'node:sqlite'
import { audit } from '../db/audit.ts'

// Review reminders (POL-02 4.2): a draft waiting longer than REVIEW_REMINDER_MINUTES gets one email to its reviewer and
// the supervisors. The reminder is recorded before it is sent, so a restart never sends it twice. No customer data in it.

export interface Mailer { send(to: string[], subject: string, text: string): Promise<void> }

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export async function smtpMailer(s: { smtpHost: string, smtpPort: number, smtpFrom: string }): Promise<Mailer> {
  const nodemailer = await import('nodemailer')
  const transport = nodemailer.createTransport({ host: s.smtpHost, port: s.smtpPort, secure: false, ignoreTLS: s.smtpHost === '127.0.0.1', connectionTimeout: 10_000 })
  return { async send(to, subject, text) {
    await transport.sendMail({ from: s.smtpFrom, to, subject, text })
  } }
}

export async function sendDueReminders(db: DatabaseSync, mailer: Mailer, s: { reviewReminderMinutes: number, appBaseUrl: string }): Promise<number> {
  const cutoff = new Date(Date.now() - s.reviewReminderMinutes * 60_000).toISOString()
  const due = db.prepare(`SELECT t.id, t.assigned_to, t.draft_ready_at FROM tickets t LEFT JOIN reminders r ON r.ticket_id = t.id
    WHERE t.status = 'pending_review' AND t.draft_ready_at <= ? AND r.ticket_id IS NULL ORDER BY t.id LIMIT 50`).all(cutoff) as { id: number, assigned_to: number | null, draft_ready_at: string }[]
  let sent = 0
  for (const t of due) {
    const reviewers = t.assigned_to
      ? db.prepare('SELECT email FROM users WHERE id = ? AND active = 1').all(t.assigned_to)
      : db.prepare("SELECT email FROM users WHERE role = 'ops' AND active = 1").all()
    const supervisors = db.prepare("SELECT email FROM users WHERE role = 'supervisor' AND active = 1").all()
    const to = [...new Set([...reviewers, ...supervisors].map(r => String((r as { email: string }).email)))]
    if (!to.length) continue
    // Claim first: the primary key on ticket_id makes a second reminder for the same ticket impossible.
    const claimed = db.prepare('INSERT OR IGNORE INTO reminders (ticket_id, sent_at, recipients) VALUES (?, ?, ?)').run(t.id, new Date().toISOString(), to.length).changes
    if (!claimed) continue
    const minutes = Math.round((Date.now() - Date.parse(t.draft_ready_at)) / 60_000)
    try {
      await mailer.send(to, `Reminder: drafted reply waiting for review (ticket #${t.id})`,
        `A drafted customer reply has waited ${plural(minutes, 'minute')} for review (the limit is ${plural(s.reviewReminderMinutes, 'minute')}).\n\n`
        + `Open the ticket: ${s.appBaseUrl}/tickets/${t.id}\n\nThis email holds no customer details. Sign in to see the ticket.`)
      audit(db, { actorId: null, action: 'reminder_sent', entity: 'ticket', entityId: String(t.id), newValue: { recipients: to.length } })
      sent++
    }
    catch (error) {
      // The mail server was not reachable: release the claim so the next run tries again.
      db.prepare('DELETE FROM reminders WHERE ticket_id = ?').run(t.id)
      audit(db, { actorId: null, action: 'reminder_failed', entity: 'ticket', entityId: String(t.id), reason: (error as Error).message.slice(0, 200) })
    }
  }
  return sent
}
