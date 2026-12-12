BEGIN;
CREATE TABLE IF NOT EXISTS site_telegram_outbox (
 event_key text PRIMARY KEY, payload jsonb NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','preparing','sending','unknown','cancelled','sent')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 due_at timestamptz NOT NULL DEFAULT now(), attempts bigint NOT NULL DEFAULT 0,
 enrichment text CHECK(enrichment IN ('pending','preparing','editing','unknown','stale','edited')),
 dispatched_at timestamptz, dispatch_hash text,
 fence uuid, receipt jsonb, reason text, reconciliation text,
 CHECK ((state='sent')=(receipt IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS site_telegram_due ON site_telegram_outbox(due_at) WHERE state IN ('pending','preparing','sending');
CREATE UNIQUE INDEX IF NOT EXISTS site_telegram_receipt ON site_telegram_outbox ((receipt->>'chat_id'),(receipt->>'message_id')) WHERE receipt IS NOT NULL;
CREATE INDEX IF NOT EXISTS site_telegram_enrich ON site_telegram_outbox(due_at) WHERE enrichment IN ('pending','preparing','editing');
REVOKE ALL ON site_telegram_outbox FROM PUBLIC;
COMMIT;