ALTER TABLE participants ADD COLUMN token_hash TEXT;

CREATE UNIQUE INDEX uq_participants_token_hash
    ON participants (token_hash) WHERE token_hash IS NOT NULL;
