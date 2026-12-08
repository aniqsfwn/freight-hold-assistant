# Code map

Where each part of the system lives, for reading the code or answering questions about it.

| Brief | Code | Tests / checks |
| --- | --- | --- |
| Clean the messy exports | `src/server/legacy/` (`files.ts` CSV/SE16/cp1252, `normalise.ts` containers + ISO 6346, dates, amounts, `exports.ts` job list, containers, charges with total check, `tracker.ts` five sheet layouts) | `tests/core.test.ts` |
| Read 575 emails | `src/server/legacy/emails.ts` (ordered rules per template, facts, identifiers) | every email classified (`npm run ingest`) |
| Text and scanned PDFs, bundles, mismatches | `src/server/documents/` (`pdf.ts` pdf.js, `ocr.ts` Tesseract with rotation and enhancement, `fields.ts` classification and fields, `ingest.ts` bundles and OCR cache, `redact.ts` image redaction); mismatch rules in `src/server/ingest/run.ts` (`writeMismatches`) | `evaluation/results` |
| Link everything by job, B/L, container | `src/server/ingest/run.ts` (`linkEmail`, `linkDocument`, voyages, terminals) | |
| Cause, timeline, evidence, missing/conflicting | `src/server/evidence/analyse.ts`, cause table `causes.ts` | `cause_labels.json` |
| D&D in code, split by cause and party | `src/server/evidence/dd.ts` | `tests/core.test.ts`, 39 carrier invoices |
| Privacy gateway | `src/server/privacy/` (`patterns.ts`, `mask.ts` incl. `maskOcr`, `vault.ts` AES-GCM, `directory.ts` people) | `tests/privacy.test.ts`, `npm run leak-test` |
| Procedures and cases (RAG) | `src/server/kb/` (`parse.ts` sections, case masking and quality, `index.ts` FTS5 + bge-m3, `search.ts` hybrid, similar cases, `admin.ts` new versions) | `rag_questions.json` |
| Telegram, tickets, approval, outbox | `src/server/telegram/client.ts`, `src/server/services/tickets.ts` (`storeUpdates`, `pollTelegram`), `src/server/plugins/worker.ts` (`getMe` check) | `tests/workflow.test.ts`, `npm run capacity` |
| Own Telegram bot with made-up data | `demo/` (`demo.env`, README), `src/scripts/make-demo-data.ts` | `npm run demo:setup`, leak test on the demo database |
| AI: intake, draft, chatbot, harness | `src/server/ai/` (`models.ts` deadlines, retry, cost, trace; `intake.ts`; `draft.ts` pack, checks, template), `src/server/services/chatbot.ts`, `prompts/` | `tests/workflow.test.ts`, `npm run eval`, `npm run compare-intake` |
| Reminders | `src/server/services/reminders.ts` | `tests/workflow.test.ts` |
| Roles on the server | `src/server/utils/app.ts` (`requireRole`), every file in `src/server/api/`, `src/server/services/accounts.ts` | `tests/workflow.test.ts` |
| Screens | `src/app/pages/` (tickets, ticket review, lookup, knowledge, chat, admin, supervisor, case view) | |
| Limits, request ids, headers | `src/server/middleware/`, `src/nuxt.config.ts` | `npm run capacity` |
| Settings | `src/server/settings.ts`, `.env.example` | |
