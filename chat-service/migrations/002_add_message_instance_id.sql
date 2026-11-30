-- Identifica a réplica do chat-service que processou/persistiu cada mensagem (evidência de balanceamento).
ALTER TABLE messages ADD COLUMN IF NOT EXISTS instance_id VARCHAR(64);
