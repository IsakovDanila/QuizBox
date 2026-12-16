-- Existing games keep NULL: their actual start time was not recorded.
ALTER TABLE game_sessions ADD COLUMN started_at TEXT;
