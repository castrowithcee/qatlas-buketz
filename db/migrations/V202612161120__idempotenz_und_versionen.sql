-- Answers to write requests of /api/v1 by Idempotency-Key, so that a repeated request is answered
-- again instead of executed again. The row is written in the transaction of the change itself.
--
-- A key belongs to who acts: the account and, if any, its token. Like app.api_token the table
-- belongs to an account, not to a workspace, and carries row level security over it.
CREATE TABLE app.idempotency_key (
  account_id      uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  token_id        uuid        REFERENCES app.api_token (id) ON DELETE CASCADE,
  key             text        NOT NULL CHECK (char_length(key) BETWEEN 1 AND 200),
  request_hash    text        NOT NULL,
  -- Null only inside the transaction that executes the request.
  response_status integer,
  response_body   text,
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  UNIQUE NULLS NOT DISTINCT (account_id, token_id, key)
);
CREATE INDEX idempotency_key_expires_at_idx ON app.idempotency_key (expires_at);
CREATE INDEX idempotency_key_token_id_idx ON app.idempotency_key (token_id);

ALTER TABLE app.idempotency_key ENABLE ROW LEVEL SECURITY;

CREATE POLICY idempotency_key_select ON app.idempotency_key FOR SELECT
  USING (account_id = app.acting_account());
CREATE POLICY idempotency_key_insert ON app.idempotency_key FOR INSERT
  WITH CHECK (account_id = app.acting_account());
CREATE POLICY idempotency_key_update ON app.idempotency_key FOR UPDATE
  USING (account_id = app.acting_account()) WITH CHECK (account_id = app.acting_account());

-- Cleanup by the worker, which acts for no account. Definer: removes expired rows only and
-- returns nothing but their number.
CREATE FUNCTION app.delete_expired_idempotency_keys() RETURNS bigint
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (DELETE FROM app.idempotency_key WHERE expires_at <= now() RETURNING 1)
  SELECT count(*) FROM gone
$$;

-- For every table whose rows are changed against a version: counts each real change, whichever
-- operation makes it. Attach as BEFORE UPDATE ... WHEN (OLD.* IS DISTINCT FROM NEW.*).
CREATE FUNCTION app.count_version() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;
