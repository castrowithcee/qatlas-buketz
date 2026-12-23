-- Saved views of the project overview of a workspace. A view is personal to the member who created
-- it until it is shared with everybody in the workspace.

CREATE TABLE app.project_list_view (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Null once the author is no member any more: coming back does not make the view theirs again.
  created_by   uuid,
  shared       boolean     NOT NULL DEFAULT false,
  name         text        NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 100),
  presentation text        NOT NULL CHECK (presentation IN ('table', 'board')),
  options      jsonb       NOT NULL
               CHECK (jsonb_typeof(options) = 'object' AND octet_length(options::text) <= 40000),
  position     numeric     NOT NULL,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (shared OR created_by IS NOT NULL),
  FOREIGN KEY (workspace_id, created_by)
    REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE SET NULL (created_by)
);
CREATE INDEX project_list_view_order_idx ON app.project_list_view (workspace_id, position, id);
CREATE INDEX project_list_view_author_idx ON app.project_list_view (workspace_id, created_by);
CREATE TRIGGER project_list_view_version BEFORE UPDATE ON app.project_list_view
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- A token for single projects sees none: names and options can tell of the others.
ALTER TABLE app.project_list_view ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_list_view_select ON app.project_list_view FOR SELECT
  USING (app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
         AND (shared OR created_by = (SELECT app.acting_account())));
CREATE POLICY project_list_view_insert ON app.project_list_view FOR INSERT
  WITH CHECK (app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
              AND created_by = app.acting_account() AND NOT shared);
CREATE POLICY project_list_view_update ON app.project_list_view FOR UPDATE
  USING (app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
         AND (created_by = app.acting_account()
              OR (shared AND app.has_workspace_permission(workspace_id, 'workspace_settings.manage'))));
CREATE POLICY project_list_view_delete ON app.project_list_view FOR DELETE
  USING (app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
         AND (created_by = app.acting_account()
              OR (shared AND app.has_workspace_permission(workspace_id, 'workspace_settings.manage'))));

-- A policy cannot compare with the old row: only here is sharing told apart from changing a view
-- that is shared already.
CREATE FUNCTION app.check_project_list_view_sharing() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.created_by IS DISTINCT FROM app.acting_account()
     OR NOT app.has_workspace_permission(NEW.workspace_id, 'projects.create') THEN
    RAISE EXCEPTION 'the view may not be shared' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_list_view_sharing BEFORE UPDATE OF shared ON app.project_list_view
  FOR EACH ROW WHEN (NEW.shared AND NOT OLD.shared)
  EXECUTE FUNCTION app.check_project_list_view_sharing();

-- Taking back the sharing of a foreign view leaves a row the actor may no longer see, which row
-- level security refuses for an update. Definer, with the same rights as the policy above. Returns
-- the new version, null when nothing was changed.
CREATE FUNCTION app.unshare_project_list_view(view uuid) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.project_list_view v SET shared = false
   WHERE v.id = view AND v.shared AND v.created_by IS NOT NULL
     AND app.is_workspace_member(v.workspace_id) AND app.token_covers_workspace(v.workspace_id)
     AND (v.created_by = app.acting_account()
       OR app.has_workspace_permission(v.workspace_id, 'workspace_settings.manage'))
  RETURNING v.version
$$;

-- Personal views end with the membership, and so with the account. Before the foreign key would
-- clear their author.
CREATE FUNCTION app.remove_personal_project_list_views() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.project_list_view v
   WHERE v.workspace_id = OLD.workspace_id AND v.created_by = OLD.user_id AND NOT v.shared;
  RETURN OLD;
END;
$$;
CREATE TRIGGER workspace_member_project_list_views BEFORE DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.remove_personal_project_list_views();

-- Entries about such a view belong to no project. Like those about a saved view they name the
-- author of a personal one.
ALTER TABLE app.change DROP CONSTRAINT change_check;
ALTER TABLE app.change ADD CONSTRAINT change_check CHECK (
  CASE WHEN kind IN ('access_lost', 'access_gained') THEN account_id IS NOT NULL
       WHEN object_type = 'workspace_view' THEN account_id IS NOT NULL
       ELSE account_id IS NULL
            OR object_type IN ('saved_view', 'project_list_view', 'file', 'task_attachment') END);

-- For recordProjectViewChange in src/lib/sync.
CREATE FUNCTION app.record_project_list_view_change(
  ws uuid, object uuid, change_kind text, object_version integer, only_for uuid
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
    ws, NULL, 'project_list_view', object, change_kind, object_version, only_for);
END;
$$;

-- As before, with the views of the project overview: none for a token for single projects, and the
-- upserts of a shared one only while it is shared.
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
      WHEN object_type = 'project_list_view' THEN
        app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
        AND (kind <> 'upsert' OR account_id IS NOT NULL
             OR object_id IN (SELECT v.id FROM app.project_list_view v WHERE v.shared))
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
