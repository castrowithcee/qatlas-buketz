-- API tokens of an account, for its agents and integrations. The token itself is only shown once
-- at creation; the table keeps its SHA-256 hash and a short display prefix.
--
-- The table belongs to an account, not to a workspace, but carries row level security over the
-- acting account (like the workspace tables): a faulty query cannot show or change the tokens of
-- another account. The one lookup that happens before the account is known (the request carries
-- only the token) goes through app.find_api_token, which returns nothing but two ids.
CREATE TABLE app.api_token (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id      uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 60),
  token_hash   text        NOT NULL UNIQUE,
  prefix       text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX api_token_user_id_idx ON app.api_token (user_id);

ALTER TABLE app.api_token ENABLE ROW LEVEL SECURITY;

-- Own tokens only. No delete policy: tokens are revoked, not removed (they go with their account).
CREATE POLICY api_token_select ON app.api_token FOR SELECT
  USING (user_id = app.acting_account());
CREATE POLICY api_token_insert ON app.api_token FOR INSERT
  WITH CHECK (user_id = app.acting_account());
CREATE POLICY api_token_update ON app.api_token FOR UPDATE
  USING (user_id = app.acting_account()) WITH CHECK (user_id = app.acting_account());

-- Finds the account and token id of a valid, not revoked token by its hash. Definer: the account
-- is not known yet, so the policies would hide every row. Returns ids only, never the hash.
CREATE FUNCTION app.find_api_token(hash text)
  RETURNS TABLE (user_id uuid, token_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.user_id, t.id
    FROM app.api_token t
   WHERE t.token_hash = hash AND t.revoked_at IS NULL
$$;
