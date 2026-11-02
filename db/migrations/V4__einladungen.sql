-- Invitations: besides the bootstrap command the only way an account comes into being.
-- The token itself is only in the mail; the table keeps its SHA-256 hash.
CREATE TABLE app.invitation (
  id          uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  email       text        NOT NULL CHECK (email = lower(email)),
  name        text,
  token_hash  text        NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  invited_by  uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- At most one open invitation per address: a new one overwrites it, so the older link stops working.
CREATE UNIQUE INDEX invitation_open_email_idx ON app.invitation (email) WHERE accepted_at IS NULL;
