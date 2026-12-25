-- Taking a line of the history of a base back, or one operation of it. What to do is decided here, because it is
-- about links and files that the account may not see. It is written the way everything else is, by the functions for
-- entries, and is an operation of the kind undo.

CREATE TABLE app.base_undo (
  -- The operation in the history as well.
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  line_id      uuid        NOT NULL REFERENCES app.base_history_line (id) ON DELETE CASCADE,
  -- Null for all of the line.
  operation_id uuid,
  -- What the preview has seen, see app.is_base_undo_part.
  up_to        bigint      NOT NULL,
  unfinished   xid8[]      NOT NULL,
  -- stopped: whoever began it may not do it any more. reason tells why.
  status       text        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'stopped', 'failed')),
  reason       text        CHECK (reason IN ('forbidden', 'archived')),
  -- change brings back values and entries, link the links once all entries are there and have let go of others, and
  -- trash deletes what was created.
  phase        text        NOT NULL DEFAULT 'change' CHECK (phase IN ('change', 'link', 'trash')),
  -- The last entry of the phase that is done.
  place        integer     NOT NULL DEFAULT 0,
  -- Entries of the preview of which the history has nothing any more.
  gone         integer     NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  touched_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_undo_line_idx ON app.base_undo (line_id);
CREATE INDEX base_undo_base_idx ON app.base_undo (base_id);
CREATE INDEX base_undo_age_idx ON app.base_undo (created_at);

CREATE TABLE app.base_undo_entry (
  undo_id  uuid    NOT NULL REFERENCES app.base_undo (id) ON DELETE CASCADE,
  n        integer NOT NULL,
  entry_id uuid    NOT NULL,
  table_id uuid    NOT NULL,
  -- The line created it.
  is_new   boolean NOT NULL,
  -- The line took links away.
  has_links boolean NOT NULL,
  -- What stays as it is, as { field, reason }. Without a field it is about the entry.
  kept     jsonb   NOT NULL DEFAULT '[]',
  PRIMARY KEY (undo_id, n)
);

REVOKE ALL ON app.base_undo_entry FROM buketz_app;
REVOKE INSERT, UPDATE, DELETE ON app.base_undo FROM buketz_app;
ALTER TABLE app.base_undo ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_undo_entry ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_undo_select ON app.base_undo FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.history')));

-- ------------------------------------------------------------------------------------- what is taken back

-- Whether the change is on the line or of the operation, and was as it is when the preview was made: its number was given
-- out by then, and the transaction that gave it was over. For the planner to inline, hence no search_path.
CREATE FUNCTION app.is_base_undo_part(h app.base_history_change, line uuid, op uuid, up_to bigint, unfinished xid8[])
  RETURNS boolean
  LANGUAGE sql IMMUTABLE AS $$
  SELECT h.line_id = line AND (op IS NULL OR h.operation_id = op) AND h.seq <= up_to AND h.transaction <> ALL (unfinished)
$$;

-- Why the account may not take anything back in the base, null when it may.
CREATE FUNCTION app.base_undo_refusal(b uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.has_place_permission(b, 'project.history') AND app.has_place_permission(b, 'project.edit')
                AND NOT app.acting_token_is_read_only()
                AND EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = app.acting_account() AND u.locked_at IS NULL)
              THEN (SELECT CASE WHEN x.archived_at IS NOT NULL THEN 'archived' END FROM app.base x WHERE x.id = b)
              ELSE 'forbidden' END
$$;

-- What a preview sees of the line or of the operation, see app.is_base_undo_part. up_to is null when there is nothing.
CREATE FUNCTION app.base_undo_view(line uuid, op uuid, OUT up_to bigint, OUT unfinished xid8[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (SELECT max(h.seq) FROM app.base_history_change h WHERE h.line_id = line AND (op IS NULL OR h.operation_id = op)),
         ARRAY(SELECT x FROM pg_snapshot_xip(pg_current_snapshot()) x)
   WHERE app.base_undo_refusal((SELECT l.base_id FROM app.base_history_line l WHERE l.id = line)) IS NULL
$$;

-- The entries, those that were created last, and each table in one piece.
CREATE FUNCTION app.base_undo_targets(line uuid, op uuid, up_to bigint)
  RETURNS TABLE (n integer, entry_id uuid, table_id uuid, is_new boolean, has_links boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
  WITH link AS MATERIALIZED (
    SELECT array_agg(f.id::text) AS keys FROM app.base_history_line l
      JOIN app.base_field_with_trash f ON f.base_id = l.base_id AND f.type = 'link' WHERE l.id = line
  )
  SELECT (row_number() OVER (ORDER BY e.is_new, e.table_id, e.entry_id))::integer, e.*
    FROM (SELECT h.entry_id, h.table_id,
                 COALESCE((array_agg(h.kind ORDER BY h.seq) FILTER (WHERE h.kind <> 'changed'))[1] <> 'deleted', false) AS is_new,
                 COALESCE(bool_or(h.before ?| link.keys), false) AS has_links
            FROM app.base_history_change h CROSS JOIN link
           -- Also what was only added to since the preview, to tell that it stays.
           WHERE h.line_id = line AND (op IS NULL OR h.operation_id = op) AND h.first_seq <= up_to
           GROUP BY h.entry_id, h.table_id) e
   WHERE app.base_undo_refusal((SELECT l.base_id FROM app.base_history_line l WHERE l.id = line)) IS NULL
     AND e.table_id IN (SELECT t.id FROM app.base_table t)
   ORDER BY 1
$$;

-- A value without the conversion it was made after, see app.mark_base_values.
CREATE FUNCTION app.plain_base_value(val jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE jsonb_typeof(val) WHEN 'object' THEN val -> 'value' ELSE val END
$$;

-- What taking back means for each of the entries as they are now. undo is what does it, whose own changes do not count,
-- null for a preview.
--   step       trash or restore, if the entry as a whole goes or comes back
--   vals       by field the value to set, null for none
--   described  { text, revision } of the description, the text null for none
--   links, files  by field { drop, add }, and with an undo { now } with those that the account sees, in their order. Files
--              also under files, for those attached to the entry itself
--   mirrored   whether it changes by a link that its other end takes back
--   kept       { field, reason, links } of what stays as it is, links for those that do not come back
-- With linking a place has to be free now, otherwise it is enough that the undo is going to free it. Without texts
-- descriptions are only told apart.
CREATE FUNCTION app.base_undo_plan(
  line uuid, op uuid, up_to bigint, unfinished xid8[], undo uuid, entries uuid[], linking boolean, texts boolean
) RETURNS TABLE (
    entry_id uuid, table_id uuid, entry_name jsonb, is_trashed boolean, version integer, step text,
    vals jsonb, described jsonb, links jsonb, files jsonb, mirrored boolean, kept jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Nobody knows how much the parts of the query have, and one by one they would be compared a million times.
  SET enable_nestloop = off
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  b  CONSTANT uuid := (SELECT l.base_id FROM app.base_history_line l WHERE l.id = line);
  ws CONSTANT uuid := (SELECT x.workspace_id FROM app.base x WHERE x.id = b);
BEGIN
  IF app.base_undo_refusal(b) IS NOT NULL THEN
    RAISE EXCEPTION 'the account may not take anything back in the base' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  WITH entry AS MATERIALIZED (
    SELECT i.id, e.table_id, e.doc, e.version, e.converted, e.deleted_at IS NOT NULL AS trashed,
           e.deleted_at IS NOT NULL AND app.trash_until(ws, e.deleted_at) <= now() AS lost,
           app.base_entry_name(f.id, f.type, e.doc, f.conversion_id, e.converted) AS name
      FROM unnest(entries) i (id)
     CROSS JOIN LATERAL (SELECT * FROM app.base_entry_with_trash x WHERE x.id = i.id OFFSET 0) e
     CROSS JOIN LATERAL (
       SELECT x.id, x.type, x.conversion_id FROM app.base_field x WHERE x.table_id = e.table_id ORDER BY x.position, x.id LIMIT 1) f
     WHERE e.base_id = b AND e.table_id IN (SELECT t.id FROM app.base_table t WHERE t.base_id = b)
  ), change AS MATERIALIZED (
    SELECT h.entry_id, h.seq, h.kind, h.before, h.after, app.is_base_undo_part(h, line, op, up_to, unfinished) AS mine
      FROM entry e
     CROSS JOIN LATERAL (SELECT x.* FROM app.base_history_change x WHERE x.entry_id = e.id OFFSET 0) h
     WHERE h.operation_id IS DISTINCT FROM undo
  ), life AS (
    -- open: after everybody else.
    SELECT c.entry_id, bool_or(c.mine) AS has_mine, max(c.seq) FILTER (WHERE NOT c.mine) AS last_other,
           (array_agg(c.kind ORDER BY c.seq) FILTER (WHERE c.mine AND c.kind <> 'changed'))[1] AS first_kind,
           (array_agg(c.kind ORDER BY c.seq) FILTER (WHERE c.mine AND c.kind <> 'changed' AND c.is_open))[1] AS open_kind,
           min(c.seq) FILTER (WHERE c.mine AND c.kind <> 'changed' AND c.is_open) AS open_seq
      FROM (SELECT x.*, x.seq > COALESCE(max(x.seq) FILTER (WHERE NOT x.mine AND x.kind <> 'changed')
                                           OVER (PARTITION BY x.entry_id), 0) AS is_open FROM change x) c
     GROUP BY c.entry_id
  ), whole AS MATERIALIZED (
    SELECT e.*, CASE
             WHEN l.has_mine IS NOT TRUE THEN 'changed'
             WHEN COALESCE(l.open_kind, l.first_kind) <> 'deleted' THEN
               CASE WHEN e.trashed THEN 'none'
                    WHEN l.open_seq IS NULL OR l.last_other > l.open_seq THEN 'changed' ELSE 'trash' END
             WHEN NOT e.trashed THEN 'change'
             WHEN l.open_seq IS NULL THEN 'deleted'
             WHEN e.lost THEN 'gone'
             ELSE 'restore' END AS action
      FROM entry e LEFT JOIN life l ON l.entry_id = e.id
  ), field AS MATERIALIZED (
    SELECT f.id::text AS key, f.table_id, f.type, f.multiple, NOT f.away AS is_there,
           (SELECT c.id::text FROM app.base_history_conversion c WHERE c.field_id = f.id ORDER BY c.seq DESC LIMIT 1) AS conversion
      FROM app.base_field_with_trash f WHERE f.table_id IN (SELECT w.table_id FROM whole w)
  ), part AS MATERIALIZED (
    SELECT c.entry_id, c.seq, c.mine, k.key, f.is_there, f.conversion, COALESCE(f.type IN ('link', 'file'), k.key = 'files') AS is_list,
           CASE WHEN k.key = 'description' AND NOT texts THEN to_jsonb(md5(c.before ->> k.key)) ELSE c.before -> k.key END AS before,
           CASE WHEN k.key = 'description' AND NOT texts THEN to_jsonb(md5(c.after ->> k.key)) ELSE c.after -> k.key END AS after
      FROM whole w JOIN change c ON c.entry_id = w.id
     CROSS JOIN LATERAL jsonb_object_keys(c.before || c.after) k (key)
      LEFT JOIN field f ON f.key = k.key
     WHERE w.action IN ('change', 'restore')
  ), single AS (
    SELECT p.entry_id, p.key, bool_and(p.is_there) IS NOT FALSE AS is_there, count(*) AS steps,
           count(*) FILTER (WHERE p.is_open) AS open_steps,
           bool_or(p.before IS NOT NULL AND p.before ->> 'since' IS DISTINCT FROM p.conversion
                   OR p.after IS NOT NULL AND p.after ->> 'since' IS DISTINCT FROM p.conversion) AS is_converted,
           app.plain_base_value((array_agg(p.before ORDER BY p.seq))[1]) AS first_before,
           app.plain_base_value((array_agg(p.before ORDER BY p.seq) FILTER (WHERE p.is_open))[1]) AS open_before,
           app.plain_base_value((array_agg(p.after ORDER BY p.seq DESC) FILTER (WHERE p.is_open))[1]) AS last_after
      FROM (SELECT x.*, x.seq > COALESCE(max(x.seq) FILTER (WHERE NOT x.mine) OVER (PARTITION BY x.entry_id, x.key), 0) AS is_open
              FROM part x WHERE NOT x.is_list) p
     WHERE p.mine GROUP BY p.entry_id, p.key
  ), valued AS MATERIALIZED (
    SELECT s.*, d.revision, CASE
             WHEN NOT s.is_there THEN 'field_deleted'
             WHEN s.is_converted THEN 'converted'
             WHEN n.now IS NOT DISTINCT FROM CASE s.open_steps WHEN 0 THEN s.first_before ELSE s.open_before END THEN 'done'
             WHEN s.open_steps = 0 OR n.now IS DISTINCT FROM s.last_after THEN 'changed' END AS reason
      FROM single s JOIN whole w ON w.id = s.entry_id
      LEFT JOIN app.base_entry_description d ON s.key = 'description' AND d.entry_id = s.entry_id
     CROSS JOIN LATERAL (
       SELECT CASE WHEN s.key <> 'description' THEN w.doc -> s.key
                   WHEN d.text <> '' THEN to_jsonb(CASE WHEN texts THEN d.text ELSE md5(d.text) END) END AS now) n
  ), listed AS (
    SELECT o.entry_id, o.key, bool_and(o.is_there) IS NOT FALSE AS is_there, o.id,
           -- Whether it was there before.
           COALESCE((array_agg(o.step ORDER BY o.seq) FILTER (WHERE o.is_open))[1],
                    (array_agg(o.step ORDER BY o.seq))[1]) < 0 AS belongs,
           bool_or(o.is_open) AS is_open
      FROM (SELECT p.*, i.id::uuid AS id, i.step,
                   p.seq > COALESCE(max(p.seq) FILTER (WHERE NOT p.mine) OVER (PARTITION BY p.entry_id, p.key, i.id), 0) AS is_open
              FROM part p
             CROSS JOIN LATERAL (
               SELECT x.id, -1 AS step FROM jsonb_array_elements_text(p.before) x (id)
               UNION ALL SELECT x.id, 1 FROM jsonb_array_elements_text(p.after) x (id)) i
             WHERE p.is_list) o
     WHERE o.mine GROUP BY o.entry_id, o.key, o.id
  ), lead AS MATERIALIZED (
    -- Of each list what it leads to. Files have no link.
    SELECT k.field_id::text AS key, k.field_id AS link, true AS outgoing, k.target_kind AS kind, k.target_base_id AS base_id,
           k.target_field_id AS other_field, k.target_field_id::text AS target_key
      FROM app.base_link_with_trash k WHERE k.field_id::text IN (SELECT DISTINCT l.key FROM listed l)
    UNION ALL
    SELECT k.target_field_id::text, k.field_id, false, 'entry', k.base_id, k.field_id, k.target_field_id::text
      FROM app.base_link_with_trash k WHERE k.target_field_id::text IN (SELECT DISTINCT l.key FROM listed l)
    UNION ALL
    SELECT DISTINCT l.key, NULL::uuid, true, 'file', NULL::uuid, NULL::uuid, NULL
      FROM listed l WHERE l.key NOT IN (SELECT f.key FROM field f WHERE f.type = 'link')
  ), item AS MATERIALIZED (
    SELECT i.entry_id, i.key, i.id, i.belongs, i.is_open, i.is_there, d.link, d.outgoing, d.kind, d.base_id, d.other_field, d.target_key, o.first_kind,
           NOT d.outgoing AND EXISTS (
             SELECT 1 FROM app.base_history_change x
              WHERE x.entry_id = i.id AND app.is_base_undo_part(x, line, op, up_to, unfinished)
                AND (x.before -> d.link::text ? i.entry_id::text OR x.after -> d.link::text ? i.entry_id::text)) AS is_mirror
      FROM listed i JOIN lead d ON d.key = i.key
     CROSS JOIN LATERAL (
       SELECT CASE d.kind
         WHEN 'file' THEN EXISTS (
           SELECT 1 FROM app.base_entry_file r
            WHERE r.entry_id = i.entry_id AND r.file_id = i.id AND COALESCE(r.field_id::text, 'files') = i.key)
         ELSE EXISTS (
           SELECT 1 FROM app.base_entry_link_with_trash r
            WHERE r.field_id = d.link AND r.entry_id = CASE WHEN d.outgoing THEN i.entry_id ELSE i.id END
              AND r.target_id = CASE WHEN d.outgoing THEN i.id ELSE i.entry_id END) END AS is_present) p
     CROSS JOIN LATERAL (
       -- What happens to the other end, if the undo is about that as well.
       SELECT (array_agg(x.kind ORDER BY x.seq) FILTER (WHERE x.kind <> 'changed'))[1] AS first_kind
         FROM app.base_history_change x
        WHERE d.kind = 'entry' AND x.entry_id = i.id AND app.is_base_undo_part(x, line, op, up_to, unfinished)) o
     WHERE p.is_present <> i.belongs AND COALESCE(o.first_kind, 'deleted') = 'deleted'
  ), target AS MATERIALIZED (
    SELECT g.key, t.id, t.state, t.is_deleted
      FROM (SELECT i.key, i.kind, i.base_id, array_agg(DISTINCT i.id) AS ids FROM item i GROUP BY i.key, i.kind, i.base_id) g
     CROSS JOIN LATERAL app.base_history_targets(ws, g.kind, g.base_id, g.ids) t
  ), judged AS MATERIALIZED (
    SELECT i.*, CASE
             WHEN NOT i.is_there THEN 'field_deleted'
             WHEN NOT i.is_open THEN 'changed'
             WHEN t.state = 'hidden' THEN 'no_permission'
             WHEN i.first_kind IS NULL AND (t.state = 'away' OR t.is_deleted) THEN 'target_missing'
             WHEN i.kind = 'entry' AND i.other_field IS NOT NULL
                  AND EXISTS (SELECT 1 FROM app.base x WHERE x.id = i.base_id AND x.archived_at IS NOT NULL) THEN 'archived'
             WHEN i.belongs AND i.kind = 'file' THEN
               CASE WHEN (SELECT count(*) FROM app.base_entry_file r
                           WHERE r.entry_id = i.entry_id AND COALESCE(r.field_id::text, 'files') = i.key) >= 100 THEN 'taken' END
             WHEN i.belongs THEN CASE WHEN EXISTS (
               SELECT 1 FROM app.base_field_with_trash f
                 JOIN app.base_entry_link r ON r.field_id = i.link
                CROSS JOIN LATERAL (
                  SELECT CASE WHEN i.outgoing THEN r.entry_id ELSE r.target_id END AS own,
                         CASE WHEN i.outgoing THEN r.target_id ELSE r.entry_id END AS other) x
                WHERE NOT f.multiple AND (f.id::text = i.key AND x.own = i.entry_id OR f.id = i.other_field AND x.other = i.id)
                  AND (linking OR NOT EXISTS (
                    SELECT 1 FROM app.base_history_change c
                     WHERE c.entry_id IN (r.entry_id, r.target_id) AND app.is_base_undo_part(c, line, op, up_to, unfinished)
                       AND (c.kind = 'created' OR c.entry_id = r.entry_id AND c.after -> i.link::text ? r.target_id::text
                            OR c.entry_id = r.target_id AND c.after -> i.target_key ? r.entry_id::text)))) THEN 'taken' END END AS reason
      FROM item i JOIN target t ON t.key = i.key AND t.id = i.id
  ), list AS (
    SELECT j.entry_id, j.kind, jsonb_object_agg(j.key, jsonb_build_object('drop', j.dropped, 'add', j.added) || CASE
             WHEN undo IS NULL THEN '{}'
             ELSE jsonb_build_object('now', CASE j.kind WHEN 'file' THEN (
               SELECT COALESCE(jsonb_agg(r.file_id ORDER BY r.position, r.file_id), '[]')
                 FROM app.base_entry_file r
                 JOIN app.entry_file_states(ARRAY(SELECT x.file_id FROM app.base_entry_file x WHERE x.entry_id = j.entry_id)) s
                   ON s.id = r.file_id AND s.state = 'shown'
                WHERE r.entry_id = j.entry_id AND COALESCE(r.field_id::text, 'files') = j.key)
               ELSE (
               SELECT COALESCE(jsonb_agg(r.id ORDER BY r.place, r.id), '[]')
                 FROM app.base_linked_ids(j.entry_id, j.link, j.outgoing) r
                WHERE j.link_kind = 'entry' OR r.id IN (
                  SELECT x.id FROM app.base_link_targets(ws, j.link_kind, ARRAY(
                    SELECT y.id FROM app.base_linked_ids(j.entry_id, j.link, j.outgoing) y)) x WHERE x.visible)) END) END) AS fields
      FROM (SELECT x.entry_id, x.key, x.link, x.outgoing, x.kind AS link_kind, CASE x.kind WHEN 'file' THEN 'file' ELSE 'link' END AS kind,
                   COALESCE(jsonb_agg(x.id ORDER BY x.id) FILTER (WHERE NOT x.belongs), '[]') AS dropped,
                   COALESCE(jsonb_agg(x.id ORDER BY x.id) FILTER (WHERE x.belongs), '[]') AS added
              FROM judged x WHERE x.reason IS NULL AND NOT x.is_mirror
             GROUP BY x.entry_id, x.key, x.link, x.outgoing, x.kind) j
     GROUP BY j.entry_id, j.kind
  ), stays AS (
    SELECT w.id AS entry_id, NULL::text AS key, w.action AS reason, false AS links FROM whole w WHERE w.action IN ('changed', 'deleted', 'gone')
    UNION
    SELECT v.entry_id, v.key, COALESCE(v.reason, 'changed'), false FROM valued v
     -- Somebody else came in between, so it goes back no further.
     WHERE v.reason <> 'done' OR v.reason IS NULL AND v.open_steps < v.steps
    UNION
    SELECT j.entry_id, j.key, j.reason, j.belongs AND j.kind <> 'file' FROM judged j WHERE j.reason IS NOT NULL
  )
  SELECT w.id, w.table_id, w.name, w.trashed, w.version, CASE WHEN w.action IN ('trash', 'restore') THEN w.action END,
         COALESCE(v.vals, '{}'), v.described, COALESCE(l.links, '{}'), COALESCE(l.files, '{}'), m.entry_id IS NOT NULL, COALESCE(k.kept, '[]')
    FROM whole w
    LEFT JOIN (
      SELECT x.entry_id, jsonb_object_agg(x.key, x.open_before) FILTER (WHERE x.key <> 'description') AS vals,
             (array_agg(jsonb_build_object('text', x.open_before, 'revision', COALESCE(x.revision, 0))) FILTER (WHERE x.key = 'description'))[1] AS described
        FROM valued x WHERE x.reason IS NULL GROUP BY x.entry_id) v ON v.entry_id = w.id
    LEFT JOIN (
      SELECT x.entry_id, (array_agg(x.fields) FILTER (WHERE x.kind = 'link'))[1] AS links,
             (array_agg(x.fields) FILTER (WHERE x.kind = 'file'))[1] AS files
        FROM list x GROUP BY x.entry_id) l ON l.entry_id = w.id
    LEFT JOIN (SELECT DISTINCT j.entry_id FROM judged j WHERE j.is_mirror AND j.reason IS NULL) m ON m.entry_id = w.id
    LEFT JOIN (
      SELECT s.entry_id, jsonb_agg(jsonb_build_object('field', s.key, 'reason', s.reason, 'links', s.links) ORDER BY s.key, s.reason) AS kept
        FROM stays s GROUP BY s.entry_id) k ON k.entry_id = w.id
   ORDER BY w.table_id, w.id;
END;
$$;

-- ------------------------------------------------------------------------------------- doing it

-- Begins to take back what a preview has seen. known is how many entries that was. An undo of the same that still runs is
-- returned instead, without a total.
CREATE FUNCTION app.begin_base_undo(
  line uuid, op uuid, up_to bigint, unfinished xid8[], known integer, OUT id uuid, OUT total integer
)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place record;
BEGIN
  SELECT l.base_id AS id, l.workspace_id INTO place FROM app.base_history_line l
   WHERE l.id = line AND l.kind <> 'conversion' FOR KEY SHARE;
  IF NOT FOUND OR app.base_undo_refusal(place.id) IS NOT NULL THEN
    RAISE EXCEPTION 'the account may not take this back' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Two requests for the same thing must not both find none.
  PERFORM pg_advisory_xact_lock(hashtextextended('base_undo ' || line, 0));
  SELECT u.id INTO id FROM app.base_undo u
   WHERE u.line_id = line AND u.operation_id IS NOT DISTINCT FROM op AND u.status = 'running' LIMIT 1;
  IF FOUND THEN
    RETURN;
  END IF;
  INSERT INTO app.base_undo AS u (workspace_id, base_id, line_id, operation_id, up_to, unfinished, gone)
  VALUES (place.workspace_id, place.id, line, op, up_to, unfinished, 0) RETURNING u.id INTO id;
  INSERT INTO app.base_undo_entry (undo_id, n, entry_id, table_id, is_new, has_links)
  SELECT begin_base_undo.id, t.* FROM app.base_undo_targets(line, op, up_to) t;
  GET DIAGNOSTICS total = ROW_COUNT;
  UPDATE app.base_undo u SET gone = GREATEST(known - total, 0) WHERE u.id = begin_base_undo.id;
END;
$$;

-- The next entries of a running undo, at most so many of one table, for a transaction that keeps them until its end.
-- Without entries it is done. No row when it does not run any more.
CREATE FUNCTION app.next_base_undo_part(undo uuid, most integer)
  RETURNS TABLE (
    base_id uuid, workspace_id uuid, line_id uuid, operation_id uuid, up_to bigint, unfinished xid8[],
    linking boolean, table_id uuid, entries uuid[], place integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  running app.base_undo;
BEGIN
  SELECT u.* INTO running FROM app.base_undo u WHERE u.id = undo AND u.status = 'running' FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF app.base_undo_refusal(running.base_id) IS NOT NULL THEN
    RAISE EXCEPTION 'the account may not take anything back in the base' USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    SELECT p.table_id, array_agg(p.entry_id ORDER BY p.n), max(p.n)
      INTO table_id, entries, place
      FROM (SELECT x.*, first_value(x.table_id) OVER (ORDER BY x.n) AS first_table
              FROM (SELECT e.n, e.entry_id, e.table_id FROM app.base_undo_entry e
                     WHERE e.undo_id = undo AND e.n > running.place AND e.is_new = (running.phase = 'trash')
                       AND (running.phase <> 'link' OR e.has_links)
                     ORDER BY e.n LIMIT most) x) p
     WHERE p.table_id = p.first_table GROUP BY p.table_id;
    EXIT WHEN FOUND OR running.phase = 'trash';
    running.phase := CASE running.phase WHEN 'change' THEN 'link' ELSE 'trash' END;
    running.place := 0;
  END LOOP;
  UPDATE app.base_undo u SET phase = running.phase, place = running.place, touched_at = now(),
                             status = CASE WHEN entries IS NULL THEN 'done' ELSE 'running' END
   WHERE u.id = undo;
  RETURN QUERY SELECT running.base_id, running.workspace_id, running.line_id, running.operation_id, running.up_to,
                      running.unfinished, running.phase = 'link', table_id, entries, place;
END;
$$;

-- Takes all locks that writing these entries of an undo needs, up to those of entries, in the order in which everybody
-- does. Without entries those of all it has, for one that is done in a single transaction.
CREATE FUNCTION app.hold_base_undo(undo uuid, entries uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  own    app.base_undo;
  tables uuid[];
  held   uuid;
BEGIN
  SELECT u.* INTO STRICT own FROM app.base_undo u WHERE u.id = undo;
  IF app.base_undo_refusal(own.base_id) IS NOT NULL THEN
    RAISE EXCEPTION 'the account may not take anything back in the base' USING ERRCODE = 'insufficient_privilege';
  END IF;
  entries := COALESCE(entries, ARRAY(SELECT e.entry_id FROM app.base_undo_entry e WHERE e.undo_id = undo));
  tables := ARRAY(
    SELECT t.id FROM app.base_table t
     WHERE t.id IN (SELECT e.table_id FROM app.base_undo_entry e WHERE e.undo_id = undo AND e.entry_id = ANY (entries))
     ORDER BY t.id);
  PERFORM app.lock_places(ARRAY[own.base_id]);
  PERFORM app.hold_bases(own.base_id || ARRAY(
    SELECT l.target_base_id FROM app.base_link l WHERE l.table_id = ANY (tables) AND l.target_field_id IS NOT NULL
    UNION
    SELECT l.base_id FROM app.base_link l WHERE l.target_table_id = ANY (tables) AND l.target_field_id IS NOT NULL));
  FOREACH held IN ARRAY tables LOOP
    PERFORM app.hold_base_table(held);
  END LOOP;
  -- Deleting and restoring locks them like this. For values alone nobody has to wait.
  IF EXISTS (
    SELECT 1 FROM unnest(entries) i (id)
     CROSS JOIN LATERAL (SELECT x.* FROM app.base_history_change x WHERE x.entry_id = i.id OFFSET 0) h
     WHERE h.line_id = own.line_id
       AND (h.kind <> 'changed' OR (h.before || h.after) ?| ARRAY(
              SELECT f.id::text FROM app.base_field_with_trash f WHERE f.base_id = own.base_id AND f.type = 'link'))) THEN
    PERFORM 1 FROM app.base_link_with_trash l
      WHERE l.table_id = ANY (tables) OR l.target_table_id = ANY (tables) ORDER BY l.field_id FOR UPDATE;
    entries := entries || ARRAY(SELECT l.other_id FROM app.base_links_at(entries) l) || ARRAY(
      SELECT o.id::uuid FROM unnest(entries) i (id)
       CROSS JOIN LATERAL (SELECT x.* FROM app.base_history_change x WHERE x.entry_id = i.id OFFSET 0) h
       CROSS JOIN LATERAL jsonb_each(h.before) v
       CROSS JOIN LATERAL jsonb_array_elements_text(v.value) o (id)
       WHERE h.line_id = own.line_id AND v.key IN (
         SELECT f.id::text FROM app.base_field_with_trash f WHERE f.base_id = own.base_id AND f.type = 'link'));
  END IF;
  PERFORM 1 FROM app.base_entry_with_trash e WHERE e.id = ANY (entries) ORDER BY e.id FOR NO KEY UPDATE;
END;
$$;

-- Notes that the undo is done up to there in its phase, and what stays: { id of the entry, field, reason }.
CREATE FUNCTION app.keep_base_undo_part(undo uuid, up_to integer, kept jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.base_undo_refusal((SELECT u.base_id FROM app.base_undo u WHERE u.id = undo)) IS NOT NULL THEN
    RAISE EXCEPTION 'the account may not take anything back in the base' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.base_undo_entry e
     SET kept = (SELECT jsonb_agg(DISTINCT x.one) FROM jsonb_array_elements(e.kept || k.kept) x (one))
    FROM (SELECT (x.one ->> 'id')::uuid AS id, jsonb_agg(x.one - 'id') AS kept
            FROM jsonb_array_elements(keep_base_undo_part.kept) x (one) GROUP BY 1) k
   WHERE e.undo_id = undo AND e.entry_id = k.id;
  UPDATE app.base_undo u SET place = keep_base_undo_part.up_to WHERE u.id = undo AND u.status = 'running';
END;
$$;

-- For the worker, which does this without an account: ends an undo that cannot go on.
CREATE FUNCTION app.end_base_undo(undo uuid, as_status text, why text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker ends an undo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.base_undo u SET status = as_status, reason = why, touched_at = now() WHERE u.id = undo AND u.status = 'running';
END;
$$;

-- How far an undo is, for who may see the history: how many entries it is about and through with, how many stay in part or
-- as a whole, and the first reasons with the names that the entries have now.
CREATE FUNCTION app.base_undo_progress(undo uuid, most integer)
  RETURNS TABLE (total integer, done integer, kept integer, reasons jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.total + u.gone, CASE WHEN u.status = 'done' THEN c.total + u.gone WHEN u.phase = 'link' THEN c.changing ELSE u.place END, c.kept + u.gone,
         (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                   'id', r.entry_id, 'tableId', r.table_id, 'name', app.base_entry_name(f.id, f.type, x.doc, f.conversion_id, x.converted),
                   'deleted', x.id IS NULL OR x.deleted_at IS NOT NULL, 'field', r.one -> 'field', 'reason', r.one -> 'reason') ORDER BY r.n), '[]')
            FROM (SELECT e.n, e.entry_id, e.table_id, k.one FROM app.base_undo_entry e
                   CROSS JOIN LATERAL jsonb_array_elements(e.kept) k (one)
                   WHERE e.undo_id = u.id AND e.kept <> '[]' ORDER BY e.n LIMIT most) r
            LEFT JOIN app.base_entry_with_trash x ON x.id = r.entry_id
            LEFT JOIN LATERAL (
              SELECT b.id, b.type, b.conversion_id FROM app.base_field b WHERE b.table_id = r.table_id
               ORDER BY b.position, b.id LIMIT 1) f ON true)
    FROM app.base_undo u
   CROSS JOIN LATERAL (
     SELECT count(*)::integer AS total, (count(*) FILTER (WHERE NOT e.is_new))::integer AS changing,
            (count(*) FILTER (WHERE e.kept <> '[]'))::integer AS kept
       FROM app.base_undo_entry e WHERE e.undo_id = u.id) c
   WHERE u.id = undo AND app.has_place_permission(u.base_id, 'project.history')
$$;

-- For the worker: ends those that nobody works on any more, and forgets old ones. The history keeps what they did.
CREATE FUNCTION app.tend_base_undos() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker ends an undo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.base_undo u SET status = 'failed', touched_at = now()
   WHERE u.status = 'running' AND u.touched_at < now() - interval '1 day';
  DELETE FROM app.base_undo u WHERE u.created_at < now() - interval '30 days';
END;
$$;
