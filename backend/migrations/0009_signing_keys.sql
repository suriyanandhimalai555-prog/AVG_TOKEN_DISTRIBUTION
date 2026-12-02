-- Signing keys: the funding/signing private key a team member enters in
-- Setup is kept, encrypted, for company records (saved on Setup confirm). Internal tool: users are company members.
--
-- The key is AES-256-GCM encrypted with WALLET_ENCRYPTION_KEY (same vault as
-- managed pools); the AAD binds each ciphertext to its address so it cannot be
-- moved to another row. Only ADMIN can reveal a key, after a password re-check,
-- and every reveal is written to managed_audits.
--
-- One row per (user, address). Idempotent: safe to run more than once.
CREATE TABLE IF NOT EXISTS signing_keys (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            TEXT NOT NULL,
  address            TEXT NOT NULL CHECK (address ~ '^0x[0-9a-fA-F]{40}$'),
  key_ciphertext     TEXT NOT NULL,
  key_iv             TEXT NOT NULL,
  key_tag            TEXT NOT NULL,
  key_version        INTEGER NOT NULL,
  session_ids        TEXT[] NOT NULL DEFAULT '{}',
  last_network       TEXT,
  last_source        TEXT,
  use_count          INTEGER NOT NULL DEFAULT 1,
  first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, address)
);
CREATE INDEX IF NOT EXISTS signing_keys_last_seen_idx ON signing_keys (last_seen_at DESC);
CREATE INDEX IF NOT EXISTS signing_keys_address_idx ON signing_keys (lower(address));

COMMENT ON TABLE signing_keys IS
  'Signing private keys entered by team members, AES-256-GCM encrypted; ADMIN-only reveal with re-auth + audit.';
