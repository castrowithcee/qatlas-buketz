-- Teamspaces: the second kind of place, for knowledge that belongs to no project. Membership, rights,
-- the last manager, the restriction of tokens (api_token.project_ids names places of every kind) and
-- the entries of the memberships come from the place.

ALTER TABLE app.place
  DROP CONSTRAINT place_kind_check,
  ADD CONSTRAINT place_kind_check CHECK (kind IN ('project', 'teamspace')),
  ADD COLUMN teamspace_id uuid GENERATED ALWAYS AS (CASE WHEN kind = 'teamspace' THEN id END) STORED;
CREATE INDEX place_teamspace_id_idx ON app.place (teamspace_id);

CREATE TABLE app.teamspace (
  id           uuid        NOT NULL PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  description  text        NOT NULL DEFAULT '',
  archived_at  timestamptz,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id),
  CONSTRAINT teamspace_place_fkey FOREIGN KEY (id)
    REFERENCES app.place (id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX teamspace_workspace_id_idx ON app.teamspace (workspace_id);

-- Also keeps a teamspace in its workspace.
ALTER TABLE app.place
  ADD CONSTRAINT place_teamspace_fkey FOREIGN KEY (teamspace_id, workspace_id)
    REFERENCES app.teamspace (id, workspace_id);

-- The coupling of a project to its place, now for every kind: the table is named like the kind.
ALTER FUNCTION app.keep_project_place() RENAME TO keep_place;
CREATE OR REPLACE FUNCTION app.keep_place() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM app.place WHERE id = OLD.id;
    RETURN OLD;
  END IF;
  INSERT INTO app.place (id, workspace_id, kind) VALUES (NEW.id, NEW.workspace_id, TG_TABLE_NAME);
  RETURN NULL;
END;
$$;
CREATE TRIGGER teamspace_place_added AFTER INSERT ON app.teamspace
  FOR EACH ROW EXECUTE FUNCTION app.keep_place();
CREATE TRIGGER teamspace_place_removed BEFORE DELETE ON app.teamspace
  FOR EACH ROW EXECUTE FUNCTION app.keep_place();

CREATE TRIGGER teamspace_version
  BEFORE UPDATE ON app.teamspace
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION app.count_version();

-- Whoever creates projects creates teamspaces as well, in custom roles too.
INSERT INTO app.role_permission (role_id, permission)
SELECT role_id, 'teamspaces.create' FROM app.role_permission WHERE permission = 'projects.create';

-- As for a project: inserted without RETURNING, because the new row passes the SELECT policy only
-- with its first membership, which follows in the same transaction. No delete.
ALTER TABLE app.teamspace ENABLE ROW LEVEL SECURITY;
CREATE POLICY teamspace_select ON app.teamspace FOR SELECT
  USING (app.has_place_permission(id, 'project.view'));
CREATE POLICY teamspace_insert ON app.teamspace FOR INSERT
  WITH CHECK (app.has_workspace_permission(workspace_id, 'teamspaces.create'));
CREATE POLICY teamspace_update ON app.teamspace FOR UPDATE
  USING (app.has_place_permission(id, 'project.manage'))
  WITH CHECK (app.has_place_permission(id, 'project.manage'));

-- The first membership of a new place needs the right to create its kind.
ALTER POLICY place_member_insert ON app.place_member
  WITH CHECK (
    app.has_place_permission(place_id, 'project.manage')
    OR (
      user_id = app.acting_account()
      AND app.place_is_new(place_id)
      AND NOT app.place_has_members(place_id)
      AND app.has_workspace_permission(workspace_id, CASE kind
        WHEN 'project' THEN 'projects.create'
        WHEN 'teamspace' THEN 'teamspaces.create'
      END)
      AND app.role_has_permission(role_id, 'project.manage')
    )
  );

-- As before, for a place of every kind.
CREATE OR REPLACE FUNCTION app.record_change(
  ws uuid, project uuid, type text, object uuid, change_kind text, object_version integer
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.is_workspace_member(ws)
     AND NOT (app.acting_account() IS NULL AND change_kind = 'delete') THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM app.place p WHERE p.id = record_change.project AND p.workspace_id <> ws) THEN
    RAISE EXCEPTION 'the place belongs to another workspace' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(ws, project, type, object, change_kind, object_version, NULL);
END;
$$;
