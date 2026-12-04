# Website Telegram outbox: activation, verification and recovery

**Default is legacy delivery.** The migration is additive and has no trigger, backfill, timer or send. Setting `CARTOONOVA_SITE_TELEGRAM_OUTBOX=1` on a writer switches its Telegram branch exclusively; never run a second event scanner or replay old orders. The new timer consumes only committed outbox rows. Discord keeps its existing independent transport. Nothing in this consumer sends customer mail, changes an order, calls an LLM before first delivery or orders a print.

## Scope and durable identity

| Source | Identity and boundary |
|---|---|
| Paid order (Stripe/success page) | `paid:<full-order-id>`; winning payment, confirmation email intent and Telegram intent in one transaction. |
| Post-payment photos | First deposit under the original row lock: `photos:<full-order-id>:<occurrence-uuid>`; unchanged/reordered/removed photos do not make another alert. A new first deposit after removal has its own occurrence. Atelier stays separate. |
| Validation / retouch / changed answer | `response:<full-order-id>:<invitation-and-response-fingerprint>` from the committed response; previous state read under the same lock. No recreation from the latest order on retry. Physical print intent stores only order ID + version, reloads **before and after** image preparation, cancels stale cards, uses the newest shipping address, sends one downloadable `sendPhoto` with the existing caption, never a fallback text. |
| Gift sales/awards, reviews, missing-photos marker, signed Resend bounce/complaint/delay | Gift key, inserted review ID, full order ID, or Svix ID: intent committed with source record/claim, before ancillary work. Resend's existing customer-email path is unchanged. |
| Missing paid order, refund, dispute | PaymentIntent, Stripe event, dispute ID respectively. Duplicate source delivery reuses the existing row; DB admission failure is surfaced so the source can retry. |
| SEO, retouch reminders, daily order recap, server incidents, other `alerteDiscord` callers | Existing safe title/topic allowlist. Scheduled reports use their UTC scheduled window; unkeyed operational signals receive distinct UUIDs, not hashes of display text. The separate `scripts/veille-taches.mts` also uses this helper; if enabled for that runner, update its checkout/config separately. |

The site's chat/contact notification queue, private support/chat/email relays, printer-mail workers, pinned dashboard, and independent external monitoring scripts are **not** drained by this service. No changes to their timer, database, deployment or deliveries are needed.

## Parent-only rollout (from the integrated, verified SHA)

1. Confirm the actual site alias/SHA, VPS identity and target PostgreSQL database/role. Use an approved `PGSERVICE`/`.pgpass` or local owner session; never put a password or DB URI on a command line. Apply as the app table owner (or separately grant the app role `SELECT,INSERT,UPDATE`), once:

   ```sh
   psql -X -v ON_ERROR_STOP=1 -f migrations/20261204_site_telegram.sql
   psql -X -c '\d+ site_telegram_outbox'
   psql -X -c 'SELECT state,count(*) FROM site_telegram_outbox GROUP BY state'
   ```

   An unexpected existing table/nonempty queue requires inspection, not truncation. Back up the table with the normal restricted database backups. Do not delete keys/tombstones or unknowns during cutover.
2. Publish this version to production **without** setting the producer flag. Retain the existing Telegram token, chat `5303154438`, independently pinned bot `9189334753`, topic `28206` for orders/print; settings `28210`, general `28204`. Retain storage configuration and Discord webhook. Add a new random **production-only** `SITE_TELEGRAM_DRAIN_SECRET` via the secret manager. Do not reuse a webhook token, support secret, or customer credential. Do not point previews at production writers. Confirm the alias serves that SHA.
3. On the authorized VPS, prepare the **dedicated** timer (do not replace any other units):

   ```sh
   sudo install -d -m 0755 /usr/local/lib/cartoonova-site-telegram
   sudo install -m 0644 ops/site-telegram/tick.py /usr/local/lib/cartoonova-site-telegram/
   sudo install -d -m 0700 /etc/cartoonova-site-telegram
   # Vault provisioning: write the same secret (only the value) to
   # /etc/cartoonova-site-telegram/site-telegram-drain, owner root, mode 0600.
   sudo install -m 0644 ops/site-telegram/cartoonova-site-telegram.{service,timer} /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo env CREDENTIALS_DIRECTORY=/etc/cartoonova-site-telegram /usr/bin/python3 -IB /usr/local/lib/cartoonova-site-telegram/tick.py --probe
   ```

   Probe is a GET: authenticates, exercises the DB, Telegram `getMe`/private `getChat`, and returns counts; it does **not** send a test or prove topic delivery. Do not switch producers on a failed probe. The VPS needs only this HTTP credential, not a Telegram bot or database password.
4. Before switching production writers, enable the timer, observe **two automatic successful empty sweeps**, and wire its failing service / missing ticks into existing independent infrastructure monitoring (not this Telegram queue):

   ```sh
   sudo systemctl enable --now cartoonova-site-telegram.timer
   systemctl list-timers cartoonova-site-telegram.timer
   systemctl show cartoonova-site-telegram.service -p Result -p ExecMainStatus -p ExecMainExitTimestamp
   journalctl -u cartoonova-site-telegram.service --since '5 minutes ago' --no-pager
   ```

   Timer polls 15 seconds after the previous invocation finishes. `503`/exit 1 means unavailable, retrying, unknown or overdue; it does not stop the next tick. A stopped timer cannot monitor itself. Verify functionality on fixtures locally; do not inject real or synthetic orders into production.
5. Set `CARTOONOVA_SITE_TELEGRAM_OUTBOX=1` and redeploy **the same SHA**, verify the production alias and readiness again. Never mirror incoming webhooks to both deployments. No manual direct send if insertion/dispatch appears slow. For a natural new event, check the source version and full `event_key`, target, method and message ID, not just a green tick. Independently inspect the existing private topic if available. Confirm the independent Discord event without copying private fields. A receipt proves provider acceptance, not phone display/read. No historical order is notified simply by activating.
6. To roll back **producers**, redeploy this same compatible version with the flag unset. Keep the table, timer and authenticated drain endpoint available for already-created rows (do not downgrade the endpoint away with pending work). Coordinate upstream webhook replay: do not forward/replay an event already accepted by either generation. An old binary cannot deduplicate against the new ledger. Stop only this timer if needed for containment; inline sending must also be addressed for a full stop. Never use a table purge to roll back.

## Inspection and reconciliation

```sql
SELECT event_key,state,attempts,created_at,dispatched_at,due_at,reason,receipt,enrichment
FROM site_telegram_outbox WHERE state NOT IN ('sent','cancelled') OR enrichment='unknown'
ORDER BY created_at;
SELECT event_key,state,receipt,updated_at FROM site_telegram_outbox WHERE event_key=:'key';
```

The business producer promptly attempts committed rows. `pending` is never capped; explicit provider 4xx rejection, failed identity/storage/config checks and provable connection establishment failures become due 10 minutes later. `preparing` leases are reclaimable because no send has started. A committed, fenced `sending` marker precedes the remote call; expired dispatch, lost response, abrupt restart after dispatch, 5xx or a mismatching receipt is **unknown**, not retryable. The visible text/caption SHA-256 and dispatch timestamp are persisted before issuance. Exact success requires expected bot, private chat, topic, positive message ID and message/media shape. First retouch alert needs no model; later translation can only edit the accepted message, not send a new one. Source version changes skip that edit.

For an unknown, inspect the original event, last attempt window, and **authenticated private chat history or an independently captured provider receipt**. Match sender bot, private chat, topic, method, timestamp, original content (including artwork for a photo), and actual `message_id`. For visible text/caption calculate SHA-256 of its UTF-8 bytes, no added newline, markup or trimming. Do not export PII into logs or tickets. A timeout, a missing DB receipt, `getChat`, `getUpdates`, or not spotting a message is **not** evidence of non-delivery. If two equally plausible matches exist or history is inaccessible, leave unknown and escalate via an independent channel.

After genuinely verifying acceptance, use the restricted operator DB session, populate variables **from the independent evidence**, and run:

```sh
psql -X -v key="$EVENT_KEY" -v bot="$VERIFIED_BOT" -v chat="$VERIFIED_CHAT" -v topic="$VERIFIED_TOPIC" \
  -v method="$VERIFIED_METHOD" -v message_id="$VERIFIED_MESSAGE_ID" -v digest="$VERIFIED_VISIBLE_TEXT_SHA256" \
  -v evidence="$PRIVATE_AUDIT_HANDLE" -f ops/site-telegram/reconcile-accepted.sql
```

This changes only one matching unknown to sent, never dispatches, refuses duplicate receipts, and must be read back. There is intentionally **no blind release/retry command**. If the provider independently establishes that a specific uncertain attempt was never accepted, require a reviewed incident-specific correction with the evidence reference and original key; otherwise preserve the hold indefinitely. For an ambiguous edit, inspect the already-known message ID, never re-send the original alert.

A DB outage before an event can be admitted cannot be repaired by a Telegram transport retry. Atomic business writers roll back rather than acknowledging a missing intent. For operational webhook/cron admission failure, use its original upstream retry; ephemeral server-failure notices also retain the existing independent Discord/log path. Monitor `[site-telegram] producer admission failed` even when queue counts are zero.
