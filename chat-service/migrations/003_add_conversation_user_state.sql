CREATE TABLE IF NOT EXISTS conversation_user_state (
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL,
  hidden_at       TIMESTAMPTZ,
  cleared_at      TIMESTAMPTZ,
  PRIMARY KEY (conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS conversation_user_state_user_idx
  ON conversation_user_state (user_id, conversation_id);
