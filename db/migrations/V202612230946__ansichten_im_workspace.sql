-- Saved views that belong to no project: personal to one member of a workspace. kind says what a view
-- lists, its options are the query parameters of that list.

CREATE TABLE app.workspace_view (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  created_by   uuid        NOT NULL,
  kind         text        NOT NULL CHECK (kind IN ('tasks')),
  name         text        NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 100),
  options      jsonb       NOT NULL
               CHECK (jsonb_typeof(options) = 'object' AND octet_length(options::text) <= 40000),
  position     numeric     NOT NULL,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- A view ends with the membership, and so with the account.
  FOREIGN KEY (workspace_id, created_by)
    REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX workspace_view_owner_idx
  ON app.workspace_view (workspace_id, created_by, kind, position, id);
CREATE TRIGGER workspace_view_version BEFORE UPDATE ON app.workspace_view
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- A token for single projects holds no such view: it names things of the whole workspace.
ALTER TABLE app.workspace_view ENABLE ROW LEVEL SECURITY;
CREATE POLICY workspace_view_own ON app.workspace_view
  USING (created_by = (SELECT app.acting_account())
         AND app.is_workspace_member(workspace_id)
         AND app.token_covers_workspace(workspace_id));

ALTER TABLE app.change DROP CONSTRAINT change_check;
ALTER TABLE app.change ADD CONSTRAINT change_check CHECK (
  CASE WHEN kind IN ('access_lost', 'access_gained') THEN account_id IS NOT NULL
       WHEN object_type = 'workspace_view' THEN account_id IS NOT NULL
       ELSE account_id IS NULL OR object_type IN ('saved_view', 'file', 'task_attachment') END);

-- For recordWorkspaceViewChange in src/lib/sync. The entry is always for the acting account alone.
CREATE FUNCTION app.record_workspace_view_change(
  ws uuid, object uuid, change_kind text, object_version integer
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT (app.is_workspace_member(ws) AND app.token_covers_workspace(ws)) THEN
    RAISE EXCEPTION 'no access to the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(
    ws, NULL, 'workspace_view', object, change_kind, object_version, app.acting_account());
END;
$$;

-- As before, and an entry about such a view also needs a token for the workspace.
ALTER POLICY change_select ON app.change
  USING (
    CASE
      WHEN kind = 'access_lost' THEN
        account_id = (SELECT app.acting_account())
        AND CASE WHEN project_id IS NULL THEN app.token_reaches_workspace(workspace_id)
                 ELSE app.token_covers_project(project_id) END
      WHEN account_id <> (SELECT app.acting_account()) THEN false
      WHEN object_type = 'workspace_view' THEN
        app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
      WHEN object_type = 'saved_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.saved_view v WHERE v.shared)
      WHEN project_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
      WHEN object_type = 'workspace_member' AND object_id <> (SELECT app.acting_account()) THEN
        app.has_workspace_permission(workspace_id, 'members.manage')
      WHEN object_type = 'group' THEN
        object_id IN (SELECT app.visible_groups())
        OR app.has_workspace_permission(workspace_id, 'members.manage')
      ELSE app.is_workspace_member(workspace_id)
    END);
