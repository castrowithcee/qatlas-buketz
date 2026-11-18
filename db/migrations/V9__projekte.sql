-- Projects, project membership and the four predefined project roles.
--
-- Hard limits of the access policy, enforced here:
--  * A project and its memberships are visible only to project members who are, at the same time,
--    members of the owning workspace. Workspace or instance administration alone shows nothing.
--  * A project member must be a member of the workspace (composite foreign key), so leaving the
--    workspace ends the project membership as well.
--  * Workspace roles and project roles share app.role but are told apart by app.role.level. A
--    project role never reaches a workspace membership or an invitation, a workspace role never a
--    project membership. app.has_workspace_permission only follows workspace_member, so it can
--    never count a project permission.

ALTER TABLE app.role
  ADD COLUMN level text NOT NULL DEFAULT 'workspace' CHECK (level IN ('workspace', 'project'));

INSERT INTO app.role (key, name, level) VALUES
  ('project_manager',   'Verwalter',   'project'),
  ('project_editor',    'Bearbeiter',  'project'),
  ('project_commenter', 'Kommentator', 'project'),
  ('project_viewer',    'Leser',       'project');

-- Every role holds the permissions of the weaker ones, assigned explicitly.
INSERT INTO app.role_permission (role_id, permission)
SELECT r.id, p.permission
FROM app.role r
JOIN (VALUES
  ('project_manager',   'project.manage'),
  ('project_manager',   'project.edit'),
  ('project_manager',   'project.comment'),
  ('project_manager',   'project.view'),
  ('project_editor',    'project.edit'),
  ('project_editor',    'project.comment'),
  ('project_editor',    'project.view'),
  ('project_commenter', 'project.comment'),
  ('project_commenter', 'project.view'),
  ('project_viewer',    'project.view')
) AS p (role_key, permission) ON p.role_key = r.key
WHERE r.workspace_id IS NULL AND r.level = 'project';

-- Custom roles (editor follows later) are workspace roles only for now.
DROP POLICY role_insert ON app.role;
DROP POLICY role_update ON app.role;
CREATE POLICY role_insert ON app.role FOR INSERT
  WITH CHECK (
    workspace_id IS NOT NULL AND level = 'workspace'
    AND app.has_workspace_permission(workspace_id, 'members.manage')
  );
CREATE POLICY role_update ON app.role FOR UPDATE
  USING (workspace_id IS NOT NULL AND app.has_workspace_permission(workspace_id, 'members.manage'))
  WITH CHECK (
    workspace_id IS NOT NULL AND level = 'workspace'
    AND app.has_workspace_permission(workspace_id, 'members.manage')
  );

-- A workspace membership takes a workspace role only (V5 trigger function, now level aware).
CREATE OR REPLACE FUNCTION app.check_member_role() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.role
    WHERE id = NEW.role_id AND level = 'workspace'
      AND (workspace_id IS NULL OR workspace_id = NEW.workspace_id)
  ) THEN
    RAISE EXCEPTION 'role does not belong to the workspace' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- An invitation into a workspace takes a workspace role only.
CREATE FUNCTION app.check_invitation_role() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.role_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.role
    WHERE id = NEW.role_id AND level = 'workspace'
      AND (workspace_id IS NULL OR workspace_id = NEW.workspace_id)
  ) THEN
    RAISE EXCEPTION 'role is not a workspace role of the workspace' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER invitation_role_check
  BEFORE INSERT OR UPDATE OF workspace_id, role_id ON app.invitation
  FOR EACH ROW EXECUTE FUNCTION app.check_invitation_role();

CREATE TABLE app.project (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  archived_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id)
);
CREATE INDEX project_workspace_id_idx ON app.project (workspace_id);

-- workspace_id repeats the project's workspace so that two composite foreign keys bind the
-- membership to the project's workspace and to the account's membership in that workspace.
CREATE TABLE app.project_member (
  project_id   uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  user_id      uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  role_id      uuid        NOT NULL REFERENCES app.role (id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX project_member_user_id_idx ON app.project_member (user_id);
CREATE INDEX project_member_role_id_idx ON app.project_member (role_id);
CREATE INDEX project_member_workspace_user_idx ON app.project_member (workspace_id, user_id);

-- A project never moves to another workspace.
CREATE FUNCTION app.project_keep_workspace() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'a project cannot change its workspace' USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER project_workspace_immutable
  BEFORE UPDATE OF workspace_id ON app.project
  FOR EACH ROW WHEN (OLD.workspace_id IS DISTINCT FROM NEW.workspace_id)
  EXECUTE FUNCTION app.project_keep_workspace();

-- A project membership takes a project role only: predefined, or of the same workspace.
CREATE FUNCTION app.check_project_member_role() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.role
    WHERE id = NEW.role_id AND level = 'project'
      AND (workspace_id IS NULL OR workspace_id = NEW.workspace_id)
  ) THEN
    RAISE EXCEPTION 'role is not a project role of the workspace' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_member_role_check
  BEFORE INSERT OR UPDATE OF workspace_id, role_id ON app.project_member
  FOR EACH ROW EXECUTE FUNCTION app.check_project_member_role();

-- Helpers for the policies. SECURITY DEFINER like the workspace ones (project_member is asked
-- about from its own policies); boolean only, fixed search_path. Both membership tables count:
-- no project right without a membership in the owning workspace.
CREATE FUNCTION app.is_project_member(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.project_member pm
    JOIN app.workspace_member wm ON wm.workspace_id = pm.workspace_id AND wm.user_id = pm.user_id
    WHERE pm.project_id = p
      AND pm.user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
  )
$$;

-- Does the acting account hold the project permission through its project role, while being a
-- member of the owning workspace. Never answers for workspace permissions (project roles only).
CREATE FUNCTION app.has_project_permission(p uuid, perm text) RETURNS boolean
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
  )
$$;

CREATE FUNCTION app.project_has_members(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.project_member WHERE project_id = p) $$;

-- Whether the project row was inserted by the current transaction (its xmin is this
-- transaction's id). The first-membership path below is open only for such a project, so nobody
-- can take over a project whose members are gone, not even a former member who knows its id.
CREATE FUNCTION app.project_is_new(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.project WHERE id = p AND xmin = pg_current_xact_id()::xid) $$;

CREATE FUNCTION app.role_has_permission(role_uuid uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.role_permission WHERE role_id = role_uuid AND permission = perm) $$;

ALTER TABLE app.project ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.project_member ENABLE ROW LEVEL SECURITY;

-- project: members see it. Creating needs projects.create in the workspace. The new row does not
-- satisfy the SELECT policy before its first membership exists, so it must be inserted without
-- RETURNING (the code generates the id) and the creator's membership follows in the same
-- transaction. Updating (rename, archive) needs project.manage. No delete.
CREATE POLICY project_select ON app.project FOR SELECT
  USING (app.has_project_permission(id, 'project.view'));
CREATE POLICY project_insert ON app.project FOR INSERT
  WITH CHECK (app.has_workspace_permission(workspace_id, 'projects.create'));
CREATE POLICY project_update ON app.project FOR UPDATE
  USING (app.has_project_permission(id, 'project.manage'))
  WITH CHECK (app.has_project_permission(id, 'project.manage'));

-- project_member: members see the memberships of their project. project.manage manages them.
-- The only other way in is the first membership of a project that has none and was created in this
-- very transaction: by the account itself with projects.create in the workspace, and only with a
-- role that holds project.manage, so a project never starts without a manager. The foreign keys
-- still demand a workspace membership.
CREATE POLICY project_member_select ON app.project_member FOR SELECT
  USING (app.has_project_permission(project_id, 'project.view'));
CREATE POLICY project_member_insert ON app.project_member FOR INSERT
  WITH CHECK (
    app.has_project_permission(project_id, 'project.manage')
    OR (
      user_id = app.acting_account()
      AND app.project_is_new(project_id)
      AND NOT app.project_has_members(project_id)
      AND app.has_workspace_permission(workspace_id, 'projects.create')
      AND app.role_has_permission(role_id, 'project.manage')
    )
  );
CREATE POLICY project_member_update ON app.project_member FOR UPDATE
  USING (app.has_project_permission(project_id, 'project.manage'))
  WITH CHECK (app.has_project_permission(project_id, 'project.manage'));
CREATE POLICY project_member_delete ON app.project_member FOR DELETE
  USING (app.has_project_permission(project_id, 'project.manage'));
