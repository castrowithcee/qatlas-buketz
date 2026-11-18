-- Permissions per role, and invitations that carry a workspace and a role.
--
-- The catalog of permission keys is fixed in the code (src/lib/permissions/catalog.ts); this
-- table only assigns catalog keys to roles. An integration test makes sure that the table holds no
-- key the catalog does not know. Checks (policies and application code) ask for a permission,
-- never for a role name or key.

CREATE TABLE app.role_permission (
  role_id    uuid NOT NULL REFERENCES app.role (id) ON DELETE CASCADE,
  permission text NOT NULL CHECK (permission ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  PRIMARY KEY (role_id, permission)
);

-- Predefined workspace roles as in the access policy: admin everything listed, member creates
-- projects, guest nothing.
INSERT INTO app.role_permission (role_id, permission)
SELECT r.id, p.permission
FROM app.role r
JOIN (VALUES
  ('admin',  'members.manage'),
  ('admin',  'workspace_catalog.manage'),
  ('admin',  'projects.create'),
  ('member', 'projects.create')
) AS p (role_key, permission) ON p.role_key = r.key
WHERE r.workspace_id IS NULL;

ALTER TABLE app.role_permission ENABLE ROW LEVEL SECURITY;

-- Readable wherever the role itself is readable (the subselect is subject to the policy of
-- app.role). No write policy: the assignment only changes through migrations until the editor
-- for custom roles exists.
CREATE POLICY role_permission_select ON app.role_permission FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.role r WHERE r.id = role_id));

-- The check every policy and domain operation uses: does the acting account hold the permission
-- in the workspace through its membership role. SECURITY DEFINER for the same reason as the
-- other helpers (policies on workspace_member must not recurse); boolean only, fixed search_path.
CREATE FUNCTION app.has_workspace_permission(ws uuid, perm text) RETURNS boolean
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
  )
$$;

-- Write policies of V5 now check permissions instead of the predefined admin role.
-- Renaming a workspace counts as workspace settings (workspace_catalog.manage); custom roles are
-- assigned to members and therefore need members.manage.
DROP POLICY workspace_update ON app.workspace;
CREATE POLICY workspace_update ON app.workspace FOR UPDATE
  USING (app.has_workspace_permission(id, 'workspace_catalog.manage'))
  WITH CHECK (app.has_workspace_permission(id, 'workspace_catalog.manage'));

DROP POLICY role_insert ON app.role;
DROP POLICY role_update ON app.role;
DROP POLICY role_delete ON app.role;
CREATE POLICY role_insert ON app.role FOR INSERT
  WITH CHECK (workspace_id IS NOT NULL AND app.has_workspace_permission(workspace_id, 'members.manage'));
CREATE POLICY role_update ON app.role FOR UPDATE
  USING (workspace_id IS NOT NULL AND app.has_workspace_permission(workspace_id, 'members.manage'))
  WITH CHECK (workspace_id IS NOT NULL AND app.has_workspace_permission(workspace_id, 'members.manage'));
CREATE POLICY role_delete ON app.role FOR DELETE
  USING (workspace_id IS NOT NULL AND app.has_workspace_permission(workspace_id, 'members.manage'));

-- The first-admin insert of the instance admin and the admin visibility stay on the predefined
-- admin role: that is how the instance admin bootstraps a workspace, not a permission check.
DROP POLICY workspace_member_insert ON app.workspace_member;
DROP POLICY workspace_member_update ON app.workspace_member;
DROP POLICY workspace_member_delete ON app.workspace_member;
CREATE POLICY workspace_member_insert ON app.workspace_member FOR INSERT
  WITH CHECK (
    app.has_workspace_permission(workspace_id, 'members.manage')
    OR (
      app.is_instance_admin()
      AND app.is_admin_role(role_id)
      AND NOT app.workspace_has_members(workspace_id)
    )
  );
CREATE POLICY workspace_member_update ON app.workspace_member FOR UPDATE
  USING (app.has_workspace_permission(workspace_id, 'members.manage'))
  WITH CHECK (app.has_workspace_permission(workspace_id, 'members.manage'));
CREATE POLICY workspace_member_delete ON app.workspace_member FOR DELETE
  USING (app.has_workspace_permission(workspace_id, 'members.manage'));

-- app.is_workspace_admin is no longer used by any policy.
DROP FUNCTION app.is_workspace_admin(uuid);

-- Invitations into a workspace: workspace and role are set together or not at all (an
-- invitation of the instance admin only creates the account).
ALTER TABLE app.invitation
  ADD COLUMN workspace_id uuid REFERENCES app.workspace (id) ON DELETE CASCADE,
  ADD COLUMN role_id uuid REFERENCES app.role (id) ON DELETE CASCADE,
  ADD CONSTRAINT invitation_workspace_role_check
    CHECK ((workspace_id IS NULL) = (role_id IS NULL));
CREATE INDEX invitation_workspace_id_idx ON app.invitation (workspace_id) WHERE workspace_id IS NOT NULL;
CREATE INDEX invitation_role_id_idx ON app.invitation (role_id) WHERE role_id IS NOT NULL;

-- One open invitation per address and workspace, and one for accounts without workspace. A new
-- one replaces the older of the same kind, so the older link stops working.
DROP INDEX app.invitation_open_email_idx;
CREATE UNIQUE INDEX invitation_open_account_idx ON app.invitation (email)
  WHERE accepted_at IS NULL AND workspace_id IS NULL;
CREATE UNIQUE INDEX invitation_open_workspace_idx ON app.invitation (email, workspace_id)
  WHERE accepted_at IS NULL AND workspace_id IS NOT NULL;

-- Accepting an invitation has no session, so the membership cannot pass the policies. This is the
-- only way around them: it inserts exactly the membership the invitation states, after checking
-- that the invitation matches the presented token hash, is open and unexpired, and that the
-- accepting account carries the invited address. Returns whether a membership was created
-- (false: none, or the account was a member already; an existing membership is never changed).
CREATE FUNCTION app.accept_workspace_invitation(p_invitation uuid, p_token_hash text, p_user uuid)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  created integer;
BEGIN
  INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT i.workspace_id, u.id, i.role_id
  FROM app.invitation i
  JOIN app.auth_user u ON u.id = p_user AND u.email = i.email
  WHERE i.id = p_invitation
    AND i.token_hash = p_token_hash
    AND i.accepted_at IS NULL
    AND i.expires_at > now()
    AND i.workspace_id IS NOT NULL
  ON CONFLICT (workspace_id, user_id) DO NOTHING;
  GET DIAGNOSTICS created = ROW_COUNT;
  RETURN created > 0;
END;
$$;
