ALTER TABLE questions
ADD COLUMN explanation TEXT NOT NULL DEFAULT ''
CHECK (length(explanation) <= 2000);
