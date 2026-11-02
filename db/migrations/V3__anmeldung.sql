-- Sign-in (Better Auth): accounts, sessions, credentials, one-time tokens, TOTP and rate limits.
-- Generated from the auth configuration (src/lib/auth/server.ts) with Better Auth's migration
-- compiler, then given the schema and the constraints below. The runtime role cannot run DDL,
-- so Better Auth never migrates by itself; a configuration change needs a new migration here.
-- Better Auth compares this schema with its configuration on first use and refuses to work on
-- a mismatch.

CREATE TABLE app.auth_user (
  id                 uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name               text        NOT NULL,
  email              text        NOT NULL UNIQUE,
  email_verified     boolean     NOT NULL,
  image              text,
  created_at         timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  two_factor_enabled boolean     DEFAULT false
);

CREATE TABLE app.auth_session (
  id         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  token      text        NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL,
  ip_address text,
  user_agent text,
  user_id    uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE
);
CREATE INDEX auth_session_user_id_idx ON app.auth_session (user_id);

-- One row per sign-in method; "credential" holds the password hash.
CREATE TABLE app.auth_account (
  id                       uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  account_id               text        NOT NULL,
  provider_id              text        NOT NULL,
  user_id                  uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  access_token             text,
  refresh_token            text,
  id_token                 text,
  access_token_expires_at  timestamptz,
  refresh_token_expires_at timestamptz,
  scope                    text,
  password                 text,
  created_at               timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at               timestamptz NOT NULL
);
CREATE INDEX auth_account_user_id_idx ON app.auth_account (user_id);

-- Reset tokens and 2FA challenges; identifiers are stored hashed.
CREATE TABLE app.auth_verification (
  id         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  identifier text        NOT NULL,
  value      text        NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX auth_verification_identifier_idx ON app.auth_verification (identifier);

-- TOTP secret and backup codes, both encrypted with BETTER_AUTH_SECRET.
CREATE TABLE app.auth_two_factor (
  id                        uuid    NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  secret                    text    NOT NULL,
  backup_codes              text    NOT NULL,
  user_id                   uuid    NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  verified                  boolean DEFAULT true,
  failed_verification_count integer DEFAULT 0,
  locked_until              timestamptz
);
CREATE INDEX auth_two_factor_secret_idx ON app.auth_two_factor (secret);
CREATE INDEX auth_two_factor_user_id_idx ON app.auth_two_factor (user_id);

-- Shared by all app processes; last_request is epoch milliseconds.
CREATE TABLE app.auth_rate_limit (
  id           uuid    NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  key          text    NOT NULL UNIQUE,
  count        integer NOT NULL,
  last_request bigint  NOT NULL
);

-- Instance admin is a property of the account, not a role name. Checked by
-- src/lib/auth/instance-admin.ts together with a confirmed TOTP.
CREATE TABLE app.instance_admin (
  user_id    uuid        PRIMARY KEY REFERENCES app.auth_user (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Turning on the second factor ends every existing session of the account, so that a
-- session opened with the password alone (possibly by someone else) does not survive.
-- Better Auth sets the flag before it creates the session it hands to the enabling request.
CREATE FUNCTION app.revoke_sessions_on_two_factor_enable() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM app.auth_session WHERE user_id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER auth_user_two_factor_enabled
  AFTER UPDATE OF two_factor_enabled ON app.auth_user
  FOR EACH ROW
  WHEN (NEW.two_factor_enabled AND NOT COALESCE(OLD.two_factor_enabled, false))
  EXECUTE FUNCTION app.revoke_sessions_on_two_factor_enable();
