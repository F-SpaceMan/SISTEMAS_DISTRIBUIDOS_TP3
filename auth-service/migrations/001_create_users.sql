CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username      VARCHAR(30)  NOT NULL CHECK (char_length(username) >= 3),
  email         VARCHAR(254) NOT NULL,
  password_hash VARCHAR(100) NOT NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Unicidade case-insensitive (também serve às buscas por username/e-mail no login).
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_uidx ON users (LOWER(username));
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uidx    ON users (LOWER(email));

-- Busca por prefixo (GET /users?q=) e listagem ordenada.
CREATE INDEX IF NOT EXISTS users_username_prefix_idx ON users (LOWER(username) text_pattern_ops);
