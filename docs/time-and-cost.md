# Time saved and cost estimate

## Time saved: one "why is my container held?" or D&D question

**Before** is an estimate of today's manual work by an operations executive who knows the systems, based on the
sources they must open (job system, mailbox, customs portal, scanned documents, Excel tracker) and the number of messages per job in the exports. **After** is
measured on the prototype (seconds from the evaluation run and the load test) plus the reviewer's own reading time,
which is an estimate. Assumptions are listed under the table.

| Step | Before (minutes) | After (minutes) |
| --- | --- | --- |
| Read the customer's message, work out which job it is (job, B/L or container in any format) | 2 | 0 (code; part of intake) |
| Open the job system: status, containers, dates | 3 | 0 |
| Search the mailbox for the job's carrier, customs, haulier and customer emails (about 5 per job, plus notices by vessel or terminal) | 10 | 0 |
| Check the customs portal and permit status | 4 | 0 |
| Open the scanned documents, compare B/L, invoice and packing list | 6 | 0 |
| Read the Excel tracker remarks | 2 | 0 |
| For D&D: free time, tiers, days per container, split by cause and party | 8 | 0 (code, under 1 second) |
| Find the right procedure section for what to tell the customer | 4 | 0 |
| Write the reply | 5 | 0 (draft ready in about 1 minute, measured below) |
| **Review the draft against its sources, edit, approve** | 0 | 3 |
| Supervisor check on a D&D attribution (one in three questions) | 2 | 1 |
| **Total** | **46** | **4** |

**Time saved: 42 minutes per question (91 %).**

Measured on the prototype (see [evaluation.md](evaluation.md)):
- shipment lookup (cause, timeline, evidence, D&D, mismatches): 132 ms median, 433 ms at the 97.5th percentile, with 20 staff
  looking up at once (`evaluation/results/capacity_unlimited.json`);
- message to draft ready: 56 s median over the 13 drafted evaluation messages (the local model reading the message on
  a laptop CPU takes about 48 s of it; the cloud draft about 9 s);
- the reviewer's 3 minutes are my estimate for reading a 100-word draft with 5–8 sources and opening one or two.

Assumptions: the executive already knows the job system, portal and mailbox; one question concerns one job; 1 in 3
questions is about D&D; the "before" minutes exclude waiting for colleagues, which happens often and which
would make the saving larger. At the volume below (50 messages a day) the saving is about 35 staff-hours a day, or
4–5 executives' time.

## Cost per run

**Model and price:** `gpt-6-luna` (OpenAI), standard tier, USD 0.10 per 1M input tokens and USD 0.50 per 1M output
tokens; cached input USD 0.01 per 1M; Batch at half price. Source: [OpenAI API pricing](https://developers.openai.com/api/docs/pricing)
and the [GPT-6 Luna model page](https://developers.openai.com/api/docs/models/gpt-6-luna), checked 8 December 2026.
The local models (qwen3.5:4b for intake, bge-m3 for embeddings, both on Ollama) cost nothing per call; they run on
the company's own computer.

**Measured tokens (evaluation run and live use, `ai_calls`):**

| Call | Where it runs | Calls measured | Tokens in (avg) | Tokens out (avg) | Cost per call |
| --- | --- | --- | --- | --- | --- |
| Read the customer message (intake) | Local, qwen3.5:4b | 24 | 381 | 59 | USD 0 |
| Draft a reply (evidence pack in, JSON draft out) | Cloud, gpt-6-luna | 13 | 1,542 | 980 | **USD 0.00064** (1,542 × 0.10 + 980 × 0.50, per 1M) |
| Staff chatbot answer | Cloud, gpt-6-luna | 7 | 790 | 172 | **USD 0.000165** |
| Embedding a question or chunk | Local, bge-m3 | every search | – | – | USD 0 |

Output tokens include the model's own reasoning tokens, which is why a 100-word draft costs about 980 of them.

**Per customer message:** USD 0.00064 when a draft is written. Only 13 of the 24 evaluation messages needed one; the
others went to a person or to the unlinked-chat template without any cloud call, so the **average is USD 0.00035
per customer message** (13 × 0.000645 / 24, as measured). **Per chatbot question:** USD 0.000165.

**Expected volume (my assumption, stated):** the exports show about 100 jobs in 24 weeks for this branch and about 4
customer chases a week by email; moving questions to Telegram and adding sales staff usually raises that several
times. I size for **50 customer messages and 30 staff chatbot questions a day** (with room for 10× growth).

| Volume | Customer messages | Chatbot questions | Cost per day | Per month (22 working days) |
| --- | --- | --- | --- | --- |
| Expected | 50 × USD 0.00035 = 0.0175 | 30 × USD 0.000165 = 0.0050 | **USD 0.023** | **USD 0.50** |
| 10× growth | 500 | 300 | USD 0.23 | USD 5.00 |

The cloud model is not the cost that matters: the local models need a computer that is on all day (a small office
server or a desktop with more cores, about RM 4,000–6,000 once, or a GPU for faster intake), and the staff time
saved above is worth far more than either.

**How the cost is kept down:** the evidence pack is built by code and kept to the facts needed (about 1,500 tokens);
the AI is skipped entirely when code decides on a manual reply (instructions, personal data, no evidence) or for
unlinked chats; intake and embeddings run locally; a daily cost cap (`DAILY_COST_CAP_USD`) falls back to code-written
drafts; repeated context (the system prompt) is cacheable at USD 0.01 per 1M; overnight re-drafting could use Batch
at half price.
