CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  avatar TEXT,
  google_id TEXT UNIQUE,
  slack_token TEXT
);

CREATE TABLE IF NOT EXISTS senders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(user_id, email)
);

CREATE TABLE IF NOT EXISTS emails (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  sender_id UUID REFERENCES senders(id),
  recipient TEXT NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'scheduled',
  error TEXT,
  job_id TEXT UNIQUE,
  priority INTEGER NOT NULL DEFAULT 2,
  sending_started_at TIMESTAMPTZ,
  message_id TEXT UNIQUE,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  delivery_unknown_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE emails ADD COLUMN IF NOT EXISTS sender_id UUID REFERENCES senders(id);
ALTER TABLE emails ADD COLUMN IF NOT EXISTS priority INTEGER NOT NULL DEFAULT 2;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS sending_started_at TIMESTAMPTZ;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS message_id TEXT UNIQUE;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS delivery_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS delivery_unknown_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS emails_user_status_idx ON emails(user_id, status, scheduled_at);
