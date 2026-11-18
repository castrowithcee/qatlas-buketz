-- Workspaces (tenants), roles and workspace membership, with row level security.
--
-- The acting account is passed per transaction through the setting buketz.acting_account
-- (set_config(..., true), see src/lib/db/). A pooled connection keeps the setting as an empty
-- string after the transaction ended, so it is always read with NULLIF(..., ''). Without an acting
-- account every policy below is false: no row is visible and nothing can be written.
--
-- Every later domain table gets row level security as well. The runtime role is not the table
-- owner and has no BYPASSRLS, so the policies bind it. The auth_* tables stay without RLS.

CREATE TABLE app.workspace (
  id         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  -- Keep this table free of anything an instance admin must not see in a foreign workspace:
  -- the instance admin may read every row of it (name and id).
  name       text        NOT NULL CHECK (btrim(name) <> ''),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- workspace_id NULL: predefined role of every workspace, found by its stable key.
-- workspace_id set: custom role of that workspace (editor follows later).
CREATE TABLE app.role (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        REFERENCES app.workspace (id) ON DELETE CASCADE,
  key          text        NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]*$'),
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX role_system_key_idx ON app.role (key) WHERE workspace_id IS NULL;
CREATE UNIQUE INDEX role_workspace_key_idx ON app.role (workspace_id, key) WHERE workspace_id IS NOT NULL;

INSERT INTO app.role (key, name) VALUES
  ('admin', 'Admin'),
  ('member', 'Mitglied'),
  ('guest', 'Gast');

-- One row per account and workspace: an account has exactly one role per workspace.
CREATE TABLE app.workspace_member (
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  user_id      uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  role_id      uuid        NOT NULL REFERENCES app.role (id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_member_user_id_idx ON app.workspace_member (user_id);
CREATE INDEX workspace_member_role_id_idx ON app.workspace_member (role_id);

-- Helpers. The SECURITY DEFINER ones run as the migrator (table owner, not bound by RLS) so that
-- a policy on workspace_member can ask about workspace_member without recursing. They only return
-- a boolean and never rows; search_path is fixed and all names are qualified.

CREATE FUNCTION app.acting_account() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT NULLIF(current_setting('buketz.acting_account', true), '')::uuid $$;

CREATE FUNCTION app.is_instance_admin() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.instance_admin
    WHERE user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
  )
$$;

CREATE FUNCTION app.is_workspace_member(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_member
    WHERE workspace_id = ws
      AND user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
  )
$$;

-- Administration is tied to the predefined admin role (workspace_id IS NULL), never to a custom
-- role that merely carries the key "admin".
CREATE FUNCTION app.is_workspace_admin(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.workspace_member m
    JOIN app.role r ON r.id = m.role_id
    WHERE m.workspace_id = ws
      AND m.user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
      AND r.workspace_id IS NULL AND r.key = 'admin'
  )
$$;

CREATE FUNCTION app.is_admin_role(role_uuid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.role WHERE id = role_uuid AND workspace_id IS NULL AND key = 'admin')
$$;

CREATE FUNCTION app.workspace_has_members(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.workspace_member WHERE workspace_id = ws) $$;

-- A member's role is predefined or belongs to the same workspace. Definer: the role may not be
-- visible to the acting account.
CREATE FUNCTION app.check_member_role() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.role
    WHERE id = NEW.role_id AND (workspace_id IS NULL OR workspace_id = NEW.workspace_id)
  ) THEN
    RAISE EXCEPTION 'role does not belong to the workspace' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER workspace_member_role_check
  BEFORE INSERT OR UPDATE OF workspace_id, role_id ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.check_member_role();

ALTER TABLE app.workspace ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.role ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.workspace_member ENABLE ROW LEVEL SECURITY;

-- workspace: members see their workspaces. The instance admin sees every workspace (name, id).
-- Only the instance admin creates one, only a workspace admin renames it. No delete.
CREATE POLICY workspace_select ON app.workspace FOR SELECT
  USING (app.is_workspace_member(id) OR app.is_instance_admin());
CREATE POLICY workspace_insert ON app.workspace FOR INSERT
  WITH CHECK (app.is_instance_admin());
CREATE POLICY workspace_update ON app.workspace FOR UPDATE
  USING (app.is_workspace_admin(id)) WITH CHECK (app.is_workspace_admin(id));

-- role: predefined roles are readable for any acting account and never writable. Custom roles
-- belong to their workspace: members read, admins write.
CREATE POLICY role_select ON app.role FOR SELECT
  USING (
    app.acting_account() IS NOT NULL
    AND (workspace_id IS NULL OR app.is_workspace_member(workspace_id))
  );
CREATE POLICY role_insert ON app.role FOR INSERT
  WITH CHECK (workspace_id IS NOT NULL AND app.is_workspace_admin(workspace_id));
CREATE POLICY role_update ON app.role FOR UPDATE
  USING (workspace_id IS NOT NULL AND app.is_workspace_admin(workspace_id))
  WITH CHECK (workspace_id IS NOT NULL AND app.is_workspace_admin(workspace_id));
CREATE POLICY role_delete ON app.role FOR DELETE
  USING (workspace_id IS NOT NULL AND app.is_workspace_admin(workspace_id));

-- workspace_member: members see the members of their workspace. The instance admin sees only the
-- admin memberships of any workspace. A workspace admin manages members; the instance admin may
-- only add the first admin of a workspace that has no member yet.
CREATE POLICY workspace_member_select ON app.workspace_member FOR SELECT
  USING (
    app.is_workspace_member(workspace_id)
    OR (app.is_instance_admin() AND app.is_admin_role(role_id))
  );
CREATE POLICY workspace_member_insert ON app.workspace_member FOR INSERT
  WITH CHECK (
    app.is_workspace_admin(workspace_id)
    OR (
      app.is_instance_admin()
      AND app.is_admin_role(role_id)
      AND NOT app.workspace_has_members(workspace_id)
    )
  );
CREATE POLICY workspace_member_update ON app.workspace_member FOR UPDATE
  USING (app.is_workspace_admin(workspace_id))
  WITH CHECK (app.is_workspace_admin(workspace_id));
CREATE POLICY workspace_member_delete ON app.workspace_member FOR DELETE
  USING (app.is_workspace_admin(workspace_id));
