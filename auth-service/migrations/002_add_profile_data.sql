ALTER TABLE users
  ADD COLUMN IF NOT EXISTS avatar_filename VARCHAR(255),
  ADD COLUMN IF NOT EXISTS avatar_mime VARCHAR(64),
  ADD COLUMN IF NOT EXISTS avatar_size INTEGER;

CREATE INDEX IF NOT EXISTS users_avatar_idx
  ON users (id) WHERE avatar_filename IS NOT NULL;
