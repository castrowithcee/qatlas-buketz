-- The description of an entry of a base becomes Markdown by the rules of that of a task: as long as there,
-- with links that are found from both ends, and with a revision of its own. Whoever changes it names the
-- revision it was made from, so a change of fields never stands in its way, nor it in theirs.
--
-- It has a table of its own. In the row of the entry a long text would push the document out of the row,
-- and reading a table would unpack it for every value.

CREATE TABLE app.base_entry_description (
  entry_id         uuid        NOT NULL PRIMARY KEY REFERENCES app.base_entry_with_trash (id) ON DELETE CASCADE,
  -- Those of the entry.
  workspace_id     uuid        NOT NULL,
  base_id          uuid        NOT NULL,
  text             text        NOT NULL CHECK (char_length(text) <= 100000),
  -- An entry without a row is at revision 0, without a text.
  revision         integer     NOT NULL DEFAULT 1 CHECK (revision > 0),
  -- Who wrote this revision.
  changed_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  changed_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  changed_at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX base_entry_description_workspace_idx ON app.base_entry_description (workspace_id);
CREATE INDEX base_entry_description_changed_by_idx ON app.base_entry_description (changed_by);
CREATE INDEX base_entry_description_changed_by_token_idx ON app.base_entry_description (changed_by_token);

-- What the texts link to, see app.task_reference.
CREATE TABLE app.base_entry_reference (
  entry_id          uuid NOT NULL REFERENCES app.base_entry_with_trash (id) ON DELETE CASCADE,
  workspace_id      uuid NOT NULL,
  target_page_id    uuid,
  target_task_id    uuid,
  target_project_id uuid,
  target_board_id   uuid,
  FOREIGN KEY (target_page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT base_entry_reference_target_check
    CHECK (num_nonnulls(target_page_id, target_task_id, target_project_id, target_board_id) = 1)
);
CREATE UNIQUE INDEX base_entry_reference_key ON app.base_entry_reference
  (entry_id, COALESCE(target_page_id, target_task_id, target_project_id, target_board_id));
CREATE INDEX base_entry_reference_target_page_idx ON app.base_entry_reference (target_page_id) WHERE target_page_id IS NOT NULL;
CREATE INDEX base_entry_reference_target_task_idx ON app.base_entry_reference (target_task_id) WHERE target_task_id IS NOT NULL;
CREATE INDEX base_entry_reference_target_project_idx ON app.base_entry_reference (target_project_id) WHERE target_project_id IS NOT NULL;
CREATE INDEX base_entry_reference_target_board_idx ON app.base_entry_reference (target_board_id) WHERE target_board_id IS NOT NULL;

-- Only the functions below write them.
REVOKE INSERT, UPDATE, DELETE ON app.base_entry_description, app.base_entry_reference FROM buketz_app;
ALTER TABLE app.base_entry_description ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_entry_reference ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_entry_description_select ON app.base_entry_description FOR SELECT
  USING (app.sees_base_entry(entry_id));
CREATE POLICY base_entry_reference_select ON app.base_entry_reference FOR SELECT
  USING (
    app.sees_base_entry(entry_id)
    AND (target_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = target_page_id AND p.deleted_at IS NULL))
    AND (target_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_task_id AND t.deleted_at IS NULL))
    AND (target_project_id IS NULL OR EXISTS (SELECT 1 FROM app.project pr WHERE pr.id = target_project_id))
    AND (target_board_id IS NULL OR EXISTS (SELECT 1 FROM app.board b WHERE b.id = target_board_id AND b.deleted_at IS NULL))
  );
CREATE POLICY base_entry_reference_not_shared ON app.base_entry_reference AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');

INSERT INTO app.base_entry_description (entry_id, workspace_id, base_id, text, changed_by, changed_at)
  SELECT e.id, e.workspace_id, e.base_id, e.description, e.updated_by, e.updated_at
    FROM app.base_entry_with_trash e WHERE e.description <> '';

DROP VIEW app.base_entry;
ALTER TABLE app.base_entry_with_trash DROP COLUMN description;
-- As before, but without the description.
CREATE VIEW app.base_entry WITH (security_invoker = true) AS
  SELECT x.id, x.workspace_id, x.base_id, x.table_id, x.doc, x.position, x.version, x.changed,
         x.created_at, x.created_by, x.updated_at, x.updated_by, x.formula_revision, x.formula_errors
    FROM app.base_entry_with_trash x WHERE x.deleted_at IS NULL;

-- --------------------------------------------------------------------------- writing

-- As before, without descriptions and with a place in the order: [{ id, values, links?, position? }]. Without
-- one an entry stands behind all others.
CREATE OR REPLACE FUNCTION app.create_base_entries(t uuid, entries jsonb)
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
  INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by)
  SELECT (e.entry ->> 'id')::uuid, bt.workspace_id, bt.base_id, bt.id,
         jsonb_strip_nulls(COALESCE(e.entry -> 'values', '{}')),
         COALESCE((e.entry ->> 'position')::numeric, behind + e.n), app.acting_account(), app.acting_account()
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

-- As before, without descriptions.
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
    SELECT b.id, b.version, b.doc, b.position, e.entry -> 'values' AS named,
           CASE WHEN app.base_entry_conflicts(b.version, b.changed, e.entry) THEN 'conflict'
                ELSE links.refused #>> ARRAY[b.id::text, 'reason'] END AS refusal,
           jsonb_strip_nulls(b.doc || COALESCE(e.entry -> 'values', '{}')) AS new_doc,
           COALESCE((e.entry ->> 'position')::numeric, b.position) AS new_position
      FROM jsonb_array_elements(entries) e(entry)
      JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid
  ), difference AS (
    SELECT a.id, a.new_doc, a.new_position, l.keys, l.id AS linked_id,
           ARRAY(SELECT k FROM jsonb_object_keys(a.named) k WHERE (a.doc -> k) IS DISTINCT FROM (a.new_doc -> k)
                 UNION ALL SELECT 'position' WHERE a.new_position <> a.position) AS own_keys
      FROM (SELECT * FROM asked x WHERE x.refusal IS NULL
               AND (x.new_doc <> x.doc OR x.new_position <> x.position)) a
      FULL JOIN (SELECT x.id, array_agg(DISTINCT x.field::text) AS keys
                   FROM unnest(links.touched, links.touched_fields) x(id, field) GROUP BY x.id) l ON l.id = a.id
  ), changed_now AS (
    UPDATE app.base_entry b
       SET doc = COALESCE(d.new_doc, b.doc), position = COALESCE(d.new_position, b.position),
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

-- What descriptions are about to link to is locked after everything that app.hold_base_entries locks and
-- before the files. Tells nothing about what there is.
CREATE FUNCTION app.hold_entry_references(t uuid, targets uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws CONSTANT uuid := (SELECT bt.workspace_id FROM app.base_table bt WHERE bt.id = t);
BEGIN
  IF app.hold_base_table(t) IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write entries of the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM app.task x WHERE x.id = ANY (targets) AND x.workspace_id = ws ORDER BY x.id FOR KEY SHARE;
  PERFORM 1 FROM app.project x WHERE x.id = ANY (targets) AND x.workspace_id = ws ORDER BY x.id FOR KEY SHARE;
  PERFORM 1 FROM app.page x WHERE x.id = ANY (targets) AND x.workspace_id = ws ORDER BY x.id FOR KEY SHARE;
  PERFORM 1 FROM app.board x WHERE x.id = ANY (targets) AND x.workspace_id = ws ORDER BY x.id FOR KEY SHARE;
END;
$$;

-- Writes the descriptions of entries: [{ id, revision, counted, text }], revision the one that the text is
-- based on, counted for an entry that has its new version by the same call already. The caller has compared
-- the revisions under the locks of app.hold_base_entries and leaves out what is not changed. Returns the
-- entries that changed, like app.set_entry_files.
CREATE FUNCTION app.set_entry_descriptions(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, refused_field uuid, current_version integer, written boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.hold_base_entries(t, (
    SELECT jsonb_agg(jsonb_build_object('id', e.entry -> 'id')) FROM jsonb_array_elements(entries) e(entry)));
  IF jsonb_array_length(entries) <> (
       SELECT count(DISTINCT b.id)
         FROM jsonb_array_elements(entries) e(entry)
         JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid AND b.table_id = t
         LEFT JOIN app.base_entry_description d ON d.entry_id = b.id
        WHERE COALESCE(d.revision, 0) = (e.entry ->> 'revision')::integer) THEN
    RAISE EXCEPTION 'not an entry of the table with this revision' USING ERRCODE = 'check_violation';
  END IF;
  -- First, because the search takes the time of the change from the entry once the text is written.
  RETURN QUERY
  UPDATE app.base_entry b
     SET version = b.version + CASE WHEN (e.entry ->> 'counted')::boolean THEN 0 ELSE 1 END,
         updated_at = now(), updated_by = app.acting_account()
    FROM jsonb_array_elements(entries) e(entry)
   WHERE b.id = (e.entry ->> 'id')::uuid
  RETURNING b.id, b.base_id, 'changed', NULL::uuid, b.version, true;
  INSERT INTO app.base_entry_description AS d (entry_id, workspace_id, base_id, text, changed_by, changed_by_token)
  SELECT b.id, b.workspace_id, b.base_id, e.entry ->> 'text', app.acting_account(), app.acting_token()
    FROM jsonb_array_elements(entries) e(entry) JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid
  ON CONFLICT ON CONSTRAINT base_entry_description_pkey DO UPDATE
    SET text = excluded.text, revision = d.revision + 1, changed_by = excluded.changed_by,
        changed_by_token = excluded.changed_by_token, changed_at = excluded.changed_at;
END;
$$;

-- Replaces what the descriptions of entries link to: [{ id, references: [{ kind, id }] }]. By the rules of
-- app.set_task_references: a target is only added when the writer sees it, one that is there already stays.
-- Returns the ends that are named now and were not before, or no longer are.
CREATE FUNCTION app.set_entry_references(t uuid, entries jsonb) RETURNS TABLE (end_kind text, end_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids CONSTANT uuid[] := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
  wanted jsonb;
BEGIN
  PERFORM app.hold_base_entries(t, (
    SELECT jsonb_agg(jsonb_build_object('id', e.entry -> 'id')) FROM jsonb_array_elements(entries) e(entry)));
  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('entry_id', b.id, 'workspace_id', b.workspace_id,
           'target_page_id', p.id, 'target_task_id', x.id, 'target_project_id', pr.id, 'target_board_id', bo.id)), '[]')
    INTO wanted
    FROM jsonb_array_elements(entries) e(entry)
    JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid AND b.table_id = t
   CROSS JOIN LATERAL jsonb_to_recordset(e.entry -> 'references') r(kind text, id uuid)
    LEFT JOIN app.page p ON r.kind = 'page' AND p.id = r.id AND p.workspace_id = b.workspace_id
    LEFT JOIN app.task x ON r.kind = 'task' AND x.id = r.id AND x.workspace_id = b.workspace_id
    LEFT JOIN app.project pr ON r.kind = 'project' AND pr.id = r.id AND pr.workspace_id = b.workspace_id
    LEFT JOIN app.board bo ON r.kind = 'board' AND bo.id = r.id AND bo.workspace_id = b.workspace_id
   WHERE num_nonnulls(p.id, x.id, pr.id, bo.id) = 1
     AND (app.sees_link_end(r.kind, r.id)
       OR EXISTS (SELECT 1 FROM app.base_entry_reference o WHERE o.entry_id = b.id
                    AND COALESCE(o.target_page_id, o.target_task_id, o.target_project_id, o.target_board_id) = r.id));
  RETURN QUERY
    WITH old AS (
      SELECT r.entry_id, r.target_page_id, r.target_task_id, r.target_project_id, r.target_board_id
        FROM app.base_entry_reference r JOIN app.base_entry b ON b.id = r.entry_id
       WHERE r.entry_id = ANY (ids) AND b.table_id = t
    ), new AS (
      SELECT w.* FROM jsonb_to_recordset(wanted)
        AS w (entry_id uuid, target_page_id uuid, target_task_id uuid, target_project_id uuid, target_board_id uuid)
    )
    SELECT DISTINCT CASE WHEN d.target_page_id IS NOT NULL THEN 'page'
                         WHEN d.target_task_id IS NOT NULL THEN 'task'
                         WHEN d.target_board_id IS NOT NULL THEN 'board' ELSE 'project' END,
           COALESCE(d.target_page_id, d.target_task_id, d.target_project_id, d.target_board_id)
      FROM ((SELECT * FROM old EXCEPT SELECT * FROM new)
            UNION ALL (SELECT * FROM new EXCEPT SELECT * FROM old)) d;
  DELETE FROM app.base_entry_reference r USING app.base_entry b
   WHERE r.entry_id = ANY (ids) AND b.id = r.entry_id AND b.table_id = t;
  INSERT INTO app.base_entry_reference
      (entry_id, workspace_id, target_page_id, target_task_id, target_project_id, target_board_id)
    SELECT w.entry_id, w.workspace_id, w.target_page_id, w.target_task_id, w.target_project_id, w.target_board_id
      FROM jsonb_to_recordset(wanted)
        AS w (entry_id uuid, workspace_id uuid, target_page_id uuid, target_task_id uuid, target_project_id uuid,
              target_board_id uuid);
END;
$$;

-- ---------------------------------------------------------------------------- reading

-- As before, without descriptions. Whoever wants them reads them for the entries of the page.
DROP FUNCTION app.base_entry_page(uuid, jsonb);
CREATE FUNCTION app.base_entry_page(t uuid, request jsonb)
  RETURNS TABLE (id uuid, version integer, doc jsonb, created_at timestamptz, created_by uuid,
                 updated_at timestamptz, updated_by uuid, sort_keys jsonb, sort_position text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  results    CONSTANT jsonb := request -> 'results';
  source     text;
  conditions text;
  docs       jsonb[];
  linked     app.base_linked[];
  options    jsonb := '{}';
  s          record;
  key        text;
  bound      text;
  columns    text := '';
  joins      text := '';
  ordering   text := '';
  keys       text[] := '{}';
  -- Behind the place: a later key where the ones before it are the same.
  behind     text := 'false';
  same       text := '';
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN;
  END IF;
  linked := app.base_linked_fields(t, ARRAY(
    SELECT c.entry ->> 'field' FROM app.base_filter_conditions(request) c
    UNION ALL SELECT a.entry ->> 'field' FROM jsonb_array_elements(COALESCE(request -> 'sort', '[]')) a(entry)));
  request := request - 'results';
  IF EXISTS (SELECT 1 FROM unnest(linked) l WHERE l.aggregation = 'formula' AND l.type <> 'hidden'
                AND (results ? l.field_id::text) IS NOT TRUE) THEN
    RAISE EXCEPTION 'the results of a formula are missing' USING ERRCODE = 'check_violation';
  END IF;
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, request, linked) b;
  FOR s IN
    SELECT f.id, COALESCE(l.type, f.type) AS type, COALESCE(l.value, app.base_value_sql(f.id, f.type)) AS value, a.n,
           a.entry ->> 'direction' AS direction
      FROM jsonb_array_elements(COALESCE(request -> 'sort', '[]')) WITH ORDINALITY a(entry, n)
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = a.entry ->> 'field'
      LEFT JOIN unnest(linked) l ON l.field_id = f.id
     ORDER BY a.n
  LOOP
    IF s.id IS NULL THEN
      RAISE EXCEPTION 'not a field of the table' USING ERRCODE = 'check_violation';
    END IF;
    IF (s.direction IN ('asc', 'desc')) IS NOT TRUE THEN
      RAISE EXCEPTION 'the direction is asc or desc' USING ERRCODE = 'check_violation';
    END IF;
    IF s.type = 'list' THEN
      RAISE EXCEPTION 'a list has no order' USING ERRCODE = 'check_violation';
    END IF;
    IF s.type IN ('single_select', 'multi_select') THEN
      options := options || jsonb_build_object(s.id, app.base_option_order(s.id));
    ELSIF s.type IN ('person', 'created_by', 'updated_by') THEN
      joins := joins || format(' LEFT JOIN app.auth_user u%s ON u%1$s.id = %s::uuid', s.n, s.value);
    END IF;
    key := CASE
      WHEN s.type IN ('number', 'date') THEN s.value
      WHEN s.type = 'checkbox' THEN format('%s::integer::numeric', s.value)
      WHEN s.type IN ('created_at', 'updated_at') THEN format('extract(epoch FROM %s)', s.value)
      WHEN s.type = 'single_select' THEN format('($4 -> %L ->> %s)::numeric', s.id, s.value)
      WHEN s.type = 'multi_select' THEN
        format('(SELECT min(($4 -> %L ->> o.id)::numeric) FROM jsonb_array_elements_text(%s) o(id))', s.id, s.value)
      WHEN s.type IN ('person', 'created_by', 'updated_by') THEN format('left(u%s.name, 100) COLLATE "und-x-icu"', s.n)
      ELSE format('left(%s, 100) COLLATE "und-x-icu"', s.value)
    END;
    columns := columns || format(', %s AS k%s', key, s.n);
    keys := keys || format('h.k%s::text', s.n);
    ordering := ordering || format('h.k%s %s NULLS LAST, ', s.n, s.direction);
    IF request #>> ARRAY['after', 'keys', (s.n - 1)::text] IS NULL THEN
      same := same || format(' AND h.k%s IS NULL', s.n);
    ELSE
      bound := format('($1 #>> ''{after,keys,%s}'')::%s', s.n - 1,
        CASE WHEN s.type IN ('text', 'long_text', 'url', 'email', 'date', 'person', 'created_by', 'updated_by',
                             'link', 'hidden')
             THEN 'text' ELSE 'numeric' END);
      behind := behind || format(' OR (true%s AND (h.k%s %s %s OR h.k%2$s IS NULL))', same, s.n,
        CASE s.direction WHEN 'asc' THEN '>' ELSE '<' END, bound);
      same := same || format(' AND h.k%s = %s', s.n, bound);
    END IF;
  END LOOP;
  behind := CASE WHEN jsonb_typeof(request -> 'after') = 'object' THEN format(
    '%s OR (true%s AND (h.position, h.id) > (($1 #>> ''{after,position}'')::numeric, ($1 #>> ''{after,id}'')::uuid))',
    behind, same) ELSE 'true' END;

  joins := app.base_linked_joins(linked, conditions || columns) || joins;
  IF cardinality(linked) > 0 THEN
    PERFORM app.join_without_loops();
  END IF;

  -- OFFSET 0 has every key computed once per entry. Without keys the index gives the order. The
  -- documents are read again for the entries of the page alone.
  RETURN QUERY EXECUTE format($q$
    WITH hits AS MATERIALIZED (
      SELECT h.* FROM (SELECT e.id, e.position%1$s FROM %8$s%2$s WHERE e.table_id = $2%3$s%4$s) h
       WHERE %5$s ORDER BY %6$sh.position, h.id LIMIT ($1 ->> 'limit')::integer%9$s)
    SELECT e.id, e.version,
           CASE WHEN $1 ? 'fields'
                THEN (SELECT COALESCE(jsonb_object_agg(d.key, d.value), '{}') FROM jsonb_each(e.doc) d
                       WHERE $1 -> 'fields' ? d.key)
                ELSE e.doc END,
           e.created_at, e.created_by, e.updated_at, e.updated_by,
           jsonb_build_array(%7$s), h.position::text
      FROM hits h CROSS JOIN LATERAL (SELECT b.* FROM app.base_entry b WHERE b.id = h.id OFFSET 0) e
     ORDER BY %6$sh.position, h.id$q$,
    columns, joins, conditions, CASE columns WHEN '' THEN '' ELSE ' OFFSET 0' END, behind, ordering,
    array_to_string(keys, ', '), source,
    CASE WHEN request ? 'offset' THEN ' OFFSET ($1 ->> ''offset'')::integer' ELSE '' END)
    USING request, t, docs, options, results;
END;
$$;

-- As before, with what the descriptions of entries link to.
CREATE OR REPLACE VIEW app.link_end WITH (security_invoker = true) AS
  SELECT 'manual'::text AS origin, 'page'::text AS source_kind, source_page_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.object_link WHERE source_page_id IS NOT NULL AND target_page_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'page'::text AS source_kind, source_page_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.object_link WHERE source_page_id IS NOT NULL AND target_task_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'page'::text AS source_kind, source_page_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.object_link WHERE source_page_id IS NOT NULL AND target_board_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'task'::text AS source_kind, source_task_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.object_link WHERE source_task_id IS NOT NULL AND target_page_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'task'::text AS source_kind, source_task_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.object_link WHERE source_task_id IS NOT NULL AND target_board_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'board'::text AS source_kind, source_board_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.object_link WHERE source_board_id IS NOT NULL AND target_page_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'board'::text AS source_kind, source_board_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.object_link WHERE source_board_id IS NOT NULL AND target_task_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'board'::text AS source_kind, source_board_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.object_link WHERE source_board_id IS NOT NULL AND target_board_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'page'::text AS source_kind, page_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.page_reference WHERE target_page_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'page'::text AS source_kind, page_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.page_reference WHERE target_task_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'page'::text AS source_kind, page_id AS source_id, 'project'::text AS target_kind, target_project_id AS target_id
    FROM app.page_reference WHERE target_project_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'page'::text AS source_kind, page_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.page_reference WHERE target_board_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'task'::text AS source_kind, task_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.task_reference WHERE target_page_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'task'::text AS source_kind, task_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.task_reference WHERE target_task_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'task'::text AS source_kind, task_id AS source_id, 'project'::text AS target_kind, target_project_id AS target_id
    FROM app.task_reference WHERE target_project_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'task'::text AS source_kind, task_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.task_reference WHERE target_board_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'board'::text AS source_kind, board_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.board_reference WHERE target_page_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'board'::text AS source_kind, board_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.board_reference WHERE target_task_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'board'::text AS source_kind, board_id AS source_id, 'project'::text AS target_kind, target_project_id AS target_id
    FROM app.board_reference WHERE target_project_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'board'::text AS source_kind, board_id AS source_id, 'teamspace'::text AS target_kind, target_teamspace_id AS target_id
    FROM app.board_reference WHERE target_teamspace_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'board'::text AS source_kind, board_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.board_reference WHERE target_board_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'base_entry'::text AS source_kind, entry_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.base_entry_reference WHERE target_page_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'base_entry'::text AS source_kind, entry_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.base_entry_reference WHERE target_task_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'base_entry'::text AS source_kind, entry_id AS source_id, 'project'::text AS target_kind, target_project_id AS target_id
    FROM app.base_entry_reference WHERE target_project_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'base_entry'::text AS source_kind, entry_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.base_entry_reference WHERE target_board_id IS NOT NULL;

-- As before, also for the entries of bases.
CREATE OR REPLACE FUNCTION app.sees_link_end(kind text, object uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE kind
    WHEN 'page' THEN (SELECT CASE WHEN p.deleted_at IS NULL AND NOT app.is_place_trashed(p.place_id)
                                    THEN app.has_place_permission(p.place_id, 'project.view')
                                  WHEN app.is_concealed(p.place_id) THEN false END
                        FROM app.page p WHERE p.id = object)
    WHEN 'task' THEN (SELECT CASE WHEN t.deleted_at IS NULL AND NOT app.is_task_away(t.id)
                                    THEN app.has_task_permission(t.id, 'project.view')
                                  WHEN app.is_concealed_task(t.id) THEN false END
                        FROM app.task t WHERE t.id = object)
    WHEN 'project' THEN (SELECT CASE WHEN NOT app.is_place_trashed(pr.id)
                                       THEN app.has_place_permission(pr.id, 'project.view')
                                     WHEN app.is_concealed(pr.id) THEN false END
                           FROM app.project pr WHERE pr.id = object)
    WHEN 'board' THEN (SELECT CASE WHEN b.deleted_at IS NULL AND NOT app.is_place_trashed(b.place_id)
                                     THEN app.has_place_permission(b.place_id, 'project.view')
                                   WHEN app.is_concealed(b.place_id) THEN false END
                         FROM app.board b WHERE b.id = object)
    WHEN 'teamspace' THEN (SELECT CASE WHEN NOT app.is_place_trashed(ts.id)
                                         THEN app.has_place_permission(ts.id, 'project.view') END
                             FROM app.teamspace ts WHERE ts.id = object)
    WHEN 'base_entry' THEN (SELECT CASE WHEN NOT app.is_base_entry_gone(e.id)
                                          THEN app.has_place_permission(e.base_id, 'project.view') END
                              FROM app.base_entry e WHERE e.id = object)
  END
$$;

-- As before, also with the files that descriptions of entries name.
CREATE OR REPLACE FUNCTION app.files_of_pages(pages uuid[], from_place uuid, read_now jsonb)
  RETURNS TABLE (file_id uuid, stays boolean)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  shown CONSTANT uuid[] := ARRAY(SELECT app.files_shown(pages, from_place, read_now));
  ws CONSTANT uuid := (SELECT p.workspace_id FROM app.place p WHERE p.id = from_place);
  hidden CONSTANT uuid[] := ARRAY(
    SELECT pl.id FROM app.place pl
     WHERE pl.workspace_id = ws AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)
       AND app.is_concealed(pl.id));
  named uuid[];
BEGIN
  IF cardinality(shown) = 0 THEN
    RETURN;
  END IF;
  named := ARRAY(
    SELECT i.id
      FROM app.content p
     CROSS JOIN LATERAL (
       SELECT encode(g.yjs_update, 'escape') AS body FROM app.content_change g
        WHERE g.content_id = p.id AND g.revision > COALESCE(p.followed, -1)
       UNION ALL
       SELECT encode(s.state, 'escape') FROM app.content_checkpoint s
        WHERE s.content_id = p.id AND s.revision > COALESCE(p.followed, -1)
       UNION ALL
       SELECT p.markdown
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE p.workspace_id = ws AND p.id <> ALL (pages) AND p.place_id <> ALL (hidden) AND i.id = ANY (shown)
       AND (p.followed IS NULL OR p.followed < p.revision)
    UNION
    SELECT i.id
      FROM (SELECT COALESCE(d.text, t.description) AS body
              FROM app.task t LEFT JOIN app.task_description_head d ON d.task_id = t.id
             WHERE t.workspace_id = ws AND (cardinality(hidden) = 0 OR NOT app.is_concealed_task(t.id))
            UNION ALL
            SELECT c.body FROM app.task_comment c
             WHERE c.workspace_id = ws AND (cardinality(hidden) = 0 OR NOT app.is_concealed_task(c.task_id))
            UNION ALL
            SELECT c.body FROM app.base_comment c WHERE c.workspace_id = ws
            UNION ALL
            SELECT d.text FROM app.base_entry_description d WHERE d.workspace_id = ws) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE x.body LIKE '%file=%' AND i.id = ANY (shown));
  RETURN QUERY
    SELECT s.id,
           s.id = ANY (named)
           OR EXISTS (SELECT 1 FROM app.task_attachment a WHERE a.file_id = s.id)
           OR EXISTS (SELECT 1 FROM app.base_entry_file r WHERE r.file_id = s.id)
           OR EXISTS (SELECT 1 FROM app.content_file u JOIN app.content p ON p.id = u.content_id
                       WHERE u.file_id = s.id AND u.content_id <> ALL (pages) AND p.place_id <> ALL (hidden))
           OR EXISTS (SELECT 1 FROM app.page_import_origin o
                        JOIN app.page_import m ON m.place_id = o.place_id AND m.source = o.source
                        JOIN app.page_import_item t ON t.import_id = m.id AND t.step = 'content'
                       WHERE o.file_id = s.id)
           -- The usages of older pages are not complete until this is done.
           OR EXISTS (SELECT 1 FROM app.job j
                       WHERE j.type = 'files.usage_backfill' AND j.status IN ('queued', 'running'))
      FROM unnest(shown) AS s (id);
END;
$$;

-- As before.
CREATE OR REPLACE FUNCTION app.search_trash_source_base_entry(ids uuid[]) RETURNS SETOF app.search_trash_source
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  tab uuid;
BEGIN
  FOR tab IN
    SELECT t.id FROM app.base_table t WHERE t.id IN (
      SELECT e.table_id FROM app.base_entry_with_trash e
       WHERE e.deleted_at IS NOT NULL AND (ids IS NULL OR e.id = ANY (ids)))
  LOOP
    RETURN QUERY EXECUTE format(
      'SELECT x.id, x.workspace_id, ARRAY[x.base_id], COALESCE(%s, ''''), COALESCE(d.text, ''''), NULL::uuid,
              ''{}''::uuid[], NULL::uuid, x.deleted_at, x.deleted_by, x.deleted_token_name, NULL::uuid, x.version
         FROM app.base_entry_with_trash x LEFT JOIN app.base_entry_description d ON d.entry_id = x.id
        WHERE x.table_id = $1 AND x.deleted_at IS NOT NULL AND ($2 IS NULL OR x.id = ANY ($2))',
      app.base_link_name_sql(tab)) USING tab, ids;
  END LOOP;
END;
$$;
