CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE IF EXISTS accounts ADD COLUMN IF NOT EXISTS support_email text NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS accounts ADD COLUMN IF NOT EXISTS phone_number text NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS accounts ADD COLUMN IF NOT EXISTS portal_slug text NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS devices ADD COLUMN IF NOT EXISTS system_info jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE IF EXISTS devices ADD COLUMN IF NOT EXISTS deployment_settings jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  support_email text NOT NULL DEFAULT '',
  phone_number text NOT NULL DEFAULT '',
  portal_slug text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'technician', 'viewer')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, email)
);

CREATE TABLE IF NOT EXISTS invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  code_hash text NOT NULL UNIQUE,
  enrollment_token_hash text NOT NULL,
  invite_type text NOT NULL DEFAULT 'standard',
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 100),
  uses integer NOT NULL DEFAULT 0 CHECK (uses >= 0),
  expires_at timestamptz NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_id text NOT NULL,
  device_name text NOT NULL DEFAULT '',
  computer_name text NOT NULL DEFAULT '',
  os text NOT NULL DEFAULT '',
  mac_address text NOT NULL DEFAULT '',
  device_key_hash text NOT NULL,
  group_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline')),
  last_seen timestamptz,
  system_info jsonb NOT NULL DEFAULT '{}'::jsonb,
  deployment_settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, device_id)
);

CREATE TABLE IF NOT EXISTS tickets (
  id bigserial PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_id text NOT NULL DEFAULT '',
  device_name text NOT NULL DEFAULT '',
  requester_name text NOT NULL DEFAULT '',
  requester_email text NOT NULL DEFAULT '',
  subject text NOT NULL,
  description text NOT NULL DEFAULT '',
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'waiting', 'resolved', 'closed')),
  assigned_to uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id bigserial PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ticket_id bigint NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_kind text NOT NULL CHECK (author_kind IN ('customer', 'technician', 'system')),
  author_name text NOT NULL DEFAULT '',
  body text NOT NULL,
  internal boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ticket_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ticket_id bigint NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  uploaded_by text NOT NULL DEFAULT '',
  file_name text NOT NULL,
  content_type text NOT NULL DEFAULT 'application/octet-stream',
  contents bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS easy_access_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_id text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  purpose text NOT NULL DEFAULT '',
  authorized_by uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS support_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_id text NOT NULL,
  code_hash text NOT NULL UNIQUE,
  app_version text NOT NULL DEFAULT '',
  platform text NOT NULL DEFAULT '',
  file_name text NOT NULL,
  contents bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_events (
  id bigserial PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  event text NOT NULL,
  subject text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS devices_account_status_idx ON devices(account_id, status, last_seen DESC);
CREATE INDEX IF NOT EXISTS tickets_account_status_idx ON tickets(account_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS ticket_messages_ticket_idx ON ticket_messages(account_id, ticket_id, created_at);
CREATE INDEX IF NOT EXISTS invites_expiry_idx ON invites(account_id, expires_at);
CREATE INDEX IF NOT EXISTS ticket_attachments_ticket_idx ON ticket_attachments(account_id, ticket_id, created_at);
CREATE INDEX IF NOT EXISTS easy_access_expiry_idx ON easy_access_tokens(account_id, device_id, expires_at);
CREATE INDEX IF NOT EXISTS support_logs_account_idx ON support_logs(account_id, created_at DESC);
