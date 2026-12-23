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
