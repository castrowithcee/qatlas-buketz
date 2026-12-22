-- Saved views of the tasks of a project: presentation and display options under a name. A view is
-- personal to the account that created it until it is shared with everybody who sees the project.

CREATE TABLE app.saved_view (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  project_id   uuid        NOT NULL,
  created_by   uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  shared       boolean     NOT NULL DEFAULT false,
  name         text        NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 100),
  presentation text        NOT NULL CHECK (presentation IN ('list', 'board', 'table')),
  options      jsonb       NOT NULL
               CHECK (jsonb_typeof(options) = 'object' AND octet_length(options::text) <= 40000),
  position     numeric     NOT NULL,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX saved_view_project_id_idx ON app.saved_view (project_id, position, id);
CREATE INDEX saved_view_created_by_idx ON app.saved_view (created_by);
CREATE TRIGGER saved_view_version BEFORE UPDATE ON app.saved_view
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

ALTER TABLE app.saved_view ENABLE ROW LEVEL SECURITY;
CREATE POLICY saved_view_select ON app.saved_view FOR SELECT
  USING (project_id IN (SELECT app.places_with_permission('project.view'))
         AND (shared OR created_by = (SELECT app.acting_account())));
CREATE POLICY saved_view_insert ON app.saved_view FOR INSERT
  WITH CHECK (app.has_place_permission(project_id, 'project.view')
              AND created_by = app.acting_account() AND NOT shared);
CREATE POLICY saved_view_update ON app.saved_view FOR UPDATE
  USING (app.has_place_permission(project_id, 'project.view')
         AND (created_by = app.acting_account()
              OR (shared AND app.has_place_permission(project_id, 'project.manage'))));
CREATE POLICY saved_view_delete ON app.saved_view FOR DELETE
  USING (app.has_place_permission(project_id, 'project.view')
         AND (created_by = app.acting_account()
              OR (shared AND app.has_place_permission(project_id, 'project.manage'))));

-- Taking back the sharing of a foreign view leaves a row its author may no longer see, which row
-- level security refuses for an update. Definer, with the same rights as the policy above. Returns
-- the new version, null when nothing was changed.
CREATE FUNCTION app.unshare_saved_view(view uuid) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.saved_view v SET shared = false
   WHERE v.id = view AND v.shared
     AND app.has_place_permission(v.project_id, 'project.view')
     AND (v.created_by = app.acting_account()
       OR app.has_place_permission(v.project_id, 'project.manage'))
  RETURNING v.version
$$;

-- Nobody else sees or removes the personal views of an account, so they go with it. The row of a
-- deleted account stays, only its deleted_at tells.
CREATE FUNCTION app.remove_personal_views() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.saved_view v WHERE v.created_by = OLD.id AND NOT v.shared;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER auth_user_views_deleted BEFORE DELETE ON app.auth_user
  FOR EACH ROW EXECUTE FUNCTION app.remove_personal_views();
CREATE TRIGGER auth_user_views_gone AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.remove_personal_views();

-- An entry about a saved view may name the only account it is for, like an access entry: whatever
-- concerns a personal view is for its author alone.
ALTER TABLE app.change DROP CONSTRAINT change_check;
ALTER TABLE app.change ADD CONSTRAINT change_check CHECK (
  CASE WHEN kind IN ('access_lost', 'access_gained') THEN account_id IS NOT NULL
       ELSE account_id IS NULL OR object_type = 'saved_view' END);

CREATE FUNCTION app.record_view_change(
  ws uuid, project uuid, object uuid, change_kind text, object_version integer, only_for uuid
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.has_place_permission(project, 'project.view') THEN
    RAISE EXCEPTION 'no access to the project' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.project p WHERE p.id = project AND p.workspace_id = ws) THEN
    RAISE EXCEPTION 'the project belongs to another workspace' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(ws, project, 'saved_view', object, change_kind, object_version, only_for);
END;
$$;

-- An entry without an account was made while the view was shared. Its upserts are visible only
-- while the view still is, so that the history does not tell of a view that became personal. The
-- deletion stays: it is how the others learn that the view is gone for them.
ALTER POLICY change_select ON app.change
  USING (
    CASE
      WHEN kind = 'access_lost' THEN
        account_id = (SELECT app.acting_account())
        AND CASE WHEN project_id IS NULL THEN app.token_reaches_workspace(workspace_id)
                 ELSE app.token_covers_project(project_id) END
      WHEN account_id <> (SELECT app.acting_account()) THEN false
      WHEN object_type = 'saved_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.saved_view v WHERE v.shared)
      WHEN project_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
      WHEN object_type = 'workspace_member' AND object_id <> (SELECT app.acting_account()) THEN
        app.has_workspace_permission(workspace_id, 'members.manage')
      ELSE app.is_workspace_member(workspace_id)
    END);
