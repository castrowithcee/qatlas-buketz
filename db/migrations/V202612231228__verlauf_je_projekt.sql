-- Who sees the history and the earlier versions in a project: everybody whose role holds
-- project.history, or only those who manage the project. Teamspaces have no such setting.

ALTER TABLE app.project
  ADD COLUMN history_access text NOT NULL DEFAULT 'editors' CHECK (history_access IN ('editors', 'managers'));
CREATE INDEX project_history_restricted_idx ON app.project (workspace_id) INCLUDE (id)
  WHERE history_access = 'managers';

-- As before, and in a restricted project project.history counts only from a role that holds
-- project.manage too. This is the one place for that: every question about a right in a place ends
-- here. Owners hold only what comes with project.manage and need no condition. For any other
-- permission the first part of the new condition is true.
CREATE OR REPLACE FUNCTION app.account_places(account uuid, perm text)
  RETURNS TABLE (place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT r.place_id, r.workspace_id FROM app.place_roles(account) r
   WHERE r.workspace_id = ANY (ARRAY(
           SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account))
     AND r.role_id = ANY (ARRAY(
           SELECT x.id FROM app.role x JOIN app.role_permission rp ON rp.role_id = x.id
            WHERE x.level = 'project' AND rp.permission = perm))
     AND (perm <> 'project.history'
       OR r.role_id = ANY (ARRAY(
            SELECT x.id FROM app.role x JOIN app.role_permission rp ON rp.role_id = x.id
             WHERE x.level = 'project' AND rp.permission = 'project.manage'))
       OR NOT (r.place_id = ANY (ARRAY(
            SELECT p.id FROM app.project p
             WHERE p.history_access = 'managers'
               AND p.workspace_id = ANY (ARRAY(
                     SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account))))))
  UNION ALL
  SELECT o.place_id, o.workspace_id FROM app.owned_places(account) o
   WHERE EXISTS (
     SELECT 1 FROM app.role_permission m JOIN app.role_permission rp ON rp.role_id = m.role_id
      WHERE m.permission = 'project.manage' AND rp.permission = perm)
$$;

-- A restriction can end what a connection to an open page may do, see app.notify_access.
CREATE TRIGGER project_history_access_changed AFTER UPDATE OF history_access ON app.project
  FOR EACH ROW WHEN (OLD.history_access <> NEW.history_access)
  EXECUTE FUNCTION app.notify_access('workspace_id');

-- As before, and a restriction does not keep an editor from giving the role of an editor: whoever
-- gets it sees no more of the history than they do themselves.
CREATE OR REPLACE FUNCTION app.may_give_place_role(p uuid, role_uuid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM app.role_permission rp
     WHERE rp.role_id = role_uuid AND NOT app.has_place_permission(p, rp.permission)
       AND NOT (rp.permission = 'project.history' AND EXISTS (
         SELECT 1 FROM app.place_roles(app.acting_account()) r
          WHERE r.place_id = p AND app.role_has_permission(r.role_id, 'project.history'))))
$$;
