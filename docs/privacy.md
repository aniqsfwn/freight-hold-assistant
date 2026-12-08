# Privacy Design Note and DPIA

How the freight hold assistant handles personal data under Malaysia's Personal Data Protection Act 2010 (PDPA), as
amended in 2024. Every customer, contact and staff record is treated as real personal data.

> This note is not legal advice. A data protection officer or lawyer should confirm it before the system goes live.

## Sources relied on (checked 8 December 2026)

- Personal Data Protection Act 2010 (Act 709): the seven principles (General, Notice and Choice, Disclosure, Security,
  Retention, Data Integrity, Access).
- Personal Data Protection (Amendment) Act 2024: in force in stages during 2025; most changes from 1 April 2025, and
  the data protection officer (DPO), breach notification and data portability duties from 1 June 2025. It replaced the
  old "whitelist" of countries for transfers abroad with conditions in the amended section 129.
- PDP Commissioner, Guideline on Data Breach Notification and Guideline on the Appointment of a DPO (issued
  25 February 2025): breach notice to the Commissioner within 72 hours, and to affected individuals without undue
  delay (within 7 days) where significant harm is likely.
- PDP Commissioner, Guideline on Cross Border Personal Data Transfer (issued 29 April 2025): a documented transfer
  impact assessment (TIA), records of transfers, review at least every three years.

Secondary summaries used to confirm dates: [Baker McKenzie](https://www.bakermckenzie.com/-/media/files/insight/publications/alerts/08/malaysia-public-consultation-on-the-personal-data-protection-regulations/malaysia-personal-data-protection-amendment-act-2024-to-come-into-force--ba.pdf),
[Mayer Brown (July 2025)](https://www.mayerbrown.com/en/insights/publications/2025/07/from-legislative-reform-to-practical-guidance-key-amendments-to-malaysias-pdpa-and-the-launch-of-cross-border-transfer-guidelines),
[Skrine (April 2025)](https://www.skrine.com/insights/alerts/april-2025/cross-border-personal-data-transfer-guidelines-lau),
[CMS](https://cms.law/en/int/legal-updates/malaysian-guidelines-on-cross-border-data-transfers). Primary texts are on
the PDP Commissioner's site (pdp.gov.my); the exact dates should be confirmed there before real use.

## 1. Personal data map

| Source | Personal data in it | How the system treats it |
| --- | --- | --- |
| `SE16_PTYMST.txt` (party master) | Company names (sole proprietors carry the owner's name), addresses, registration numbers, **IC numbers of sole proprietors**, contact names, phones, emails | Read only to build the masker. Stored only as encrypted vault tokens (`[CUSTOMER_P1011]`, `[CONTACT_P1011]` …). IC numbers are never stored. **Never sent to any model.** |
| `LEGACY_JOB_LIST.txt` | Customer names (cut to 23 characters) | Resolved to a party id; the name is not stored. |
| `Ops_Tracker.xlsx` | Customer names, staff names in PIC/handler columns, **customer contact name and phone** ("Cust contact", Aug sheet), staff first names in remarks | Customer and contact columns not read. PIC stored as a `[STAFF_…]` token. Remarks masked. |
| `emails/` (575) | Sender and recipient names and addresses, signatures with phones, names in greetings, customer and supplier names, a driver's name | Masked before storage: header names, greetings, sign-offs, titles, Malay and Indian name links (bin/binti, a/l, a/p), "pls call …", phones, emails. |
| `documents/` text PDFs | Shipper, consignee and notify names and addresses, contact names and phones, **importer/exporter IC on K1/K2**, signatory names, **driver name, IC and vehicle plate on D/O**, bank account on invoices | Business fields extracted by code; only party ids and masked text kept. ICs, bank accounts and plates removed. |
| `documents/` scans (195) | All of the above **inside images**, plus **9 ID card copies**, signatures, **handwritten notes with names and phone numbers**, stamps | OCR runs locally. Raw OCR text is kept only in an encrypted cache. ID card pages are classified and withheld (no text, preview fully blacked out). Previews redact personal words, signatures and low-confidence handwriting. **No image is ever sent to any model.** |
| `company_files/closed_cases/` (180) | Customer names, **handler (staff) names**, customer contact name, phone and email in some cases | The header table is dropped and rebuilt from the case index with `[STAFF]` and a customer token; the body is masked **before** chunking, indexing and embedding. |
| `company_files/procedures/` | None (company documents) | Indexed as they are. |
| `company_files/telegram_contacts.csv` | Chat id, contact name, phone | Only chat id and party id are used, to link chats (an admin action). |
| Telegram messages | Whatever a customer types: names, phones, sometimes an IC | Masked on arrival; only the masked text is stored; IC numbers dropped. |
| Staff accounts | Staff name, work email, password hash | Needed to sign in; never sent to a model. |

## 2. The privacy gateway (built: `src/server/privacy/`)

Everything a model, the search index or a log receives passes through one gateway, `Masker.mask()`:

1. **Identity numbers first**: IC numbers (with or without dashes, and any bare 12-digit number), passports, card and
   bank account numbers become `[IC]`, `[PASSPORT]`, `[CARD]`, `[ACCOUNT]`. They are never stored, not even in the vault.
2. **Known values** from the party master and the people directory (all names in mail headers and the tracker, and
   staff first names): replaced by stable tokens; spaces may be line breaks (OCR, table cells).
3. **Rules for unknown people**: greetings ("Dear …", "Hai …"), titles (Encik, Puan, Dato', Mr …), name links
   (bin, binti, a/l, a/p), labels ("Driver:", "Signed for the Carrier …:", "Nama:"), contact verbs ("pls call …"),
   the line after a sign-off ("Regards", "Terima kasih"), emails, phone numbers (8-digit HS codes are left alone),
   vehicle plates.
4. **Structured fields** (`maskRecord`): a field is either kept, tokenised or dropped by an explicit policy; anything
   not listed is dropped.
5. **OCR text**: only words read with 60 %+ confidence are kept, and then masked like free text; garbled words that
   could be half a name never pass.
6. **Images**: never leave the machine; no vision model is configured. The only picture staff see is the redacted
   preview (`src/server/documents/redact.ts`): ID cards fully black, personal words, signatures and low-confidence
   (handwritten) words boxed.
7. **Customer messages**: masked on arrival; the local model and the cloud model only see the masked text.
8. **Screens**: signed-in staff see names again, from the vault. With `MASKED_SCREENS=true` nothing is re-identified
   and the tokens stay on screen, for screen sharing, training and recordings; the demo video was recorded this way.

Tokens are `[KIND_id]`, for example `[PERSON_3f9a1c]`: the suffix is a keyed hash (HMAC with `VAULT_KEY`), so it says
nothing about the value, and the same person always gets the same token. Tests: `tests/privacy.test.ts`.

## 3. What the AI must never see, and how this is proven

| Never sent to any model | Control | Proof |
| --- | --- | --- |
| ID card images and IC numbers | No vision model; ID pages withheld; IC removed first | Leak test (pattern + known ICs) |
| The party master | Read only by the masker | No code path sends it; leak test on all AI inputs |
| Raw OCR text, raw emails, raw case files | Only masked text and code-extracted fields reach the evidence pack | Leak test |
| Names, phones, emails of anyone | Tokens; staff handlers as `[USER_n]` in the chatbot | Leak test |

`npm run leak-test` scans every AI call's input and output, the search index chunks, every stored email, event,
tracker remark, document text, message, draft, the audit log, and the committed `logs/`, `docs/`, `evaluation/` and
`prompts/` folders, for every known personal value and for IC, email and phone patterns. It prints counts only, never
values, and fails if it finds any. Result: see [evaluation.md](evaluation.md).

## 4. Data minimisation

- The cloud model gets one **evidence pack** per question: the job reference, the cause, dates, D&D figures, procedure
  lines and masked one-line event summaries. No customer name: the reply addresses "you".
- Closed cases are not sent with customer drafts at all (they are history for staff only).
- The local model reads only the masked customer message, and only to label the intent.
- Embeddings are made locally (bge-m3 on Ollama) from masked chunks.

## 5. Cross-border transfer

| What leaves Malaysia | Where | Why it is allowed |
| --- | --- | --- |
| Masked evidence packs, masked questions, draft replies | Cloud model provider (OpenAI, data centres outside Malaysia) | No personal data: names, phones, emails and IDs are replaced before sending. Masked text with keyed tokens that only the vault can reverse is not, on its own, data from which a person can be identified by the recipient. |
| Customer messages and approved replies | **Telegram** (servers outside Malaysia) | The customer chose Telegram and writes to us there; the reply is necessary to answer them (s.129 conditions: consent and necessity for the customer's request). Replies carry no data beyond what the customer asked about their own shipment. |

**Transfer impact assessment (summary)**. Cloud model: data is masked, so the residual risk is re-identification from
context (a rare product and a date). Safeguards: data minimisation in the pack; zero data retention or the provider's
business terms (no training on API data); TLS; a daily spend cap; and the option to switch the drafting step to the
local model (`LLM_BASE_URL` can point to any OpenAI-compatible local server). Telegram: not end-to-end encrypted for
bots, stored by Telegram abroad. Safeguards: only linked chats get details, an administrator links each chat after
the customer confirms it, replies are approved by a person, no IC or payment data is ever sent, and the customer can
ask to use email instead. Remaining risk, honestly: a customer may type personal data into Telegram themselves; we mask
it on arrival but it has already been with Telegram. Review this TIA every three years or when the provider changes.

## 6. Re-identification for staff only

The vault table holds each token's real value, encrypted with AES-256-GCM under `VAULT_KEY`. Signed-in staff see real
names on the ticket and lookup screens (the server reveals tokens after the model has finished); the model never
does. Revealing is logged (`ticket_viewed`, `shipment_viewed` in the audit log).

## 7. Logs, retention and deletion

- Server logs: one JSON line per request with method, path, status and time; no bodies, no customer text, no token in
  URLs (the bot token is redacted from error messages).
- AI call trace (`ai_calls`): masked input and output only. Committed run logs in `logs/` are masked.
- Retention (proposed): tickets and drafts 2 years after closing (dispute window and audit); AI traces 90 days;
  OCR cache and previews until the shipment is closed plus 1 year; vault entries deleted with the last record that
  uses them. Deleting the vault key destroys every re-identification at once (crypto-shredding).
- The legacy exports are read, never changed.

## 8. Access control

Operations executives see their own and unassigned tickets; supervisors see all; administrators manage users, chat
links and procedures and cannot approve replies or see tickets. Checked on the server on every request
([security.md](security.md)).

## 9. Breach response (short plan)

1. Contain: disable affected accounts, rotate `VAULT_KEY` (re-mask), rotate the bot token and the model key.
2. Assess within 24 hours: what data, whose, how many, likely harm (the audit log shows who viewed what).
3. Notify the PDP Commissioner within **72 hours** if the breach is notifiable; notify affected customers within
   **7 days** where significant harm is likely; keep a breach record.
4. Fix and review: root cause, test, update this note and the DPIA.

## 10. Human review of AI output

No reply reaches a customer without a person approving it (enforced in the service and by the outbox). The draft
shows every source; edits are recorded with the reviewer and time; uncertain cases (remark-only evidence, conflicts,
unreadable scans, missing evidence) go to a manual reply with the reason, never to an AI draft.

## 11. Telegram

- What customers may be sent: the status, cause, timeline and D&D of **their own** shipment, and what they need to do.
  Never another customer's data, never ID or payment data, never a promise of a date or waiver.
- How a chat is verified: an administrator links a chat id to a customer after confirming it with the account
  handler. An unlinked chat gets only "please contact your account handler" with its own chat id (so the handler can
  check it with the customer), and not even whether a job exists. `/start` makes no ticket.
- What is not kept: photos, files, voice notes, shared contacts and locations are never downloaded or stored (a photo
  may show an ID card); the ticket only says one arrived, and a person asks for the question in text. Only private
  chats are answered: in a group, other members would read a reply about someone's shipment.
- The own-bot demonstration on the real Telegram uses only the made-up data set in `demo/` and its own database;
  no project data is ever sent through Telegram's servers during development.
- Telegram is an overseas service (see section 5).

## 12. Search index

Closed cases are masked **before** they are cut into chunks; the header table with names is rebuilt from the case
index; the leak test scans every chunk. The chatbot's answer is checked for personal data before it is shown.

## 13. DPIA (short)

| Risk | Likelihood | Impact | Control | Residual |
| --- | --- | --- | --- | --- |
| Personal data sent to a cloud model | Low | High | Gateway, packs, leak test, no images | Low |
| Re-identification from context in masked packs | Low | Medium | Minimal pack fields; provider terms | Low |
| Shipment details to the wrong person | Low | High | Linked chats only, ownership check, unlinked guard on approval | Low |
| Reply sent without review | Very low | High | Approval enforced in code; outbox only from approval | Very low |
| Prompt injection via message, email or document | Medium | Medium | Rules + model flags route to manual; data in `<data>` blocks; output checks | Low |
| ID card copy exposed | Low | High | Classified and withheld; preview blacked out; never sent | Low |
| Vault key leak | Low | High | Key only in `.env`, never committed; rotation plan | Low |
| OCR misreads a value | Medium | Medium | Unreadable pages flagged; OCR-uncertain mismatches marked; staff check originals | Medium |
| Staff over-viewing customer data | Medium | Low | Role scopes; audit of every view | Low |

Necessity and proportionality: the purpose (answering customers about their own shipments) needs shipment facts, not
identities; the design keeps identities out of every automated step.
