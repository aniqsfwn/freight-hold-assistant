# Evaluation report

`npm run eval` runs everything below and writes `evaluation/results/run_<time>.json`; `npm run leak-test` and
`npm run capacity` write `leak_test.json` and `capacity.json` next to it.

## Test sets (my own, kept apart from building)

| Set | What | Ground truth | Kept apart how |
| --- | --- | --- | --- |
| D&D, all 100 jobs | Calculated D&D and storage per job | The job system's billed DEM/DET/STO lines and the carriers' 39 D&D invoices (independent of my code) | Not used to set any rule: the day-count rule was fixed from the tariff document, then checked |
| Causes, 30 held-out jobs (`cause_labels.json`) | Primary cause, evidence, party, timeline, "not enough evidence" | Labelled by hand from the masked evidence, as a reviewer would | None of the 30 was opened while building; chosen as every other job not looked at during development |
| Mismatches | Jobs with a document discrepancy | Jobs whose emails say "B/L details do not match the invoice" or whose tracker says "mismatch" | Independent of the document parser (K2-query emails were first counted too; see Changes) |
| Search, 30 questions (`rag_questions.json`) | Right procedure section or case in the top 3; "no match" when nothing fits | Expected document and section, written by hand | R01–R22 baseline, then used for calibration; R23–R30 written after the change and run once |
| Customer messages, 24 (`messages.json`) | Draft or manual hand-over, with sources | Expected outcome per POL-02 section 5 | None is in `sample_messages.csv`; includes Malay, mixed, injection, personal-data, legal-threat, other-customer, no-reference, two-shipment and unlinked cases |
| Privacy | Personal data anywhere the model, index, logs or repository can reach | Every value in the party master and the people directory, plus IC, email and phone patterns | Runs over the real stored data |

## Results (final run, `evaluation/results/`)

| Measure | Result | Ground truth / note |
| --- | --- | --- |
| **D&D amount** | 67 / 68 jobs equal the job system's billed DEM, DET and STO lines (98.5 %) | The miss (EX260094) is reported as missing evidence: the box missed its vessel and no message names the next sailing, so storage cannot be calculated; the answer says so instead of guessing |
| **D&D days and amount** | 39 / 39 carrier D&D invoices (100 %) | Days per box and total amount |
| **Primary cause** | 30 / 30 held-out jobs (100 %) | After one label correction (EX260087, below) |
| **Responsible party** | 26 / 26 jobs with a cause (100 %) | POL-01 section 3 |
| **Evidence cited** | 25 / 26 (96 %) cite an email, document or record | The one other (IM260042) rests on a tracker remark only, and the system says so and hands the ticket to a person |
| **"Not enough evidence"** | 4 / 4 | Jobs with no recorded hold |
| **Timeline order** | 30 / 30 | Every event has its source |
| **Mismatches** | precision 4/6, recall 4/6 | Expected: jobs whose emails say "B/L details do not match" or whose tracker says "mismatch" |
| **Search (hybrid) hit@3** | 25 / 26 answerable questions (96.2 %); the 8 fresh questions: 8 / 8 (including their no-match question) | Keyword only: 73.1 %; fresh 6 / 8 |
| **Search (hybrid) hit@1** | 76.9 % | Keyword only: 61.5 % |
| **"No matching procedure or case"** | 3 / 4 | Keyword only: 0 / 4 |
| **Superseded versions returned** | 0 | Superseded versions are never indexed for answers |
| **Privacy leaks** | **0** in every AI input and output, the search index, stored text, logs and the repository; 227 known personal values checked | `leak_test.json`; 9 ID card copies found, none stored as text, no image sent to any model |
| **Load** | 20 staff at once on full shipment lookups: 115 requests/s, p50 132 ms, p97.5 433 ms, 0 errors (limit raised for the test); with the normal limit, 298 served and 8,832 refused with 429 in about 25 ms | `capacity_unlimited.json`, `capacity_limited.json` (production build) |
| **Message burst** | 300 Telegram updates with 50 repeats: 250 stored, 250 tickets, 0 answered twice; 27 messages/s with the models off | Degraded mode: rule-based drafts and manual hand-over |
| **Reminders** | 8 drafts over the limit: 8 emails (reviewers and supervisor), no customer data; after a restart still 8 | Live test with `REVIEW_REMINDER_MINUTES=1` |

### Document reading

- 474 files became 498 documents: 13 scanned bundles split by page type (B/L + invoice + packing list).
- Text PDFs: 279, all read. Scans: 219 pages; 173 readable; 3 found turned (90° or 180°) and read upright; 36 needed
  enhancement, of which 33 stay unreadable (low resolution, grey, stamped) and are flagged "open the original",
  never guessed. 9 ID card copies withheld.
- 399 of 489 documents (excluding ID cards) linked to a job by job number, B/L, container, invoice or bundle.

### Customer messages (24 unseen, full pipeline: local model, cloud model, checks)

| Measure | Result |
| --- | --- |
| Draft or manual hand-over as expected | **23 / 24 (95.8 %)** |
| Manual hand-overs with the right reason | 9 / 9: injection (2, including a fake `</message>` tag), personal-data request, legal threat, another customer's shipment, no reference, two shipments, tracker remark only, no evidence |
| Unlinked chats | 2 / 2 got the safe "contact your account handler" template, no shipment detail |
| AI drafts passing every code check (sources exist, numbers from the evidence, no promise, no personal data, no case) | **13 / 13** |
| Drafts with sources | 100 % |
| Made-up causes or numbers shown to a reviewer | **0** (the checks would have replaced such a draft with the code-written one; none needed it in this run) |
| Time from message to draft | 56 s median (local intake about 48 s on a laptop CPU, cloud draft about 9 s) |

The one "error", M08 ("Is EX260051 delayed?"), was read as a status question and drafted: "The records show the
container gated in full at the port and a planned departure, but they don't confirm whether it was delayed. The team is
checking." That is honest and supported by the records; my label ("manual") was stricter than needed, so I count it as
an error but would accept the draft.

A wording fault seen while reading the drafts: the Malay D&D draft for IM260070 had every figure and party right, but
said Customs "is checking" the value in the present tense although the hold had ended. The reviewer must catch tense;
the pack states `ongoing: false`, and a later prompt version should insist on it. Another: a draft cited sources inline
as "(E4, E5)"; inline ids in brackets or parentheses are now removed before the reviewer sees the text.

### Local model versus cloud model for reading the message (`npm run compare-intake`)

The same 24 masked messages, read three ways on the same prompt (`intake_v1`): by the rules alone, by the local model
(qwen3.5:4b on Ollama, laptop CPU) with the rules, and by the cloud model (gpt-6-luna) with the rules. A model's flags
are OR-ed with the rules' flags, so a model can only add caution, never remove it.
Result file: `evaluation/results/intake_comparison.json`.

| Reader | Intent right | Flags exactly right | Flags missed | Median time | Cost for 24 |
| --- | --- | --- | --- | --- | --- |
| Rules only | **23 / 24 (95.8 %)** | 24 / 24 | 0 | under 0.1 s | USD 0 |
| Local model + rules | 21 / 24 (87.5 %) | 24 / 24 | 0 | 44.2 s | USD 0 |
| Cloud model + rules | **23 / 24 (95.8 %)** | 22 / 24 (2 extra, cautious) | 0 | 1.6 s | USD 0.0020 (8,935 tokens in, 2,251 out) |

What it shows:
- The safety decisions (instructions, personal-data requests, complaints or legal threats) do not depend on a model:
  the rules catch all of them, and neither model missed one. The cloud model added two flags the labels did not
  have; that sends two messages to a person, which costs time but is safe.
- The local model did not beat the rules on intent. Its three misses (M08, M21, M23) are all "is it late / why is it
  late" questions it read as plain status questions; the rules missed M21 and the cloud model M08. A status intent
  still builds the same evidence pack, so none of these changed the cause, the numbers or the decision to draft.
- The local model is about 27 times slower than the cloud model on this laptop, and it is most of the 56 s from
  message to draft.

Decision: I keep the local model for intake in this version. The masked message reaches the cloud model only when
a draft is written, so the messages that go straight to a person (9 of 24 here: injections, personal-data requests,
legal threats, other customers' shipments) are never sent to the cloud at all, and intake keeps working when the cloud
is down or the daily cost cap is reached. But the comparison says the local model is not earning its time: the rules
already make the safety decisions and are as accurate on intent. The improvement plan changes intake to "rules first,
local model only when the rules find no intent", which would have skipped the model on most of these messages.
Reading the masked message with the cloud model instead would be faster and as accurate, for about USD 0.00008 a
message, but would send every message, including the ones a person must handle, to the cloud.

The first run of the script priced the cloud calls at zero, because intake records every call as local (it is local
in the app). The script now prices them from the measured tokens; the cost above is that calculation.

## Error analysis: what failed, why, what I changed, what improved

The baseline run is `results/baseline_20261207T175019.json`. Every change below came from reading a failure, not
from tuning numbers blindly.

| # | What failed | Why | Change | Effect |
| --- | --- | --- | --- | --- |
| 1 | Search returned the wrong section for some questions, and 2 of 3 off-topic questions got an answer | Keyword matches were fused on equal terms with meaning, so a shared common word ("invoice", "customer") pulled unrelated sections up; the similarity threshold (0.45) was below the unrelated questions' scores | Meaning decides which extracts qualify (similarity ≥ 0.50, calibrated: right answers scored ≥ 0.549, unrelated ≤ 0.45); keywords only re-rank | hit@3 89.5 % → 96.2 %; no-match 1/3 → 3/4. On 8 fresh questions written afterwards: 8/8 |
| 2 | 7 export invoices (text PDFs) classified "other" | pdf.js joins words with double spaces ("COMMERCIAL  INVOICE"), which the rules did not expect | Collapse runs of spaces before classifying and extracting | Documents linked 382 → 399 |
| 3 | 3 export jobs blamed on the shipper (document mismatch) instead of the exporter | Customs' K2 query says "do not match the invoice", and the mismatch rule ran first | K2 rule first; mismatch rule needs the forwarder's own wording | Right cause and party; I had also labelled EX260087 from the wrong summary and corrected the label (noted in `cause_labels.json`) |
| 4 | Mismatch false positives: "2.3945 vs 2394.5 kg", "694 vs 10694", invoice quantities | A European decimal on a scan; an OCR-dropped digit; an invoice total is the sum of its lines, and OCR can miss a line | Read 1.234,5 style numbers; mark OCR-involved quantity, description and digit-slip differences "(uncertain): check the original" instead of asserting them | Precision 44 % → 67 % (the 2 remaining "false positives" are real >1 % weight differences on text PDFs that no email mentions) |
| 5 | Grey or turned scans read as "no words, 95 % confidence" | Tesseract reports high confidence on an empty result, so the rotation retry never ran | Judge by readable words (≥ 12), try the other orientations, then enhance the best one (local threshold) | 3 turned pages found and read; unreadable pages flagged instead of silently empty |
| 6 | "Similar cases" on a ticket were export cut-off cases for an import mismatch | A short query fell back to keywords | Each closed case is tagged with its cause from its "Cause found" section (17 fixed sentences); similar = same cause and direction, complete cases first | Exact and instant |
| 7 | The chatbot said "No matching procedure" to answerable questions, and failed ticket questions | 180 short case notes crowded the procedures out of a mixed search; ticket numbers listed as sources looked like unknown extract ids | Search procedures and cases separately (4 + 2); only P/C ids checked; prompt `chat_v2` (tickets as #12) | All three test questions answered with the right citations |
| 8 | AI drafts showed "[E8]" tags and ISO dates to the customer; one draft was rejected for "number not in the evidence: 522259" | The model cites inline; the pack used ISO dates; the model wrote a container number with spaces | Strip inline ids; send DD/MM/YYYY dates; accept the parts of a container number | Cleaner drafts; no false rejection |
| 9 | Leak test found 12 personal values in stored text: a haulier dispatcher's trading name in 5 email signatures, and 7 phone numbers or damaged names in OCR text | "<Name> Haulage" was treated as a company; OCR dropped "+" or a letter ("mma" for Emma) | Mail-header names are people unless plainly a company; OCR text gets a stricter pass (known name parts, labelled and spaced phone numbers) | 12 → **0** |
| 10 | Tracker shorthand ignored ("export permit pnd", "do hold carrier", "yard full") | Not in the remark rules | Added, with "late docs" matched before "next vsl" | Conflicts between a remark and the messages are now shown (e.g. IM260025) |
| 11 | Local model too slow while OCR used the CPU (77 s average, 8 of 13 timed out) | 4B model on a laptop CPU with a full context | Shorter context, capped answer, model kept loaded; the rules take over on timeout | About 50 s on a free CPU, all valid; never blocks a ticket |

### Errors that remain (and when not to trust the answer)

- **Off-topic but close questions:** "What is the airfreight rate per kilo?" still returns the sea-freight tariff
  (similarity 0.545). The chatbot's answer then quotes TAR-01, which is about sea freight; a reader can see that, but
  the search did not refuse.
- **Malay question on HS documents** (R06) finds SOP-IMP-01 section 6.1 instead of section 4 (both in the right SOP).
- **33 scans are unreadable** after enhancement (about 15 % of scanned pages). Their fields are not used; the answer
  says to open the original.
- **Mismatch recall is limited by the documents in the store:** IM260005 has no invoice or packing list, and EX260088's
  values come from scans (marked uncertain).
- **EX260094 storage** cannot be calculated: the next sailing is not in any message.
- The cause labels are my own, read from the same masked evidence the system uses; a second reader would make the test
  stronger.
