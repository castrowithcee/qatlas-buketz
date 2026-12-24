-- Saved views of the entries of a table of a base, with the rules of app.saved_view: personal to the
-- account that created it until it is shared with everybody who sees the base.

CREATE TABLE app.base_view (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  table_id     uuid        NOT NULL,
  created_by   uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  shared       boolean     NOT NULL DEFAULT false,
  name         text        NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 100),
  presentation text        NOT NULL CHECK (presentation IN ('table', 'list')),
  options      jsonb       NOT NULL
               CHECK (jsonb_typeof(options) = 'object' AND octet_length(options::text) <= 120000),
  position     numeric     NOT NULL,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (table_id, base_id, workspace_id)
    REFERENCES app.base_table (id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_view_order_idx ON app.base_view (table_id, position, id);
CREATE INDEX base_view_created_by_idx ON app.base_view (created_by);
CREATE TRIGGER base_view_version BEFORE UPDATE ON app.base_view
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

ALTER TABLE app.base_view ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_view_select ON app.base_view FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view'))
         AND (shared OR created_by = (SELECT app.acting_account())));
CREATE POLICY base_view_insert ON app.base_view FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.view')
              AND created_by = app.acting_account() AND NOT shared);
CREATE POLICY base_view_update ON app.base_view FOR UPDATE
  USING (app.has_place_permission(base_id, 'project.view')
         AND (created_by = app.acting_account()
              OR (shared AND app.has_place_permission(base_id, 'project.manage'))));
CREATE POLICY base_view_delete ON app.base_view FOR DELETE
  USING (app.has_place_permission(base_id, 'project.view')
         AND (created_by = app.acting_account()
              OR (shared AND app.has_place_permission(base_id, 'project.manage'))));

-- A policy cannot compare with the old row: only here is sharing told apart from changing a view
-- that is shared already.
CREATE FUNCTION app.check_base_view_sharing() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.created_by IS DISTINCT FROM app.acting_account()
     OR NOT app.has_place_permission(NEW.base_id, 'project.edit') THEN
    RAISE EXCEPTION 'the view may not be shared' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER base_view_sharing BEFORE UPDATE OF shared ON app.base_view
  FOR EACH ROW WHEN (NEW.shared AND NOT OLD.shared)
  EXECUTE FUNCTION app.check_base_view_sharing();

-- Taking back the sharing of a foreign view leaves a row the actor may no longer see, which row
-- level security refuses for an update. Definer, with the same rights as the policy above. Returns
-- the new version, null when nothing was changed.
CREATE FUNCTION app.unshare_base_view(view uuid) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.base_view v SET shared = false
   WHERE v.id = view AND v.shared AND v.created_by IS NOT NULL
     AND app.has_place_permission(v.base_id, 'project.view')
     AND (v.created_by = app.acting_account()
       OR app.has_place_permission(v.base_id, 'project.manage'))
  RETURNING v.version
$$;

-- As before, with the views of bases. Its triggers on app.auth_user stay.
CREATE OR REPLACE FUNCTION app.remove_personal_views() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.saved_view v WHERE v.created_by = OLD.id AND NOT v.shared;
  DELETE FROM app.base_view v WHERE v.created_by = OLD.id AND NOT v.shared;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- Like an entry about a saved view, one about the view of a base may name the only account it is for.
ALTER TABLE app.change DROP CONSTRAINT change_check;
ALTER TABLE app.change ADD CONSTRAINT change_check CHECK (
  CASE WHEN kind IN ('access_lost', 'access_gained') THEN account_id IS NOT NULL
       WHEN object_type = 'workspace_view' THEN account_id IS NOT NULL
       ELSE account_id IS NULL
            OR object_type IN ('saved_view', 'project_list_view', 'base_view', 'file', 'task_attachment') END);

-- For recordBaseViewChange in src/lib/sync.
CREATE FUNCTION app.record_base_view_change(
  place uuid, object uuid, change_kind text, object_version integer, only_for uuid
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.has_place_permission(place, 'project.view') THEN
    RAISE EXCEPTION 'no access to the base' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(
    (SELECT b.workspace_id FROM app.base b WHERE b.id = place), place, 'base_view', object, change_kind,
    object_version, only_for);
END;
$$;

-- As before, with the views of bases: the upserts of a shared one are visible only while it is shared.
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
      WHEN object_type = 'base_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.base_view v WHERE v.shared)
      WHEN project_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
      WHEN object_type = 'workspace_member' AND object_id <> (SELECT app.acting_account()) THEN
        app.has_workspace_permission(workspace_id, 'members.manage')
      WHEN object_type = 'group' THEN
        object_id IN (SELECT app.visible_groups())
        OR app.has_workspace_permission(workspace_id, 'members.manage')
      ELSE app.is_workspace_member(workspace_id)
    END);
