-- Public attachment shares hide their source location unless explicitly enabled.
ALTER TABLE asset_shares ADD COLUMN show_location INTEGER NOT NULL DEFAULT 0 CHECK (show_location IN (0, 1));
