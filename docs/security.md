# Security, load and AI harness

## Sign-in and roles (enforced on the server)

- Staff sign in with email and password (argon2id hashes). Five wrong passwords lock the account for 15 minutes; 20
  failures from one address in 15 minutes block that address. A disabled account, a reset password or a **changed
  role** ends existing sessions at once (`activeUser` re-reads the account on every request).
- Sessions are sealed cookies (nuxt-auth-utils), SameSite=Lax, 8 hours.
- Every API route starts with `requireRole(event, [...])`. The screens hide what a role cannot do, but the server
  decides. The services check again (`approve` refuses an administrator even if a route were wrong):

| Action | Operations executive | Supervisor | Administrator |
| --- | --- | --- | --- |
| See tickets | own and unassigned | all | none |
| Approve, edit, reject, close | yes | yes | **no** |
| Reassign, retry a failed send, see who approved what | no | yes | no |
| Shipment lookup, redacted document previews | yes | yes | no |
| Procedures, cases, chatbot | yes | yes | yes |
| Accounts, roles, Telegram links, procedure upload | no | no | yes |
| Audit trail | no | yes | yes |

Why these extra rules: supervisors retry failed sends because only a person who can check the chat should decide to
send again (a crash mid-send may already have delivered the message). Administrators do not see tickets because
managing accounts does not need customer messages (data minimisation).

## Prompt injection

Customer messages, emails and documents are data, never instructions:
- Code finds the shipment reference and decides what happens; the model only labels the intent, and its flags can only
  make the system more careful (OR-ed with the rules, never used to clear them).
- Messages that try to instruct the system ("ignore your instructions", "approve and send", "you are now the admin",
  fake `</message>` tags, in English or Malay) go to a manual reply, unread by the drafting model.
- Data is passed inside `<data>` blocks with `<` escaped, so no text can close the block.
- The drafting model cannot act: it returns JSON that code checks (sources exist, numbers come from the evidence, no
  promises, no personal data, no closed cases); a person approves; only an approval creates an outbox row.
- Tests: `tests/core.test.ts` ("customer messages are data, never instructions"); evaluation messages M19 and M22.

## Secrets, files and audit

- Keys and tokens are read from the environment (`.env`, git-ignored); `.env.example` has placeholders only. The bot
  token is never logged (redacted from error text). `VAULT_KEY` encrypts the vault and the OCR cache.
- Files: PDFs are checked for the `%PDF-` header and a size limit before pdf.js opens them, with scripting and
  `eval` off; a file that cannot be read is recorded, not crashed on. Uploaded procedures: PDF only, 10 MB, must
  contain numbered sections, stored under a generated name (no user-supplied path). Previews are served by id from
  one folder with a path check. Request bodies must declare their length (64 KB limit, 10 MB for uploads).
- SQL: every query uses bound parameters; the search query is reduced to quoted words before it reaches FTS5.
- Dependencies: `npm audit` at the high level runs in CI. Two transitive packages are pinned to patched versions in
  `overrides`: `tar` and `unzipper` (a Zip Slip advisory reached through `exceljs`; the tracker is only read in
  memory, never unpacked to disk, but the patched version is used anyway).
- Headers: Content-Security-Policy, X-Content-Type-Options, X-Frame-Options, Referrer-Policy, no-store on the API.
- Audit log: append-only (database triggers refuse updates and deletes): sign-ins, failures, account changes, chat
  links, ticket creation, drafts, views of tickets and shipments, approvals with the old and new text, rejections,
  reassignments, sends, reminders, procedure uploads.

## Load management

- **Intake never loses or doubles a message**: each poll asks Telegram for every update it still holds, stores them,
  and only then confirms exactly those (offset = highest stored + 1). No offset is remembered between polls: Telegram
  numbers updates again from a lower number after a quiet week (the simulator does after every restart), and a
  remembered offset would confirm, and so drop, the new messages. A repeat is recognised by update number, chat and
  time together. Tested in `tests/workflow.test.ts` and end to end by restarting the simulator mid-run.
- **Bot token**: only in `.env`; never logged (URLs in errors are rewritten to `bot<token>`). At start the server
  calls `getMe`, so a wrong or missing token is logged at once and `/api/health` shows `"telegram": "failed"` or
  `"off"` instead of silence. Any webhook left from another setup is removed, because Telegram refuses polling while
  one is set.
- **Queue**: messages are claimed atomically (`UPDATE … RETURNING`), two workers process them, three attempts, then
  manual hand-over. A crash leaves a message "working"; it is re-queued at start and reuses its ticket.
- **Never answered twice**: one outbox row per ticket (unique), claimed before sending; a send interrupted by a crash
  is marked failed for a supervisor to check, never resent automatically.
- **Rate limits**: 300 API requests per minute per address; 10 chatbot questions per minute per user; sign-in limits.
- **Cost and slowness**: every model call has a deadline (45 s for drafts, two attempts), a daily spend cap, and a
  fallback: code writes the draft from the same evidence when the model is slow, down, over budget or fails a check;
  search falls back to keywords when the embedding model is down; the chatbot shows the cited extracts.
- **Caching**: OCR results (encrypted, by file hash), embeddings (computed once per chunk), the masker (built once).
- **Load test**: `npm run capacity` (see [evaluation.md](evaluation.md)).

## AI harness

- **Prompts** are versioned files (`prompts/intake_v1.md`, `draft_v1.md`, `chat_v1.md`, `chat_v2.md`); a change makes
  a new file, never an edit of one in use (chat_v2 changed how tickets are referred to); the version is stored with
  every call and every draft.
- **Tracing**: `ai_calls` holds purpose, ticket, model, prompt version, tokens, seconds, cost, validity, problems and
  the masked input and output; the supervisor screen sums them.
- **Structured output**: JSON mode; parsed and checked before use. Failures are recorded and replaced by the
  rule-based draft, never shown as AI output.
- **Guardrails**: code decides draft or manual (POL-02 section 5); the model cannot cite what was not given, invent
  numbers, promise dates or waivers, mention cases to customers, or return personal data.
- **Two models**: the local model (qwen3.5:4b on Ollama) reads the customer message, the only step whose input may
  still hold personal data the masker missed; the cloud model (gpt-6-luna) words drafts and chatbot answers from
  masked data. Embeddings are local (bge-m3).
