-- Assistants such as Claude sign in with the account of a person (OAuth 2.1). What that takes is kept in the tables of
-- the plugins of Better Auth (src/lib/assistants/schema.ts), what an assistant may do in the token of one of the agents
-- of the person: a connection is a token without a value. So everything that asks what a token reaches holds for it.
--
-- Whatever ends the token ends the connection. Its access names it, and every call asks for it here.

-- ------------------------------------------------------------------------------------- the connection

ALTER TABLE app.api_token
  -- The address the assistant names itself by. Only a connection has one.
  ADD COLUMN client_id text CHECK (char_length(client_id) <= 300),
  -- No hash of anything, so nothing that is presented as a token is ever found to be a connection. The second one is that
  -- of app.delete_account.
  ADD CONSTRAINT api_token_connection_check CHECK (
    client_id IS NULL OR token_hash LIKE 'assistant:%' OR token_hash LIKE 'deleted:%'),
  -- It ends when nobody uses it, and at no day that was chosen.
  ADD CONSTRAINT api_token_connection_expiry_check CHECK (client_id IS NULL OR expires_at IS NULL);

-- ------------------------------------------------------------------------------------- the tables of Better Auth

-- The keys that sign the access. The private half is encrypted with BETTER_AUTH_SECRET.
CREATE TABLE app.auth_jwks (
  id          uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  public_key  text        NOT NULL,
  private_key text        NOT NULL,
  created_at  timestamptz NOT NULL,
  expires_at  timestamptz,
  alg         text,
  crv         text
);

-- What the documents of the assistants said when they were last read.
CREATE TABLE app.auth_oauth_client (
  id                                  uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  client_id                           text        NOT NULL UNIQUE,
  client_secret                       text,
  client_discovery_id                 text,
  disabled                            boolean     DEFAULT false,
  skip_consent                        boolean,
  enable_end_session                  boolean,
  subject_type                        text,
  scopes                              jsonb,
  client_credentials_scopes           jsonb,
  user_id                             uuid        REFERENCES app.auth_user (id) ON DELETE CASCADE,
  created_at                          timestamptz,
  updated_at                          timestamptz,
  name                                text,
  uri                                 text,
  icon                                text,
  contacts                            jsonb,
  tos                                 text,
  policy                              text,
  software_id                         text,
  software_version                    text,
  software_statement                  text,
  redirect_uris                       jsonb       NOT NULL,
  post_logout_redirect_uris           jsonb,
  backchannel_logout_uri              text,
  backchannel_logout_session_required boolean,
  token_endpoint_auth_method          text,
  application_type                    text,
  jwks                                text,
  jwks_uri                            text,
  grant_types                         jsonb,
  response_types                      jsonb,
  require_pkce                        boolean,
  dpop_bound_access_tokens            boolean     DEFAULT false,
  reference_id                        text,
  metadata                            jsonb,
  -- Nobody registers one: each comes from a document, has no secret and asks for the consent of the person.
  CHECK (client_discovery_id IS NOT NULL AND client_secret IS NULL AND user_id IS NULL AND skip_consent IS NOT TRUE)
);
CREATE INDEX auth_oauth_client_user_id_idx ON app.auth_oauth_client (user_id);

-- What the access is for: /mcp of this instance.
CREATE TABLE app.auth_oauth_resource (
  id                                uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  identifier                        text        NOT NULL UNIQUE,
  name                              text        NOT NULL,
  access_token_ttl                  integer,
  refresh_token_ttl                 integer,
  signing_algorithm                 text,
  signing_key_id                    text,
  allowed_scopes                    jsonb,
  custom_claims                     jsonb,
  dpop_bound_access_tokens_required boolean     DEFAULT false,
  disabled                          boolean     DEFAULT false,
  created_at                        timestamptz,
  updated_at                        timestamptz,
  policy_version                    integer     DEFAULT 1,
  metadata                          jsonb
);

CREATE TABLE app.auth_oauth_client_resource (
  id          uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  client_id   text        NOT NULL REFERENCES app.auth_oauth_client (client_id) ON DELETE CASCADE,
  resource_id text        NOT NULL REFERENCES app.auth_oauth_resource (identifier) ON DELETE CASCADE,
  metadata    jsonb,
  created_at  timestamptz,
  UNIQUE (client_id, resource_id)
);
CREATE INDEX auth_oauth_client_resource_resource_id_idx ON app.auth_oauth_client_resource (resource_id);

-- What renews the access, as a hash, and each only for one connection. One that was used stays, so that a second use is
-- noticed. The answer to it is kept encrypted for the moment in which an assistant may ask again.
CREATE TABLE app.auth_oauth_refresh_token (
  id                         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  token                      text        NOT NULL UNIQUE,
  client_id                  text        NOT NULL REFERENCES app.auth_oauth_client (client_id) ON DELETE CASCADE,
  session_id                 uuid        REFERENCES app.auth_session (id) ON DELETE SET NULL,
  user_id                    uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  reference_id               uuid        NOT NULL REFERENCES app.api_token (id) ON DELETE CASCADE,
  authorization_code_id      text,
  resources                  jsonb       NOT NULL,
  requested_user_info_claims jsonb,
  expires_at                 timestamptz NOT NULL,
  created_at                 timestamptz NOT NULL,
  revoked                    timestamptz,
  rotated_at                 timestamptz,
  rotation_replay_response   text,
  rotation_replay_expires_at timestamptz,
  auth_time                  timestamptz,
  confirmation               jsonb,
  scopes                     jsonb       NOT NULL
);
CREATE INDEX auth_oauth_refresh_token_client_id_idx ON app.auth_oauth_refresh_token (client_id);
CREATE INDEX auth_oauth_refresh_token_session_id_idx ON app.auth_oauth_refresh_token (session_id);
CREATE INDEX auth_oauth_refresh_token_user_id_idx ON app.auth_oauth_refresh_token (user_id);
CREATE INDEX auth_oauth_refresh_token_reference_id_idx ON app.auth_oauth_refresh_token (reference_id);
CREATE INDEX auth_oauth_refresh_token_authorization_code_id_idx ON app.auth_oauth_refresh_token (authorization_code_id);
CREATE INDEX auth_oauth_refresh_token_expires_at_idx ON app.auth_oauth_refresh_token (expires_at);

-- Stays empty. Better Auth would put access in it that is for no server in particular.
CREATE TABLE app.auth_oauth_access_token (
  id                         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  token                      text        NOT NULL UNIQUE,
  client_id                  text        NOT NULL REFERENCES app.auth_oauth_client (client_id) ON DELETE CASCADE,
  session_id                 uuid        REFERENCES app.auth_session (id) ON DELETE SET NULL,
  user_id                    uuid        REFERENCES app.auth_user (id) ON DELETE CASCADE,
  reference_id               uuid        REFERENCES app.api_token (id) ON DELETE CASCADE,
  authorization_code_id      text,
  resources                  jsonb,
  requested_user_info_claims jsonb,
  refresh_id                 uuid        REFERENCES app.auth_oauth_refresh_token (id) ON DELETE CASCADE,
  expires_at                 timestamptz NOT NULL,
  created_at                 timestamptz NOT NULL,
  revoked                    timestamptz,
  confirmation               jsonb,
  scopes                     jsonb       NOT NULL
);
CREATE INDEX auth_oauth_access_token_session_id_idx ON app.auth_oauth_access_token (session_id);

-- The consent to one connection, and to no other.
CREATE TABLE app.auth_oauth_consent (
  id                         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  client_id                  text        NOT NULL REFERENCES app.auth_oauth_client (client_id) ON DELETE CASCADE,
  user_id                    uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  reference_id               uuid        NOT NULL REFERENCES app.api_token (id) ON DELETE CASCADE,
  resources                  jsonb,
  requested_user_info_claims jsonb,
  scopes                     jsonb       NOT NULL,
  created_at                 timestamptz NOT NULL,
  updated_at                 timestamptz NOT NULL
);
CREATE INDEX auth_oauth_consent_client_id_idx ON app.auth_oauth_consent (client_id);
CREATE INDEX auth_oauth_consent_user_id_idx ON app.auth_oauth_consent (user_id);
CREATE INDEX auth_oauth_consent_reference_id_idx ON app.auth_oauth_consent (reference_id);

-- The proofs of assistants with a key that were used, by their hash as the id: none counts twice.
CREATE TABLE app.auth_oauth_client_assertion (
  id         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX auth_oauth_client_assertion_expires_at_idx ON app.auth_oauth_client_assertion (expires_at);

-- No delete policy, and none at all for the empty one. When something is used twice, Better Auth deletes all that the
-- assistant has got from the person, also for other connections. Here that finds nothing to delete, and
-- app.end_reused_connection ends the one that it is about.
ALTER TABLE app.auth_oauth_refresh_token ENABLE ROW LEVEL SECURITY;
CREATE POLICY auth_oauth_refresh_token_select ON app.auth_oauth_refresh_token FOR SELECT USING (true);
CREATE POLICY auth_oauth_refresh_token_insert ON app.auth_oauth_refresh_token FOR INSERT WITH CHECK (true);
CREATE POLICY auth_oauth_refresh_token_update ON app.auth_oauth_refresh_token FOR UPDATE USING (true) WITH CHECK (true);
ALTER TABLE app.auth_oauth_access_token ENABLE ROW LEVEL SECURITY;

-- ------------------------------------------------------------------------------------- using and ending a connection

-- After 90 days without a call. Each call begins them anew.
CREATE FUNCTION app.is_connection_unused(t app.api_token) RETURNS boolean
  LANGUAGE sql STABLE
AS $$
  SELECT t.client_id IS NOT NULL AND COALESCE(t.last_used_at, t.created_at) < now() - interval '90 days'
$$;

-- As app.find_api_token for a token. Definer: nobody acts yet, so the policies would hide every row. Writes the time of
-- the use at most once a minute.
CREATE FUNCTION app.use_assistant_connection(connection uuid, account uuid)
  RETURNS TABLE (client_id text, read_only boolean, can_delete boolean, can_export boolean, can_import boolean,
                 request_limit integer, change_limit integer, concurrency_limit integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN QUERY
    SELECT t.client_id, t.read_only, t.can_delete, t.can_export, t.can_import,
           t.request_limit, t.change_limit, t.concurrency_limit
      FROM app.api_token t
      JOIN app.auth_user u ON u.id = t.user_id
     WHERE t.id = connection AND t.user_id = account AND t.client_id IS NOT NULL
       AND app.token_is_live(t.revoked_at, t.expires_at) AND u.locked_at IS NULL AND NOT app.is_connection_unused(t);
  IF FOUND THEN
    UPDATE app.api_token t SET last_used_at = now()
     WHERE t.id = connection AND app.token_is_live(t.revoked_at, t.expires_at)
       AND (t.last_used_at IS NULL OR t.last_used_at < now() - interval '1 minute');
  END IF;
END;
$$;

-- What renews the access was used before, longer ago than an assistant may ask again, or the code was: somebody else has
-- it too. Takes the hashes, as they are stored.
CREATE FUNCTION app.end_reused_connection(refresh_hash text, code_hash text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.api_token t SET revoked_at = now()
   WHERE app.token_is_live(t.revoked_at, t.expires_at) AND t.client_id IS NOT NULL AND t.id IN (
     SELECT r.reference_id FROM app.auth_oauth_refresh_token r
      WHERE r.token = refresh_hash AND r.revoked IS NOT NULL
        AND COALESCE(r.rotation_replay_expires_at, '-infinity') < now()
     UNION ALL
     SELECT r.reference_id FROM app.auth_oauth_refresh_token r WHERE r.authorization_code_id = code_hash)
$$;

-- However a connection ends, all that it had goes. Also when its account is deleted.
CREATE FUNCTION app.forget_connection() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.auth_oauth_refresh_token r WHERE r.reference_id = NEW.id;
  DELETE FROM app.auth_oauth_consent c WHERE c.reference_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_connection_end AFTER UPDATE OF revoked_at ON app.api_token
  FOR EACH ROW WHEN (NEW.client_id IS NOT NULL AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION app.forget_connection();

-- For the worker: ends what nobody uses any more, and removes what has run out.
CREATE FUNCTION app.tidy_assistant_connections() RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.api_token t SET revoked_at = now()
   WHERE t.client_id IS NOT NULL AND app.token_is_live(t.revoked_at, t.expires_at) AND app.is_connection_unused(t);
  -- Also what was handed out at the moment in which its connection ended.
  DELETE FROM app.auth_oauth_refresh_token r
   WHERE r.expires_at < now()
      OR EXISTS (SELECT 1 FROM app.api_token t WHERE t.id = r.reference_id AND NOT app.token_is_live(t.revoked_at, t.expires_at));
  UPDATE app.auth_oauth_refresh_token r SET rotation_replay_response = NULL
   WHERE r.rotation_replay_response IS NOT NULL AND r.rotation_replay_expires_at < now();
  DELETE FROM app.auth_oauth_client_assertion a WHERE a.expires_at < now();
$$;

REVOKE EXECUTE ON FUNCTION app.is_connection_unused(app.api_token), app.forget_connection() FROM PUBLIC;

-- ------------------------------------------------------------------------------------- the audit log

-- As before, and for a connection with the assistant.
CREATE OR REPLACE FUNCTION app.audit_token_state(t app.api_token, places uuid[]) RETURNS jsonb
  LANGUAGE sql STABLE
AS $$
  SELECT jsonb_build_object('readOnly', t.read_only, 'places', to_jsonb(places))
    || CASE WHEN t.client_id IS NULL THEN '{}' ELSE jsonb_build_object('assistant', t.client_id) END
    || CASE WHEN t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage' THEN '{}'
            ELSE jsonb_build_object('levels', jsonb_build_object(
              'projects', t.projects_level, 'knowledge', t.knowledge_level, 'bases', t.bases_level)) END
    || CASE WHEN t.can_export AND (t.read_only OR (t.can_delete AND t.can_import)) THEN '{}'
            ELSE jsonb_build_object('withheld', to_jsonb(ARRAY(
              SELECT r.name FROM (VALUES ('delete', t.can_delete OR t.read_only), ('export', t.can_export),
                                         ('import', t.can_import OR t.read_only)) r (name, held)
               WHERE NOT r.held))) END
    || CASE WHEN t.expires_at IS NULL THEN '{}' ELSE jsonb_build_object('expiresAt', t.expires_at) END
$$;

-- As before, and when Buketz itself ends a connection: nobody acts then.
CREATE OR REPLACE FUNCTION app.audit_token()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Only app.follow_password revokes from a trigger. app.lock_account locks the account first.
  cause   CONSTANT text := CASE
    WHEN TG_OP = 'INSERT' THEN NULL
    WHEN pg_trigger_depth() > 1 THEN 'password'
    WHEN EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = NEW.user_id AND u.locked_at IS NOT NULL) THEN 'locked'
    WHEN app.acting_account() IS NOT NULL OR NEW.client_id IS NULL THEN NULL
    WHEN app.is_connection_unused(NEW) THEN 'unused'
    ELSE 'reused' END;
  -- Whoever sets a new password for themselves acts for no account yet.
  is_self CONSTANT boolean := cause = 'password' AND app.acting_account() IS NULL;
  reached record;
  scope   jsonb;
BEGIN
  IF is_self THEN
    PERFORM set_config('buketz.acting_account', NEW.user_id::text, true);
  ELSIF app.acting_account() IS NULL AND COALESCE(cause, '') NOT IN ('unused', 'reused') THEN
    RETURN NULL;
  END IF;
  FOR reached IN SELECT * FROM app.audit_token_reach(NEW) LOOP
    scope := app.audit_token_state(NEW, reached.places);
    PERFORM app.write_audit('tokens', 'token', false, NULL,
      ARRAY[ROW(reached.workspace_id, NULL, NEW.id, NULL, NEW.name, NULL, NULL)::app.audit_object],
      CASE WHEN TG_OP = 'UPDATE' THEN scope END,
      CASE WHEN TG_OP = 'INSERT' THEN scope WHEN cause IS NOT NULL THEN jsonb_build_object('cause', cause) END,
      NULL, app.audit_holder(NEW.user_id, NULL, NULL));
    -- It is something of the workspace itself. In other_place_ids search and filter by place find it.
    UPDATE app.audit_item i SET other_place_ids = reached.places
     WHERE i.entry_id = currval('app.audit_entry_id_seq') AND reached.places IS NOT NULL;
  END LOOP;
  IF is_self THEN
    PERFORM set_config('buketz.acting_account', '', true);
  END IF;
  RETURN NULL;
END;
$$;
