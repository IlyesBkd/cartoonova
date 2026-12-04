-- Snapshot only a boolean; do not expose a printer's reference.
ALTER TABLE public.retouch_telegram_intents ADD COLUMN IF NOT EXISTS printer_ordered boolean NOT NULL DEFAULT false;
