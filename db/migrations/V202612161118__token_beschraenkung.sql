-- Restriction of an API token: to workspaces, to single projects and to reading. It only narrows
-- what the account may do, every check still asks for the membership and the permission as well.
--
-- The acting token is passed per transaction through buketz.acting_token, next to
-- buketz.acting_account (src/lib/db/acting.ts). The membership and permission helpers below read
-- it, so the restriction binds every policy that uses them, in tables added later too. Without an
-- acting token (a signed-in person) they answer as before.
--
-- The ids are plain arrays without foreign keys on purpose: when a workspace or project is
-- deleted, its id stays and matches nothing. A cascading reference would end in an empty, and
-- thereby unrestricted, token.

ALTER TABLE app.api_token
  ADD COLUMN read_only     boolean NOT NULL DEFAULT false,
  -- Workspaces reachable as a whole. Both arrays NULL: not restricted.
  ADD COLUMN workspace_ids uuid[],
  -- Single projects; their workspace is reachable, but only with these projects.
  ADD COLUMN project_ids   uuid[],
  ADD CONSTRAINT api_token_scope_check CHECK (
    (workspace_ids IS NULL AND project_ids IS NULL)
    OR (workspace_ids IS NOT NULL AND project_ids IS NOT NULL
        AND cardinality(workspace_ids) + cardinality(project_ids) > 0)
  );

CREATE FUNCTION app.api_token_keep_restriction() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'the restriction of a token cannot change' USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER api_token_restriction_immutable
  BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.read_only, OLD.workspace_ids, OLD.project_ids)
    IS DISTINCT FROM (NEW.read_only, NEW.workspace_ids, NEW.project_ids)
  )
  EXECUTE FUNCTION app.api_token_keep_restriction();

CREATE FUNCTION app.acting_token() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT NULLIF(current_setting('buketz.acting_token', true), '')::uuid $$;

-- A token sees only itself and neither creates nor changes a token.
DROP POLICY api_token_select ON app.api_token;
DROP POLICY api_token_insert ON app.api_token;
DROP POLICY api_token_update ON app.api_token;
CREATE POLICY api_token_select ON app.api_token FOR SELECT
  USING (
    user_id = app.acting_account()
    AND (app.acting_token() IS NULL OR id = app.acting_token())
  );
CREATE POLICY api_token_insert ON app.api_token FOR INSERT
  WITH CHECK (user_id = app.acting_account() AND app.acting_token() IS NULL);
CREATE POLICY api_token_update ON app.api_token FOR UPDATE
  USING (user_id = app.acting_account() AND app.acting_token() IS NULL)
  WITH CHECK (user_id = app.acting_account() AND app.acting_token() IS NULL);

-- Helpers of the restriction, SECURITY DEFINER like the membership ones: boolean only, fixed
-- search_path. An acting token that is unknown, revoked or of another account allows nothing.

-- Reading only. withActingAccount turns the transaction read only when this is true, which
-- covers every table without a policy of its own.
CREATE FUNCTION app.acting_token_is_read_only() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.api_token t
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND t.revoked_at IS NULL AND NOT t.read_only
  )
$$;

-- No restriction to workspaces or projects.
CREATE FUNCTION app.token_is_unscoped() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND t.revoked_at IS NULL AND t.workspace_ids IS NULL
  )
$$;

-- The workspace as a whole, with all its projects.
CREATE FUNCTION app.token_covers_workspace(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND t.revoked_at IS NULL
      AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
  )
$$;

CREATE FUNCTION app.token_covers_project(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND t.revoked_at IS NULL
      AND (
        t.workspace_ids IS NULL
        OR p = ANY (t.project_ids)
        OR EXISTS (SELECT 1 FROM app.project pr
                    WHERE pr.id = p AND pr.workspace_id = ANY (t.workspace_ids))
      )
  )
$$;

-- The workspace as a whole or at least one project in it.
CREATE FUNCTION app.token_reaches_workspace(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.token_covers_workspace(ws) OR EXISTS (
    SELECT 1
    FROM app.api_token t
    JOIN app.project pr ON pr.id = ANY (t.project_ids)
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND t.revoked_at IS NULL
      AND pr.workspace_id = ws
  )
$$;

-- The existing checks, now also within the restriction of the acting token.

-- The instance admin reads across workspaces, which a restricted token must not.
CREATE OR REPLACE FUNCTION app.is_instance_admin() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.instance_admin
    WHERE user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
  ) AND app.token_is_unscoped()
$$;

CREATE OR REPLACE FUNCTION app.is_workspace_member(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_member
    WHERE workspace_id = ws
      AND user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
  ) AND app.token_reaches_workspace(ws)
$$;

-- Workspace permissions act on the whole workspace (members, catalog, new projects), so a token
-- for single projects holds none of them.
CREATE OR REPLACE FUNCTION app.has_workspace_permission(ws uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.workspace_member m
    JOIN app.role_permission rp ON rp.role_id = m.role_id
    WHERE m.workspace_id = ws
      AND m.user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
      AND rp.permission = perm
  ) AND app.token_covers_workspace(ws)
$$;

CREATE OR REPLACE FUNCTION app.is_project_member(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.project_member pm
    JOIN app.workspace_member wm ON wm.workspace_id = pm.workspace_id AND wm.user_id = pm.user_id
    WHERE pm.project_id = p
      AND pm.user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
  ) AND app.token_covers_project(p)
$$;

CREATE OR REPLACE FUNCTION app.has_project_permission(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.project_member pm
    JOIN app.workspace_member wm ON wm.workspace_id = pm.workspace_id AND wm.user_id = pm.user_id
    JOIN app.role r ON r.id = pm.role_id AND r.level = 'project'
    JOIN app.role_permission rp ON rp.role_id = pm.role_id
    WHERE pm.project_id = p
      AND pm.user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
      AND rp.permission = perm
  ) AND app.token_covers_project(p)
$$;

-- The lookup before the account is known also tells whether the token may only read, so that the
-- API can refuse a write before running it.
DROP FUNCTION app.find_api_token(text);
CREATE FUNCTION app.find_api_token(hash text)
  RETURNS TABLE (user_id uuid, token_id uuid, read_only boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.user_id, t.id, t.read_only
    FROM app.api_token t
   WHERE t.token_hash = hash AND t.revoked_at IS NULL
$$;
