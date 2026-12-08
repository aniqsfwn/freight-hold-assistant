# Freight hold assistant

A shipment-hold and D&D assistant for a freight forwarder's operations team. It reads the job system's exports, the
shared mailbox, scanned shipping documents and the Excel tracker, links them by job, B/L and container, and explains
why a container is held, delayed or not shipped: the cause, a timeline and the evidence behind it. It calculates
demurrage, detention and storage in code and splits them by cause and responsible party, searches the company's
current procedures and past cases with page-level citations, and turns customer questions on Telegram into tickets
with a drafted reply that a staff member checks and approves before anything is sent. Personal data is masked before
any AI model sees it.

- Author: Mohamad Aniq Safwan

## Problem

**Who asks:** consignees and exporters (on Telegram, in English, Malay or both) and the company's own sales staff.
**Who answers:** an operations executive, one message at a time.
**How it is answered today:** the executive opens the job system (which keeps only a status code such as `HLD`), the
customs portal, the permit status, the carrier emails, the scanned documents and the Excel tracker, then answers from
memory of the procedures. A D&D question also means counting days by hand against the carrier tariff.
**What goes wrong:** it is slow (about 40 minutes per question, see [Time saved](#time-saved)), the cause is often
guessed from a vague tracker remark ("delay - pls chase"), D&D is attributed to the wrong party, superseded procedures
get quoted, and personal data is copied around freely.

## What it does

**Built and working:**
- **Legacy link (read only, no database access):** cleans the messy exports (page headers, subtotals, comma decimals,
  trailing minus, three container formats, dd.mm.yy dates, cp1252), reconciles every charge total, reads all 575
  emails (every one classified, 524 linked to a job), and the document store: text PDFs with pdf.js and **scans with
  local OCR** (rotated pages, grey or stamped scans enhanced, bundles split into their documents, ID card copies
  withheld).
- **Shipment retrieval:** for a job, B/L or container number: the most likely cause, the responsible party, a timeline
  with the source of every line (file, row, field, email, document page), document **mismatches** (consignee, weight,
  packages, quantity, description) and an honest "not enough evidence" when that is the case.
- **D&D in code:** days over free time and amounts by the TAR-01 tiers, split by cause and party under POL-01 section 2;
  it reproduces all 39 carrier D&D invoices and 67 of the 68 billed jobs (the last is reported as missing evidence).
- **Procedures and closed cases (RAG):** masked chunks by numbered section, local embeddings (bge-m3) plus keywords,
  only current versions, citations with document, section and page and a link that opens the page; closed cases shown
  as history with warnings on bad practice; "No matching procedure or case." when that is true.
- **Telegram:** messages become tickets; the local model reads the (masked) message; code finds the shipment and checks
  the chat is linked to its owner; the cloud model drafts from a masked evidence pack; code checks the draft; a person
  approves, edits or rejects; the reply is sent once. Instructions in messages, personal-data requests, legal threats,
  unclear references and thin evidence go to a manual reply with the reason.
- **Roles on the server:** operations executive, supervisor, administrator (who cannot approve).
- **Notifications:** pending drafts shown after sign-in and refreshed while working; one email reminder per ticket after
  `REVIEW_REMINDER_MINUTES`, surviving a restart.
- **Staff chatbot:** procedures and cases with citations, tickets within the user's role; read only.
- **Privacy gateway, leak test, audit log, rate limits, queue, retries and fallbacks, prompt versioning, tracing.**
- **Supervisor view (bonus):** response times, drafts versus manual, common causes, AI cost by prompt version.

**Designed only:** cause codes in the job system, a customer self-service page, an email reply channel, PostgreSQL
and a separate worker for several branches ([improvement plan](docs/improvement-plan.md)).

## Demo video

Under 3 minutes, with captions: a customer asks in Malay about a D&D charge, the drafted reply with its sources and
the code-calculated D&D split, the masked prompt the cloud model received, an edit and approval, the reply arriving
in Telegram, two hard cases (an injected instruction and an unlinked chat), the staff chatbot with a cited
procedure, a shipment lookup with a document mismatch, and the reminder email. Recorded with `MASKED_SCREENS=true`,
so no name appears on screen.

<!-- Paste the github.com/user-attachments link here on its own line (see docs/demo-script.md). -->

### Our own Telegram bot, on the real Telegram

The same code with a BotFather bot and the made-up data set ([demo/README.md](demo/README.md)): the staff screen
and the customer's phone side by side. An unknown chat gets only a safe reply with its chat id; an administrator
links it; a D&D question in Malay and a vessel-delay question get drafts from the evidence, approved by a person;
a question about another company's shipment goes to a person, who replies without details. Waits are cut.

<!-- Paste the github.com/user-attachments link of own-telegram-bot-demo.mp4 here on its own line. -->

## Architecture

![Architecture](docs/architecture.png)

Users, the message flow, what is done by code, by AI and by a person and why, data linking and assumptions:
[docs/design.md](docs/design.md). Where each part lives in the code: [docs/code-map.md](docs/code-map.md).

## How to run

1. **Prerequisites:** Node.js 24 or later; the legacy system running (`docker load -i freight-forwarder-image.tar`,
   `docker compose up` in its folder) for the Telegram simulator and the test mailbox; Ollama with
   `ollama pull qwen3.5:4b` and `ollama pull bge-m3`.
2. **Install:** `cd src`, then `npm ci`.
3. **Settings:** copy `.env.example` to `.env` and fill it in: `EXPORT_DIR` and `COMPANY_DIR` (below), a random
   `VAULT_KEY` and `NUXT_APP_SECRET` (32+ characters each), `LLM_API_KEY` for the cloud model. Everything else has a
   working default for the simulator.
4. **Data:** point `EXPORT_DIR` at the legacy system's `exports` folder and `COMPANY_DIR` at the `company_files` folder.
   They are read only and never copied into this repository. Then:
   - `npm run ingest` (first run about 30 minutes: OCR of 195 scans on a laptop CPU; later runs use the encrypted
     OCR cache and take seconds);
   - `npm run index` (procedures and cases, masked, with embeddings: a few minutes).
5. **Users:** there are no default accounts. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (12+ characters) in `.env` for the
   first start, or run `STAFF_PASSWORD=... npm run create-user -- you@example.com admin "Your Name"`. The administrator
   then creates the operations and supervisor accounts on the Administration page and links Telegram chats ("Link the
   simulator's contacts" for the test chats).
6. **Start:** `npm run dev` (or `npm run build` then `npm start`) and open http://127.0.0.1:3100. Send a message from
   the simulator at http://127.0.0.1:8082.
7. **Checks:** `npm test` (unit tests), `npm run eval`, `npm run leak-test`, `npm run capacity` (load test),
   `npm run compare-intake` (local versus cloud model), `npm run export-run-log` (masked AI trace to `logs/`).

**Your own Telegram bot:** the same code runs on the real Telegram with your BotFather bot and a **made-up** data set
in its own database (`npm run demo:setup`, then `npm run demo:start`). Steps, from BotFather to an approved reply in
your own chat: [demo/README.md](demo/README.md). The project data never goes through the real Telegram.

## Example

**Customer (Telegram, Malay):** "Kenapa caj D&D untuk IM260070 tinggi? Salah siapa?"

**What the reviewer sees (masked for this README):** the job (import, Pelican Shipping), the cause "Customs query on
declared value", stated in the forwarder's email of 22/10/2026 (`emails/20261022_…eml`) and the tracker remark
(`Ops_Tracker.xlsx › SEP-OCT 26 › row 12`), resolved at customs release on 27/10/2026 (`SE16_CUSREF.txt › APPRDT`);
D&D calculated by code from discharge 21/10 to empty return 01/11 (11 days, 5 free, 6 chargeable per box; one 40ft box
RM 1,060 and two 20ft boxes RM 600 each, RM 2,260 in all, equal to the job system's billed lines), split by cause and
party under POL-01 section 2: 15 container-days, RM 1,883.33, valuation query (consignee pays); 3 container-days,
RM 376.67, terminal congestion advisory (claim from the carrier or terminal); SOP-IMP-02 sections 4 and 6
with links that open page 2 and 3; and past cases with the same cause, as history. The draft, in Malay, gives the
cause, the days and amounts by party, and the documents the customer must send. Nothing is sent until the executive
approves it.

## Roles

| Role | Sees and does |
| --- | --- |
| Operations executive | Own and unassigned tickets; drafts, evidence and citations; approve, edit, reject, reply by hand; shipment lookup; chatbot |
| Supervisor | All tickets including overdue; approve; reassign; retry a failed send; who approved what; response times and common causes; audit trail |
| Administrator | Accounts and roles; Telegram chat links; procedure uploads; audit trail. **Cannot approve or send replies, and does not see tickets** |

Checked on the server on every request: [docs/security.md](docs/security.md).

## Procedures, cases and citations

Procedures are cut at their numbered sections (one chunk per subsection, with its page); closed cases are masked first
(their header table with names is rebuilt from the case index) and tagged with their cause and quality. Search
combines local embeddings and SQLite FTS5 keywords; only current versions are indexed for answers. Hybrid search found
the right section in the top 3 for 89.5 % of the baseline questions against 68.4 % for keywords alone (details and the
change made after the baseline: [docs/evaluation.md](docs/evaluation.md)).

## Privacy and PDPA

Masked before any model, index or log: names (party master, people in mail headers and the tracker, greetings,
titles, bin/binti, sign-offs, labels), phones, emails, addresses, IC and passport numbers, bank accounts and vehicle
plates; ID numbers are never stored at all. Images never leave the computer; ID card copies are withheld and redacted.
The cloud model receives only masked evidence packs; the local model reads the masked customer message. The leak test
scans every AI input and output, the search index, logs and the committed files. Full note, data map, cross-border
assessment and DPIA: [docs/privacy.md](docs/privacy.md).

## Security, load and AI harness

Sign-in with lockout, roles on the server, prompt-injection handling, secrets only in `.env`, safe PDF handling,
append-only audit log; a message queue that cannot lose or double a message, a send that cannot repeat, rate limits,
timeouts, retries and rule-based fallbacks; versioned prompts, JSON outputs checked by code, and a trace of every model
call. See [docs/security.md](docs/security.md).

## Time saved

| Step | Before (minutes) | After (minutes) |
| --- | --- | --- |
| Identify the job from the message | 2 | 0 |
| Job system, mailbox, customs portal, permits, scans, tracker | 27 | 0 (lookup 132 ms median, measured) |
| D&D days, tiers and split by cause and party | 8 | 0 (code) |
| Find the procedure section and write the reply | 9 | 0 (draft ready in 56 s median, measured) |
| Review the draft against its sources, edit, approve | 0 | 3 |
| Supervisor check on D&D (one in three questions) | 2 | 1 |
| **Total** | **46** | **4** |

Time saved: about **42 minutes per question (91 %)**. Assumptions: an experienced executive, one job per question,
one in three questions about D&D; "before" excludes waiting for colleagues. Details: [docs/time-and-cost.md](docs/time-and-cost.md).

## Cost estimate

`gpt-6-luna` at USD 0.10 per 1M input and USD 0.50 per 1M output tokens (OpenAI pricing page, checked 8 December
2026). Measured: a draft uses 1,542 tokens in and 980 out, **USD 0.00064**; a chatbot answer **USD 0.000165**; intake
and embeddings run locally at no cost per call. About half the messages need no cloud call, so the average is
**USD 0.00035 per customer message**. At 50 messages and 30 chatbot questions a day: **USD 0.023 a day, about USD 0.50
a month**. Details and how the cost is kept down: [docs/time-and-cost.md](docs/time-and-cost.md).

## Evaluation

| Measure | Result |
| --- | --- |
| D&D against the carriers' 39 invoices / the job system's billed lines | 39/39 · 67/68 (the miss is reported as missing evidence) |
| Primary cause on 30 held-out jobs / responsible party | 30/30 · 26/26 |
| "Not enough evidence" when true | 4/4 |
| Document mismatches (against discrepancy emails and remarks) | precision 4/6, recall 4/6; OCR-doubtful ones marked "uncertain" |
| Search hit@3: hybrid vs keyword / "no match" when right | 96.2 % vs 73.1 % · 3/4 vs 0/4 (8 fresh questions: 8/8) |
| Customer messages: draft or manual as expected / AI drafts passing every check | 23/24 · 13/13 |
| Privacy leak test (AI inputs and outputs, index, logs, repository) | **0 leaks**, 227 personal values checked |
| Reading the message: rules / local model / cloud model (intent right, median time) | 95.8 % / 87.5 % / 95.8 % · under 0.1 s / 44 s / 1.6 s; no safety flag missed by any |
| Load: 20 staff at once / message burst with repeats | p97.5 433 ms, 0 errors · 250/250, none answered twice |

Test sets, error analysis and what I changed after the baseline: [docs/evaluation.md](docs/evaluation.md).

## Assumptions, risks and limits

Assumptions are listed in [docs/design.md](docs/design.md#assumptions-written-down-not-silent).

**When not to trust the answer:**
- the cause is marked "tracker remark only" or "from a general notice", or the page lists conflicts or missing
  evidence;
- a document is marked "not readable" or a mismatch is "(uncertain)": open the original scan;
- the D&D split shows days "not explained by any recorded hold";
- the draft says it was written by code because the AI failed a check (the wording is plainer, the facts the same);
- the job's data is older than the last `npm run ingest`.

**Risks:** staff approving drafts without reading the sources; carriers or customers changing their wording (new
email templates fall through as unclassified); poor scans; the local model being slow on a laptop CPU.

## Improvement plan

My own view: [docs/improvement-plan.md](docs/improvement-plan.md).

## License

MIT. See [LICENSE](LICENSE).
