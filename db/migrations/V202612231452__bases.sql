-- Bases: the third kind of place, for structured data in tables. Membership, groups, rights, the last
-- manager, the restriction of tokens and the entries of the memberships come from the place. Rights
-- count for the whole base, never for a single table.

ALTER TABLE app.place
  DROP CONSTRAINT place_kind_check,
  ADD CONSTRAINT place_kind_check CHECK (kind IN ('project', 'teamspace', 'base')),
  ADD COLUMN base_id uuid GENERATED ALWAYS AS (CASE WHEN kind = 'base' THEN id END) STORED;
CREATE INDEX place_base_id_idx ON app.place (base_id);

CREATE TABLE app.base (
  id           uuid        NOT NULL PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  description  text        NOT NULL DEFAULT '',
  archived_at  timestamptz,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id),
  CONSTRAINT base_place_fkey FOREIGN KEY (id)
    REFERENCES app.place (id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX base_workspace_id_idx ON app.base (workspace_id);

-- Also keeps a base in its workspace.
ALTER TABLE app.place
  ADD CONSTRAINT place_base_fkey FOREIGN KEY (base_id, workspace_id)
    REFERENCES app.base (id, workspace_id);

CREATE TRIGGER base_place_added AFTER INSERT ON app.base
  FOR EACH ROW EXECUTE FUNCTION app.keep_place();
CREATE TRIGGER base_place_removed BEFORE DELETE ON app.base
  FOR EACH ROW EXECUTE FUNCTION app.keep_place();
CREATE TRIGGER base_touch BEFORE UPDATE ON app.base
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.touch_task();
CREATE TRIGGER base_version BEFORE UPDATE ON app.base
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- Whoever creates teamspaces creates bases as well, in custom roles too.
INSERT INTO app.role_permission (role_id, permission)
SELECT role_id, 'bases.create' FROM app.role_permission WHERE permission = 'teamspaces.create';

-- As for a teamspace: inserted without RETURNING, because the new row passes the SELECT policy only
-- with its first membership, which follows in the same transaction. No delete.
ALTER TABLE app.base ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_select ON app.base FOR SELECT
  USING (id IN (SELECT app.places_with_permission('project.view')));
CREATE POLICY base_insert ON app.base FOR INSERT
  WITH CHECK (app.has_workspace_permission(workspace_id, 'bases.create'));
CREATE POLICY base_update ON app.base FOR UPDATE
  USING (app.has_place_permission(id, 'project.manage'))
  WITH CHECK (app.has_place_permission(id, 'project.manage'));

-- As before, and for the first membership of a new base the right to create one.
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
        WHEN 'base' THEN 'bases.create'
      END)
      AND app.role_has_permission(role_id, 'project.manage')
    )
  );

CREATE OR REPLACE FUNCTION app.owner_reaches(kind text) RETURNS boolean
  LANGUAGE sql IMMUTABLE AS $$ SELECT kind IN ('project', 'teamspace', 'base') $$;

-- As before, and for whoever may create bases.
CREATE OR REPLACE FUNCTION app.own_groups(ws uuid)
  RETURNS TABLE (id uuid, name text, description text, member_count integer, external_count integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.id, g.name, g.description, c.members, c.external
    FROM app.account_group_member own
    JOIN app.account_group g ON g.id = own.group_id
   CROSS JOIN LATERAL (
     SELECT count(*)::integer AS members, (count(*) FILTER (WHERE r.workspace_id IS NULL AND r.key = 'guest'))::integer AS external
       FROM app.account_group_member gm
       JOIN app.workspace_member wm ON wm.workspace_id = gm.workspace_id AND wm.user_id = gm.user_id
       JOIN app.role r ON r.id = wm.role_id
      WHERE gm.group_id = g.id) c
   WHERE own.user_id = app.acting_account() AND own.workspace_id = ws AND app.acting_token() IS NULL
     AND (app.has_workspace_permission(ws, 'projects.create')
       OR app.has_workspace_permission(ws, 'teamspaces.create')
       OR app.has_workspace_permission(ws, 'bases.create'))
$$;

-- As before, but only a project or a teamspace takes pages and files, a base holds tables instead.
CREATE OR REPLACE FUNCTION app.place_is_open(p uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  archived timestamptz;
BEGIN
  SELECT archived_at INTO archived FROM app.project WHERE id = p FOR SHARE;
  IF NOT FOUND THEN
    SELECT archived_at INTO archived FROM app.teamspace WHERE id = p FOR SHARE;
  END IF;
  RETURN FOUND AND archived IS NULL;
END;
$$;

CREATE TABLE app.base_table (
  id           uuid        NOT NULL PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  description  text        NOT NULL DEFAULT '',
  position     numeric     NOT NULL,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_table_order_idx ON app.base_table (base_id, position, id);
CREATE TRIGGER base_table_touch BEFORE UPDATE ON app.base_table
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.touch_task();
CREATE TRIGGER base_table_version BEFORE UPDATE ON app.base_table
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- A table never changes its base.
REVOKE UPDATE ON app.base_table FROM buketz_app;
GRANT UPDATE (name, description, position) ON app.base_table TO buketz_app;

-- The tables are the structure of the base, which belongs to those who manage it. No delete.
ALTER TABLE app.base_table ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_table_select ON app.base_table FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view')));
CREATE POLICY base_table_insert ON app.base_table FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.manage'));
CREATE POLICY base_table_update ON app.base_table FOR UPDATE
  USING (app.has_place_permission(base_id, 'project.manage'))
  WITH CHECK (app.has_place_permission(base_id, 'project.manage'));

-- A base is found with its tables, which have no kind of their own.
INSERT INTO app.search_kind VALUES ('base');

CREATE FUNCTION app.search_source_base(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT b.id, b.workspace_id, ARRAY[b.id], NULL, NULL::uuid, b.name,
         concat_ws(chr(10), NULLIF(b.description, ''), t.body), NULL::uuid, NULL,
         false, greatest(b.updated_at, t.updated_at), NULL::uuid, '{}'::uuid[], b.archived_at IS NOT NULL
    FROM app.base b
   CROSS JOIN LATERAL (
     SELECT string_agg(concat_ws(chr(10), bt.name, NULLIF(bt.description, '')), chr(10)
                       ORDER BY bt.position, bt.id) AS body,
            max(bt.updated_at) AS updated_at
       FROM app.base_table bt WHERE bt.base_id = b.id) t
   WHERE ids IS NULL OR b.id = ANY (ids)
$$;

CREATE TRIGGER base_search_added AFTER INSERT ON app.base REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base', 'id');
CREATE TRIGGER base_search_changed AFTER UPDATE ON app.base REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base', 'id');
CREATE TRIGGER base_search_removed AFTER DELETE ON app.base REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base', 'id');
CREATE TRIGGER base_table_search_added AFTER INSERT ON app.base_table REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base', 'base_id');
CREATE TRIGGER base_table_search_changed AFTER UPDATE ON app.base_table REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base', 'base_id');
CREATE TRIGGER base_table_search_removed AFTER DELETE ON app.base_table REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base', 'base_id');
