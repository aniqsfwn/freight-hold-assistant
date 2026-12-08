import { reveal } from '../../../privacy/mask.ts'
import { screenVault } from '../../../services/runtime.ts'

// Linked chats, chats that wrote in but are not linked yet, and the customers an administrator can link them to.
export default defineEventHandler(async (event) => {
  await requireRole(event, ['admin'])
  const db = useDb()
  const v = screenVault()
  const parties = (db.prepare("SELECT id, name_token, ptype FROM parties WHERE ptype = 'LOCAL' ORDER BY id").all() as { id: string, name_token: string }[])
    .map(p => ({ id: p.id, name: reveal(p.name_token, v) }))
  const names = new Map(parties.map(p => [p.id, p.name]))
  const links = (db.prepare('SELECT l.chat_id, l.party_id, l.linked_at, l.active, u.name AS linked_by FROM telegram_links l JOIN users u ON u.id = l.linked_by ORDER BY l.linked_at DESC').all() as Record<string, string>[])
    .map(l => ({ ...l, customer: names.get(String(l.party_id)) ?? l.party_id }))
  const unlinked = db.prepare(`SELECT chat_id, count(*) AS messages, max(received_at) AS last FROM inbound WHERE chat_id NOT IN
    (SELECT chat_id FROM telegram_links WHERE active = 1) GROUP BY chat_id ORDER BY last DESC`).all()
  return { links, unlinked, parties }
})
