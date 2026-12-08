# Design

## Users and who answers whom

| Who asks | What | Who answers today | With this system |
| --- | --- | --- | --- |
| Customers (consignees, exporters) on Telegram | "Why is my container held?", "Why was I charged D&D?", "What do you need from us?" | An operations executive, from memory, after opening five systems | The system drafts the answer with its sources; the executive checks, edits and approves |
| Sales and operations staff | The same questions, plus "what does the procedure say?" | Colleagues, the procedure folder | Shipment lookup and the staff assistant (chatbot) |
| Supervisors | Overdue replies, who approved what, D&D disputes and waivers | Spreadsheets and email | Supervisor screen, reminders, audit trail |
| Administrators | Accounts, which Telegram chat belongs to which customer, procedure versions | Not done | Administration screen |

## The flow of one customer message

```
Telegram ──> store update (masked) ──> ticket "new"
   │                                      │ local model labels the intent; code finds the job, B/L or container
   │                                      ├─ unlinked chat ─────────────> safe draft: "contact your account handler"
   │                                      ├─ instructions / personal data request / legal threat / no or two
   │                                      │  references / another customer's job / not enough evidence
   │                                      │                     ────────> "manual reply needed" + reason, no draft
   │                                      └─ supported ──> evidence engine (code) + current procedures
   │                                                     ──> cloud model words a draft from the masked pack
   │                                                     ──> code checks it (or writes it itself) ──> "pending review"
   │   staff: approve / edit / reject (recorded) ──> outbox ──> sent once ──> "sent" ──> "closed"
   └── reminder email after REVIEW_REMINDER_MINUTES to reviewer + supervisor, once per ticket
```

Before a message reaches the flow: `/start` (the first thing Telegram sends when someone opens the bot) makes no
ticket but lets an administrator see the chat to link it; a photo, file or voice note becomes a "manual reply needed"
ticket without its content; group chats are ignored. The same code talks to the simulator or to the real Telegram
(`TELEGRAM_API_BASE`), with long polling on the real one.

## What is done by plain code, by AI and by a person, and why

| Step | By | Why |
| --- | --- | --- |
| Cleaning the exports, reading dates, amounts, container numbers | Code | Deterministic; testable against the legacy totals (all reconcile) |
| Classifying the 575 emails | Code (rules) | The senders use fixed wording; rules are exact, free and explainable; every message is classified |
| Linking emails and documents to jobs | Code | Identifiers (job, B/L, container with check digit, voyage + customer) |
| OCR of scans, splitting bundles, field extraction, mismatches | Code (local Tesseract) | Images must not leave the computer; mismatch rules are written in SOP-IMP-07 |
| Cause, timeline, responsible party, D&D days and amounts | Code | POL-01 2.4: "done by the system, never estimated … by an assistant"; must be exact |
| Reading the customer's message (intent, flags) | Local model + rules | Free text in English, Malay or a mix; the local model sees only masked text and only adds caution |
| Finding the procedure section | Local embeddings + keywords | Questions are phrased unlike the procedure text; meaning search finds it, keywords keep exact terms |
| Wording the reply and the chatbot answer | Cloud model | Natural, short replies in the customer's language; it only words facts code already chose |
| Checking the wording | Code | Sources exist, no invented numbers, no promises, no personal data |
| Deciding to send | A person | POL-02 2.1: every reply is approved; responsibility stays with staff |
| Waivers, disputes, exceptions | A person (supervisor) | POL-01 4: only a supervisor may agree a waiver |

## Data linking

The legacy system's keys are the job number, the B/L number and the container number. Each source carries some of
them, in its own format:

| Source | Carries | How it is linked |
| --- | --- | --- |
| Job list | job, B/L, customer name (cut), vessel, ETA/ETD, status | Customer name -> party id by unique prefix |
| Container list | job, container (3 formats) | Container normalised (`KMRU1436089`) and checked with the ISO 6346 digit |
| Charges, SE16 customs and permits | job | direct |
| Tracker | job, B/L, containers | direct; remarks scanned for causes |
| Emails | job, B/L or container in the subject or body; or "VESSEL V.xxx / Customer" only; vessel notices name only the voyage; terminal advisories name only the terminal | In that order; a reused container goes to the job whose movements are nearest the email date; the voyage of each job is learnt from its own emails; congestion advisories go to import boxes at that terminal during the advisory |
| Documents | job (K1/K2/permit file names), B/L, containers, invoice number | In that order; an invoice is linked through the packing list with the same invoice number; documents in one scanned bundle share their job |

## Assumptions (written down, not silent)

1. "Today" is 20 November 2026 (setting `TODAY`). Charges on boxes still out are counted to today.
2. D&D days are counted from discharge (or empty pick-up) to empty return (or gate-in), minus free time, the day of
   return not counted: this reproduces all 39 carrier D&D invoices and the job system's billed lines.
3. Port storage for an export box that waited for a later vessel runs from gate-in to that sailing (the carrier's
   roll or next-vessel notice), as the job system bills it.
4. POL-01 2.2 with several holds: holds stated for this job are counted first, then broadcast notices, then remarks;
   within each, the earliest first; each takes the smaller of its days and the days still left. Days no recorded hold
   explains are shown as such, with "a supervisor decides", never attributed by guess.
5. A hold ends at the first resolving fact (customs release, permit approval, D/O issued, gate-out or gate-in, the date
   a notice gives); an export box's documents, VGM, K2 or licence hold lasts until gate-in.
6. A haulier that answers the company's own trailer request is treated as company-booked (SOP-IMP-09 6.2).
7. Tracker remarks are internal notes: a cause backed only by a remark is shown, but the customer is not told until
   staff confirm it (manual reply).
8. Evidence stated in messages about this job outranks broadcast notices (vessel delay notice, terminal advisory),
   which outrank tracker remarks.
9. A customer may only ask about jobs of their own linked company (the job's customer in the job list).

## Architecture

![Architecture](architecture.png)

One Nuxt 4 application (pages and API) on Node.js 24+, one SQLite database (WAL), a background worker in the same
process (Telegram polling, queue, outbox, reminders), Ollama for the local models, and a cloud model through the
OpenAI API. Ingestion and indexing are scripts (`npm run ingest`, `npm run index`) that can be re-run at any time.
