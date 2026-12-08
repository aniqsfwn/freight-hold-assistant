# Your own Telegram bot, with made-up data only

The simulator stands in for Telegram during development. To show the same code working on the real Telegram, run it
with your own bot and this **made-up** data set: two invented customers, three invented jobs, their emails, tracker
rows, tariff and four short invented procedures. Nothing in it comes from the project data, so it is safe to send
through Telegram's servers abroad. It lives in its own database (`src/.data/demo.sqlite`); the project database is
not touched.

| Made-up job | Customer | What the system finds |
| --- | --- | --- |
| IM990001 | Demo Rambutan Foods (P9901) | Customs query on the declared value; 12 days of D&D, RM 1,700, all on the consignee |
| IM990002 | Demo Rambutan Foods (P9901) | Vessel delayed by the carrier; revised ETA 26/11/2026; no D&D |
| EX990001 | Demo Cempedak Exports (P9902) | Rolled by the carrier to the sailing of 24/11/2026 |

## 1. Create the bot (BotFather)

1. Open Telegram on your phone, or Telegram Web (log in with the QR code: phone app → Settings → Devices → Link
   Desktop Device).
2. Search for **@BotFather** (it has the blue tick) and send `/newbot`.
3. Give the bot a name (for example "Selat Bestari Demo") and a username that ends in `bot` (for example
   `selatbestari_demo_bot`).
4. BotFather replies with the **bot token**. Treat it like a password: anyone with it controls the bot. Put it only in
   `.env` as `TELEGRAM_BOT_TOKEN=...`; `.env` is never committed, and the server never logs the token.

## 2. Load the made-up data and start

From `src/`:

```powershell
npm run demo:setup
```

```powershell
$env:STAFF_PASSWORD = "<a password of 12+ characters>"; npm run demo:create-user -- admin@demo.invalid admin "Demo Admin"
```

```powershell
$env:STAFF_PASSWORD = "<another password>"; npm run demo:create-user -- ops@demo.invalid ops "Demo Ops"
```

```powershell
npm run build; npm run demo:start
```

`demo/demo.env` points the server at `https://api.telegram.org`, the demo database and the made-up files; the token
and everything else still come from `.env`. Stop the normal server first: two servers must not poll the same bot.
At start the server calls `getMe`; `http://127.0.0.1:3100/api/health` then shows `"telegram": "connected"`. A wrong
token shows `"failed"`, and the log says what to check.

## 3. Show it working

1. In Telegram, open your bot and press **Start**. `/start` makes no ticket; your chat now appears on the
   Administration page under chats waiting to be linked.
2. Send any question, for example `IM990001 status?`. Because the chat is not linked yet, the draft is the safe reply:
   no shipment details, only your own chat id to give to your account handler.
3. As the admin, link your chat id to **P9901** (Demo Rambutan Foods) on the Administration page.
4. Ask `Kenapa caj D&D untuk IM990001 tinggi? Salah siapa?` As the operations user, open the ticket: the draft cites
   the made-up customs email, the code-calculated D&D (12 days, RM 1,700, consignee) and the made-up procedure. Approve
   it; the reply arrives in your Telegram chat once.
5. Hard cases: ask about `EX990001` (another customer's job: manual reply, no details), or send a photo (not stored;
   a person asks you to type the question).

Long polling is on for the real Telegram (`TELEGRAM_WAIT_SECONDS`, 25 by default), so replies arrive as soon as they
are approved, without asking Telegram every two seconds.

`npm run demo:data` rewrites the made-up files (`demo/exports`, `demo/company_files`, not committed); the generator is
`src/scripts/make-demo-data.ts`.
