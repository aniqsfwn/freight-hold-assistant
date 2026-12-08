import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { csvRecords } from '../../../legacy/files.ts'
import { linkChat } from '../../../services/tickets.ts'
import { settings } from '../../../settings.ts'

// Links the chats listed in company_files/telegram_contacts.csv (the simulator's contacts): an administrator action,
// audited per chat like a manual link. Only the chat id and the party id are used.
export default defineEventHandler(async (event) => {
  const admin = await requireRole(event, ['admin'])
  const rows = csvRecords(readFileSync(join(settings().companyDir, 'telegram_contacts.csv'), 'utf8'))
  let linked = 0
  for (const r of rows) {
    if (!/^\d+$/.test(r.chat_id ?? '') || !/^P\d{4}$/.test(r.party_id ?? '')) continue
    linkChat(useDb(), admin, r.chat_id!, r.party_id!, requestIdOf(event))
    linked++
  }
  return { linked }
})
