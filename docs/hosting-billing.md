# Paid hosting: buy, get a key, cancel

MemIndex the software is free. Managed hosting is the paid product: someone
buys it, and gets a team on a MemIndex server, an API key, and an email telling
them how to connect.

**This is built and tested in LemonSqueezy test mode only, and it is OFF.**
Nothing here sells anything until Michael says so. With the switch unset, the
purchase address answers "not found" and nothing is created.

## What happens

1. **Someone buys.** LemonSqueezy sends a signed message (a webhook) to
   `POST /v1/webhooks/lemonsqueezy` on the server.
2. **The server checks the signature.** It must match the signing secret, over
   the exact bytes LemonSqueezy sent. Anything unsigned or wrongly signed gets
   a 401 and changes nothing.
3. **The server makes the account.** One team, one project called `default`
   (its id goes in the email, because the search tools ask for it),
   and one API key that can save and search (`memories:read`, `memories:write`).
   Only the key's hash is stored, the same as every other key.
4. **The server emails the buyer** the key, the Claude Code and Codex connect
   steps (the same ones as in [server.md](server.md)), what happens if they
   cancel, and how to delete everything at once.
5. **Nothing is created unless the email goes.** The key exists only in that
   email. If the mail can't be sent (no mail account set up, or Resend is
   down) the server makes nothing and answers 503; LemonSqueezy tries again
   later and the retry starts clean. The log says "mail is not configured" and
   never prints the key.

If LemonSqueezy delivers the same message twice (it does retry), the second
one is recognised and does nothing: one team, one key, one email. If messages
arrive out of order, each is compared with the time of the newest one already
applied, and an older one is ignored (a late "cancelled" cannot undo a newer
"resumed").

## Cancelling

| LemonSqueezy event | What the server does |
|---|---|
| `subscription_created` | Notes the subscription against the order. |
| `subscription_cancelled` | Records the end date. **The key keeps working** until LemonSqueezy sends the expiry: the buyer has paid for the period. |
| `subscription_resumed` / `subscription_unpaused` | Cancels the cancellation. |
| `subscription_expired` | **Ends the service now:** every key for the team is revoked, so the very next request with it is refused. A key created at the same moment is revoked too (a database rule makes sure of it). The data is kept, and a deletion date 30 days out is recorded. |
| `order_refunded` | A full refund ends the service like an expiry. A partial refund does nothing. |
| anything else | Acknowledged, no action. |

**After 30 days the data is deleted.** A check runs when the server starts and
then every hour (`HostingSweeper`, started only when billing is on) and deletes
every team whose date has passed: its projects, keys, memories, events, jobs,
usage and audit entries. A small record stays, saying the account was deleted
and when, with the buyer's email address blanked.

**The buyer can delete at once.** With their own team-wide key:

```sh
curl -X POST https://memory.example.com/v1/account/delete \
  -H "Authorization: Bearer <their key>" \
  -H "Content-Type: application/json" \
  -d '{"confirm": "<their team id>"}'
```

The team id is in their welcome email. It cannot be undone. It needs a key for
the whole team that can write (not a one-project key, not a read-only key), and
the body must name the key's own team, so no other customer's key can do it and
a stray call cannot. After a subscription ends the keys are revoked, but the
buyer's old key still works on this one route (and only this one) so they can
delete what is being kept for them; a key they revoked themselves does not
come back. This route works whether or not billing is on, because anyone
running a server may want to erase a team. Deleting does not cancel the
subscription at LemonSqueezy; the buyer does that themselves.

## The switch and the settings

| Setting | What it does |
|---|---|
| `MEMINDEX_HOSTING_BILLING` | Unset = off. `test` = on, test mode. `live` is refused unless the next one is also set. Any other value stops the server starting. |
| `MEMINDEX_HOSTING_BILLING_LIVE_CONFIRMED` | Must be exactly `yes` to allow `live`. Do not set it until Michael says selling is on. |
| `MEMINDEX_LEMONSQUEEZY_WEBHOOK_SECRET` | The signing secret from the LemonSqueezy webhook. Required when on. With none, every delivery is refused. |
| `MEMINDEX_LEMONSQUEEZY_VARIANT_IDS` | Comma-separated variant ids of the hosting product. Purchases of any other product in the same store are ignored. Required when on. |
| `MEMINDEX_PUBLIC_URL` | The server's public address, used in the email. Required when on. |
| `MEMINDEX_RESEND_API_KEY`, `MEMINDEX_MAIL_FROM` | The Resend account and the "from" address (for example `MemIndex <hello@your-domain>`). Without both, mail is "not configured" and purchases wait (503). |
| `MEMINDEX_HOSTING_RETENTION_DAYS` | Days to keep data after cancellation. Default 30. |

A test-mode server refuses live payloads and a live server refuses test ones
(400, logged), so a mix-up cannot make real accounts from test purchases or the
reverse. If the settings are wrong, the server refuses to start rather than
quietly running with hosting off.

Never put a real secret in the repository. The tests make their own.

## Trying it in LemonSqueezy test mode

1. In LemonSqueezy, turn on **Test mode** (top of the dashboard). Make a test
   product with a subscription variant. Note the variant id.
2. In Settings > Webhooks (test mode), add a webhook pointing at
   `https://<your server>/v1/webhooks/lemonsqueezy`. Choose a signing secret.
   Tick `order_created`, `order_refunded`, `subscription_created`,
   `subscription_cancelled`, `subscription_resumed`, `subscription_unpaused`
   and `subscription_expired`.
3. Start the server with `MEMINDEX_HOSTING_BILLING=test`, the secret, the
   variant id, `MEMINDEX_PUBLIC_URL`, and a Resend key and from address.
4. Buy the test product with LemonSqueezy's test card `4242 4242 4242 4242`.
   The key arrives by email. Connect a client with it.
5. In LemonSqueezy, cancel the test subscription: the key still works. When
   the subscription reaches its end date LemonSqueezy sends the expiry, and the
   next request with the key is refused. (To check without waiting, post a
   signed `subscription_expired` test payload; the test file shows the shape.)

## Before it can go live (Michael's calls)

- The company has to exist first (selling needs it).
- The price, and the real LemonSqueezy store, product and variant.
- A Resend account and a sending domain for `MEMINDEX_MAIL_FROM`.
- Then, and only then, `MEMINDEX_HOSTING_BILLING=live` and
  `MEMINDEX_HOSTING_BILLING_LIVE_CONFIRMED=yes`, with the live secret and
  variant ids.

## Known limits

- The key is in one email and nowhere else (only its hash is stored). If the
  buyer loses it, an operator makes a new one with
  `server api-key create --team <team id> --project <project id>`.
- If Resend accepts the email but the database then fails to save, the buyer
  holds a key that does not exist; LemonSqueezy's retry makes a fresh team and
  sends a second email with a working key.
- Someone who cancels and later buys again gets a new, empty team. Bringing an
  old team back is not built.
- Deleting does not stop billing at LemonSqueezy.

## How it is tested

- `tests/server/hosting/config-and-mail.test.ts`: the switch, the signature
  check, the mailer.
- `tests/server/hosting/webhook-route.test.ts`: the route over HTTP with a
  store that fails the test if touched, so a bad signature or a switched-off
  server provably does nothing.
- `tests/server/hosting/hosting-billing.test.ts`: purchase, duplicates,
  cancel and expiry (key refused on the next request), the 30-day sweep with a
  fake clock, delete-now. Needs Postgres (`MEMINDEX_TEST_POSTGRES_URL`).
- `tests/server/tenant-isolation.test.ts`: the webhook is on the reviewed
  public list with a reason and rejects bad signatures; delete-now refuses
  every cross-customer call.
