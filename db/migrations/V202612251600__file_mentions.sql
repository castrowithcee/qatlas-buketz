-- Everything that needs a file, so that none goes away unnoticed while something still names it. Attachments, blocks
-- and fields have their own tables. What is left are texts and older states, which are too many to search each time.

-- Which files the texts and older states of objects name. Derived by the triggers below in the transaction that
-- writes the text, and at any time anew by app.derive_file_mentions. The references keep a file from being deleted
-- while somebody is about to name it.
CREATE TABLE app.file_mention (
  source    text NOT NULL,
  object_id uuid NOT NULL,
  -- Which of several of one object, such as the number of a version.
  part      text NOT NULL,
  file_id   uuid NOT NULL REFERENCES app.file (id) ON DELETE CASCADE,
  PRIMARY KEY (source, object_id, part, file_id)
);
CREATE INDEX file_mention_file_id_idx ON app.file_mention (file_id);
-- No policy: it names what a reader may not see. Only functions read it.
REVOKE ALL ON app.file_mention FROM buketz_app;
ALTER TABLE app.file_mention ENABLE ROW LEVEL SECURITY;

-- By default the planner expects a thousand ids in every text and then reads all files instead of looking up a few.
ALTER FUNCTION app.ids_in(text) ROWS 10;

-- Where such texts stand, as expressions for a row r. rewritten: whether the text of a row can change. Any id of a
-- file counts, in whatever form a text names it. Of the values of an entry only an address does: they hold many ids, and
-- app.base_entry_file has those of its files. Of its changes the ids of the fields are left out.
CREATE FUNCTION app.file_mention_sources()
  RETURNS TABLE (source text, held_in text, object_id text, part text, workspace_id text, rewritten boolean, body text)
  LANGUAGE sql IMMUTABLE
AS $$
  VALUES
    ('task', 'task', 'r.id', '''''', 'r.workspace_id', true, 'r.description'),
    -- The current text while somebody writes it, before it becomes the description above.
    ('task_text', 'task_description_head', 'r.task_id', '''''', 'r.workspace_id', true, 'r.text'),
    ('task_version', 'task_version', 'r.task_id', 'r.number::text', 'r.workspace_id', false, 'r.description'),
    ('task_comment', 'task_comment', 'r.task_id', 'r.id::text', 'r.workspace_id', true, 'r.body'),
    ('field_value', 'field_value', 'COALESCE(r.task_id, r.project_id)', 'r.id::text', 'r.workspace_id', true, 'r.text_value'),
    ('entry', 'base_entry_with_trash', 'r.id', '''''', 'r.workspace_id', true,
     'CASE WHEN r.doc::text ~ ''/(files|dateien|html-pages)/'' THEN r.doc::text END'),
    ('entry_text', 'base_entry_description', 'r.entry_id', '''''', 'r.workspace_id', true, 'r.text'),
    ('entry_comment', 'base_comment', 'r.entry_id', 'r.id::text', 'r.workspace_id', true, 'r.body'),
    ('entry_change', 'base_history_change', 'r.entry_id', 'r.operation_id::text',
     '(SELECT t.workspace_id FROM app.base_table_with_trash t WHERE t.id = r.table_id)', true,
     'concat(jsonb_path_query_array(r.before, ''$.*''), jsonb_path_query_array(r.after, ''$.*''))'),
    ('page', 'page_content', 'r.page_id', '''''', 'r.workspace_id', true, 'r.content::text'),
    ('page_version', 'page_version', 'r.page_id', 'r.number::text', 'r.workspace_id', false,
     'COALESCE(r.content, r.blocks::text)'),
    -- What stands on it. The files that its elements show or link to are in app.board_file_usage.
    ('board', 'board_content', 'r.board_id', '''''', 'r.workspace_id', true, 'r.body'),
    ('board_version', 'board_version', 'r.board_id', 'r.number::text', 'r.workspace_id', false, 'r.elements::text'),
    ('app', 'base_app_draft', 'r.id', '''''', 'r.workspace_id', true, 'r.document::text'),
    ('app_version', 'base_app_version', 'r.app_id', 'r.number::text', 'r.workspace_id', false, 'r.document::text')
$$;

CREATE FUNCTION app.note_file_mentions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s record;
  changed text := 'changed';
  workspaces uuid[];
  objects uuid[];
  parts text[];
  files uuid[];
  held uuid[];
BEGIN
  SELECT * INTO s FROM app.file_mention_sources() x WHERE x.source = TG_ARGV[0];
  -- One row alone: most updates leave the text as it is, which the condition of the trigger tells.
  IF TG_OP = 'UPDATE' THEN
    changed := '(SELECT ($1).*)';
  END IF;
  IF TG_OP <> 'INSERT' THEN
    EXECUTE format('DELETE FROM app.file_mention m USING %s r WHERE m.source = %L AND m.object_id = %s AND m.part = %s',
                   changed, s.source, s.object_id, s.part) USING NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN NULL;
  END IF;
  -- The condition spares most rows the call of a function.
  EXECUTE format('SELECT array_agg(DISTINCT f.workspace_id), array_agg(%s), array_agg(%s::text), array_agg(f.id)
                    FROM %s r CROSS JOIN LATERAL app.ids_in(%s) AS i (id)
                    JOIN app.file f ON f.id = i.id AND f.workspace_id = %s
                   WHERE %s ~* ''[0-9a-f]{8}-[0-9a-f]{4}-''',
                 s.object_id, s.part, changed, s.body, s.workspace_id, s.body)
    INTO workspaces, objects, parts, files USING NEW;
  IF files IS NULL THEN
    RETURN NULL;
  END IF;
  -- The index of the search locks the workspace later in the same statement, which goes before the files.
  PERFORM 1 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id FOR KEY SHARE;
  -- In the order in which everybody else locks files. One that has just gone for good must not fail the text.
  held := ARRAY(SELECT f.id FROM app.file f WHERE f.id = ANY (files) ORDER BY f.id FOR KEY SHARE);
  INSERT INTO app.file_mention (source, object_id, part, file_id)
    SELECT s.source, n.object_id, n.part, n.file_id
      FROM unnest(objects, parts, files) AS n (object_id, part, file_id) WHERE n.file_id = ANY (held)
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;

DO $$
DECLARE
  s record;
BEGIN
  FOR s IN SELECT * FROM app.file_mention_sources() LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT ON app.%I REFERENCING NEW TABLE AS changed
                      FOR EACH STATEMENT EXECUTE FUNCTION app.note_file_mentions(%L)',
                   s.held_in || '_files_added', s.held_in, s.source);
    EXECUTE format('CREATE TRIGGER %I AFTER DELETE ON app.%I REFERENCING OLD TABLE AS changed
                      FOR EACH STATEMENT EXECUTE FUNCTION app.note_file_mentions(%L)',
                   s.held_in || '_files_removed', s.held_in, s.source);
    IF s.rewritten THEN
      EXECUTE format('CREATE TRIGGER %I AFTER UPDATE ON app.%I FOR EACH ROW WHEN ((%s) IS DISTINCT FROM (%s))
                        EXECUTE FUNCTION app.note_file_mentions(%L)',
                     s.held_in || '_files_changed', s.held_in, replace(s.body, 'r.', 'OLD.'),
                     replace(s.body, 'r.', 'NEW.'), s.source);
    END IF;
  END LOOP;
END;
$$;

-- All of them anew from the texts.
CREATE FUNCTION app.derive_file_mentions() RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s record;
BEGIN
  PERFORM app.only_for_worker();
  DELETE FROM app.file_mention;
  FOR s IN SELECT * FROM app.file_mention_sources() LOOP
    EXECUTE format('INSERT INTO app.file_mention (source, object_id, part, file_id)
                      SELECT %L, %s, %s, f.id
                        FROM app.%I r CROSS JOIN LATERAL app.ids_in(%s) AS i (id)
                        JOIN app.file f ON f.id = i.id AND f.workspace_id = %s
                       WHERE %s ~* ''[0-9a-f]{8}-[0-9a-f]{4}-''
                      ON CONFLICT DO NOTHING',
                   s.source, s.object_id, s.part, s.held_in, s.body, s.workspace_id, s.body);
  END LOOP;
  -- Which links a board has only the worker can read. Until it follows the board again, every id in the last state and
  -- the changes since counts.
  INSERT INTO app.file_mention (source, object_id, part, file_id)
    SELECT 'board_link', h.board_id, '', f.id
      FROM app.board_head h
     CROSS JOIN LATERAL (
       SELECT encode(b.state, 'escape') AS body FROM app.board_state b
        WHERE b.board_id = h.board_id AND b.revision = h.state_revision
       UNION ALL
       SELECT encode(g.yjs_update, 'escape') FROM app.board_change g
        WHERE g.board_id = h.board_id AND g.revision > COALESCE(h.state_revision, -1)
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
      JOIN app.file f ON f.id = i.id AND f.workspace_id = h.workspace_id
     WHERE NOT EXISTS (SELECT 1 FROM app.board_file_usage u WHERE u.board_id = h.board_id AND u.file_id = f.id)
    ON CONFLICT DO NOTHING;
END;
$$;
SELECT app.derive_file_mentions();

CREATE OR REPLACE FUNCTION app.follow_board_content(
  of_board uuid, of_revision integer, words text, elements text[], kinds text[], targets uuid[]
) RETURNS TABLE (end_kind text, end_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
  wanted jsonb;
  files jsonb;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker follows a board' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- From the outside in, like the deletion of a workspace.
  PERFORM app.lock_places(ARRAY(SELECT b.place_id FROM app.board b WHERE b.id = of_board));
  -- Before the row in the search, which whoever changes the board takes after this one.
  SELECT b.workspace_id INTO ws FROM app.board b
   WHERE b.id = of_board AND b.deleted_at IS NULL FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO app.board_content AS c (board_id, workspace_id, revision, body)
    VALUES (of_board, ws, of_revision, words)
  ON CONFLICT (board_id) DO UPDATE SET revision = excluded.revision, body = excluded.body
    WHERE c.revision <= excluded.revision;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('element', x.element, 'file', x.target, 'shows', x.shows)), '[]')
    INTO files
    FROM (SELECT e.element, e.target, bool_or(e.kind = 'image') AS shows
            FROM unnest(elements, kinds, targets) AS e (element, kind, target)
            JOIN app.file f ON f.id = e.target AND f.workspace_id = ws
           WHERE e.kind IN ('image', 'file') GROUP BY e.element, e.target) x
   WHERE CASE WHEN x.shows OR EXISTS (SELECT 1 FROM app.board_file_usage u
                 WHERE u.board_id = of_board AND u.file_id = x.target
                   AND (u.element_id = x.element OR NOT app.is_drawn_by_guest(of_board, x.element))) THEN true
              ELSE app.author_sees(of_board, x.element, 'file', x.target) END;
  DELETE FROM app.board_file_usage u WHERE u.board_id = of_board;
  INSERT INTO app.board_file_usage (board_id, workspace_id, element_id, file_id, shows)
    SELECT of_board, ws, f.element, f.file, f.shows
      FROM jsonb_to_recordset(files) AS f (element text, file uuid, shows boolean);
  -- Links that whoever drew them may not follow are no usage above, but the file must not go while they are there.
  DELETE FROM app.file_mention m WHERE m.source = 'board_link' AND m.object_id = of_board;
  INSERT INTO app.file_mention (source, object_id, part, file_id)
    SELECT 'board_link', of_board, '', f.id FROM app.file f
     WHERE f.id = ANY (targets) AND f.workspace_id = ws
       AND NOT EXISTS (SELECT 1 FROM app.board_file_usage u WHERE u.board_id = of_board AND u.file_id = f.id)
     ORDER BY f.id FOR KEY SHARE;

  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('element', e.element, 'kind', e.kind, 'target', e.target)), '[]')
    INTO wanted
    FROM unnest(elements, kinds, targets) AS e (element, kind, target)
   WHERE CASE e.kind
           WHEN 'page' THEN EXISTS (SELECT 1 FROM app.page x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'task' THEN EXISTS (SELECT 1 FROM app.task x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'project' THEN EXISTS (SELECT 1 FROM app.project x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'teamspace' THEN EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'board' THEN e.target <> of_board
             AND EXISTS (SELECT 1 FROM app.board x WHERE x.id = e.target AND x.workspace_id = ws)
           ELSE false END
     AND CASE WHEN EXISTS (SELECT 1 FROM app.board_reference r WHERE r.board_id = of_board
                 AND COALESCE(r.target_page_id, r.target_task_id, r.target_project_id, r.target_teamspace_id,
                              r.target_board_id) = e.target
                 AND (r.element_id = e.element OR NOT app.is_drawn_by_guest(of_board, e.element))) THEN true
              ELSE app.author_sees(of_board, e.element, e.kind, e.target) END;
  RETURN QUERY
    WITH old AS (
      SELECT DISTINCT l.target_kind, l.target_id FROM app.link_end l
       WHERE l.origin = 'text' AND l.source_kind = 'board' AND l.source_id = of_board
    ), new AS (
      SELECT DISTINCT w.kind, w.target FROM jsonb_to_recordset(wanted) AS w (kind text, target uuid)
    )
    (SELECT * FROM old EXCEPT SELECT * FROM new)
    UNION ALL (SELECT * FROM new EXCEPT SELECT * FROM old);
  DELETE FROM app.board_reference r WHERE r.board_id = of_board;
  INSERT INTO app.board_reference (board_id, workspace_id, element_id, target_page_id, target_task_id,
                                   target_project_id, target_teamspace_id, target_board_id)
    SELECT of_board, ws, w.element, CASE WHEN w.kind = 'page' THEN w.target END,
           CASE WHEN w.kind = 'task' THEN w.target END, CASE WHEN w.kind = 'project' THEN w.target END,
           CASE WHEN w.kind = 'teamspace' THEN w.target END, CASE WHEN w.kind = 'board' THEN w.target END
      FROM jsonb_to_recordset(wanted) AS w (element text, kind text, target uuid);
END;
$$;

-- These come from no text that would take them along.
CREATE FUNCTION app.forget_board_links() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.file_mention m USING gone g WHERE m.source = 'board_link' AND m.object_id = g.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER board_links_removed AFTER DELETE ON app.board REFERENCING OLD TABLE AS gone
  FOR EACH STATEMENT EXECUTE FUNCTION app.forget_board_links();

-- What uses these files, wherever it lies and whoever sees it, more than once where several reasons apply:
--   content          it shows, holds or links to the file now
--   comment          a comment on it names the file
--   earlier_version  an earlier state of it does, which can be brought back
--   pending          an import or a guest of a board is about to use it
--   trash            as one of the above, but it or its place is in the trash
-- place_id is null for a task without a project. A value of a task that only private projects know lies in these. also:
-- further places that a reader has to see. Internal: names what the acting account may not see.
CREATE FUNCTION app.file_uses(files uuid[])
  RETURNS TABLE (file_id uuid, kind text, object_id uuid, place_id uuid, reason text, also uuid[])
  LANGUAGE sql STABLE
AS $$
  WITH target AS MATERIALIZED (
    SELECT f.id, f.workspace_id, f.place_id FROM app.file f WHERE f.id = ANY (files)
  ), named AS MATERIALIZED (
    SELECT DISTINCT m.source, m.object_id, m.file_id FROM target f JOIN app.file_mention m ON m.file_id = f.id
  ), used AS (
    SELECT a.file_id, 'task' AS kind, t.id AS object_id, a.project_id AS place_id, 'content' AS reason,
           t.deleted_at IS NOT NULL AS deleted
      FROM target f JOIN app.task_attachment a ON a.file_id = f.id JOIN app.task t ON t.id = a.task_id
    UNION ALL
    SELECT r.file_id, 'entry', e.id, r.base_id, 'content',
           e.deleted_at IS NOT NULL OR t.deleted_at IS NOT NULL OR COALESCE(c.away, false)
      FROM target f JOIN app.base_entry_file r ON r.file_id = f.id
      JOIN app.base_entry_with_trash e ON e.id = r.entry_id
      JOIN app.base_table_with_trash t ON t.id = e.table_id
      LEFT JOIN app.base_field_with_trash c ON c.id = r.field_id
    UNION ALL
    SELECT u.file_id, 'page', p.id, p.place_id, 'content', p.deleted_at IS NOT NULL
      FROM target f JOIN app.page_file_usage u ON u.file_id = f.id JOIN app.page p ON p.id = u.page_id
    UNION ALL
    SELECT u.file_id, 'board', b.id, b.place_id, 'content', b.deleted_at IS NOT NULL
      FROM target f JOIN app.board_file_usage u ON u.file_id = f.id JOIN app.board b ON b.id = u.board_id
    UNION ALL
    -- Pages and boards whose last changes the worker has not followed yet, by what stands in them. As in
    -- app.files_of_pages.
    SELECT f.id, CASE WHEN g.id IS NULL THEN 'board' ELSE 'page' END, c.id, c.place_id, 'content',
           COALESCE(g.deleted_at, b.deleted_at) IS NOT NULL
      FROM app.content c
     CROSS JOIN LATERAL (
       SELECT encode(h.yjs_update, 'escape') AS body FROM app.content_change h
        WHERE h.content_id = c.id AND h.revision > COALESCE(c.followed, -1)
       UNION ALL
       SELECT encode(s.state, 'escape') FROM app.content_checkpoint s
        WHERE s.content_id = c.id AND s.revision > COALESCE(c.followed, -1)
       UNION ALL
       SELECT c.markdown
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
      JOIN target f ON f.id = i.id
      LEFT JOIN app.page g ON g.id = c.id
      LEFT JOIN app.board b ON b.id = c.id
     WHERE c.workspace_id IN (SELECT t.workspace_id FROM target t) AND c.workspace_id = f.workspace_id
       AND (c.followed IS NULL OR c.followed < c.revision)
    UNION ALL
    SELECT m.file_id, 'task', t.id, tp.project_id,
           CASE m.source WHEN 'task_comment' THEN 'comment' WHEN 'task_version' THEN 'earlier_version' ELSE 'content' END,
           t.deleted_at IS NOT NULL
      FROM named m JOIN app.task t ON t.id = m.object_id LEFT JOIN app.task_project tp ON tp.task_id = t.id
     WHERE m.source IN ('task', 'task_text', 'task_version', 'task_comment')
    UNION ALL
    SELECT m.file_id, 'task', t.id, tp.project_id, 'content', t.deleted_at IS NOT NULL
      FROM target f JOIN app.file_mention m ON m.file_id = f.id AND m.source = 'field_value'
      JOIN app.field_value v ON v.id = m.part::uuid
      JOIN app.task t ON t.id = v.task_id
      LEFT JOIN LATERAL (
        SELECT x.project_id FROM app.task_project x WHERE v.private_in IS NULL AND x.task_id = t.id
        UNION ALL
        SELECT pl.id FROM app.place pl WHERE pl.id = ANY (v.private_in)) tp ON true
     WHERE v.private_in IS NULL OR tp.project_id IS NOT NULL
    UNION ALL
    SELECT m.file_id, 'entry', e.id, e.base_id,
           CASE m.source WHEN 'entry_comment' THEN 'comment' WHEN 'entry_change' THEN 'earlier_version' ELSE 'content' END,
           e.deleted_at IS NOT NULL OR t.deleted_at IS NOT NULL
      FROM named m JOIN app.base_entry_with_trash e ON e.id = m.object_id
      JOIN app.base_table_with_trash t ON t.id = e.table_id
     WHERE m.source IN ('entry', 'entry_text', 'entry_comment', 'entry_change')
    UNION ALL
    SELECT m.file_id, 'page', p.id, p.place_id,
           CASE m.source WHEN 'page' THEN 'content' ELSE 'earlier_version' END, p.deleted_at IS NOT NULL
      FROM named m JOIN app.page p ON p.id = m.object_id
     WHERE m.source IN ('page', 'page_version')
    UNION ALL
    SELECT m.file_id, 'board', b.id, b.place_id,
           CASE m.source WHEN 'board_version' THEN 'earlier_version' ELSE 'content' END, b.deleted_at IS NOT NULL
      FROM named m JOIN app.board b ON b.id = m.object_id
     WHERE m.source IN ('board', 'board_link', 'board_version')
    UNION ALL
    SELECT m.file_id, 'app', a.id, a.base_id, 'content', a.deleted_at IS NOT NULL
      FROM named m JOIN app.base_app a ON a.id = m.object_id
     WHERE m.source = 'app'
    UNION ALL
    -- The last version is the one that is published.
    SELECT m.file_id, 'app', a.id, a.base_id,
           CASE WHEN m.part = (SELECT max(v.number)::text FROM app.base_app_version v WHERE v.app_id = a.id)
                THEN 'content' ELSE 'earlier_version' END, a.deleted_at IS NOT NULL
      FROM target f JOIN app.file_mention m ON m.file_id = f.id AND m.source = 'app_version'
      JOIN app.base_app a ON a.id = m.object_id
    UNION ALL
    SELECT m.file_id, 'project', p.id, p.id, 'content', false
      FROM named m JOIN app.project p ON p.id = m.object_id
     WHERE m.source = 'field_value'
    UNION ALL
    -- Texts of places and of what belongs to them as a whole, of which there are few.
    SELECT f.id, x.kind, x.id, x.place_id, 'content', false
      FROM (
        SELECT 'project' AS kind, p.id, p.id AS place_id, p.workspace_id, p.description || p.web_links::text AS body
          FROM app.project p
        UNION ALL
        SELECT 'project', d.project_id, d.project_id, d.workspace_id, d.default_value::text
          FROM app.project_field d WHERE d.default_value IS NOT NULL
        UNION ALL
        -- A field of the whole workspace lies in no place.
        SELECT CASE WHEN d.project_id IS NULL THEN 'workspace' ELSE 'project' END,
               COALESCE(d.project_id, d.workspace_id), d.project_id, d.workspace_id, d.description
          FROM app.field_definition d
        UNION ALL
        SELECT 'teamspace', t.id, t.id, t.workspace_id, t.description FROM app.teamspace t
        UNION ALL
        SELECT 'base', b.id, b.id, b.workspace_id, b.description FROM app.base b
        UNION ALL
        SELECT 'base', t.base_id, t.base_id, t.workspace_id, t.description FROM app.base_table_with_trash t
        UNION ALL
        SELECT 'base', d.base_id, d.base_id, d.workspace_id, concat(d.description, d.default_value)
          FROM app.base_field_with_trash d
        UNION ALL
        SELECT 'base', n.base_id, n.base_id, n.workspace_id, n.label FROM app.base_button n
        UNION ALL
        -- Not a view that somebody has for themselves.
        SELECT 'base', v.base_id, v.base_id, v.workspace_id, v.options::text FROM app.base_view v WHERE v.shared
        UNION ALL
        SELECT 'app', a.id, a.base_id, a.workspace_id, a.description FROM app.base_app a
        UNION ALL
        SELECT pl.kind, pl.id, pl.id, r.workspace_id, r.action::text
          FROM app.automation r JOIN app.place pl ON pl.id = r.place_id
      ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
      JOIN target f ON f.id = i.id AND f.workspace_id = x.workspace_id
     WHERE x.workspace_id IN (SELECT t.workspace_id FROM target t)
    UNION ALL
    -- How a page shows a table of a base is a matter of the page, which may be a private one.
    SELECT f.id, 'page', p.id, p.place_id, 'content', p.deleted_at IS NOT NULL
      FROM app.base_page_view v JOIN app.page p ON p.id = v.page_id
     CROSS JOIN LATERAL app.ids_in(v.options::text) AS i (id)
      JOIN target f ON f.id = i.id AND f.workspace_id = v.workspace_id
     WHERE v.workspace_id IN (SELECT t.workspace_id FROM target t)
    UNION ALL
    -- As in app.files_of_pages.
    SELECT DISTINCT o.file_id, 'import', m.id, m.place_id, 'pending', false
      FROM target f JOIN app.page_import_origin o ON o.file_id = f.id
      JOIN app.page_import m ON m.place_id = o.place_id AND m.source = o.source
      JOIN app.page_import_item t ON t.import_id = m.id AND t.step = 'content'
    UNION ALL
    -- An import into a base makes the files first and lets the entries name them in the end.
    SELECT o.file_id, 'import', m.id, m.base_id, 'pending', false
      FROM target f JOIN app.base_import_origin o ON o.file_id = f.id
      JOIN app.base_import m ON m.base_id = o.base_id AND m.source = o.source AND m.status <> 'executed'
     WHERE EXISTS (SELECT 1 FROM app.base_import_item t WHERE t.import_id = m.id AND t.step <> 'done')
    UNION ALL
    -- As long as their session lasts, guests put images on the board and take back that they have removed one.
    SELECT o.file_id, 'board', b.id, b.place_id, 'pending', b.deleted_at IS NOT NULL
      FROM target f JOIN app.board_guest_file o ON o.file_id = f.id AND o.guest_id IS NOT NULL AND NOT o.kept
      JOIN app.board b ON b.id = o.board_id
    UNION ALL
    SELECT o.file_id, 'board', b.id, b.place_id, 'pending', b.deleted_at IS NOT NULL
      FROM app.board_guest_removed_file o JOIN target f ON f.id = o.file_id JOIN app.board b ON b.id = o.board_id
  )
  SELECT u.file_id, u.kind, u.object_id, u.place_id,
         CASE WHEN u.deleted OR x.place_id IS NOT NULL THEN 'trash' ELSE u.reason END, u.also
    FROM (
      SELECT *, NULL::uuid[] AS also FROM used
      UNION ALL
      -- Whoever does not see all bases that a formula reads does not see the formula.
      SELECT f.id, 'base', m.base_id, m.base_id, 'content', false, m.bases
        FROM app.base_formula_with_trash m CROSS JOIN LATERAL app.ids_in(m.source) AS i (id)
        JOIN target f ON f.id = i.id AND f.workspace_id = m.workspace_id
       WHERE m.workspace_id IN (SELECT t.workspace_id FROM target t)
    ) u LEFT JOIN app.trashed_place x ON x.place_id = u.place_id
$$;

REVOKE EXECUTE ON FUNCTION app.file_mention_sources(), app.note_file_mentions(), app.derive_file_mentions(),
  app.forget_board_links(), app.file_uses(uuid[]) FROM PUBLIC;
