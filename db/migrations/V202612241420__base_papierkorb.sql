-- The trash for tables, fields and entries of bases. What is deleted keeps its rows, its values and its links
-- for as long as its workspace keeps the trash (app.trash_until).
--
-- The rows stay in the tables whose names end with _with_trash. Under the names from before are views
-- without what is in the trash, and everything reads and writes through them. So whoever adds a query
-- cannot forget it. A new column of such a table has to be added to its view as well.
--
-- What is deleted is told by few facts, each of its own, so that things come back in any order:
--
--   base_table.deleted_at      with it all of its fields and entries are away
--   base_field.deleted_at      with it the field of the other side, which has deleted_with
--   base_entry.deleted_at      with it its links, which tell of each end apart whether it is gone
--
-- Everything else follows from these and is only kept, by app.settle_base_trash: which fields are away, and
-- which of the others lack something. A link whose other table is away, and a formula or lookup that reads
-- a field which is away or lacks something itself, is not available until that is back. Nothing of it is
-- calculated, counted or changed meanwhile, as if the account could not see what it depends on.

ALTER TABLE app.base_table      RENAME TO base_table_with_trash;
ALTER TABLE app.base_field      RENAME TO base_field_with_trash;
ALTER TABLE app.base_entry      RENAME TO base_entry_with_trash;
ALTER TABLE app.base_link       RENAME TO base_link_with_trash;
ALTER TABLE app.base_lookup     RENAME TO base_lookup_with_trash;
ALTER TABLE app.base_formula    RENAME TO base_formula_with_trash;
ALTER TABLE app.base_entry_link RENAME TO base_entry_link_with_trash;

-- With the names of the columns that app.stamp_page_deletion fills.
ALTER TABLE app.base_table_with_trash
  ADD COLUMN deleted_at         timestamptz,
  ADD COLUMN deleted_by         uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN deleted_by_token   uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN deleted_token_name text,
  -- From then on the worker is deleting it for good, and nothing brings it back.
  ADD COLUMN purge_started_at   timestamptz,
  -- How many links of its entries ended while it was in the trash, because the other end was deleted for good.
  ADD COLUMN lost_links         integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT base_table_deletion_check CHECK (
    deleted_at IS NOT NULL OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name, purge_started_at) = 0);
ALTER TABLE app.base_field_with_trash
  ADD COLUMN deleted_at         timestamptz,
  ADD COLUMN deleted_by         uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN deleted_by_token   uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN deleted_token_name text,
  ADD COLUMN purge_started_at   timestamptz,
  ADD COLUMN lost_links         integer NOT NULL DEFAULT 0,
  -- The field of the other side whose deletion took this one along. It also ends with that one.
  ADD COLUMN deleted_with       uuid REFERENCES app.base_field_with_trash (id) ON DELETE CASCADE,
  -- Both only by app.settle_base_trash.
  ADD COLUMN away               boolean NOT NULL DEFAULT false,
  ADD COLUMN lacks              boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT base_field_deletion_check CHECK (
    deleted_at IS NOT NULL OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name, purge_started_at) = 0),
  -- A lookup outlives the link field that it reads through and is not available from then on.
  DROP CONSTRAINT base_field_link_field_id_table_id_base_id_workspace_id_fkey;
ALTER TABLE app.base_entry_with_trash
  ADD COLUMN deleted_at         timestamptz,
  ADD COLUMN deleted_by         uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN deleted_by_token   uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN deleted_token_name text,
  ADD COLUMN lost_links         integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT base_entry_deletion_check CHECK (
    deleted_at IS NOT NULL OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name) = 0);
-- By app.settle_base_trash as well. broken: what a formula or a lookup reads was changed while it was not
-- available, so that it no longer fits, which was found when it came back. Another formula takes that away, or
-- to delete and restore the field, which looks again.
ALTER TABLE app.base_link_with_trash    ADD COLUMN away boolean NOT NULL DEFAULT false;
ALTER TABLE app.base_lookup_with_trash  ADD COLUMN away boolean NOT NULL DEFAULT false,
                                        ADD COLUMN broken boolean NOT NULL DEFAULT false;
ALTER TABLE app.base_formula_with_trash ADD COLUMN away boolean NOT NULL DEFAULT false,
                                        ADD COLUMN broken boolean NOT NULL DEFAULT false;
-- Whether the entry at this end is in the trash.
ALTER TABLE app.base_entry_link_with_trash
  ADD COLUMN entry_gone  boolean NOT NULL DEFAULT false,
  ADD COLUMN target_gone boolean NOT NULL DEFAULT false;
-- A formula still names a field that is gone for good, and so it is known not to be available.
ALTER TABLE app.base_formula_use DROP CONSTRAINT base_formula_use_used_field_id_fkey;

CREATE INDEX base_table_trash_idx ON app.base_table_with_trash (base_id) WHERE deleted_at IS NOT NULL;
CREATE INDEX base_field_trash_idx ON app.base_field_with_trash (base_id) WHERE deleted_at IS NOT NULL;
CREATE INDEX base_field_deleted_with_idx ON app.base_field_with_trash (deleted_with) WHERE deleted_with IS NOT NULL;
CREATE INDEX base_entry_trash_idx ON app.base_entry_with_trash (base_id, deleted_at, id) WHERE deleted_at IS NOT NULL;
CREATE INDEX base_entry_trash_id_idx ON app.base_entry_with_trash (id) WHERE deleted_at IS NOT NULL;
CREATE INDEX base_table_deleted_by_idx ON app.base_table_with_trash (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX base_table_deleted_by_token_idx ON app.base_table_with_trash (deleted_by_token) WHERE deleted_by_token IS NOT NULL;
CREATE INDEX base_field_deleted_by_idx ON app.base_field_with_trash (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX base_field_deleted_by_token_idx ON app.base_field_with_trash (deleted_by_token) WHERE deleted_by_token IS NOT NULL;
CREATE INDEX base_entry_deleted_by_idx ON app.base_entry_with_trash (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX base_entry_deleted_by_token_idx ON app.base_entry_with_trash (deleted_by_token) WHERE deleted_by_token IS NOT NULL;
-- The order and the number of the entries come from the index alone, as before.
DROP INDEX app.base_entry_order_idx;
CREATE INDEX base_entry_order_idx ON app.base_entry_with_trash (table_id, position, id) WHERE deleted_at IS NULL;
-- With all entries: deleting a table for good looks them up here.
DROP INDEX app.base_entry_formula_idx;
CREATE INDEX base_entry_formula_idx ON app.base_entry_with_trash (table_id, formula_revision, id) INCLUDE (deleted_at);

-- With the rights of whoever asks, so the policies and the granted columns of the tables count.
CREATE VIEW app.base_table WITH (security_invoker = true) AS
  SELECT x.id, x.workspace_id, x.base_id, x.name, x.description, x.position, x.version, x.created_at, x.updated_at,
         x.formula_revision
    FROM app.base_table_with_trash x WHERE x.deleted_at IS NULL;
CREATE VIEW app.base_field WITH (security_invoker = true) AS
  SELECT x.id, x.workspace_id, x.base_id, x.table_id, x.name, x.description, x.type, x.number_format, x.currency,
         x.required, x.default_value, x.position, x.version, x.created_at, x.multiple, x.link_field_id, x.lacks
    FROM app.base_field_with_trash x WHERE NOT x.away;
-- An entry of a deleted table is here. It is only reached through that table, which is not.
CREATE VIEW app.base_entry WITH (security_invoker = true) AS
  SELECT x.id, x.workspace_id, x.base_id, x.table_id, x.doc, x.description, x.position, x.version, x.changed,
         x.created_at, x.created_by, x.updated_at, x.updated_by, x.formula_revision, x.formula_errors
    FROM app.base_entry_with_trash x WHERE x.deleted_at IS NULL;
CREATE VIEW app.base_link WITH (security_invoker = true) AS
  SELECT x.field_id, x.workspace_id, x.base_id, x.table_id, x.target_base_id, x.target_table_id, x.target_field_id,
         x.target_kind
    FROM app.base_link_with_trash x WHERE NOT x.away;
CREATE VIEW app.base_lookup WITH (security_invoker = true) AS
  SELECT x.field_id, x.workspace_id, x.base_id, x.table_id, x.aggregation, x.target_base_id, x.target_table_id,
         x.target_field_id
    FROM app.base_lookup_with_trash x WHERE NOT x.away;
CREATE VIEW app.base_formula WITH (security_invoker = true) AS
  SELECT x.field_id, x.workspace_id, x.base_id, x.table_id, x.source, x.result, x.stored, x.since, x.bases
    FROM app.base_formula_with_trash x WHERE NOT x.away;
CREATE VIEW app.base_entry_link WITH (security_invoker = true) AS
  SELECT x.field_id, x.base_id, x.entry_id, x.target_base_id, x.target_entry_id, x.position, x.target_position,
         x.target_task_id, x.target_project_id, x.target_page_id, x.target_id
    FROM app.base_entry_link_with_trash x WHERE NOT x.entry_gone AND NOT x.target_gone;

-- ------------------------------------------------------------------------------------- the rights

CREATE FUNCTION app.deleted_base_tables() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT t.id FROM app.base_table_with_trash t WHERE t.deleted_at IS NOT NULL $$;

ALTER POLICY base_table_select ON app.base_table_with_trash
  USING (deleted_at IS NULL AND base_id IN (SELECT app.places_with_permission('project.view')));
ALTER POLICY base_field_select ON app.base_field_with_trash
  USING (NOT away AND base_id IN (SELECT app.places_with_permission('project.view')));
ALTER POLICY base_entry_select ON app.base_entry_with_trash
  USING (deleted_at IS NULL AND base_id IN (SELECT app.places_with_permission('project.view'))
         AND table_id NOT IN (SELECT app.deleted_base_tables()));
ALTER POLICY base_link_select ON app.base_link_with_trash
  USING (NOT away AND base_id IN (SELECT app.places_with_permission('project.view'))
         AND (target_base_id IS NULL OR target_base_id IN (SELECT app.places_with_permission('project.view'))));
ALTER POLICY base_lookup_select ON app.base_lookup_with_trash
  USING (NOT away AND base_id IN (SELECT app.places_with_permission('project.view'))
         AND (target_base_id IS NULL OR target_base_id IN (SELECT app.places_with_permission('project.view'))));
-- Also one that lacks something: its text is still there to be read and changed.
ALTER POLICY base_formula_select ON app.base_formula_with_trash
  USING (base_id IN (SELECT app.places_with_permission('project.view'))
         AND bases <@ ARRAY(SELECT app.places_with_permission('project.view'))
         AND (NOT away OR field_id IN (SELECT f.id FROM app.base_field f)));
CREATE POLICY base_entry_link_not_gone ON app.base_entry_link_with_trash AS RESTRICTIVE
  USING (NOT entry_gone AND NOT target_gone);

-- A saved view is there as long as its table is.
CREATE POLICY base_view_table_not_deleted ON app.base_view AS RESTRICTIVE FOR SELECT
  USING (table_id NOT IN (SELECT app.deleted_base_tables()));

-- Only inside withTrash of src/lib/bases/trash.ts, which sets buketz.base_trash. What is in a deleted table is
-- only found again with that table. IS TRUE: with NULL the rest would be looked at for nothing.
CREATE POLICY base_table_trash_select ON app.base_table_with_trash FOR SELECT
  USING ((SELECT current_setting('buketz.base_trash', true) = 'on') IS TRUE
         AND purge_started_at IS NULL AND app.trash_until(workspace_id, deleted_at) > now()
         AND base_id IN (SELECT app.places_with_permission('project.edit')));
CREATE POLICY base_field_trash_select ON app.base_field_with_trash FOR SELECT
  USING ((SELECT current_setting('buketz.base_trash', true) = 'on') IS TRUE
         AND purge_started_at IS NULL AND app.trash_until(workspace_id, deleted_at) > now()
         AND base_id IN (SELECT app.places_with_permission('project.edit'))
         AND table_id NOT IN (SELECT app.deleted_base_tables()));
CREATE POLICY base_entry_trash_select ON app.base_entry_with_trash FOR SELECT
  USING ((SELECT current_setting('buketz.base_trash', true) = 'on') IS TRUE
         AND app.trash_until(workspace_id, deleted_at) > now()
         AND base_id IN (SELECT app.places_with_permission('project.edit'))
         AND table_id NOT IN (SELECT app.deleted_base_tables()));

CREATE TRIGGER base_table_deletion BEFORE UPDATE ON app.base_table_with_trash
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)) EXECUTE FUNCTION app.stamp_page_deletion();
CREATE TRIGGER base_field_deletion BEFORE UPDATE ON app.base_field_with_trash
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)) EXECUTE FUNCTION app.stamp_page_deletion();
CREATE TRIGGER base_entry_deletion BEFORE UPDATE ON app.base_entry_with_trash
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)) EXECUTE FUNCTION app.stamp_page_deletion();

-- As before, also for bases.
CREATE OR REPLACE FUNCTION app.rename_page_deletion_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.page SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.file SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.board SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_table_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_field_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_entry_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  RETURN NULL;
END;
$$;

-- ------------------------------------------------------------------------------------- what follows

-- Sets away and lacks in a workspace after one of the facts above has changed, and returns the fields that
-- everybody sees differently since: those that came back, and those that lack something or no longer do.
-- They have a new version, because what they depend on is a part of them. Whoever calls it holds the
-- lock of the formulas of the workspace, see lockFormulas in src/lib/bases/formula-store.ts.
CREATE FUNCTION app.settle_base_trash(ws uuid) RETURNS TABLE (settled_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone uuid[] := ARRAY(
    SELECT f.id FROM app.base_field_with_trash f JOIN app.base_table_with_trash t ON t.id = f.table_id
     WHERE f.workspace_id = ws
       AND (f.deleted_at IS NOT NULL OR f.deleted_with IS NOT NULL OR t.deleted_at IS NOT NULL));
  lacking uuid[];
BEGIN
  UPDATE app.base_link_with_trash l SET away = n.away
    FROM (SELECT k.field_id, k.field_id = ANY (gone) OR t.deleted_at IS NOT NULL AS away
            FROM app.base_link_with_trash k LEFT JOIN app.base_table_with_trash t ON t.id = k.target_table_id
           WHERE k.workspace_id = ws) n
   WHERE l.field_id = n.field_id AND l.away <> n.away;
  lacking := ARRAY(
    WITH RECURSIVE missing (id) AS (
      SELECT unnest(gone)
      UNION
      SELECT f.id FROM app.base_field_with_trash f
       WHERE f.workspace_id = ws AND CASE f.type
         WHEN 'link' THEN NOT EXISTS (SELECT 1 FROM app.base_link l WHERE l.field_id = f.id)
                      AND NOT EXISTS (SELECT 1 FROM app.base_link l WHERE l.target_field_id = f.id)
         WHEN 'lookup' THEN NOT EXISTS (SELECT 1 FROM app.base_lookup_with_trash k WHERE k.field_id = f.id AND NOT k.broken)
                         OR NOT EXISTS (SELECT 1 FROM app.base_field_with_trash n WHERE n.id = f.link_field_id)
         WHEN 'formula' THEN EXISTS (SELECT 1 FROM app.base_formula_with_trash m WHERE m.field_id = f.id AND m.broken)
                          OR EXISTS (SELECT 1 FROM app.base_formula_use u
                                      WHERE u.field_id = f.id AND NOT EXISTS (
                                        SELECT 1 FROM app.base_field_with_trash n WHERE n.id = u.used_field_id))
         ELSE false END
      UNION
      SELECT n.id FROM missing d CROSS JOIN LATERAL (
        SELECT u.field_id AS id FROM app.base_formula_use u WHERE u.used_field_id = d.id
        UNION ALL
        SELECT k.field_id FROM app.base_lookup_with_trash k WHERE k.target_field_id = d.id
        UNION ALL
        SELECT f.id FROM app.base_field_with_trash f WHERE f.link_field_id = d.id) n)
    SELECT d.id FROM missing d);
  UPDATE app.base_lookup_with_trash k SET away = NOT k.away
   WHERE k.workspace_id = ws AND k.away <> (k.field_id = ANY (lacking));
  UPDATE app.base_formula_with_trash m SET away = NOT m.away
   WHERE m.workspace_id = ws AND m.away <> (m.field_id = ANY (lacking));
  RETURN QUERY
  WITH settled AS (
    UPDATE app.base_field_with_trash f SET away = n.away, lacks = n.lacks
      FROM (SELECT x.id, x.id = ANY (gone) AS away, x.id = ANY (lacking) AND x.id <> ALL (gone) AS lacks
              FROM app.base_field_with_trash x WHERE x.workspace_id = ws) n
     WHERE f.id = n.id AND (f.away <> n.away OR f.lacks <> n.lacks)
    RETURNING f.id, f.base_id, f.version, f.away)
  SELECT s.id, s.base_id, s.version FROM settled s WHERE NOT s.away;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.settle_base_trash(uuid) FROM PUBLIC;

-- Links to a base that is gone for good.
SELECT count(*) FROM app.workspace w CROSS JOIN LATERAL app.settle_base_trash(w.id);
CREATE FUNCTION app.settle_after_base() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Not when the whole workspace goes.
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = OLD.workspace_id) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('base_formula ' || OLD.workspace_id, 0));
    PERFORM app.append_changes(OLD.workspace_id, s.place_id, 'base_field', 'upsert',
                               array_agg(s.settled_id), array_agg(s.now_version))
       FROM app.settle_base_trash(OLD.workspace_id) s GROUP BY s.place_id;
  END IF;
  RETURN NULL;
END;
$$;
-- At the end of the transaction: only then all that goes with a base is gone.
CREATE CONSTRAINT TRIGGER base_settle_removed AFTER DELETE ON app.base DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.settle_after_base();

-- Counts for an entry in the trash, and for one in a deleted table or behind a deleted field, the links
-- that end with their other end. Nobody changes these lists meanwhile, so that is all that can end them.
CREATE FUNCTION app.count_lost_base_link() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.base_entry_with_trash e SET lost_links = e.lost_links + 1
   WHERE e.deleted_at IS NOT NULL
     AND (OLD.entry_gone AND e.id = OLD.entry_id
       -- The target shows a link only in a field of its own.
       OR OLD.target_gone AND e.id = OLD.target_entry_id AND EXISTS (
         SELECT 1 FROM app.base_link_with_trash l WHERE l.field_id = OLD.field_id AND l.target_field_id IS NOT NULL));
  UPDATE app.base_table_with_trash t SET lost_links = t.lost_links + 1
    FROM app.base_link_with_trash l
   WHERE l.field_id = OLD.field_id AND l.away AND t.deleted_at IS NOT NULL
     AND (OLD.target_gone AND t.id = l.table_id
       OR OLD.entry_gone AND t.id = l.target_table_id AND l.target_field_id IS NOT NULL);
  UPDATE app.base_field_with_trash f SET lost_links = f.lost_links + 1
    FROM app.base_link_with_trash l
   WHERE l.field_id = OLD.field_id AND l.away AND f.deleted_at IS NOT NULL AND f.id IN (l.field_id, l.target_field_id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_entry_link_lost AFTER DELETE ON app.base_entry_link_with_trash
  FOR EACH ROW WHEN (OLD.entry_gone OR OLD.target_gone) EXECUTE FUNCTION app.count_lost_base_link();

-- As before, but clearing out the values of a field that is being deleted for good changes no result.
DROP TRIGGER base_entry_outdated ON app.base_entry_with_trash;
CREATE TRIGGER base_entry_outdated BEFORE UPDATE ON app.base_entry_with_trash
  FOR EACH ROW WHEN (OLD.formula_revision > 0 AND NEW.formula_revision = OLD.formula_revision
                     AND OLD.* IS DISTINCT FROM NEW.*
                     AND current_setting('buketz.base_purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION app.outdate_base_entry();

-- ------------------------------------------------------------------------------------- both ends

-- As before, but every link field is an end. One that leads to a deleted table or to what is gone for good
-- is not visible and has no link_id: nothing is found by it, and nothing can be linked.
CREATE OR REPLACE FUNCTION app.base_link_ends(t uuid) RETURNS SETOF app.base_link_end
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.multiple, CASE WHEN NOT f.lacks AND NOT app.is_place_trashed(e.other_base_id) THEN e.link_id END,
         COALESCE(e.outgoing, true), COALESCE(e.other_kind, 'entry'), e.other_base_id, e.other_table_id, o.id, o.multiple,
         COALESCE(e.other_kind <> 'entry' OR NOT f.lacks AND app.has_place_permission(e.other_base_id, 'project.view'),
                  false), b.archived_at IS NULL
    FROM app.base_field f
    LEFT JOIN (SELECT l.field_id, l.field_id AS link_id, true AS outgoing, l.target_kind AS other_kind,
                      l.target_base_id AS other_base_id, l.target_table_id AS other_table_id,
                      l.target_field_id AS other_field_id
                 FROM app.base_link_with_trash l WHERE l.table_id = t
               UNION ALL
               SELECT l.target_field_id, l.field_id, false, 'entry', l.base_id, l.table_id, l.field_id
                 FROM app.base_link_with_trash l WHERE l.target_table_id = t AND l.target_field_id IS NOT NULL) e
      ON e.field_id = f.id
    LEFT JOIN app.base b ON b.id = e.other_base_id
    LEFT JOIN app.base_field o ON o.id = e.other_field_id
   WHERE f.table_id = t AND f.type = 'link'
   ORDER BY f.position, f.id
$$;

-- As before, but also for a link to a deleted table. What is in the trash itself does not count: when it
-- comes back, app.restore_base_entries tells which of its links no longer fit.
CREATE OR REPLACE FUNCTION app.base_entries_with_several_links(field uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (SELECT count(*)::integer
            FROM (SELECT l.field_id AS link_id, true AS outgoing FROM app.base_link_with_trash l WHERE l.field_id = f.id
                  UNION ALL
                  SELECT l.field_id, false FROM app.base_link_with_trash l WHERE l.target_field_id = f.id) e
            JOIN app.base_entry b ON b.table_id = f.table_id
           WHERE (SELECT count(*) FROM (SELECT 1 FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) LIMIT 2) l) > 1)
    FROM app.base_field f
   WHERE f.id = field AND app.has_place_permission(f.base_id, 'project.manage')
$$;

-- As before, without the links of fields and tables that are away.
CREATE OR REPLACE FUNCTION app.count_hidden_base_links(kind text, object uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_link_end(kind, object) THEN (
    SELECT count(*)::integer FROM app.base_entry_link l JOIN app.base_link k ON k.field_id = l.field_id
     WHERE (l.target_task_id = object OR l.target_project_id = object OR l.target_page_id = object)
       AND l.base_id NOT IN (SELECT app.places_with_permission('project.view'))
       AND NOT app.is_place_trashed(l.base_id)
  ) ELSE 0 END
$$;

-- As before. Null as well when the table was deleted while waiting.
CREATE OR REPLACE FUNCTION app.hold_base_table(t uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  needed uuid[];
  held uuid[] := '{}';
BEGIN
  IF app.has_place_permission(place, 'project.edit') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  -- Again when a field with another side came while waiting.
  LOOP
    needed := place || ARRAY(
      SELECT l.target_base_id FROM app.base_link l WHERE l.table_id = t AND l.target_field_id IS NOT NULL
      UNION
      SELECT l.base_id FROM app.base_link l WHERE l.target_table_id = t AND l.target_field_id IS NOT NULL);
    EXIT WHEN needed <@ held;
    PERFORM 1 FROM app.base b WHERE b.id = ANY (needed) ORDER BY b.id FOR SHARE;
    held := needed;
  END LOOP;
  RETURN (SELECT b.archived_at IS NULL FROM app.base_table bt JOIN app.base b ON b.id = bt.base_id WHERE bt.id = t);
END;
$$;

-- As before, but a link without another side is held as well, together with the others in one order: whoever
-- deletes entries takes all links of their table (app.hold_base_links), and what waits for that sees them gone.
CREATE OR REPLACE FUNCTION app.hold_base_entries(t uuid, entries jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id_form CONSTANT text := '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  ids uuid[];
  tables uuid[] := ARRAY[t];
  ends app.base_link_end[];
  objects uuid[];
  ws uuid;
  held record;
BEGIN
  IF app.hold_base_table(t) IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write entries of the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  ids := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(entries) e(entry) WHERE e.entry -> 'links' <> '{}') THEN
    IF EXISTS (
      SELECT 1
        FROM jsonb_array_elements(entries) e(entry)
       CROSS JOIN LATERAL jsonb_each(e.entry -> 'links') v(field, value)
        LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field AND f.type = 'link'
       WHERE NOT CASE
         WHEN f.id IS NULL OR jsonb_typeof(v.value) <> 'array' THEN false
         WHEN NOT f.multiple AND jsonb_array_length(v.value) > 1 THEN false
         ELSE (SELECT COALESCE(bool_and(jsonb_typeof(o.id) = 'string' AND (o.id #>> '{}') ~ id_form), true)
                      AND count(DISTINCT o.id) = count(*)
                 FROM jsonb_array_elements(v.value) o(id))
       END) THEN
      RAISE EXCEPTION 'a link does not fit the fields of the table' USING ERRCODE = 'check_violation';
    END IF;
    ends := ARRAY(
      SELECT x FROM app.base_link_ends(t) x
       WHERE x.visible
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(entries) e(entry)
                      WHERE e.entry -> 'links' ? x.field_id::text));
    FOR held IN
      SELECT x.link_id, bool_or(x.other_field_id IS NOT NULL) AS from_both FROM unnest(ends) x
       WHERE x.other_kind = 'entry' GROUP BY x.link_id ORDER BY x.link_id
    LOOP
      IF held.from_both THEN
        PERFORM 1 FROM app.base_link_with_trash l WHERE l.field_id = held.link_id FOR NO KEY UPDATE;
      ELSE
        PERFORM 1 FROM app.base_link_with_trash l WHERE l.field_id = held.link_id FOR KEY SHARE;
      END IF;
    END LOOP;
    ends := ARRAY(SELECT x FROM unnest(ends) x WHERE x.other_field_id IS NOT NULL OR x.other_kind <> 'entry');
    tables := tables || ARRAY(SELECT x.other_table_id FROM unnest(ends) x WHERE x.other_kind = 'entry');
    SELECT ids || COALESCE(array_agg(o.id) FILTER (WHERE x.other_kind = 'entry'), '{}'),
           array_agg(o.id) FILTER (WHERE x.other_kind <> 'entry')
      INTO ids, objects
        FROM jsonb_array_elements(entries) e(entry)
       CROSS JOIN LATERAL jsonb_each(e.entry -> 'links') v(field, value)
        JOIN unnest(ends) x ON x.field_id::text = v.field
       CROSS JOIN LATERAL (
         SELECT l.id FROM app.base_linked_ids((e.entry ->> 'id')::uuid, x.link_id, x.outgoing) l
         UNION ALL
         SELECT w.id::uuid FROM jsonb_array_elements_text(v.value) w(id)) o;
  END IF;
  PERFORM 1 FROM app.base_entry b
    WHERE b.id = ANY (ids) AND b.table_id = ANY (tables) ORDER BY b.id FOR NO KEY UPDATE;
  IF objects IS NOT NULL THEN
    ws := (SELECT bt.workspace_id FROM app.base_table bt WHERE bt.id = t);
    PERFORM 1 FROM app.task x WHERE x.id = ANY (objects) AND x.workspace_id = ws ORDER BY x.id FOR KEY SHARE;
    PERFORM 1 FROM app.project x WHERE x.id = ANY (objects) AND x.workspace_id = ws ORDER BY x.id FOR KEY SHARE;
    PERFORM 1 FROM app.page x WHERE x.id = ANY (objects) AND x.workspace_id = ws ORDER BY x.id FOR KEY SHARE;
  END IF;
END;
$$;

-- As before. An entry that was deleted meanwhile has the outcome gone.
CREATE OR REPLACE FUNCTION app.change_base_entries(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, refused_field uuid, current_version integer, written boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[] := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  links record;
BEGIN
  -- Before the accounts, like app.delete_account.
  PERFORM app.hold_base_entries(t, entries);
  IF cardinality(ids) <> (SELECT count(*) FROM app.base_entry_with_trash b WHERE b.table_id = t AND b.id = ANY (ids)) THEN
    RAISE EXCEPTION 'not an entry of the table, or one named twice' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.check_base_values(t, entries);
  links := app.write_base_links(t, (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', b.id, 'links', e.entry -> 'links') ORDER BY e.n), '[]')
      FROM jsonb_array_elements(entries) WITH ORDINALITY e(entry, n)
      JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid
     WHERE e.entry -> 'links' <> '{}' AND NOT app.base_entry_conflicts(b.version, b.changed, e.entry)));
  RETURN QUERY
  WITH asked AS MATERIALIZED (
    SELECT b.id, b.version, b.doc, b.description, b.position, e.entry -> 'values' AS named,
           CASE WHEN app.base_entry_conflicts(b.version, b.changed, e.entry) THEN 'conflict'
                ELSE links.refused #>> ARRAY[b.id::text, 'reason'] END AS refusal,
           jsonb_strip_nulls(b.doc || COALESCE(e.entry -> 'values', '{}')) AS new_doc,
           COALESCE(e.entry ->> 'description', b.description) AS new_description,
           COALESCE((e.entry ->> 'position')::numeric, b.position) AS new_position
      FROM jsonb_array_elements(entries) e(entry)
      JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid
  ), difference AS (
    SELECT a.id, a.new_doc, a.new_description, a.new_position, l.keys, l.id AS linked_id,
           ARRAY(SELECT k FROM jsonb_object_keys(a.named) k WHERE (a.doc -> k) IS DISTINCT FROM (a.new_doc -> k)
                 UNION ALL SELECT 'description' WHERE a.new_description <> a.description
                 UNION ALL SELECT 'position' WHERE a.new_position <> a.position) AS own_keys
      FROM (SELECT * FROM asked x WHERE x.refusal IS NULL
               AND (x.new_doc <> x.doc OR x.new_description <> x.description OR x.new_position <> x.position)) a
      FULL JOIN (SELECT x.id, array_agg(DISTINCT x.field::text) AS keys
                   FROM unnest(links.touched, links.touched_fields) x(id, field) GROUP BY x.id) l ON l.id = a.id
  ), changed_now AS (
    UPDATE app.base_entry b
       SET doc = COALESCE(d.new_doc, b.doc), description = COALESCE(d.new_description, b.description),
           position = COALESCE(d.new_position, b.position),
           version = b.version + 1, updated_at = now(), updated_by = app.acting_account(),
           changed = b.changed || (SELECT jsonb_object_agg(k, b.version + 1) FROM unnest(d.own_keys || d.keys) k)
      FROM difference d
     WHERE b.id = COALESCE(d.id, d.linked_id)
    RETURNING b.id, b.base_id, b.version
  )
  SELECT COALESCE(a.id, w.id), COALESCE(w.base_id, place),
         CASE WHEN a.id IS NULL THEN NULL
              ELSE COALESCE(a.refusal, CASE WHEN w.id IS NULL THEN 'same' ELSE 'changed' END) END,
         CASE WHEN a.refusal <> 'conflict' THEN (links.refused #>> ARRAY[a.id::text, 'field'])::uuid END,
         COALESCE(w.version, a.version), w.id IS NOT NULL
    FROM asked a FULL JOIN changed_now w ON w.id = a.id
  UNION ALL
  SELECT i.id, place, 'gone', NULL, 0, false FROM unnest(ids) i (id) WHERE i.id NOT IN (SELECT a.id FROM asked a);
END;
$$;

-- As before. A new text is taken for one that lacks nothing, and what lacked only that one is there again: its
-- fields are returned as well.
CREATE OR REPLACE FUNCTION app.set_base_formulas(t uuid, formulas jsonb)
  RETURNS TABLE (written_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  settled uuid[];
  ids uuid[] := ARRAY(SELECT (x.d ->> 'id')::uuid FROM jsonb_array_elements(formulas) x (d));
  own uuid[] := ARRAY(SELECT f.id FROM app.base_field f WHERE f.id = ANY (ids) AND f.table_id = t AND f.type = 'formula');
  others uuid[] := ARRAY(SELECT i.id FROM unnest(ids) i (id) WHERE i.id <> ALL (own));
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not manage the base' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF cardinality(others) > 0 AND EXISTS (
       SELECT 1 FROM unnest(others) o (id)
        WHERE NOT EXISTS (SELECT 1 FROM app.base_formula m WHERE m.field_id = o.id)
           OR o.id NOT IN (SELECT app.base_formula_dependents(ARRAY(SELECT f.id FROM app.base_field f WHERE f.table_id = t)))) THEN
    RAISE EXCEPTION 'not a formula that depends on the table' USING ERRCODE = 'check_violation';
  END IF;

  -- Values of another type count from the next revision on, which app.outdate_base_formulas begins.
  INSERT INTO app.base_formula_with_trash AS m (field_id, workspace_id, base_id, table_id, source, result, stored, bases, since)
  SELECT f.id, f.workspace_id, f.base_id, f.table_id, x.d ->> 'source', NULLIF(x.d -> 'result', 'null'),
         (x.d ->> 'stored')::boolean, ARRAY(SELECT b.id::uuid FROM jsonb_array_elements_text(x.d -> 'bases') b (id)),
         bt.formula_revision + 1
    FROM jsonb_array_elements(formulas) x (d)
    JOIN app.base_field f ON f.id = (x.d ->> 'id')::uuid
    JOIN app.base_table bt ON bt.id = f.table_id
   WHERE f.id = ANY (own)
  ON CONFLICT (field_id) DO UPDATE
    SET broken = false, source = excluded.source, result = excluded.result, stored = excluded.stored, bases = excluded.bases,
        since = CASE WHEN m.stored AND app.base_formula_kind(m.result) = app.base_formula_kind(excluded.result)
                     THEN m.since ELSE excluded.since END;
  DELETE FROM app.base_formula_use u WHERE u.field_id = ANY (own);
  INSERT INTO app.base_formula_use (field_id, used_field_id)
  SELECT DISTINCT f.id, n.id
    FROM jsonb_array_elements(formulas) x (d)
    JOIN app.base_field f ON f.id = (x.d ->> 'id')::uuid
   CROSS JOIN LATERAL jsonb_array_elements_text(x.d -> 'uses') u (id)
    JOIN app.base_field n ON n.id = u.id::uuid AND n.workspace_id = f.workspace_id
   WHERE f.id = ANY (own);

  UPDATE app.base_formula m SET result = NULLIF(x.d -> 'result', 'null')
    FROM jsonb_array_elements(formulas) x (d)
   WHERE m.field_id = (x.d ->> 'id')::uuid AND m.field_id = ANY (others);

  -- This only wakes the trigger, which sets the version.
  UPDATE app.base_field f SET version = f.version + 1
    FROM jsonb_array_elements(formulas) x (d)
   WHERE f.id = (x.d ->> 'id')::uuid AND (f.id = ANY (others) OR f.version = (x.d ->> 'version')::integer);
  settled := ARRAY(SELECT s.settled_id
                     FROM app.settle_base_trash((SELECT bt.workspace_id FROM app.base_table bt WHERE bt.id = t)) s);
  RETURN QUERY SELECT f.id, f.base_id, f.version FROM app.base_field f WHERE f.id = ANY (ids || settled);
END;
$$;

-- ------------------------------------------------------------------------------------- the accounts

-- As before, also in the trash: what comes back from there names no deleted account.
CREATE OR REPLACE FUNCTION app.base_values_of_account(account uuid) RETURNS TABLE (entry_id uuid, field_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT e.id, f.id
    FROM app.base_field_with_trash f
   CROSS JOIN LATERAL (
     SELECT b.id FROM app.base_entry_with_trash b
      WHERE b.doc @> jsonb_build_object(f.id, account) OFFSET 0) e
   WHERE f.type = 'person'
$$;

CREATE OR REPLACE FUNCTION app.remove_account_base_defaults() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.base_field_with_trash SET default_value = NULL
   WHERE type = 'person' AND default_value = to_jsonb(NEW.id);
  RETURN NULL;
END;
$$;

-- As before. Nobody is told of what is in the trash.
CREATE OR REPLACE FUNCTION app.delete_account(target uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  fields uuid[];
  entries uuid[];
  result jsonb;
BEGIN
  PERFORM app.begin_account_action();
  -- app.remove_account_base_defaults changes them.
  fields := ARRAY(
    SELECT f.id FROM app.base_field_with_trash f
     WHERE f.type = 'person' AND f.default_value = to_jsonb(target)
     ORDER BY f.id FOR NO KEY UPDATE);
  entries := ARRAY(
    SELECT b.id FROM app.base_entry_with_trash b
     WHERE b.id IN (SELECT v.entry_id FROM app.base_values_of_account(target) v)
     ORDER BY b.id FOR NO KEY UPDATE OF b);
  result := app.delete_account_outside_bases(target);
  IF result ->> 'status' <> 'deleted' THEN
    RETURN result;
  END IF;
  -- From the lock on the account on, no value can name it any more.
  IF EXISTS (SELECT 1 FROM app.base_values_of_account(target) v WHERE v.entry_id <> ALL (entries)) THEN
    RAISE EXCEPTION 'could not serialize the change of an account' USING ERRCODE = 'serialization_failure';
  END IF;
  WITH named AS (
    SELECT v.entry_id, array_agg(v.field_id::text) AS keys
      FROM app.base_values_of_account(target) v GROUP BY v.entry_id
  ), emptied AS (
    UPDATE app.base_entry_with_trash b
       SET doc = b.doc - n.keys, version = b.version + 1, updated_at = now(),
           changed = b.changed || (SELECT jsonb_object_agg(k, b.version + 1) FROM unnest(n.keys) k)
      FROM named n WHERE b.id = n.entry_id
    RETURNING b.id
  )
  SELECT COALESCE(array_agg(m.id), '{}') INTO entries FROM emptied m;
  PERFORM app.append_changes(g.workspace_id, g.base_id, g.type, 'upsert', g.ids, g.versions)
     FROM (SELECT c.workspace_id, c.base_id, c.type,
                  array_agg(c.id ORDER BY c.id) AS ids, array_agg(c.version ORDER BY c.id) AS versions
             FROM (SELECT f.workspace_id, f.base_id, 'base_field' AS type, f.id, f.version
                     FROM app.base_field f WHERE f.id = ANY (fields)
                   UNION ALL
                   SELECT b.workspace_id, b.base_id, 'base_entry', b.id, b.version
                     FROM app.base_entry b
                    WHERE b.id = ANY (entries) AND b.table_id IN (SELECT bt.id FROM app.base_table bt)) c
            GROUP BY c.workspace_id, c.base_id, c.type
            ORDER BY c.workspace_id, c.base_id, c.type) g;
  RETURN result;
END;
$$;
