-- Only after independent authenticated private-history inspection. This script does NOT retrieve evidence.
\set ON_ERROR_STOP on
BEGIN;
WITH reconciled AS (
 UPDATE site_telegram_outbox SET state='sent', fence=NULL, reason='reconciled_accepted',
   reconciliation=:'evidence', updated_at=now(),due_at=now(),
   enrichment=CASE WHEN payload ? 'detail' THEN 'pending' END,
   receipt=jsonb_build_object('bot_id',:'bot'::bigint,'chat_id',:'chat'::bigint,'topic_id',:'topic'::int,
     'method',:'method'::text,'message_id',:'message_id'::bigint)
 WHERE event_key=:'key' AND state='unknown' AND dispatched_at IS NOT NULL
   AND :'bot'='9189334753' AND :'chat'='5303154438' AND :'message_id'::bigint>0
   AND payload->>'topic'=:'topic' AND payload->>'method'=:'method' AND dispatch_hash=:'digest'
   AND :'digest' ~ '^[0-9a-f]{64}$' AND length(trim(:'evidence')) BETWEEN 6 AND 256
 RETURNING event_key
) SELECT count(*)=1 AS applied FROM reconciled \gset
\if :applied
COMMIT;
\else
ROLLBACK;
\echo 'Refused: evidence mismatch, row not unknown, or already reconciled.'
DO $$ BEGIN RAISE EXCEPTION 'Reconciliation refused'; END $$;
\endif
