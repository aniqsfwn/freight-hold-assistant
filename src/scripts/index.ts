// Builds the search index of procedures and closed cases (masked), then embeds it with the local model.
// Usage: npm run index [-- --no-embed]
import { openDb } from '../server/db/db.ts'
import { embedPending, indexKnowledge } from '../server/kb/index.ts'
import { buildMasker } from '../server/privacy/directory.ts'
import { DbVault } from '../server/privacy/vault.ts'
import { settings } from '../server/settings.ts'

const s = settings()
if (!s.exportDir || !s.companyDir || !s.vaultKey) {
  console.error('Set EXPORT_DIR, COMPANY_DIR and VAULT_KEY in .env first (see .env.example).')
  process.exit(1)
}
const db = openDb(s.dbPath)
try {
  const masker = await buildMasker(s.exportDir, new DbVault(db, s.vaultKey))
  console.log('[index]', await indexKnowledge(db, s.companyDir, masker))
  if (!process.argv.includes('--no-embed')) {
    const n = await embedPending(db, s, m => console.log(`[index] ${m}`))
    console.log(`[index] embedded ${n} chunks with ${s.embeddingModel}`)
  }
}
finally {
  db.close()
}
