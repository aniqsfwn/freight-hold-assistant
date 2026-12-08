// Imports the legacy exports, mailbox and document store into the app database (re-runnable).
// Usage: npm run ingest [-- --refresh-previews]   (redraws the redacted previews of scans from the OCR cache)
import { openDb } from '../server/db/db.ts'
import { closeOcr } from '../server/documents/ocr.ts'
import { ingest } from '../server/ingest/run.ts'
import { settings } from '../server/settings.ts'

const s = settings()
if (!s.exportDir || !s.vaultKey) {
  console.error('Set EXPORT_DIR and VAULT_KEY in .env first (see .env.example).')
  process.exit(1)
}
const db = openDb(s.dbPath)
const started = Date.now()
try {
  const counts = await ingest(db, { exportDir: s.exportDir, vaultKey: s.vaultKey, previewDir: s.previewDir,
    refreshPreviews: process.argv.includes('--refresh-previews'), log: m => console.log(`[ingest] ${m}`) })
  console.log(JSON.stringify(counts, null, 2))
  console.log(`[ingest] done in ${Math.round((Date.now() - started) / 1000)} s`)
}
finally {
  await closeOcr()
  db.close()
}
