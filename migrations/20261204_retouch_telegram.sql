BEGIN;
SET LOCAL lock_timeout = '3s';
-- New intents only. No backfill or trigger on the order/history tables.
CREATE TABLE IF NOT EXISTS public.retouch_telegram_intents (
  retouch_id integer PRIMARY KEY, -- logical event identity; do not restrict business-row deletion
  order_ref text NOT NULL CHECK (order_ref ~ '^[0-9a-f]{8}$'),
  original_note text,
  previous_status text,
  photo_count integer NOT NULL CHECK (photo_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.retouch_telegram_intents FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.reject_retouch_intent_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'retouch intent is immutable';
END;
$$;
CREATE OR REPLACE TRIGGER retouch_intent_immutable BEFORE UPDATE ON public.retouch_telegram_intents
FOR EACH ROW EXECUTE FUNCTION public.reject_retouch_intent_update();
COMMIT;
