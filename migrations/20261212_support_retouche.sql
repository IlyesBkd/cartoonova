-- Build fixtures without the native history have no support conversions.
DO $$ BEGIN
 IF to_regclass('retouches') IS NOT NULL AND to_regclass('support_messages') IS NOT NULL THEN
   ALTER TABLE retouches ADD COLUMN IF NOT EXISTS support_message_id integer REFERENCES support_messages(id) ON DELETE SET NULL;
   ALTER TABLE retouches ADD COLUMN IF NOT EXISTS support_channel text CHECK (support_channel IN ('email','chat','contact'));
   CREATE UNIQUE INDEX IF NOT EXISTS retouches_unique_support ON retouches(support_message_id) WHERE support_message_id IS NOT NULL;
 END IF;
END $$;
