# Improvement plan

My own view of what should come next, for the prototype and for the way the company works.

## Weak or missing in the prototype

- **Email classification is rule-based.** It covers all 575 messages because the senders use fixed wording. A new
  carrier, a new template or a free-written email ("box still stuck, kastam ask again") falls through as
  "unclassified". Next: keep the rules, and send the unclassified remainder (masked) to the local model for a
  suggested cause that a person confirms before it counts as evidence.
- **Poor scans.** 33 of 219 scanned pages (15 %; 7 % of all documents) are low-resolution, grey or stamped and stay unreadable after rotation and
  enhancement; their fields are not trusted and staff are told to open the original. Next: ask carriers and customers
  for text PDFs, and try a better local OCR model (a layout-aware one) on those pages only.
- **One server, one SQLite file.** Fine for one office and the load tested here; not for several branches. Next:
  PostgreSQL, the rate limits in Redis, the worker as a separate service, a scheduled backup with a restore test.
- **The local model is slow on a laptop CPU** (44 s median per message) **and, on the test set, no more accurate than
  the rules** (87.5 % against 95.8 % intent; see the comparison in [evaluation.md](evaluation.md)). Next: rules first,
  and the local model only when the rules find no intent; a small GPU or a server with more cores for the rest.
- **D&D rules for several holds** follow POL-01 2.2 literally with an order I had to assume (assumption 4 in
  [design.md](design.md)). Finance should confirm the order, or POL-01 should say it.
- **Not built:** Malay-language staff screens, a customer self-service status page, two-step sign-in, sending a reply
  by email when the customer prefers it, and an automatic re-import when new exports arrive.

## The company's way of working: record the cause once, with less personal data

The tool can only find what someone wrote down. Today the cause of a hold is scattered across emails, an Excel
remark ("delay - pls chase") and people's memory, while the job system keeps only a status code.

1. **A cause code with the status.** When a job goes on hold, the executive picks a cause from the POL-01 list (HS
   query, valuation, permit, duty, D/O, mismatch, congestion, consignee, haulier, cut-off, VGM, K2, roll, empty) with a
   start date, and closes it with an end date. That one change makes the cause, the timeline and the D&D split exact,
   and replaces most of the email reading.
2. **Structured carrier and customs data.** Ask carriers for D&D invoices and notices by EDI or a CSV export, and use
   the customs portal's status download, instead of PDF attachments and screenshots.
3. **Less personal data in the first place.** Stop copying customer contact names and phone numbers into the tracker;
   stop scanning ID card copies into the shipment folder (keep them, if needed at all, in a restricted KYC store);
   send documents as text PDFs; use role mailboxes (ops@, docs@) instead of personal ones in signatures.
4. **Retire the Excel tracker** once cause codes are in the job system: it duplicates the system with free text.

## Plan

| When | What | Effort and cost | Who changes | Risk |
| --- | --- | --- | --- | --- |
| Month 1 | Pilot with 3 operations executives and 5 customers on Telegram; daily review of drafts; finance confirms the D&D rules | 2–3 days of set-up and training; AI cost about USD 1 a month at pilot volume | Ops team, finance | Staff approve drafts without reading the sources: the supervisor samples 10 a week |
| Months 2–3 | Cause codes in the job system (or a small form beside it); retire the tracker remarks; ask the 4 carriers for CSV D&D invoices | Change to the job system by its vendor, about 2–4 weeks; carrier requests are free but slow | Ops executives (one extra field), the vendor, carriers | The vendor's priorities; carriers that keep sending PDFs |
| Months 3–4 | All customers; PostgreSQL and a separate worker; scheduled backups; DPO review of this privacy note and a TIA sign-off | About 3 weeks of developer time; hosting about USD 30–50 a month | IT, DPO | Customers who keep using WhatsApp: offer the same bot flow there later |
| Months 5–6 | Self-service status page for linked customers; email channel; KYC store for ID copies | About 4 weeks | Customer service, compliance | More customer-facing surface to secure |

What comes first and why: the pilot, because it shows whether staff trust the drafts and how much time is really
saved, before anyone changes the job system. Cause codes come second because they remove the biggest source of
wrong answers (guessing the cause from scattered messages) and they cost the executives seconds per job.
