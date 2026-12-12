-- Digital companion only. The primary remains the sole print/BAT asset.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS second_image_url text;
