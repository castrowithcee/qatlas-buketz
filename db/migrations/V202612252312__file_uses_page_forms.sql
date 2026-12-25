-- As before, and also of the texts of a form for a place on a page.
CREATE OR REPLACE FUNCTION app.file_uses(files uuid[])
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
    SELECT f.id, 'page', p.id, p.place_id, 'content', p.deleted_at IS NOT NULL
      FROM app.base_page_form v JOIN app.page p ON p.id = v.page_id
     CROSS JOIN LATERAL app.ids_in(v.settings::text) AS i (id)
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
