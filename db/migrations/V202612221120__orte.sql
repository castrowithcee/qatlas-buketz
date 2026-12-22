-- Places: what holds content and has members. A place carries only identity, workspace, membership
-- and rights, its own columns stay in the table of its kind under the same id. Projects are the
-- first kind. Every right in a place comes from app.place_member through
-- app.account_has_place_permission, and a restricted token names places (api_token.project_ids).
--
-- The roles of a place keep their level 'project' and their permissions their names 'project.*',
-- for every kind of place.

CREATE TABLE app.place (
  id           uuid NOT NULL PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('project')),
  -- The project of a place that is one, so that a foreign key can demand it.
  project_id   uuid GENERATED ALWAYS AS (CASE WHEN kind = 'project' THEN id END) STORED,
  UNIQUE (id, workspace_id, kind)
);
CREATE INDEX place_workspace_id_idx ON app.place (workspace_id);
CREATE INDEX place_project_id_idx ON app.place (project_id);

CREATE FUNCTION app.place_keep() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'a place cannot change' USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER place_immutable BEFORE UPDATE ON app.place
  FOR EACH ROW EXECUTE FUNCTION app.place_keep();

INSERT INTO app.place (id, workspace_id, kind) SELECT id, workspace_id, 'project' FROM app.project;

-- No project without its place and no such place without its project. The project comes first and
-- goes last, its trigger adds and removes the place, hence deferred.
ALTER TABLE app.place
  ADD CONSTRAINT place_project_fkey FOREIGN KEY (project_id, workspace_id)
    REFERENCES app.project (id, workspace_id);
ALTER TABLE app.project
  ADD CONSTRAINT project_place_fkey FOREIGN KEY (id)
    REFERENCES app.place (id) DEFERRABLE INITIALLY DEFERRED;

-- Definer: the runtime role cannot write places. BEFORE the delete, because the memberships have
-- to end while the assignments of the tasks are still there (app.release_assigned_tasks), and
-- cascades would remove those first.
CREATE FUNCTION app.keep_project_place() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM app.place WHERE id = OLD.id;
    RETURN OLD;
  END IF;
  INSERT INTO app.place (id, workspace_id, kind) VALUES (NEW.id, NEW.workspace_id, 'project');
  RETURN NULL;
END;
$$;
CREATE TRIGGER project_place_added AFTER INSERT ON app.project
  FOR EACH ROW EXECUTE FUNCTION app.keep_project_place();
CREATE TRIGGER project_place_removed BEFORE DELETE ON app.project
  FOR EACH ROW EXECUTE FUNCTION app.keep_project_place();

-- The memberships of the projects become memberships of their places. kind repeats that of the
-- place, for the view below and for the entry of a membership that ends together with its place.
ALTER TABLE app.project_member RENAME TO place_member;
ALTER TABLE app.place_member RENAME COLUMN project_id TO place_id;
ALTER TABLE app.place_member
  ADD COLUMN kind text NOT NULL DEFAULT 'project',
  DROP CONSTRAINT project_member_project_id_workspace_id_fkey,
  ADD CONSTRAINT place_member_place_fkey FOREIGN KEY (place_id, workspace_id, kind)
    REFERENCES app.place (id, workspace_id, kind) ON DELETE CASCADE;

ALTER TABLE app.place_member RENAME CONSTRAINT project_member_pkey TO place_member_pkey;
ALTER TABLE app.place_member RENAME CONSTRAINT project_member_user_id_fkey TO place_member_user_id_fkey;
ALTER TABLE app.place_member RENAME CONSTRAINT project_member_role_id_fkey TO place_member_role_id_fkey;
ALTER TABLE app.place_member RENAME CONSTRAINT project_member_workspace_id_user_id_fkey
  TO place_member_workspace_id_user_id_fkey;
ALTER INDEX app.project_member_user_id_idx RENAME TO place_member_user_id_idx;
ALTER INDEX app.project_member_role_id_idx RENAME TO place_member_role_id_idx;
ALTER INDEX app.project_member_workspace_user_idx RENAME TO place_member_workspace_user_idx;
ALTER TRIGGER project_member_role_check ON app.place_member RENAME TO place_member_role_check;
ALTER TRIGGER project_member_change ON app.place_member RENAME TO place_member_change;
ALTER TRIGGER project_member_role_change ON app.place_member RENAME TO place_member_role_change;
ALTER TRIGGER project_member_claims ON app.place_member RENAME TO place_member_claims;
ALTER TRIGGER project_member_role_claims ON app.place_member RENAME TO place_member_role_claims;
ALTER TRIGGER project_member_assignee ON app.place_member RENAME TO place_member_assignee;
ALTER TRIGGER project_member_role_assignee ON app.place_member RENAME TO place_member_role_assignee;
ALTER TRIGGER project_member_released ON app.place_member RENAME TO place_member_released;
ALTER TRIGGER project_member_role_released ON app.place_member RENAME TO place_member_role_released;
ALTER FUNCTION app.check_project_member_role() RENAME TO check_place_member_role;

-- The memberships of projects alone, readable and writable with the policies of app.place_member.
CREATE VIEW app.project_member WITH (security_invoker = true) AS
  SELECT place_id AS project_id, workspace_id, user_id, role_id, created_at
    FROM app.place_member
   WHERE kind = 'project';

-- Whether the token restriction includes the place: named itself, or its workspace as a whole.
CREATE FUNCTION app.token_covers_place(p uuid) RETURNS boolean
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
        OR EXISTS (SELECT 1 FROM app.place pl
                    WHERE pl.id = p AND pl.workspace_id = ANY (t.workspace_ids))
      )
  )
$$;

-- The workspace as a whole or at least one place in it.
CREATE OR REPLACE FUNCTION app.token_reaches_workspace(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.token_covers_workspace(ws) OR EXISTS (
    SELECT 1
    FROM app.api_token t
    JOIN app.place pl ON pl.id = ANY (t.project_ids)
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND t.revoked_at IS NULL
      AND pl.workspace_id = ws
  )
$$;

-- The one rule for rights in a place: a role there that holds the permission, and a membership in
-- the owning workspace. For any account and without its token, hence internal and not callable by
-- the runtime role.
CREATE FUNCTION app.account_has_place_permission(account uuid, p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.place_member pm
    JOIN app.workspace_member wm ON wm.workspace_id = pm.workspace_id AND wm.user_id = pm.user_id
    JOIN app.role r ON r.id = pm.role_id AND r.level = 'project'
    JOIN app.role_permission rp ON rp.role_id = pm.role_id
    WHERE pm.place_id = p AND pm.user_id = account AND rp.permission = perm
  )
$$;
REVOKE EXECUTE ON FUNCTION app.account_has_place_permission(uuid, uuid, text) FROM PUBLIC;

-- The same for the acting account, within the restriction of the acting token.
CREATE FUNCTION app.has_place_permission(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.account_has_place_permission(app.acting_account(), p, perm) AND app.token_covers_place(p)
$$;

CREATE FUNCTION app.is_place_member(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.place_member pm
    JOIN app.workspace_member wm ON wm.workspace_id = pm.workspace_id AND wm.user_id = pm.user_id
    WHERE pm.place_id = p AND pm.user_id = app.acting_account()
  ) AND app.token_covers_place(p)
$$;

CREATE FUNCTION app.place_has_members(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.place_member WHERE place_id = p) $$;

-- Whether the current transaction inserted the place (its xmin is this transaction's id). Only
-- then it takes a first member, so nobody can take over a place whose members are gone.
CREATE FUNCTION app.place_is_new(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.place WHERE id = p AND xmin = pg_current_xact_id()::xid) $$;

-- A project is asked by the names it had, with the answer of its place. No definer and no
-- search_path, which lets the planner replace the call.
CREATE OR REPLACE FUNCTION app.has_project_permission(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT app.has_place_permission(p, perm) $$;
CREATE OR REPLACE FUNCTION app.is_project_member(p uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT app.is_place_member(p) $$;
CREATE OR REPLACE FUNCTION app.token_covers_project(p uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT app.token_covers_place(p) $$;
CREATE OR REPLACE FUNCTION app.project_has_members(p uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT app.place_has_members(p) $$;
CREATE OR REPLACE FUNCTION app.project_is_new(p uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT app.place_is_new(p) $$;

-- Read only for the runtime role: a place arises and ends with what it stands for.
ALTER TABLE app.place ENABLE ROW LEVEL SECURITY;
CREATE POLICY place_select ON app.place FOR SELECT
  USING (app.has_place_permission(id, 'project.view'));

-- Members see the memberships of their place, project.manage manages them. The only other way in
-- is the first membership of a project created in this very transaction: by the account itself
-- with projects.create in the workspace, and with a role that holds project.manage.
DROP POLICY project_member_select ON app.place_member;
DROP POLICY project_member_insert ON app.place_member;
DROP POLICY project_member_update ON app.place_member;
DROP POLICY project_member_delete ON app.place_member;
CREATE POLICY place_member_select ON app.place_member FOR SELECT
  USING (app.has_place_permission(place_id, 'project.view'));
CREATE POLICY place_member_insert ON app.place_member FOR INSERT
  WITH CHECK (
    app.has_place_permission(place_id, 'project.manage')
    OR (
      kind = 'project'
      AND user_id = app.acting_account()
      AND app.place_is_new(place_id)
      AND NOT app.place_has_members(place_id)
      AND app.has_workspace_permission(workspace_id, 'projects.create')
      AND app.role_has_permission(role_id, 'project.manage')
    )
  );
CREATE POLICY place_member_update ON app.place_member FOR UPDATE
  USING (app.has_place_permission(place_id, 'project.manage'))
  WITH CHECK (app.has_place_permission(place_id, 'project.manage'));
CREATE POLICY place_member_delete ON app.place_member FOR DELETE
  USING (app.has_place_permission(place_id, 'project.manage'));

-- Rights in a task, for an account other than the acting one.

CREATE OR REPLACE FUNCTION app.account_has_task_permission(account uuid, t uuid, perm text, without uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.task_project tp
     WHERE tp.task_id = t AND tp.project_id IS DISTINCT FROM without
       AND app.account_has_place_permission(account, tp.project_id, perm)
  )
$$;

CREATE OR REPLACE FUNCTION app.claim_holds(t uuid, account uuid, token uuid, expires timestamptz)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT expires > now()
     AND EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NULL)
     AND EXISTS (
       SELECT 1
         FROM app.task_project tp
        WHERE tp.task_id = t
          AND app.account_has_place_permission(account, tp.project_id, 'project.edit')
          AND (token IS NULL OR EXISTS (
            SELECT 1 FROM app.api_token a
             WHERE a.id = token AND a.user_id = account AND a.revoked_at IS NULL AND NOT a.read_only
               AND (a.workspace_ids IS NULL
                 OR tp.workspace_id = ANY (a.workspace_ids)
                 OR tp.project_id = ANY (a.project_ids))))
     )
$$;

-- Triggers of the membership. For a project the entries stay project_member and project.
CREATE OR REPLACE FUNCTION app.record_membership_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  m jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  ws uuid := m ->> 'workspace_id';
  account uuid := m ->> 'user_id';
  place uuid := m ->> 'place_id';
  scope text := CASE WHEN place IS NULL THEN 'workspace' ELSE m ->> 'kind' END;
BEGIN
  -- The workspace itself is being deleted.
  IF NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = ws) THEN
    RETURN NULL;
  END IF;
  PERFORM app.append_change(ws, place, scope || '_member', account,
    CASE WHEN TG_OP = 'DELETE' THEN 'delete' ELSE 'upsert' END, NULL, NULL);
  IF TG_OP <> 'UPDATE' THEN
    PERFORM app.append_change(ws, place, scope, COALESCE(place, ws),
      CASE WHEN TG_OP = 'DELETE' THEN 'access_lost' ELSE 'access_gained' END, NULL, account);
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app.release_assigned_tasks() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  kept app.place_member := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  released uuid[];
BEGIN
  -- The workspace itself is being deleted, or the new role allows editing as well.
  IF NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id)
     OR (TG_OP = 'UPDATE' AND app.role_has_permission(NEW.role_id, 'project.edit')) THEN
    RETURN kept;
  END IF;
  PERFORM app.lock_assignee(OLD.user_id);
  WITH gone AS (
    UPDATE app.task t SET assignee_id = NULL
      FROM app.task_project tp
     WHERE tp.project_id = OLD.place_id AND tp.task_id = t.id AND t.assignee_id = OLD.user_id
       AND NOT app.account_has_task_permission(OLD.user_id, t.id, 'project.edit', OLD.place_id)
    RETURNING t.id, t.workspace_id
  ), entries AS (
    INSERT INTO app.task_history (task_id, workspace_id, field, old_value)
    SELECT id, workspace_id, 'assignee', to_jsonb(OLD.user_id) FROM gone
  )
  SELECT array_agg(id ORDER BY id) INTO released FROM gone;
  IF released IS NOT NULL THEN
    PERFORM set_config('buketz.released_tasks',
      (COALESCE(NULLIF(current_setting('buketz.released_tasks', true), '')::uuid[], '{}') || released)::text,
      true);
  END IF;
  RETURN kept;
END;
$$;
