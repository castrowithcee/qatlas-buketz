-- What the audit log hears of deleting, restoring and deleting for good, see app.write_audit.
--
-- Tables of which one statement can change many rows have triggers for the statement, all others those for the row, which
-- cost nothing as long as nothing is deleted. Whoever adds a table to a workspace gives it a source here, or its
-- reason in the test that reads all of them from the catalog.

-- By what an entry of the table is named.
CREATE FUNCTION app.audit_title_field(t uuid) RETURNS TABLE (id uuid, type text, conversion_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT f.id, f.type, f.conversion_id FROM app.base_field_with_trash f
   WHERE f.table_id = t AND num_nonnulls(f.deleted_at, f.deleted_with) = 0 ORDER BY f.position, f.id LIMIT 1
$$;

-- The objects as the log keeps them, as long as their rows are there. Leaves out files of which only who uploaded them
-- knows. ending: counts what goes with a place or a table for good, otherwise what is in it and not in the trash.
CREATE FUNCTION app.audit_objects(of_kind text, ids uuid[], ending boolean) RETURNS app.audit_object[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
BEGIN
  CASE
    WHEN of_kind = 'task' THEN
      RETURN ARRAY(
        SELECT ROW(t.workspace_id, ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = t.id),
                   t.id, NULL, t.title, NULL, NULL)::app.audit_object
          FROM app.task t WHERE t.id = ANY (ids));
    WHEN of_kind = 'comment' THEN
      RETURN ARRAY(
        SELECT ROW(t.workspace_id, ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = t.id),
                   c.id, NULL, t.title, NULL, t.id)::app.audit_object
          FROM app.task_comment c JOIN app.task t ON t.id = c.task_id WHERE c.id = ANY (ids));
    WHEN of_kind = 'page' THEN
      RETURN ARRAY(SELECT ROW(p.workspace_id, ARRAY[p.place_id], p.id, NULL, p.title, NULL, NULL)::app.audit_object
                     FROM app.page p WHERE p.id = ANY (ids));
    WHEN of_kind = 'board' THEN
      RETURN ARRAY(SELECT ROW(b.workspace_id, ARRAY[b.place_id], b.id, NULL, b.name, NULL, NULL)::app.audit_object
                     FROM app.board b WHERE b.id = ANY (ids));
    WHEN of_kind = 'file' THEN
      RETURN ARRAY(SELECT ROW(f.workspace_id, ARRAY[f.place_id], f.id, NULL, f.name, NULL, NULL)::app.audit_object
                     FROM app.file f WHERE f.id = ANY (ids) AND f.only_for IS NULL);
    WHEN of_kind = 'folder' THEN
      RETURN ARRAY(SELECT ROW(d.workspace_id, ARRAY[d.place_id], d.id, NULL, d.name, NULL, NULL)::app.audit_object
                     FROM app.file_folder d WHERE d.id = ANY (ids));
    WHEN of_kind = 'base_table' THEN
      RETURN ARRAY(
        SELECT ROW(t.workspace_id, ARRAY[t.base_id], t.id, NULL, t.name,
                   (SELECT count(*) FROM app.base_entry_with_trash e
                     WHERE e.table_id = t.id AND (ending OR e.deleted_at IS NULL)), NULL)::app.audit_object
          FROM app.base_table_with_trash t WHERE t.id = ANY (ids));
    WHEN of_kind = 'base_field' THEN
      RETURN ARRAY(SELECT ROW(f.workspace_id, ARRAY[f.base_id], f.id, NULL, f.name, NULL, NULL)::app.audit_object
                     FROM app.base_field_with_trash f WHERE f.id = ANY (ids));
    WHEN of_kind = 'entry_comment' THEN
      RETURN ARRAY(
        SELECT ROW(e.workspace_id, ARRAY[e.base_id], c.id, NULL,
                   app.base_entry_name(n.id, n.type, e.doc, n.conversion_id, e.converted) #>> '{}', NULL, e.id)::app.audit_object
          FROM app.base_comment c JOIN app.base_entry_with_trash e ON e.id = c.entry_id
          LEFT JOIN LATERAL app.audit_title_field(e.table_id) n ON true
         WHERE c.id = ANY (ids));
    WHEN of_kind = 'app' THEN
      RETURN ARRAY(SELECT ROW(a.workspace_id, ARRAY[a.base_id], a.id, NULL, a.name, NULL, NULL)::app.audit_object
                     FROM app.base_app a WHERE a.id = ANY (ids));
    WHEN of_kind IN ('project', 'teamspace', 'base') THEN
      RETURN ARRAY(
        SELECT ROW(pl.workspace_id, ARRAY[pl.id], pl.id, NULL, COALESCE(p.name, t.name, b.name),
                   -- Those that another project of the team keeps do not end with it.
                   (SELECT count(*) FROM app.task_project tp JOIN app.task k ON k.id = tp.task_id
                     WHERE tp.project_id = pl.id
                       AND CASE WHEN ending THEN NOT EXISTS (
                             SELECT 1 FROM app.task_project o JOIN app.place op ON op.id = o.project_id
                              WHERE o.task_id = k.id AND o.project_id <> pl.id AND op.area_id IS NULL)
                           ELSE k.deleted_at IS NULL END)
                   + (SELECT count(*) FROM app.page x WHERE x.place_id = pl.id AND (ending OR x.deleted_at IS NULL))
                   + (SELECT count(*) FROM app.board x WHERE x.place_id = pl.id AND (ending OR x.deleted_at IS NULL))
                   + (SELECT count(*) FROM app.file x
                       WHERE x.place_id = pl.id AND x.only_for IS NULL AND (ending OR x.deleted_at IS NULL))
                   + (SELECT count(*) FROM app.base_table_with_trash x
                       WHERE x.base_id = pl.id AND (ending OR x.deleted_at IS NULL))
                   + (SELECT count(*) FROM app.base_entry_with_trash x JOIN app.base_table_with_trash xt ON xt.id = x.table_id
                       WHERE x.base_id = pl.id AND (ending OR x.deleted_at IS NULL AND xt.deleted_at IS NULL))
                   + (SELECT count(*) FROM app.base_app x WHERE x.base_id = pl.id AND (ending OR x.deleted_at IS NULL)),
                   NULL)::app.audit_object
          FROM app.place pl
          LEFT JOIN app.project p ON p.id = pl.id
          LEFT JOIN app.teamspace t ON t.id = pl.id
          LEFT JOIN app.base b ON b.id = pl.id
         WHERE pl.id = ANY (ids) AND pl.kind = of_kind);
  END CASE;
END;
$$;

-- For what is deleted one by one. Arguments: the action, the kind of the object, or place for the one that the row names,
-- and final when it cannot be restored any more. That is told while the row is still there, of a place or a table when
-- the worker begins with it.
CREATE FUNCTION app.audit_row() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  final CONSTANT boolean := TG_NARGS > 2;
  its   CONSTANT jsonb := to_jsonb(COALESCE(OLD, NEW));
  kind  CONSTANT text := CASE TG_ARGV[1] WHEN 'place' THEN its ->> 'kind' ELSE TG_ARGV[1] END;
  told  app.audit_object[];
BEGIN
  -- Out of a personal area: that it was in the trash there is nobody's business.
  IF TG_ARGV[0] = 'restored' AND app.is_private_place((its ->> 'place_id')::uuid) THEN
    RETURN NULL;
  END IF;
  told := app.audit_objects(kind, ARRAY[its ->> CASE TG_ARGV[1] WHEN 'place' THEN 'place_id' ELSE 'id' END]::uuid[], final);
  PERFORM app.write_audit(
    TG_ARGV[0], kind, final,
    CASE WHEN NOT final THEN NULL
         WHEN its ->> 'deleted_at' IS NOT NULL THEN 'trash_expired'
         -- An image of a guest that no board shows.
         WHEN kind = 'file' THEN 'unused' END,
    told);
  -- The title of a comment is that of what it was on, which is still there.
  IF final AND kind NOT IN ('comment', 'entry_comment') THEN
    PERFORM app.end_audit_titles(told);
  END IF;
  -- Its fields go with it without a word.
  IF final AND kind = 'base_table' THEN
    PERFORM app.end_audit_titles(app.audit_objects('base_field', ARRAY(
      SELECT f.id FROM app.base_field_with_trash f WHERE f.table_id = (its ->> 'id')::uuid), true));
  END IF;
  RETURN OLD;
END;
$$;

-- For tasks, pages and files, of which many go at once.
CREATE FUNCTION app.audit_trashed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone uuid[];
  back uuid[];
BEGIN
  -- Most statements change nothing about it.
  IF NOT EXISTS (SELECT 1 FROM changed c WHERE c.deleted_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM before o WHERE o.deleted_at IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  -- Planned anew each time, see app.search_base_entries_changed.
  EXECUTE $sql$
    SELECT array_agg(c.id ORDER BY c.id) FILTER (WHERE c.deleted_at IS NOT NULL),
           array_agg(c.id ORDER BY c.id) FILTER (WHERE c.deleted_at IS NULL)
      FROM changed c JOIN before o ON o.id = c.id
     WHERE (c.deleted_at IS NULL) <> (o.deleted_at IS NULL)
  $sql$ INTO gone, back;
  IF gone IS NOT NULL THEN
    PERFORM app.write_audit('deleted', TG_TABLE_NAME, false, NULL, app.audit_objects(TG_TABLE_NAME, gone, false));
  END IF;
  IF back IS NULL THEN
    RETURN NULL;
  END IF;
  -- Out of a personal area, see app.audit_row.
  IF TG_TABLE_NAME = 'task' THEN
    back := ARRAY(
      SELECT b.id FROM unnest(back) b (id)
       WHERE EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = b.id AND NOT app.is_private_place(tp.project_id)));
  ELSE
    back := ARRAY(SELECT o.id FROM before o WHERE o.id = ANY (back) AND NOT app.is_private_place(o.place_id) ORDER BY o.id);
  END IF;
  IF TG_TABLE_NAME = 'page' THEN
    PERFORM app.write_audit('restored', 'page', false, NULL, app.audit_objects('page', back, false));
  ELSIF cardinality(back) > 0 THEN
    -- They are put into another place after this statement.
    INSERT INTO app.audit_restored (object_kind, ids) VALUES (TG_TABLE_NAME, back);
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION app.audit_restored_at_end() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.write_audit('restored', NEW.object_kind, false, NULL, app.audit_objects(NEW.object_kind, NEW.ids, false));
  DELETE FROM app.audit_restored r WHERE r.id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER audit_restored_told AFTER INSERT ON app.audit_restored
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.audit_restored_at_end();

-- Entries of bases, also when the worker deletes them.
CREATE FUNCTION app.audit_base_entries() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  gone uuid[];
  back uuid[];
  part record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- One that is not in the trash was taken back while it was created. A table that ends has told of all of them.
    gone := ARRAY(SELECT c.id FROM changed c
                    JOIN app.base_table_with_trash t ON t.id = c.table_id AND t.purge_started_at IS NULL
                   WHERE c.deleted_at IS NOT NULL);
  ELSIF EXISTS (SELECT 1 FROM changed c WHERE c.deleted_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM before o WHERE o.deleted_at IS NOT NULL) THEN
    -- Planned anew each time, see app.search_base_entries_changed.
    EXECUTE $sql$
      SELECT array_agg(c.id) FILTER (WHERE c.deleted_at IS NOT NULL), array_agg(c.id) FILTER (WHERE c.deleted_at IS NULL)
        FROM changed c JOIN before o ON o.id = c.id
       WHERE (c.deleted_at IS NULL) <> (o.deleted_at IS NULL)
    $sql$ INTO gone, back;
  END IF;
  FOR part IN
    SELECT * FROM (VALUES ('deleted', gone), ('restored', back)) p (action, ids) WHERE cardinality(p.ids) > 0
  LOOP
    PERFORM app.write_audit(part.action, 'base_entry', TG_OP = 'DELETE', CASE TG_OP WHEN 'DELETE' THEN 'trash_expired' END, ARRAY(
      SELECT ROW(c.workspace_id, ARRAY[c.base_id], c.id, NULL,
                 app.base_entry_name(n.id, n.type, c.doc, n.conversion_id, c.converted) #>> '{}', NULL, NULL)::app.audit_object
        FROM changed c
        LEFT JOIN (SELECT d.table_id, f.* FROM (SELECT DISTINCT x.table_id FROM changed x) d
                    CROSS JOIN LATERAL app.audit_title_field(d.table_id) f) n ON n.table_id = c.table_id
       WHERE c.id = ANY (part.ids)
       ORDER BY c.table_id, c.position, c.id));
  END LOOP;
  IF TG_OP = 'DELETE' THEN
    PERFORM app.end_audit_titles(ARRAY(
      SELECT ROW(c.workspace_id, ARRAY[c.base_id], c.id, NULL, NULL, NULL, NULL)::app.audit_object FROM changed c));
  END IF;
  RETURN NULL;
END;
$$;

-- Earlier versions of files. With the file itself they are not told.
CREATE FUNCTION app.audit_file_versions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.write_audit('deleted', 'file_version', true, 'unused', ARRAY(
    SELECT ROW(f.workspace_id, ARRAY[f.place_id], f.id, c.number, c.name, NULL, NULL)::app.audit_object
      FROM changed c JOIN app.file f ON f.id = c.file_id AND f.only_for IS NULL
     ORDER BY f.id, c.number));
  RETURN NULL;
END;
$$;

-- Not even for a table of one's own.
REVOKE EXECUTE ON FUNCTION app.audit_title_field(uuid), app.audit_objects(text, uuid[], boolean), app.audit_row(),
  app.audit_trashed(), app.audit_restored_at_end(), app.audit_base_entries(), app.audit_file_versions() FROM PUBLIC;

CREATE TRIGGER task_audit_trashed AFTER UPDATE ON app.task REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_trashed();
CREATE TRIGGER page_audit_trashed AFTER UPDATE ON app.page REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_trashed();
CREATE TRIGGER file_audit_trashed AFTER UPDATE ON app.file REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_trashed();
CREATE TRIGGER base_entry_audit_trashed AFTER UPDATE ON app.base_entry_with_trash
  REFERENCING OLD TABLE AS before NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.audit_base_entries();
CREATE TRIGGER base_entry_audit_purged AFTER DELETE ON app.base_entry_with_trash REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_base_entries();
CREATE TRIGGER file_version_audit_purged AFTER DELETE ON app.file_version REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_file_versions();

CREATE TRIGGER board_audit_trashed AFTER UPDATE ON app.board
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.audit_row('deleted', 'board');
CREATE TRIGGER board_audit_restored AFTER UPDATE ON app.board
  FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.audit_row('restored', 'board');
CREATE TRIGGER base_app_audit_trashed AFTER UPDATE ON app.base_app
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.audit_row('deleted', 'app');
CREATE TRIGGER base_app_audit_restored AFTER UPDATE ON app.base_app
  FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.audit_row('restored', 'app');
CREATE TRIGGER base_table_audit_trashed AFTER UPDATE ON app.base_table_with_trash
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.audit_row('deleted', 'base_table');
CREATE TRIGGER base_table_audit_restored AFTER UPDATE ON app.base_table_with_trash
  FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.audit_row('restored', 'base_table');
CREATE TRIGGER base_field_audit_trashed AFTER UPDATE ON app.base_field_with_trash
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.audit_row('deleted', 'base_field');
CREATE TRIGGER base_field_audit_restored AFTER UPDATE ON app.base_field_with_trash
  FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.audit_row('restored', 'base_field');

-- A comment ends at once: its text is gone.
CREATE TRIGGER task_comment_audit_deleted AFTER UPDATE ON app.task_comment
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.audit_row('deleted', 'comment', 'final');
CREATE TRIGGER base_comment_audit_deleted AFTER UPDATE ON app.base_comment
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.audit_row('deleted', 'entry_comment', 'final');

-- Before the row goes, because its place would not be known any more, and of a task its projects.
CREATE TRIGGER task_audit_purged BEFORE DELETE ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('deleted', 'task', 'final');
CREATE TRIGGER page_audit_purged BEFORE DELETE ON app.page
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('deleted', 'page', 'final');
CREATE TRIGGER board_audit_purged BEFORE DELETE ON app.board
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('deleted', 'board', 'final');
CREATE TRIGGER file_audit_purged BEFORE DELETE ON app.file
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('deleted', 'file', 'final');
CREATE TRIGGER file_folder_audit_purged BEFORE DELETE ON app.file_folder
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('deleted', 'folder', 'final');
CREATE TRIGGER base_app_audit_purged BEFORE DELETE ON app.base_app
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('deleted', 'app', 'final');

-- What takes the worker several transactions tells of it when it begins: from then on nothing brings it back.
CREATE TRIGGER base_table_audit_purged AFTER UPDATE ON app.base_table_with_trash
  FOR EACH ROW WHEN (OLD.purge_started_at IS NULL AND NEW.purge_started_at IS NOT NULL)
  EXECUTE FUNCTION app.audit_row('deleted', 'base_table', 'final');
CREATE TRIGGER base_field_audit_purged AFTER UPDATE ON app.base_field_with_trash
  FOR EACH ROW WHEN (OLD.purge_started_at IS NULL AND NEW.purge_started_at IS NOT NULL)
  EXECUTE FUNCTION app.audit_row('deleted', 'base_field', 'final');

CREATE TRIGGER trashed_place_audit_trashed AFTER INSERT ON app.trashed_place
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('deleted', 'place');
-- Also when the place itself is gone, which then is not found any more.
CREATE TRIGGER trashed_place_audit_restored AFTER DELETE ON app.trashed_place
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('restored', 'place');
CREATE TRIGGER trashed_place_audit_purged AFTER UPDATE ON app.trashed_place
  FOR EACH ROW WHEN (OLD.purge_started_at IS NULL AND NEW.purge_started_at IS NOT NULL)
  EXECUTE FUNCTION app.audit_row('deleted', 'place', 'final');
