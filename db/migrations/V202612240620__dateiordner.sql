-- Folders for the files of a place, in a tree of their own per place. They only order: who may see and
-- change a file or folder follows from the place alone.
--
-- Whatever moves or deletes a folder, or puts files into one, takes its locks from the outside in:
-- app.lock_page_tree if pages move too, app.lock_folder_tree, app.lock_places, folders, tasks, files,
-- and the sequence of the changes last. An upload only holds its folder with FOR KEY SHARE.

CREATE TABLE app.file_folder (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id     uuid        NOT NULL,
  place_id         uuid        NOT NULL,
  parent_id        uuid,
  name             text        NOT NULL CHECK (btrim(name) <> ''),
  -- The order of the list, short enough for a cursor.
  name_key         text        GENERATED ALWAYS AS (lower(left(name, 60))) STORED,
  version          integer     NOT NULL DEFAULT 1,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, place_id),
  FOREIGN KEY (place_id, workspace_id) REFERENCES app.place (id, workspace_id) ON DELETE CASCADE,
  -- The parent lies in the same place.
  FOREIGN KEY (parent_id, place_id) REFERENCES app.file_folder (id, place_id)
);
CREATE INDEX file_folder_order_idx ON app.file_folder (place_id, parent_id, name_key, id);
CREATE INDEX file_folder_created_by_idx ON app.file_folder (created_by);
CREATE INDEX file_folder_created_by_token_idx ON app.file_folder (created_by_token);

-- Column by column: such a condition may not use a generated one.
CREATE TRIGGER file_folder_version BEFORE UPDATE ON app.file_folder
  FOR EACH ROW WHEN ((OLD.name, OLD.parent_id, OLD.place_id)
    IS DISTINCT FROM (NEW.name, NEW.parent_id, NEW.place_id))
  EXECUTE FUNCTION app.count_version();

CREATE FUNCTION app.check_file_folder() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.place_is_open(NEW.place_id) THEN
    RAISE EXCEPTION 'an archived place takes no folder' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER file_folder_place BEFORE INSERT ON app.file_folder
  FOR EACH ROW EXECUTE FUNCTION app.check_file_folder();

ALTER TABLE app.file_folder ENABLE ROW LEVEL SECURITY;
CREATE POLICY file_folder_select ON app.file_folder FOR SELECT
  USING (place_id IN (SELECT app.places_with_permission('project.view')));
CREATE POLICY file_folder_insert ON app.file_folder FOR INSERT
  WITH CHECK (
    app.has_place_permission(place_id, 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
  );
CREATE POLICY file_folder_update ON app.file_folder FOR UPDATE
  USING (app.has_place_permission(place_id, 'project.edit'))
  WITH CHECK (app.has_place_permission(place_id, 'project.edit'));
-- Moving and deleting concern files that the actor may not know of, so only the functions below do it.
REVOKE UPDATE, DELETE ON app.file_folder FROM buketz_app;
GRANT UPDATE (name) ON app.file_folder TO buketz_app;

ALTER TABLE app.file
  ADD COLUMN place_id uuid GENERATED ALWAYS AS (COALESCE(project_id, teamspace_id)) STORED,
  ADD COLUMN name_key text GENERATED ALWAYS AS (lower(left(name, 60))) STORED,
  -- NULL at the top of its place.
  ADD COLUMN folder_id uuid,
  -- Set while it is in the trash, whose rules come with the next migration. It keeps its folder there
  -- as long as that one stays in the place.
  ADD COLUMN deleted_at timestamptz;
-- Deferred: folder and files change their place in two statements, and with a place its folders go
-- before its files.
ALTER TABLE app.file ADD CONSTRAINT file_folder_fkey FOREIGN KEY (folder_id, place_id)
  REFERENCES app.file_folder (id, place_id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX file_order_idx ON app.file (place_id, folder_id, name_key, id);

-- An attachment follows its file into another project of the task.
ALTER TABLE app.task_attachment
  ALTER CONSTRAINT task_attachment_file_id_project_id_fkey DEFERRABLE INITIALLY IMMEDIATE;

CREATE FUNCTION app.lock_folder_tree(ws uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT pg_advisory_xact_lock(hashtextextended('folder_tree:' || ws, 0)) $$;

-- Internal, like all up to app.put_files. The folders with everything below them.
CREATE FUNCTION app.folders_below(folders uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE below (id, place_id) AS (
    SELECT d.id, d.place_id FROM app.file_folder d WHERE d.id = ANY (folders)
    UNION
    SELECT c.id, c.place_id
      FROM below b JOIN app.file_folder c ON c.place_id = b.place_id AND c.parent_id = b.id
  )
  SELECT b.id FROM below b
$$;

-- What goes along when these files and folders move. What is in the trash never goes with a folder.
CREATE FUNCTION app.files_going(files uuid[], folders uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id FROM app.file f WHERE f.id = ANY (files)
  UNION
  SELECT f.id
    FROM app.folders_below(folders) AS b (id)
    JOIN app.file_folder d ON d.id = b.id
    JOIN app.file f ON f.place_id = d.place_id AND f.folder_id = d.id AND f.deleted_at IS NULL
$$;

-- The attachments that would end if the files went to that place, because the task is not there.
CREATE FUNCTION app.attachments_ending(files uuid[], to_place uuid)
  RETURNS TABLE (file_id uuid, task_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.file_id, a.task_id FROM app.task_attachment a
   WHERE a.file_id = ANY (files) AND a.project_id <> to_place
     AND NOT EXISTS (SELECT 1 FROM app.task_project tp
                      WHERE tp.task_id = a.task_id AND tp.project_id = to_place)
$$;

-- The one way in which a file gets another place, with all that belongs to it: versions, uploads of
-- new ones, the search and attachments. The array folders names the folder of each file there.
CREATE FUNCTION app.put_files(files uuid[], folders uuid[], to_place uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.place;
  leaving CONSTANT uuid[] := ARRAY(
    SELECT f.id FROM app.file f WHERE f.id = ANY (files) AND f.place_id <> to_place);
BEGIN
  SELECT p.* INTO STRICT target FROM app.place p WHERE p.id = to_place;
  SET CONSTRAINTS app.task_attachment_file_id_project_id_fkey DEFERRED;
  UPDATE app.file f
     SET project_id = target.project_id, teamspace_id = target.teamspace_id, folder_id = x.folder
    FROM unnest(files, folders) AS x (id, folder)
   WHERE f.id = x.id;
  UPDATE app.task_attachment a SET project_id = target.project_id WHERE a.file_id = ANY (leaving);
  SET CONSTRAINTS app.task_attachment_file_id_project_id_fkey IMMEDIATE;
  UPDATE app.file_upload u SET project_id = target.project_id, teamspace_id = target.teamspace_id
   WHERE u.file_id = ANY (leaving);
  -- Where it was imported from counts within one place, as for a page.
  DELETE FROM app.page_import_origin o WHERE o.file_id = ANY (leaving);
END;
$$;

-- Before app.put_files: in the history of a task the attachment ends in one project and begins in the
-- other. That of a file that is not released gets its entry with the release.
CREATE FUNCTION app.note_moved_attachments(files uuid[], to_place uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.task_history (task_id, workspace_id, project_id, field, old_value, new_value)
    SELECT a.task_id, a.workspace_id, h.project, 'attachments', h.ended, h.begun
      FROM app.task_attachment a
      JOIN app.file f ON f.id = a.file_id AND f.only_for IS NULL
     CROSS JOIN LATERAL (SELECT jsonb_build_object('file', f.id, 'name', f.name) AS value) e
     CROSS JOIN LATERAL (VALUES (1, a.project_id, e.value, NULL::jsonb),
                                (2, to_place, NULL::jsonb, e.value)) AS h (n, project, ended, begun)
     WHERE a.file_id = ANY (files) AND a.project_id <> to_place
     ORDER BY a.task_id, a.id, h.n
$$;
REVOKE EXECUTE ON FUNCTION app.folders_below(uuid[]), app.files_going(uuid[], uuid[]),
  app.attachments_ending(uuid[], uuid), app.put_files(uuid[], uuid[], uuid),
  app.note_moved_attachments(uuid[], uuid) FROM PUBLIC;

-- The tasks that keep the files from going to that place, as far as the actor sees the files. Those in
-- the trash are among them, they would come back without their attachment.
CREATE FUNCTION app.tasks_keeping_files(files uuid[], folders uuid[], to_place uuid)
  RETURNS TABLE (id uuid, title text, trashed boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT t.id, t.title, t.deleted_at IS NOT NULL
    FROM app.attachments_ending(ARRAY(SELECT app.files_going(files, folders)), to_place) x
    JOIN app.file f ON f.id = x.file_id
    JOIN app.task t ON t.id = x.task_id
   WHERE f.place_id IN (SELECT app.places_with_permission('project.edit'))
     AND (f.only_for IS NULL OR f.only_for = app.acting_account())
$$;

-- Holds what is about to move until the end of the transaction. The caller has taken the locks up to
-- app.lock_places.
CREATE FUNCTION app.hold_moving_files(files uuid[], folders uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  going uuid[];
  tasks uuid[];
BEGIN
  IF EXISTS (SELECT 1 FROM app.file f
              WHERE f.id = ANY (files) AND NOT app.has_place_permission(f.place_id, 'project.edit'))
     OR EXISTS (SELECT 1 FROM app.file_folder d
                 WHERE d.id = ANY (folders) AND NOT app.has_place_permission(d.place_id, 'project.edit')) THEN
    RAISE EXCEPTION 'may not move the files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- From here on no upload puts a file into them.
  PERFORM 1 FROM app.file_folder d
    WHERE d.id IN (SELECT app.folders_below(folders)) ORDER BY d.id FOR UPDATE;
  LOOP
    BEGIN
      going := ARRAY(SELECT app.files_going(files, folders));
      tasks := ARRAY(SELECT DISTINCT a.task_id FROM app.task_attachment a WHERE a.file_id = ANY (going));
      -- The task before the file, like whoever attaches one.
      PERFORM 1 FROM app.task t WHERE t.id = ANY (tasks) ORDER BY t.id FOR NO KEY UPDATE;
      PERFORM 1 FROM app.file f WHERE f.id = ANY (going) ORDER BY f.id FOR UPDATE;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM app.task_attachment a
                             WHERE a.file_id = ANY (going) AND a.task_id <> ALL (tasks));
      RAISE EXCEPTION 'attached to another task meanwhile' USING ERRCODE = 'serialization_failure';
    EXCEPTION WHEN serialization_failure THEN
      -- Its end has let the locks of this round go, so that the next one takes them in order again.
      NULL;
    END;
  END LOOP;
END;
$$;

-- Puts the files and folders into a folder of the place, NULL for its top, and answers which files
-- have changed and where they were. Definer: files that wait for the virus scan of somebody else go
-- along. One of those that a task keeps stays instead, at the top, and nobody is told. The caller has
-- called app.hold_moving_files and refused what is refused here.
CREATE FUNCTION app.move_files(files uuid[], folders uuid[], to_place uuid, to_folder uuid)
  RETURNS TABLE (id uuid, from_place uuid, now_place uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.place;
  below CONSTANT uuid[] := ARRAY(SELECT app.folders_below(folders));
  going CONSTANT uuid[] := ARRAY(SELECT app.files_going(files, folders));
  staying uuid[];
  changing uuid[];
  origins uuid[];
  into_folders uuid[];
BEGIN
  SELECT p.* INTO target FROM app.place p WHERE p.id = to_place AND p.kind IN ('project', 'teamspace');
  IF NOT FOUND
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR (to_folder IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM app.file_folder d WHERE d.id = to_folder AND d.place_id = to_place))
     OR EXISTS (SELECT 1 FROM app.file f
                 WHERE f.id = ANY (files)
                   AND (f.workspace_id <> target.workspace_id OR NOT app.sees_file(f.id)
                     OR NOT app.has_place_permission(f.place_id, 'project.edit')))
     OR EXISTS (SELECT 1 FROM app.file_folder d
                 WHERE d.id = ANY (folders)
                   AND (d.workspace_id <> target.workspace_id
                     OR NOT app.has_place_permission(d.place_id, 'project.edit'))) THEN
    RAISE EXCEPTION 'may not move the files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF to_folder = ANY (below) THEN
    RAISE EXCEPTION 'the folder would be below itself' USING ERRCODE = 'check_violation';
  END IF;
  IF (EXISTS (SELECT 1 FROM app.file f WHERE f.id = ANY (going) AND f.place_id <> to_place)
      OR EXISTS (SELECT 1 FROM app.file_folder d WHERE d.id = ANY (below) AND d.place_id <> to_place))
     AND NOT app.place_is_open(to_place) THEN
    RAISE EXCEPTION 'an archived place takes no file' USING ERRCODE = 'check_violation';
  END IF;
  staying := ARRAY(SELECT DISTINCT x.file_id FROM app.attachments_ending(going, to_place) x);
  IF EXISTS (SELECT 1 FROM unnest(staying) AS s (id) WHERE app.sees_file(s.id)) THEN
    RAISE EXCEPTION 'a task would lose its attachment' USING ERRCODE = 'check_violation';
  END IF;
  SELECT array_agg(f.id ORDER BY f.id), array_agg(f.place_id ORDER BY f.id),
         array_agg(CASE WHEN f.id = ANY (files) THEN to_folder ELSE f.folder_id END ORDER BY f.id)
    INTO changing, origins, into_folders
    FROM app.file f
   WHERE f.id = ANY (going) AND f.id <> ALL (staying)
     AND (f.place_id <> to_place
       OR (f.id = ANY (files) AND f.folder_id IS DISTINCT FROM to_folder));

  PERFORM app.note_moved_attachments(changing, to_place);
  -- What is in the trash stays there, at the top of its place.
  UPDATE app.file f SET folder_id = NULL
    FROM app.file_folder d
   WHERE d.id = ANY (below) AND d.place_id <> to_place
     AND f.place_id = d.place_id AND f.folder_id = d.id AND f.deleted_at IS NOT NULL;
  -- One statement: parent and subfolders are compared when all rows have their new place.
  UPDATE app.file_folder d
     SET place_id = to_place,
         parent_id = CASE WHEN d.id = ANY (folders) THEN to_folder ELSE d.parent_id END
   WHERE d.id = ANY (below)
     AND (d.place_id <> to_place
       OR (d.id = ANY (folders) AND d.parent_id IS DISTINCT FROM to_folder));
  UPDATE app.file f SET folder_id = NULL WHERE f.id = ANY (staying);
  IF changing IS NOT NULL THEN
    PERFORM app.put_files(changing, into_folders, to_place);
  END IF;
  RETURN QUERY
    SELECT c.id, c.origin, to_place FROM unnest(changing, origins) AS c (id, origin)
    UNION ALL
    SELECT f.id, f.place_id, f.place_id FROM app.file f WHERE f.id = ANY (staying);
END;
$$;

-- Deletes a folder for good if the actor sees nothing in it, and answers NULL otherwise. What is in it
-- all the same, also in the trash, goes to the top of the place. The answer names what is not in the
-- trash for app.record_moved_files, which tells only whoever made it. The caller holds the locks up to
-- app.lock_places.
CREATE FUNCTION app.delete_file_folder(target uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  d app.file_folder;
  loose uuid[];
BEGIN
  SELECT x.* INTO d FROM app.file_folder x WHERE x.id = target;
  IF NOT FOUND OR NOT app.has_place_permission(d.place_id, 'project.edit') THEN
    RAISE EXCEPTION 'may not delete the folder' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- An upload that is about to put a file into it is over afterwards, or finds it gone.
  PERFORM 1 FROM app.file_folder x WHERE x.id = target FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.file_folder c WHERE c.place_id = d.place_id AND c.parent_id = target)
     OR EXISTS (SELECT 1 FROM app.file f
                 WHERE f.place_id = d.place_id AND f.folder_id = target AND f.deleted_at IS NULL
                   AND (f.only_for IS NULL OR f.only_for = app.acting_account())) THEN
    RETURN NULL;
  END IF;
  loose := ARRAY(SELECT f.id FROM app.file f
                  WHERE f.place_id = d.place_id AND f.folder_id = target ORDER BY f.id FOR UPDATE);
  UPDATE app.file f SET folder_id = NULL WHERE f.id = ANY (loose);
  DELETE FROM app.file_folder x WHERE x.id = target;
  RETURN ARRAY(SELECT f.id FROM app.file f WHERE f.id = ANY (loose) AND f.deleted_at IS NULL);
END;
$$;

-- Puts files back into the folders they lay in, those that are still there in the place of the file.
-- For src/lib/pages/move-files.ts, whose caller holds app.lock_folder_tree and the files.
CREATE FUNCTION app.return_files(files uuid[], folders uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.file f SET folder_id = d.id
    FROM unnest(files, folders) AS x (file, folder)
    JOIN app.file_folder d ON d.id = x.folder
   WHERE f.id = x.file AND f.place_id = d.place_id
     AND app.has_place_permission(f.place_id, 'project.edit')
$$;

-- As before, but the files leave their folder, and the answer names the one of those that move.
DROP FUNCTION app.move_page_files(uuid[], uuid, uuid, jsonb, uuid[]);
CREATE FUNCTION app.move_page_files(
  pages uuid[], from_place uuid, to_place uuid, read_now jsonb, chosen uuid[]
) RETURNS TABLE (id uuid, name text, moves boolean, folder uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_files uuid[];
  moving uuid[];
  left_folders uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.place p JOIN app.place q
                     ON q.id = from_place AND q.workspace_id = p.workspace_id
                  WHERE p.id = to_place AND p.kind IN ('project', 'teamspace'))
     OR NOT app.has_place_permission(from_place, 'project.edit')
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = ANY (pages) AND p.place_id <> from_place) THEN
    RAISE EXCEPTION 'may not move the pages' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Whoever attaches a file, adds a version or makes something else name it holds its row. What they
  -- did is seen by the next statement.
  PERFORM 1 FROM app.file f
    WHERE f.id IN (SELECT app.files_shown(pages, from_place, read_now))
    ORDER BY f.id FOR UPDATE;
  SELECT COALESCE(array_agg(x.file_id), '{}'),
         COALESCE(array_agg(x.file_id ORDER BY x.file_id) FILTER (
           WHERE NOT x.stays AND (chosen IS NULL OR x.file_id = ANY (chosen))), '{}')
    INTO found_files, moving
    FROM app.files_of_pages(pages, from_place, read_now) x;
  left_folders := ARRAY(SELECT f.folder_id FROM app.file f WHERE f.id = ANY (moving) ORDER BY f.id);
  PERFORM app.put_files(moving, '{}', to_place);
  RETURN QUERY
    SELECT f.id, CASE WHEN app.sees_file(f.id) THEN f.name END, f.id = ANY (moving), l.folder
      FROM app.file f LEFT JOIN unnest(moving, left_folders) AS l (id, folder) ON l.id = f.id
     WHERE f.id = ANY (found_files);
END;
$$;

-- As before for files that change their place, with their attachments. With the same place twice for
-- files that only changed their folder: then nothing is gone.
CREATE OR REPLACE FUNCTION app.record_moved_files(files uuid[], from_place uuid, to_place uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws CONSTANT uuid := (SELECT p.workspace_id FROM app.place p WHERE p.id = from_place);
  leaves CONSTANT boolean := from_place <> to_place;
  released uuid[];
  versions integer[];
  f record;
  a record;
BEGIN
  IF NOT app.has_place_permission(from_place, 'project.edit')
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM app.file x WHERE x.id = ANY (files) AND x.workspace_id <> ws) THEN
    RAISE EXCEPTION 'may not move the files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT array_agg(x.id ORDER BY x.id), array_agg(x.version ORDER BY x.id) INTO released, versions
    FROM app.file x WHERE x.id = ANY (files) AND x.only_for IS NULL;
  IF released IS NOT NULL THEN
    IF leaves THEN
      PERFORM app.append_changes(ws, from_place, 'file', 'delete', released,
        array_fill(NULL::integer, ARRAY[cardinality(released)]));
    END IF;
    PERFORM app.append_changes(ws, to_place, 'file', 'upsert', released, versions);
  END IF;
  FOR f IN SELECT x.id, x.version, x.only_for FROM app.file x
            WHERE x.id = ANY (files) AND x.only_for IS NOT NULL ORDER BY x.id
  LOOP
    IF leaves THEN
      PERFORM app.append_change(ws, from_place, 'file', f.id, 'delete', NULL, f.only_for);
    END IF;
    PERFORM app.append_change(ws, to_place, 'file', f.id, 'upsert', f.version, f.only_for);
  END LOOP;
  IF leaves THEN
    FOR a IN SELECT t.id, x.only_for
               FROM app.task_attachment t
               JOIN app.file x ON x.id = t.file_id
               JOIN app.task k ON k.id = t.task_id AND k.deleted_at IS NULL
              WHERE t.file_id = ANY (files) ORDER BY t.id
    LOOP
      PERFORM app.append_change(ws, from_place, 'task_attachment', a.id, 'delete', NULL, a.only_for);
      PERFORM app.append_change(ws, to_place, 'task_attachment', a.id, 'upsert', NULL, a.only_for);
    END LOOP;
  END IF;
END;
$$;

-- Gives the file another name without a new version and answers its version. The name holds for the
-- file: its versions take it on, also one that still waits for the virus scan, which would bring back
-- the former one with its release. A blocked upload keeps the name under which its uploader knows it.
-- A version that is uploaded later under a name of its own renames the file again.
CREATE FUNCTION app.rename_file(target uuid, new_name text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  current integer;
BEGIN
  IF NOT app.sees_file(target) OR NOT EXISTS (
    SELECT 1 FROM app.file f
     WHERE f.id = target AND app.has_place_permission(f.place_id, 'project.edit')) THEN
    RAISE EXCEPTION 'may not rename the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.file f SET name = new_name WHERE f.id = target RETURNING f.version INTO current;
  UPDATE app.file_version v SET name = new_name
   WHERE v.file_id = target AND (v.scan_state <> 'blocked' OR v.number = current);
  RETURN current;
END;
$$;

-- Whether the actor may take the file out of the trash, which src/lib/files/trash.ts opens. Internal.
CREATE FUNCTION app.may_restore_file(f app.file) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (current_setting('buketz.file_trash', true) = 'on'
          AND app.trash_until(f.workspace_id, f.deleted_at) > now()
          AND app.has_place_permission(f.place_id, 'project.edit')
          AND (f.only_for IS NULL OR f.only_for = app.acting_account())) IS TRUE
$$;
REVOKE EXECUTE ON FUNCTION app.may_restore_file(app.file) FROM PUBLIC;

-- As app.count_hidden_file_usages for several files together, each page and task counted once.
CREATE FUNCTION app.count_hidden_usages(files uuid[]) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH visible AS MATERIALIZED (
    SELECT app.places_with_permission('project.view') AS id
  ), seen AS MATERIALIZED (
    SELECT f.id FROM app.file f
     WHERE f.id = ANY (files) AND f.place_id IN (SELECT v.id FROM visible v)
       AND (f.only_for IS NULL OR f.only_for = app.acting_account())
       AND (f.deleted_at IS NULL OR app.may_restore_file(f))
  )
  SELECT (
    (SELECT count(DISTINCT u.page_id)
       FROM app.page_file_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
      WHERE u.file_id IN (SELECT s.id FROM seen s)
        AND p.place_id NOT IN (SELECT v.id FROM visible v))
    + (SELECT count(DISTINCT a.task_id)
         FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.file_id IN (SELECT s.id FROM seen s)
          AND a.project_id NOT IN (SELECT v.id FROM visible v))
  )::integer
$$;
CREATE OR REPLACE FUNCTION app.count_hidden_file_usages(target uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT app.count_hidden_usages(ARRAY[target]) $$;
