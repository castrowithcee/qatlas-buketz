-- What the audit log hears of exports, see app.write_audit. An export changes no table, so no trigger tells of it: the
-- app asks app.audit_export before the first byte leaves, in a transaction of its own that is over by then. That one
-- writes also for a token that only reads, hence the function writes nothing but its entry.
--
-- An export of a whole workspace is one line that concerns the workspace itself, with every exported place as an
-- object. Whoever does not see one of the places learns only its kind.

-- How many of these files an export of the acting account holds, those of one place left out. Never one in a personal
-- area, not even in its own.
CREATE FUNCTION app.audit_exported_files(ids uuid[], without uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*) FROM app.file f JOIN app.place pl ON pl.id = f.place_id
   WHERE f.id = ANY (ids) AND f.place_id IS DISTINCT FROM without AND f.deleted_at IS NULL AND f.only_for IS NULL
     AND pl.kind <> 'personal' AND pl.area_id IS NULL
     AND f.place_id IN (SELECT app.places_with_permission('project.view'))
$$;

-- Places as they are exported. holds: what counts of them. A task of two projects counts in both.
CREATE FUNCTION app.audit_exported_places(ids uuid[], holds text[]) RETURNS app.audit_object[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
BEGIN
  RETURN ARRAY(
    SELECT ROW(pl.workspace_id, ARRAY[pl.id], pl.id, NULL, COALESCE(p.name, t.name, b.name),
               CASE WHEN 'task' = ANY (holds) THEN
                 (SELECT count(*) FROM app.task_project tp JOIN app.task k ON k.id = tp.task_id
                   WHERE tp.project_id = pl.id AND k.deleted_at IS NULL) ELSE 0 END
               + CASE WHEN 'page' = ANY (holds) THEN
                 (SELECT count(*) FROM app.page x WHERE x.place_id = pl.id AND x.deleted_at IS NULL) ELSE 0 END
               + CASE WHEN 'board' = ANY (holds) THEN
                 (SELECT count(*) FROM app.board x WHERE x.place_id = pl.id AND x.deleted_at IS NULL) ELSE 0 END
               + CASE WHEN 'file' = ANY (holds) THEN
                 (SELECT count(*) FROM app.file x
                   WHERE x.place_id = pl.id AND x.deleted_at IS NULL AND x.only_for IS NULL) ELSE 0 END
               + CASE WHEN 'entry' = ANY (holds) THEN
                 (SELECT count(*) FROM app.base_table_with_trash xt JOIN app.base_entry_with_trash x ON x.table_id = xt.id
                   WHERE xt.base_id = pl.id AND x.deleted_at IS NULL AND xt.deleted_at IS NULL) ELSE 0 END
               -- What pages and entries show comes along, also from other places. Of a page it is known some
               -- seconds after it was saved.
               + CASE WHEN 'file of page' = ANY (holds) THEN app.audit_exported_files(ARRAY(
                   SELECT u.file_id FROM app.page x JOIN app.page_file_usage u ON u.page_id = x.id
                    WHERE x.place_id = pl.id AND x.deleted_at IS NULL), NULL) ELSE 0 END
               + CASE WHEN 'file of entry' = ANY (holds) THEN app.audit_exported_files(ARRAY(
                   SELECT r.file_id FROM app.base_table_with_trash xt
                     JOIN app.base_entry_with_trash x ON x.table_id = xt.id
                     JOIN app.base_entry_file r ON r.entry_id = x.id
                    WHERE xt.base_id = pl.id AND x.deleted_at IS NULL AND xt.deleted_at IS NULL), pl.id) ELSE 0 END,
               NULL)::app.audit_object
      FROM app.place pl
      LEFT JOIN app.project p ON p.id = pl.id
      LEFT JOIN app.teamspace t ON t.id = pl.id
      LEFT JOIN app.base b ON b.id = pl.id
     WHERE pl.id = ANY (ids)
     ORDER BY COALESCE(p.name, t.name, b.name), pl.id);
END;
$$;

-- Tells that the acting account begins an export and returns whether it may, by the same right as the export itself.
-- The caller only says which export of what, everything else is found here. Of something personal it only returns that.
-- false, and no entry, for what the account does not see, what does not exist and what is of another kind.
CREATE FUNCTION app.audit_export(of_export text, target uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  -- workspace, project, teamspace, base or page.
  of_kind    CONSTANT text := split_part(of_export, '_', 1);
  export     record;
  details    jsonb;
  place_kind text;
  told       app.audit_object[];
  is_told    boolean := false;
  shown      app.page;
  pages      uuid[];
BEGIN
  SELECT x.format, x.holds INTO export FROM (VALUES
    ('workspace_json', 'json', ARRAY['task', 'page', 'board', 'file', 'entry']),
    ('workspace_archive', 'archive', ARRAY['task', 'page', 'board', 'file', 'entry']),
    ('project_tasks', 'csv', ARRAY['task']),
    ('project_pages', 'markdown', ARRAY['page', 'board']),
    ('teamspace_pages', 'markdown', ARRAY['page', 'board']),
    ('teamspace_archive', 'archive', ARRAY['page', 'file of page']),
    ('base_archive', 'archive', ARRAY['entry', 'file', 'file of entry']),
    ('page', 'markdown', NULL),
    ('page_archive', 'archive', NULL),
    ('page_tree', 'archive', NULL)) x (export, format, holds)
   WHERE x.export = of_export;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such export' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  details := jsonb_build_object('format', export.format);

  IF of_kind = 'workspace' THEN
    IF app.is_workspace_member(target) IS NOT TRUE THEN
      RETURN false;
    END IF;
    FOREACH place_kind IN ARRAY ARRAY['project', 'teamspace', 'base'] LOOP
      told := app.audit_exported_places(ARRAY(
        SELECT pl.id FROM app.place pl
         WHERE pl.workspace_id = target AND pl.kind = place_kind AND pl.area_id IS NULL
           AND pl.id IN (SELECT app.places_with_permission('project.view'))), export.holds);
      CONTINUE WHEN cardinality(told) = 0;
      -- As something of the workspace itself, so that all of them are one line and one entry.
      PERFORM app.write_audit('exported', place_kind, false, NULL, ARRAY(
        SELECT ROW(o.workspace_id, NULL, o.object_id, NULL, o.title, o.contents, NULL)::app.audit_object
          FROM unnest(told) o), NULL, details);
      -- From here on each is shown only to whoever sees it. In other_place_ids the filter by place finds it.
      UPDATE app.audit_item i SET place_id = i.object_id, other_place_ids = ARRAY[i.object_id]
       WHERE i.entry_id = currval('app.audit_entry_id_seq');
      is_told := true;
    END LOOP;
    IF NOT is_told THEN
      PERFORM app.write_audit('exported', 'workspace', false, NULL, ARRAY(
        SELECT ROW(w.id, NULL, w.id, NULL, w.name, 0, NULL)::app.audit_object
          FROM app.workspace w WHERE w.id = target), NULL, details);
    END IF;
    RETURN true;
  END IF;

  IF of_kind = 'page' THEN
    SELECT p.* INTO shown FROM app.page p WHERE p.id = target AND p.deleted_at IS NULL;
    IF NOT FOUND OR app.has_place_permission(shown.place_id, 'project.view') IS NOT TRUE THEN
      RETURN false;
    END IF;
    IF app.is_private_place(shown.place_id) THEN
      RETURN true;
    END IF;
    pages := ARRAY[shown.id];
    IF of_export = 'page_tree' THEN
      details := details || jsonb_build_object('subpages', true);
      pages := ARRAY(
        WITH RECURSIVE below AS (
          SELECT shown.id AS id
          UNION SELECT c.id FROM below b JOIN app.page c ON c.parent_id = b.id
                 WHERE c.place_id = shown.place_id AND c.deleted_at IS NULL)
        SELECT b.id FROM below b);
    END IF;
    PERFORM app.write_audit('exported', 'page', false, NULL,
      ARRAY[ROW(shown.workspace_id, ARRAY[shown.place_id], shown.id, NULL, shown.title,
                cardinality(pages) + CASE WHEN of_export = 'page' THEN 0 ELSE app.audit_exported_files(ARRAY(
                  SELECT u.file_id FROM app.page_file_usage u WHERE u.page_id = ANY (pages)), NULL) END,
                NULL)::app.audit_object], NULL, details);
    RETURN true;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM app.place pl WHERE pl.id = target AND pl.kind = of_kind)
     OR app.has_place_permission(target, 'project.view') IS NOT TRUE THEN
    RETURN false;
  END IF;
  IF NOT app.is_private_place(target) THEN
    PERFORM app.write_audit('exported', of_kind, false, NULL,
      app.audit_exported_places(ARRAY[target], export.holds), NULL, details);
  END IF;
  RETURN true;
END;
$$;

-- As before, but names a place once that is in both columns, see app.audit_export.
CREATE OR REPLACE FUNCTION app.audit_content(e app.audit_entry, i app.audit_item, is_owner boolean, places uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
BEGIN
  RETURN (SELECT jsonb_build_object(
           'kind', e.object_kind, 'final', e.is_final,
           'at', to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'hidden', NOT s.title,
           'gone', s.title AND (i.is_gone
             OR i.place_id IS NOT NULL AND NOT jsonb_path_exists(w.places, '$[*] ? (@.state != "gone")')),
           'id', CASE WHEN s.title THEN i.object_id END,
           'titleId', CASE WHEN s.title THEN i.title_id END,
           'title', CASE WHEN s.title THEN i.title END,
           'version', CASE WHEN s.title THEN i.number END,
           'contents', CASE WHEN s.title THEN i.contents END,
           'before', CASE WHEN s.title THEN app.audit_state(i.before, is_owner, audit_content.places) END,
           'after', CASE WHEN s.title THEN app.audit_state(i.after, is_owner, audit_content.places) END,
           'places', w.places,
           'from', CASE WHEN e.action = 'moved' THEN app.audit_side(i.from_place_ids, is_owner, audit_content.places) END,
           'to', CASE WHEN e.action = 'moved' THEN app.audit_side(i.to_place_ids, is_owner, audit_content.places) END)
    FROM (SELECT app.audit_shows(is_owner, places, i.place_id, i.other_place_ids, i.is_gone) IS TRUE AS title) s
   CROSS JOIN LATERAL (
     -- Those that are hidden are left out without a word: one may be personal.
     SELECT COALESCE(jsonb_agg(app.audit_place(p.id, true) ORDER BY p.n), '[]') AS places
       FROM unnest(array_prepend(i.place_id, array_remove(i.other_place_ids, i.place_id))) WITH ORDINALITY p (id, n)
      WHERE p.id IS NOT NULL AND app.audit_shows(is_owner, places, p.id, NULL, false)) w);
END;
$$;

REVOKE EXECUTE ON FUNCTION app.audit_exported_files(uuid[], uuid), app.audit_exported_places(uuid[], text[]),
  app.audit_export(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.audit_export(text, uuid) TO buketz_app;
