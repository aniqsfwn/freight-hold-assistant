// Numbered schema migrations. Never edit a released one; add the next number instead.
// Personal data is not stored in these tables: names, phones and emails appear only as vault tokens.
export const MIGRATIONS: { id: number, name: string, sql: string }[] = [
  {
    id: 1,
    name: 'init',
    sql: `
-- Staff accounts and the audit trail
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ops', 'supervisor', 'admin')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  password_changed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  actor_id INTEGER,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  old_value TEXT,
  new_value TEXT,
  reason TEXT,
  request_id TEXT
);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- The token vault (see server/privacy/vault.ts); values are AES-256-GCM encrypted
CREATE TABLE vault (token TEXT PRIMARY KEY, kind TEXT NOT NULL, sealed TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')));

-- Imported legacy data, cleaned and masked
CREATE TABLE import_runs (id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  counts TEXT, seconds REAL);
CREATE TABLE import_issues (id INTEGER PRIMARY KEY, run_id INTEGER, kind TEXT NOT NULL, message TEXT NOT NULL, source TEXT);
CREATE TABLE parties (id TEXT PRIMARY KEY, ptype TEXT, country TEXT, name_token TEXT NOT NULL, sole_proprietor INTEGER NOT NULL DEFAULT 0);
CREATE TABLE jobs (
  job_no TEXT PRIMARY KEY, direction TEXT NOT NULL CHECK (direction IN ('IMPORT', 'EXPORT')), customer_id TEXT,
  bl_no TEXT, carrier TEXT, vessel TEXT, voyage TEXT, eta TEXT, status TEXT, terminal TEXT, source TEXT NOT NULL
);
CREATE INDEX jobs_bl ON jobs (bl_no);
CREATE TABLE containers (
  cntr_no TEXT NOT NULL, job_no TEXT NOT NULL, size TEXT, ctype TEXT, seal TEXT,
  discharged TEXT, gate_out TEXT, gate_in TEXT, empty_returned TEXT, source TEXT NOT NULL,
  PRIMARY KEY (cntr_no, job_no)
);
CREATE TABLE charges (
  job_no TEXT NOT NULL, line INTEGER NOT NULL, code TEXT, description TEXT, currency TEXT, amount TEXT, rate TEXT,
  invoice TEXT, posted TEXT, source TEXT NOT NULL, PRIMARY KEY (job_no, line)
);
CREATE TABLE customs (job_no TEXT NOT NULL, form_type TEXT, form_no TEXT, submitted TEXT, status TEXT, approved TEXT,
  hs_code TEXT, cif_myr TEXT, duty_myr TEXT, source TEXT NOT NULL);
CREATE TABLE permits (job_no TEXT NOT NULL, permit_type TEXT, permit_no TEXT, applied TEXT, approved TEXT, status TEXT, source TEXT NOT NULL);
CREATE TABLE tracker_rows (id INTEGER PRIMARY KEY, sheet TEXT NOT NULL, row_no INTEGER NOT NULL, job_no TEXT, bl_no TEXT,
  containers TEXT, eta TEXT, status TEXT, remarks TEXT, pic_token TEXT);
CREATE TABLE emails (id TEXT PRIMARY KEY, sent_at TEXT, from_role TEXT, from_token TEXT, subject TEXT, body TEXT,
  category TEXT, vessel TEXT, voyage TEXT, terminal TEXT);
CREATE TABLE email_links (email_id TEXT NOT NULL, job_no TEXT NOT NULL, via TEXT NOT NULL, PRIMARY KEY (email_id, job_no));
CREATE TABLE documents (
  id INTEGER PRIMARY KEY, file TEXT NOT NULL, page_from INTEGER NOT NULL, page_to INTEGER NOT NULL, doc_type TEXT NOT NULL,
  method TEXT NOT NULL, confidence REAL, rotation INTEGER, readable INTEGER NOT NULL DEFAULT 1, job_no TEXT, link_via TEXT,
  fields TEXT, text_masked TEXT, sensitive TEXT
);
CREATE INDEX documents_job ON documents (job_no);
CREATE TABLE mismatches (id INTEGER PRIMARY KEY, job_no TEXT NOT NULL, field TEXT NOT NULL, doc_a INTEGER, doc_b INTEGER,
  value_a TEXT, value_b TEXT, detail TEXT);
CREATE TABLE events (id INTEGER PRIMARY KEY, job_no TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, cause TEXT,
  party TEXT, source_kind TEXT NOT NULL, source_ref TEXT NOT NULL, summary TEXT NOT NULL);
CREATE INDEX events_job ON events (job_no, at);
CREATE TABLE ocr_cache (sha256 TEXT PRIMARY KEY, sealed TEXT NOT NULL, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')));

-- Procedures and closed cases: masked chunks for search and citation
CREATE TABLE kb_docs (id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('procedure', 'case')), code TEXT NOT NULL,
  version INTEGER, title TEXT, status TEXT NOT NULL, effective TEXT, file TEXT NOT NULL, pages INTEGER, meta TEXT);
CREATE TABLE kb_chunks (id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL REFERENCES kb_docs(id), section TEXT, heading TEXT,
  page INTEGER NOT NULL, text TEXT NOT NULL, embedding BLOB);
CREATE VIRTUAL TABLE kb_fts USING fts5(text, heading, content='kb_chunks', content_rowid='id', tokenize='porter unicode61');

-- Customer messages, tickets and approvals
CREATE TABLE telegram_links (chat_id TEXT PRIMARY KEY, party_id TEXT NOT NULL, linked_by INTEGER NOT NULL, linked_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE inbound (update_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, received_at TEXT NOT NULL, text_masked TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'working', 'done', 'failed')), attempts INTEGER NOT NULL DEFAULT 0,
  ticket_id INTEGER, error TEXT);
CREATE TABLE tickets (
  id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, party_id TEXT, linked INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('new', 'pending_review', 'manual', 'approved', 'sent', 'rejected', 'closed')),
  intent TEXT, job_no TEXT, manual_reason TEXT, assigned_to INTEGER REFERENCES users(id), message TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, draft_ready_at TEXT
);
CREATE INDEX tickets_status ON tickets (status, draft_ready_at);
CREATE TABLE drafts (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id), text TEXT NOT NULL, sources TEXT NOT NULL,
  answer TEXT, written_by TEXT NOT NULL, model TEXT, prompt_version TEXT, created_at TEXT NOT NULL);
CREATE TABLE decisions (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id), draft_id INTEGER,
  user_id INTEGER NOT NULL REFERENCES users(id), action TEXT NOT NULL CHECK (action IN ('approve', 'edit', 'reject', 'manual_reply', 'reassign')),
  final_text TEXT, changed INTEGER NOT NULL DEFAULT 0, reason TEXT, at TEXT NOT NULL);
CREATE TABLE outbox (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL UNIQUE REFERENCES tickets(id), chat_id TEXT NOT NULL,
  text TEXT NOT NULL, approved_by INTEGER NOT NULL REFERENCES users(id),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sending', 'sent', 'failed')), attempts INTEGER NOT NULL DEFAULT 0,
  telegram_message_id INTEGER, error TEXT, created_at TEXT NOT NULL, sent_at TEXT);
CREATE TABLE reminders (ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id), sent_at TEXT NOT NULL, recipients INTEGER NOT NULL);

-- AI calls: masked input and output, tokens, cost and prompt version, for tracing
CREATE TABLE ai_calls (id INTEGER PRIMARY KEY, at TEXT NOT NULL, user_id INTEGER, purpose TEXT NOT NULL, ref TEXT, model TEXT,
  prompt_version TEXT, input_tokens INTEGER, output_tokens INTEGER, seconds REAL, cost_usd TEXT, valid INTEGER, written_by TEXT,
  problems TEXT, input TEXT, output TEXT);
`,
  },
  {
    id: 2,
    name: 'document_hash',
    // The file hash names the redacted preview of a scanned page.
    sql: 'ALTER TABLE documents ADD COLUMN sha256 TEXT;',
  },
  {
    id: 3,
    name: 'inbound_by_message',
    // Telegram can number updates again from a lower number (the simulator after a restart, Telegram after a quiet
    // week), so an update id alone no longer tells a repeat from a new message. A repeat has the same id, chat and time.
    // The kind keeps photos, files and commands apart from text; their content is never stored.
    sql: `
CREATE TABLE inbound_v3 (id INTEGER PRIMARY KEY, update_id INTEGER NOT NULL, chat_id TEXT NOT NULL, received_at TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text', text_masked TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'working', 'done', 'failed')), attempts INTEGER NOT NULL DEFAULT 0,
  ticket_id INTEGER, error TEXT, UNIQUE (update_id, chat_id, received_at));
INSERT INTO inbound_v3 (update_id, chat_id, received_at, text_masked, state, attempts, ticket_id, error)
  SELECT update_id, chat_id, received_at, text_masked, state, attempts, ticket_id, error FROM inbound ORDER BY update_id;
DROP TABLE inbound;
ALTER TABLE inbound_v3 RENAME TO inbound;
CREATE INDEX inbound_state ON inbound (state, id);
`,
  },
]
