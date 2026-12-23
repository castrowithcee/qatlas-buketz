-- Links of entries: a field of type link has entries of one table of the workspace as its value, which
-- may be its own table or one of another base, or tasks, projects or pages of the workspace. With
-- another side the target table has a field as well, and both read and write the same rows. A link is
-- one row, never part of a document.
--
-- What the account may not see is only told as a number, never by id, name, table or base. Entries of
-- a table are hidden all together with their base, tasks, projects and pages each on its own. One in
-- the trash keeps its links and until it is restored is neither shown nor counted.

ALTER TABLE app.base_field
  DROP CONSTRAINT base_field_type_check,
  ADD CONSTRAINT base_field_type_check CHECK (type IN (
    'text', 'number', 'date', 'checkbox', 'single_select', 'multi_select', 'person',
    'long_text', 'url', 'email', 'created_at', 'updated_at', 'created_by', 'updated_by', 'link')),
  -- Whether an entry may have several links in the field.
  ADD COLUMN multiple boolean,
  ADD CHECK ((type = 'link') = (multiple IS NOT NULL)),
  -- The other side and those who do not see the target could not keep to it.
  ADD CHECK (type <> 'link' OR (NOT required AND default_value IS NULL));
GRANT UPDATE (multiple) ON app.base_field TO buketz_app;

-- What a field links to. Apart from app.base_field, whose rows everybody reads who sees its base.
CREATE TABLE app.base_link (
  field_id        uuid NOT NULL PRIMARY KEY,
  workspace_id    uuid NOT NULL,
  base_id         uuid NOT NULL,
  table_id        uuid NOT NULL,
  -- Both of an entry alone.
  target_base_id  uuid,
  target_table_id uuid,
  -- The field of the other side. Null: only this one shows the links.
  target_field_id uuid UNIQUE CHECK (target_field_id <> field_id),
  target_kind     text NOT NULL DEFAULT 'entry' CHECK (target_kind IN ('entry', 'task', 'project', 'page')),
  CHECK (CASE WHEN target_kind = 'entry' THEN num_nulls(target_base_id, target_table_id) = 0
              ELSE num_nonnulls(target_base_id, target_table_id, target_field_id) = 0 END),
  FOREIGN KEY (field_id, table_id, base_id, workspace_id)
    REFERENCES app.base_field (id, table_id, base_id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_table_id, target_base_id, workspace_id)
    REFERENCES app.base_table (id, base_id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_field_id, target_table_id, target_base_id, workspace_id)
    REFERENCES app.base_field (id, table_id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_link_table_idx ON app.base_link (table_id);
CREATE INDEX base_link_target_table_idx ON app.base_link (target_table_id);

CREATE TABLE app.base_entry_link (
  field_id        uuid   NOT NULL REFERENCES app.base_link (field_id) ON DELETE CASCADE,
  base_id         uuid   NOT NULL,
  entry_id        uuid   NOT NULL REFERENCES app.base_entry (id) ON DELETE CASCADE,
  target_base_id  uuid,
  target_entry_id uuid   REFERENCES app.base_entry (id) ON DELETE CASCADE,
  -- The place in the list of the entry and in that of the target. A list that is set counts from 1,
  -- what the other end adds comes from the sequence and thereby stands behind.
  position        bigint NOT NULL,
  target_position bigint NOT NULL,
  target_task_id    uuid REFERENCES app.task (id) ON DELETE CASCADE,
  target_project_id uuid REFERENCES app.project (id) ON DELETE CASCADE,
  target_page_id    uuid REFERENCES app.page (id) ON DELETE CASCADE,
  target_id         uuid NOT NULL GENERATED ALWAYS AS
                      (COALESCE(target_entry_id, target_task_id, target_project_id, target_page_id)) STORED,
  CHECK (num_nonnulls(target_entry_id, target_task_id, target_project_id, target_page_id) = 1),
  CHECK ((target_base_id IS NULL) = (target_entry_id IS NULL)),
  UNIQUE (entry_id, field_id, target_id)
);
CREATE INDEX base_entry_link_field_idx ON app.base_entry_link (field_id);
CREATE INDEX base_entry_link_target_entry_idx ON app.base_entry_link (target_entry_id, field_id)
  WHERE target_entry_id IS NOT NULL;
CREATE INDEX base_entry_link_target_task_idx ON app.base_entry_link (target_task_id, field_id, entry_id)
  WHERE target_task_id IS NOT NULL;
CREATE INDEX base_entry_link_target_project_idx ON app.base_entry_link (target_project_id, field_id, entry_id)
  WHERE target_project_id IS NOT NULL;
CREATE INDEX base_entry_link_target_page_idx ON app.base_entry_link (target_page_id, field_id, entry_id)
  WHERE target_page_id IS NOT NULL;
CREATE SEQUENCE app.base_entry_link_position START 1000000 OWNED BY app.base_entry_link.position;

REVOKE UPDATE, DELETE ON app.base_link FROM buketz_app;
REVOKE INSERT, UPDATE, DELETE ON app.base_entry_link FROM buketz_app;
REVOKE ALL ON SEQUENCE app.base_entry_link_position FROM buketz_app;

ALTER TABLE app.base_link ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_link_select ON app.base_link FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view'))
     AND (target_base_id IS NULL OR target_base_id IN (SELECT app.places_with_permission('project.view'))));
CREATE POLICY base_link_insert ON app.base_link FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.manage')
     AND (target_base_id IS NULL OR app.has_place_permission(target_base_id,
           CASE WHEN target_field_id IS NULL THEN 'project.view' ELSE 'project.manage' END)));

ALTER TABLE app.base_entry_link ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_entry_link_select ON app.base_entry_link FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view'))
     AND CASE
       WHEN target_entry_id IS NOT NULL THEN target_base_id IN (SELECT app.places_with_permission('project.view'))
       WHEN target_task_id IS NOT NULL THEN
         EXISTS (SELECT 1 FROM app.task t WHERE t.id = base_entry_link.target_task_id AND t.deleted_at IS NULL)
       WHEN target_project_id IS NOT NULL THEN
         EXISTS (SELECT 1 FROM app.project p WHERE p.id = base_entry_link.target_project_id)
       ELSE EXISTS (SELECT 1 FROM app.page p WHERE p.id = base_entry_link.target_page_id AND p.deleted_at IS NULL)
     END);

-- ------------------------------------------------------------------------------------- both ends

-- A link field from the view of its own table, whichever end it is.
CREATE TYPE app.base_link_end AS (
  field_id       uuid,
  multiple       boolean,
  -- app.base_link.field_id, and whether this is that field.
  link_id        uuid,
  outgoing       boolean,
  -- app.base_link.target_kind. Base and table only of an entry.
  other_kind     text,
  other_base_id  uuid,
  other_table_id uuid,
  -- Null without another side.
  other_field_id uuid,
  other_multiple boolean,
  -- Whether the account sees the other base, and whether that is in use. Without one it is visible,
  -- and app.base_link_targets tells about each target.
  visible        boolean,
  open           boolean
);

CREATE FUNCTION app.base_link_ends(t uuid) RETURNS SETOF app.base_link_end
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.multiple, e.link_id, e.outgoing, e.other_kind, e.other_base_id, e.other_table_id, o.id, o.multiple,
         e.other_kind <> 'entry' OR app.has_place_permission(e.other_base_id, 'project.view'), b.archived_at IS NULL
    FROM (SELECT l.field_id, l.field_id AS link_id, true AS outgoing, l.target_kind AS other_kind,
                 l.target_base_id AS other_base_id, l.target_table_id AS other_table_id,
                 l.target_field_id AS other_field_id
            FROM app.base_link l WHERE l.table_id = t
          UNION ALL
          SELECT l.target_field_id, l.field_id, false, 'entry', l.base_id, l.table_id, l.field_id
            FROM app.base_link l WHERE l.target_table_id = t AND l.target_field_id IS NOT NULL) e
    JOIN app.base_field f ON f.id = e.field_id
    LEFT JOIN app.base b ON b.id = e.other_base_id
    LEFT JOIN app.base_field o ON o.id = e.other_field_id
   ORDER BY f.position, f.id
$$;
REVOKE EXECUTE ON FUNCTION app.base_link_ends(uuid) FROM PUBLIC;

-- What an entry is linked with at one end. Without a search_path of its own, so that PostgreSQL can
-- make it part of the statement.
CREATE FUNCTION app.base_linked_ids(entry uuid, link uuid, outgoing boolean)
  RETURNS TABLE (id uuid, place bigint)
  LANGUAGE sql STABLE
AS $$
  SELECT l.target_id, l.position FROM app.base_entry_link l
   WHERE outgoing AND l.entry_id = entry AND l.field_id = link
  UNION ALL
  SELECT l.entry_id, l.target_position FROM app.base_entry_link l
   WHERE NOT outgoing AND l.target_entry_id = entry AND l.field_id = link
$$;
REVOKE EXECUTE ON FUNCTION app.base_linked_ids(uuid, uuid, boolean) FROM PUBLIC;

-- Those of these tasks, projects or pages of the workspace that are not in the trash, and whether the
-- account sees them. The same answer as app.sees_link_end, which asks for one at a time and takes a
-- second for a thousand.
CREATE FUNCTION app.base_link_targets(ws uuid, kind text, ids uuid[])
  RETURNS TABLE (id uuid, name text, visible boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  -- Whatever the reader of the entries sets for its own statement.
  SET enable_nestloop = on
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v(id))
  SELECT t.id, t.title, EXISTS (SELECT 1 FROM app.task_project tp
                                 WHERE tp.task_id = t.id AND tp.project_id IN (SELECT v.id FROM places v))
    FROM app.task t WHERE kind = 'task' AND t.id = ANY (ids) AND t.workspace_id = ws AND t.deleted_at IS NULL
  UNION ALL
  SELECT p.id, p.name, p.id IN (SELECT v.id FROM places v)
    FROM app.project p WHERE kind = 'project' AND p.id = ANY (ids) AND p.workspace_id = ws
  UNION ALL
  SELECT p.id, p.title, p.place_id IN (SELECT v.id FROM places v)
    FROM app.page p WHERE kind = 'page' AND p.id = ANY (ids) AND p.workspace_id = ws AND p.deleted_at IS NULL
$$;
REVOKE EXECUTE ON FUNCTION app.base_link_targets(uuid, text, uuid[]) FROM PUBLIC;

-- ----------------------------------------------------------------------------------------- writing

-- As before, and also holds the bases of the other sides, whose entries change with those of the
-- table. Always in the order of their ids, like whoever changes the fields of two bases.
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
  RETURN (SELECT b.archived_at IS NULL FROM app.base b WHERE b.id = place);
END;
$$;

-- As before. Links are no values, they are written apart, and what is read through them never is.
CREATE OR REPLACE FUNCTION app.check_base_values(t uuid, entries jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id_form CONSTANT text := '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  accounts uuid[];
BEGIN
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'values') v(field, value)
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field
     WHERE NOT CASE
       WHEN f.id IS NULL OR f.type IN ('created_at', 'updated_at', 'created_by', 'updated_by', 'link', 'lookup')
         THEN false
       WHEN v.value = 'null'::jsonb THEN true
       WHEN f.type = 'number' THEN jsonb_typeof(v.value) = 'number'
       WHEN f.type = 'checkbox' THEN jsonb_typeof(v.value) = 'boolean'
       WHEN f.type = 'multi_select' THEN
         CASE WHEN jsonb_typeof(v.value) = 'array' THEN
           jsonb_array_length(v.value) > 0
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v.value) o(id)
                            WHERE jsonb_typeof(o.id) <> 'string' OR (o.id #>> '{}') !~ id_form)
         ELSE false END
       WHEN jsonb_typeof(v.value) <> 'string' THEN false
       WHEN f.type IN ('single_select', 'person') THEN (v.value #>> '{}') ~ id_form
       WHEN f.type = 'date' THEN (v.value #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       ELSE (v.value #>> '{}') ~ '\S'
     END) THEN
    RAISE EXCEPTION 'a value does not fit the fields of the table' USING ERRCODE = 'check_violation';
  END IF;
  accounts := ARRAY(
    SELECT DISTINCT (v.value #>> '{}')::uuid
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'values') v(field, value)
      JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field AND f.type = 'person'
     WHERE v.value <> 'null'::jsonb);
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (accounts) ORDER BY u.id FOR SHARE;
  IF EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = ANY (accounts) AND u.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the account is locked or deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_open';
  END IF;
END;
$$;

-- Takes all locks for writing these entries of the table: [{ id, links? }], links by field with the
-- ids of a whole list each. After the bases come the links with another side, so that nobody else
-- changes their lists, then the entries of both ends by their id, and then the tasks, projects and
-- pages that are linked or were. Nobody waits for a lock of an earlier step, so writing from both ends
-- at once cannot end in a deadlock, and neither can deleting for good what a list is losing.
CREATE FUNCTION app.hold_base_entries(t uuid, entries jsonb) RETURNS void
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
       WHERE (x.other_field_id IS NOT NULL AND x.visible OR x.other_kind <> 'entry')
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(entries) e(entry)
                      WHERE e.entry -> 'links' ? x.field_id::text));
    PERFORM 1 FROM app.base_link l
      WHERE l.field_id IN (SELECT x.link_id FROM unnest(ends) x WHERE x.other_kind = 'entry')
      ORDER BY l.field_id FOR NO KEY UPDATE;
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

-- Sets the list of an entry at one end. Returns the entries that were added or removed, null when the
-- list is the same as before. A list that the account does not see stays when it is emptied, and it
-- cannot add to it. Of tasks, projects and pages the list is what the account sees: the others stay
-- behind it in their order, unless the field takes one link and gets a new one. Whether an id is
-- hidden, in the trash or does not exist makes no difference, not even for the ids that are in the
-- list. The caller holds all locks.
CREATE FUNCTION app.set_base_links(place uuid, entry uuid, e app.base_link_end, targets uuid[]) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid := (SELECT b.workspace_id FROM app.base b WHERE b.id = place);
  before uuid[];
  shown uuid[];
  others uuid[];
  added uuid[];
  removed uuid[];
BEGIN
  IF NOT e.visible AND cardinality(targets) = 0 THEN
    RETURN NULL;
  END IF;
  IF e.visible THEN
    before := ARRAY(SELECT l.id FROM app.base_linked_ids(entry, e.link_id, e.outgoing) l ORDER BY l.place, l.id);
    IF e.other_kind = 'entry' THEN
      shown := before;
    ELSE
      SELECT COALESCE(array_agg(b.id ORDER BY b.n) FILTER (WHERE x.visible), '{}'),
             COALESCE(array_agg(b.id ORDER BY b.n) FILTER (WHERE x.visible IS NOT TRUE), '{}')
        INTO shown, others
        FROM unnest(before) WITH ORDINALITY b(id, n)
        LEFT JOIN app.base_link_targets(ws, e.other_kind, before) x ON x.id = b.id;
    END IF;
    IF shown = targets THEN
      RETURN NULL;
    END IF;
  END IF;
  IF e.other_kind <> 'entry' THEN
    IF cardinality(targets) > (
      SELECT count(*) FROM app.base_link_targets(ws, e.other_kind, targets) x WHERE x.visible) THEN
      RAISE EXCEPTION 'nothing that the account can link'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'link_unknown';
    END IF;
    IF e.multiple OR cardinality(targets) = 0 THEN
      targets := targets || others;
    END IF;
  END IF;
  added := ARRAY(SELECT unnest(targets) EXCEPT SELECT unnest(before));
  removed := ARRAY(SELECT unnest(before) EXCEPT SELECT unnest(targets));
  IF NOT e.visible OR e.other_kind = 'entry' AND cardinality(added) > (
    SELECT count(*) FROM app.base_entry b WHERE b.id = ANY (added) AND b.table_id = e.other_table_id) THEN
    RAISE EXCEPTION 'not an entry of the linked table'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'link_unknown';
  END IF;
  IF e.other_field_id IS NOT NULL AND NOT e.open AND cardinality(added || removed) > 0 THEN
    RAISE EXCEPTION 'the base of the other side is archived'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'link_archived';
  END IF;
  IF e.other_multiple IS FALSE AND EXISTS (
    SELECT 1 FROM unnest(added) a(id)
     CROSS JOIN LATERAL app.base_linked_ids(a.id, e.link_id, NOT e.outgoing) l) THEN
    RAISE EXCEPTION 'the other side takes one link and has it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'link_taken';
  END IF;
  IF e.outgoing THEN
    DELETE FROM app.base_entry_link l
     WHERE l.entry_id = entry AND l.field_id = e.link_id AND l.target_id = ANY (removed);
    UPDATE app.base_entry_link l SET position = n.n
      FROM unnest(targets) WITH ORDINALITY n(id, n)
     WHERE l.entry_id = entry AND l.field_id = e.link_id AND l.target_id = n.id AND l.position <> n.n;
    INSERT INTO app.base_entry_link
           (field_id, base_id, entry_id, target_base_id, target_entry_id, target_task_id, target_project_id,
            target_page_id, position, target_position)
    SELECT e.link_id, place, entry, e.other_base_id,
           CASE e.other_kind WHEN 'entry' THEN n.id END, CASE e.other_kind WHEN 'task' THEN n.id END,
           CASE e.other_kind WHEN 'project' THEN n.id END, CASE e.other_kind WHEN 'page' THEN n.id END,
           n.n, nextval('app.base_entry_link_position')
      FROM unnest(targets) WITH ORDINALITY n(id, n) WHERE n.id = ANY (added);
  ELSE
    DELETE FROM app.base_entry_link l
     WHERE l.target_entry_id = entry AND l.field_id = e.link_id AND l.entry_id = ANY (removed);
    UPDATE app.base_entry_link l SET target_position = n.n
      FROM unnest(targets) WITH ORDINALITY n(id, n)
     WHERE l.target_entry_id = entry AND l.field_id = e.link_id AND l.entry_id = n.id AND l.target_position <> n.n;
    INSERT INTO app.base_entry_link
           (field_id, base_id, entry_id, target_base_id, target_entry_id, position, target_position)
    SELECT e.link_id, e.other_base_id, n.id, place, entry, nextval('app.base_entry_link_position'), n.n
      FROM unnest(targets) WITH ORDINALITY n(id, n) WHERE n.id = ANY (added);
  END IF;
  RETURN added || removed;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.set_base_links(uuid, uuid, app.base_link_end, uuid[]) FROM PUBLIC;

-- Writes the links of entries, [{ id, links }], all at once, which takes a fraction of the time. Only
-- when none can be refused and none depends on another: the entries link to visible ones of another
-- table, or of their own without another side, which take any number of links. Otherwise it writes
-- nothing and touched is null. The same outcome as app.set_base_links for one after the other.
CREATE FUNCTION app.set_all_base_links(
  t uuid, entries jsonb, ends app.base_link_end[], OUT touched uuid[], OUT touched_fields uuid[]
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  own_base uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
BEGIN
  IF EXISTS (
    SELECT 1 FROM unnest(ends) e
     WHERE (e.outgoing AND e.other_kind = 'entry' AND e.visible
            AND (e.other_field_id IS NULL OR e.open AND e.other_multiple AND e.other_table_id <> t)) IS NOT TRUE
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(entries) v(entry) WHERE v.entry -> 'links' ? e.field_id::text))
    OR EXISTS (
    SELECT 1
      FROM (SELECT DISTINCT e.other_table_id, w.id::uuid AS id
              FROM jsonb_array_elements(entries) v(entry)
              JOIN unnest(ends) e ON v.entry -> 'links' ? e.field_id::text
             CROSS JOIN LATERAL jsonb_array_elements_text(v.entry -> 'links' -> e.field_id::text) w(id)) w
      LEFT JOIN app.base_entry b ON b.id = w.id AND b.table_id = w.other_table_id
     WHERE b.id IS NULL) THEN
    RETURN;
  END IF;
  WITH given AS MATERIALIZED (
    SELECT (v.entry ->> 'id')::uuid AS entry, v.n, e.ordinality AS field_n, e.field_id, e.other_field_id, e.other_base_id,
           ARRAY(SELECT w.id::uuid
                   FROM jsonb_array_elements_text(v.entry -> 'links' -> e.field_id::text) WITH ORDINALITY w(id, n)
                  ORDER BY w.n) AS targets,
           ARRAY(SELECT l.target_entry_id FROM app.base_entry_link l
                  WHERE l.entry_id = (v.entry ->> 'id')::uuid AND l.field_id = e.field_id
                  ORDER BY l.position, l.target_id) AS before
      FROM jsonb_array_elements(entries) WITH ORDINALITY v(entry, n)
      JOIN unnest(ends) WITH ORDINALITY e ON v.entry -> 'links' ? e.field_id::text
  ), lists AS MATERIALIZED (
    SELECT * FROM given g WHERE g.targets <> g.before
  ), removed AS (
    DELETE FROM app.base_entry_link l
     USING lists g CROSS JOIN LATERAL (SELECT unnest(g.before) EXCEPT SELECT unnest(g.targets)) o(id)
     WHERE l.entry_id = g.entry AND l.field_id = g.field_id AND l.target_id = o.id
    RETURNING l.field_id, l.target_entry_id
  ), moved AS (
    UPDATE app.base_entry_link l SET position = o.n
      FROM lists g CROSS JOIN LATERAL unnest(g.targets) WITH ORDINALITY o(id, n)
     WHERE l.entry_id = g.entry AND l.field_id = g.field_id AND l.target_id = o.id AND l.position <> o.n
  ), added AS (
    -- What is there already conflicts with itself.
    INSERT INTO app.base_entry_link AS l
           (field_id, base_id, entry_id, target_base_id, target_entry_id, position, target_position)
    SELECT o.field_id, own_base, o.entry, o.other_base_id, o.id, o.n, nextval('app.base_entry_link_position')
      FROM (SELECT g.field_id, g.entry, g.other_base_id, o.id, o.n
              FROM lists g CROSS JOIN LATERAL unnest(g.targets) WITH ORDINALITY o(id, n)
             ORDER BY g.n, g.field_n, o.n) o
    ON CONFLICT (entry_id, field_id, target_id) DO NOTHING
    RETURNING l.field_id, l.target_entry_id
  )
  SELECT COALESCE(array_agg(x.id), '{}'), COALESCE(array_agg(x.field), '{}') INTO touched, touched_fields
    FROM (SELECT g.entry AS id, g.field_id AS field FROM lists g
          UNION ALL
          SELECT o.target_entry_id, e.other_field_id
            FROM (SELECT * FROM removed UNION ALL SELECT * FROM added) o
            JOIN unnest(ends) e ON e.field_id = o.field_id AND e.other_field_id IS NOT NULL) x;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.set_all_base_links(uuid, jsonb, app.base_link_end[]) FROM PUBLIC;

-- Writes the links of entries, [{ id, links }], in the order given, each as if it were the only one.
-- An entry with a list that is refused keeps all of its links: refused has { reason, field } by its
-- id. The entries of both ends whose lists changed are in touched, each with the field beside it, for
-- the caller to count their versions once.
CREATE FUNCTION app.write_base_links(
  t uuid, entries jsonb, OUT touched uuid[], OUT touched_fields uuid[], OUT refused jsonb
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  ends app.base_link_end[];
  given record;
  e app.base_link_end;
  others uuid[];
  ids uuid[];
  fields uuid[];
  reason text;
BEGIN
  refused := '{}';
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(entries) v(entry) WHERE v.entry -> 'links' <> '{}') THEN
    ends := ARRAY(SELECT x FROM app.base_link_ends(t) x);
    SELECT a.touched, a.touched_fields INTO touched, touched_fields FROM app.set_all_base_links(t, entries, ends) a;
    IF touched IS NOT NULL THEN
      RETURN;
    END IF;
  END IF;
  touched := '{}';
  touched_fields := '{}';
  FOR given IN
    SELECT (v.entry ->> 'id')::uuid AS id, v.entry -> 'links' AS links
      FROM jsonb_array_elements(entries) WITH ORDINALITY v(entry, n)
     WHERE v.entry -> 'links' <> '{}' ORDER BY v.n
  LOOP
    ids := '{}';
    fields := '{}';
    BEGIN
      FOREACH e IN ARRAY ends LOOP
        CONTINUE WHEN NOT given.links ? e.field_id::text;
        others := app.set_base_links(place, given.id, e, ARRAY(
          SELECT w.id::uuid FROM jsonb_array_elements_text(given.links -> e.field_id::text) WITH ORDINALITY w(id, n)
           ORDER BY w.n));
        CONTINUE WHEN others IS NULL;
        ids := ids || given.id;
        fields := fields || e.field_id;
        IF e.other_field_id IS NOT NULL THEN
          ids := ids || others;
          fields := fields || array_fill(e.other_field_id, ARRAY[cardinality(others)]);
        END IF;
      END LOOP;
      touched := touched || ids;
      touched_fields := touched_fields || fields;
    EXCEPTION WHEN check_violation THEN
      GET STACKED DIAGNOSTICS reason = CONSTRAINT_NAME;
      IF reason NOT IN ('link_unknown', 'link_archived', 'link_taken') THEN
        RAISE;
      END IF;
      refused := refused || jsonb_build_object(given.id, jsonb_build_object('reason', reason, 'field', e.field_id));
    END;
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.write_base_links(uuid, jsonb) FROM PUBLIC;

-- As before, with links next to values.
CREATE OR REPLACE FUNCTION app.base_entry_conflicts(current_version integer, changed jsonb, change jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (change ->> 'version')::integer > current_version
      OR EXISTS (SELECT 1 FROM jsonb_object_keys(COALESCE(change -> 'values', '{}') || COALESCE(change -> 'links', '{}')
                                                 || (change - 'values' - 'links')) k
                  WHERE (changed ->> k)::integer > (change ->> 'version')::integer)
$$;

-- As before, with links: [{ id, values, links?, description? }]. Tells for each entry whether it is
-- created or why its links are refused, with the field, and also names the entries of other sides,
-- without an outcome. written: the entry has this version since now.
DROP FUNCTION app.create_base_entries(uuid, jsonb);
CREATE FUNCTION app.create_base_entries(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, refused_field uuid, current_version integer, written boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[] := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  behind numeric;
  links record;
BEGIN
  PERFORM app.hold_base_entries(t, entries);
  PERFORM app.check_base_values(t, entries);
  -- The fraction keeps apart what others add at the same time, because nobody waits here.
  behind := (SELECT floor(COALESCE(max(b.position), 0)) + round(random()::numeric, 6)
               FROM app.base_entry b WHERE b.table_id = t);
  INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, description, position, created_by, updated_by)
  SELECT (e.entry ->> 'id')::uuid, bt.workspace_id, bt.base_id, bt.id,
         jsonb_strip_nulls(COALESCE(e.entry -> 'values', '{}')), COALESCE(e.entry ->> 'description', ''),
         behind + e.n, app.acting_account(), app.acting_account()
    FROM jsonb_array_elements(entries) WITH ORDINALITY e(entry, n)
    JOIN app.base_table bt ON bt.id = t;
  links := app.write_base_links(t, entries);
  DELETE FROM app.base_entry b WHERE b.id IN (SELECT r.id::uuid FROM jsonb_object_keys(links.refused) r(id));
  RETURN QUERY
  WITH linked AS (
    UPDATE app.base_entry b
       SET version = b.version + 1, updated_at = now(), updated_by = app.acting_account(),
           changed = b.changed || (SELECT jsonb_object_agg(k, b.version + 1) FROM unnest(l.keys) k)
      FROM (SELECT x.id, array_agg(DISTINCT x.field) AS keys
              FROM unnest(links.touched, links.touched_fields) x(id, field)
             WHERE x.id <> ALL (ids) GROUP BY x.id) l
     WHERE b.id = l.id
    RETURNING b.id, b.base_id, b.version
  )
  SELECT c.id, place, COALESCE(links.refused #>> ARRAY[c.id::text, 'reason'], 'created'),
         (links.refused #>> ARRAY[c.id::text, 'field'])::uuid, 1, NOT links.refused ? c.id::text
    FROM unnest(ids) c(id)
  UNION ALL
  SELECT l.id, l.base_id, NULL, NULL, l.version, true FROM linked l;
END;
$$;

-- As before, with links: [{ id, version, values?, links?, description?, position? }], and with the
-- answer of app.create_base_entries. A list that is named is set as a whole. An entry whose links are
-- refused stays as it is.
DROP FUNCTION app.change_base_entries(uuid, jsonb);
CREATE FUNCTION app.change_base_entries(t uuid, entries jsonb)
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
  IF cardinality(ids) <> (SELECT count(*) FROM app.base_entry b WHERE b.table_id = t AND b.id = ANY (ids)) THEN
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
    FROM asked a FULL JOIN changed_now w ON w.id = a.id;
END;
$$;

-- ----------------------------------------------------------------------------------------- reading

-- The name of an entry with this document: the value of the first field of its table, of an option the
-- name. Without a search_path of its own, like app.base_linked_ids.
CREATE FUNCTION app.base_entry_name(first uuid, type text, doc jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
AS $$
  SELECT CASE type
    WHEN 'single_select' THEN (SELECT to_jsonb(o.name) FROM app.base_field_option o
                                WHERE o.field_id = first AND o.id::text = doc ->> first::text)
    ELSE doc -> first::text END
$$;

-- The links of entries of a table, by entry and field, without the fields that are empty: the ids of
-- all that the account sees in their order, the first of them with their name, and the number of those
-- it does not see. fields null: all. Nothing without the right to see the table.
CREATE FUNCTION app.base_entry_links(t uuid, entries uuid[], fields uuid[], names integer)
  RETURNS TABLE (entry_id uuid, field_id uuid, targets jsonb, named jsonb, hidden integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
  SELECT b.id, e.field_id, COALESCE(o.targets, '[]'), COALESCE(n.named, '[]'),
         CASE WHEN e.visible THEN 0 ELSE o.total END
    FROM app.base_table bt
   CROSS JOIN LATERAL app.base_link_ends(bt.id) e
   CROSS JOIN LATERAL (
     SELECT f.id, f.type FROM app.base_field f
      WHERE f.table_id = e.other_table_id ORDER BY f.position, f.id LIMIT 1) first
    JOIN app.base_entry b ON b.id = ANY (entries) AND b.table_id = bt.id
   CROSS JOIN LATERAL (
     SELECT count(*)::integer AS total, jsonb_agg(l.id ORDER BY l.place, l.id) FILTER (WHERE e.visible) AS targets
       FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) l) o
   CROSS JOIN LATERAL (
     SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', app.base_entry_name(first.id, first.type, x.doc))
                      ORDER BY l.place, l.id) AS named
       FROM (SELECT * FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) i
              WHERE e.visible ORDER BY i.place, i.id LIMIT names) l
       JOIN app.base_entry x ON x.id = l.id) n
   WHERE bt.id = t AND app.has_place_permission(bt.base_id, 'project.view')
     AND (fields IS NULL OR e.field_id = ANY (fields)) AND o.total > 0
  UNION ALL
  SELECT o.entry_id, e.field_id, COALESCE(o.targets, '[]'), COALESCE(o.named, '[]'), o.hidden
    FROM app.base_table bt
   CROSS JOIN LATERAL app.base_link_ends(bt.id) e
   CROSS JOIN LATERAL (
     SELECT x.entry_id, jsonb_agg(x.id ORDER BY x.n) FILTER (WHERE x.visible) AS targets,
            jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.n)
              FILTER (WHERE x.visible AND x.n <= names) AS named,
            count(*) FILTER (WHERE NOT x.visible)::integer AS hidden
       FROM (SELECT l.entry_id, g.id, g.name, g.visible,
                    row_number() OVER (PARTITION BY l.entry_id, g.visible ORDER BY l.position, g.id) AS n
               FROM app.base_entry_link l
               JOIN app.base_link_targets(bt.workspace_id, e.other_kind, ARRAY(
                      SELECT i.target_id FROM app.base_entry_link i
                       WHERE i.entry_id = ANY (entries) AND i.field_id = e.link_id)) g ON g.id = l.target_id
              WHERE l.entry_id = ANY (entries) AND l.field_id = e.link_id) x
      GROUP BY x.entry_id) o
   WHERE bt.id = t AND app.has_place_permission(bt.base_id, 'project.view')
     AND e.other_kind <> 'entry' AND (fields IS NULL OR e.field_id = ANY (fields))
$$;

-- How many links lead to the task, project or page from entries of bases that the account does not see.
-- Nothing about one that it does not see itself.
CREATE FUNCTION app.count_hidden_base_links(kind text, object uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_link_end(kind, object) THEN (
    SELECT count(*)::integer FROM app.base_entry_link l
     WHERE (l.target_task_id = object OR l.target_project_id = object OR l.target_page_id = object)
       AND l.base_id NOT IN (SELECT app.places_with_permission('project.view'))
  ) ELSE 0 END
$$;

-- How many entries have more than one link in the field, including hidden ones and those to something
-- in the trash. Null for whoever does not manage the base.
CREATE FUNCTION app.base_entries_with_several_links(field uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (SELECT count(*)::integer
            FROM app.base_link_ends(f.table_id) e
            JOIN app.base_entry b ON b.table_id = f.table_id
           WHERE e.field_id = f.id
             AND (SELECT count(*) FROM (SELECT 1 FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) LIMIT 2) l) > 1)
    FROM app.base_field f
   WHERE f.id = field AND app.has_place_permission(f.base_id, 'project.manage')
$$;
