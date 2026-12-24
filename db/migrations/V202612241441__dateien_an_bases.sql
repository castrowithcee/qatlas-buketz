-- A base takes files and folders like the other places. Pages stay out of it: app.place_is_open, which
-- they ask, goes on saying no to a base.

ALTER TABLE app.file
  ADD COLUMN base_id uuid,
  DROP CONSTRAINT file_place_check,
  ADD CONSTRAINT file_place_check CHECK (num_nonnulls(project_id, teamspace_id, personal_id, base_id) = 1),
  ADD FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE;
ALTER TABLE app.file
  ALTER COLUMN place_id SET EXPRESSION AS (COALESCE(project_id, teamspace_id, personal_id, base_id));
CREATE INDEX file_base_name_idx ON app.file (base_id, lower(left(name, 60)), id);

ALTER POLICY file_insert ON app.file
  WITH CHECK (
    app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id, base_id), 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND only_for = app.acting_account()
  );
ALTER POLICY file_update ON app.file
  USING (app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id, base_id), 'project.edit'))
  WITH CHECK (app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id, base_id), 'project.edit'));

ALTER POLICY file_version_select ON app.file_version
  USING (EXISTS (
    SELECT 1 FROM app.file f
     WHERE f.id = file_id
       AND (f.version = number
         OR (scan_state IN ('clean', 'unscanned')
             AND f.place_id IN (SELECT app.places_with_permission('project.edit')))
         OR (scan_state IN ('pending', 'blocked')
             AND file_version.created_by = (SELECT app.acting_account())))));
ALTER POLICY file_version_insert ON app.file_version
  WITH CHECK (
    scan_state = 'pending'
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND EXISTS (SELECT 1 FROM app.file f
                 WHERE f.id = file_id AND app.has_place_permission(f.place_id, 'project.edit'))
    AND EXISTS (SELECT 1 FROM app.file_upload u WHERE u.storage_key = file_version.storage_key)
  );

-- app.file_upload has its base_id since the imports into a base. An entry with it is now either the
-- content of such an import or a file: what becomes of the content takes the entry away and decides.
ALTER POLICY file_upload_insert ON app.file_upload
  WITH CHECK (
    app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id, base_id), 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND (file_id IS NULL OR EXISTS (
      SELECT 1 FROM app.file f
       WHERE f.id = file_upload.file_id AND app.has_place_permission(f.place_id, 'project.edit')))
  );

-- Keeps the bases among the places from being archived until the end of the transaction, and tells
-- whether none of them is: an archived base is only read. After app.lock_places.
CREATE FUNCTION app.hold_bases(places uuid[]) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.base b WHERE b.id = ANY (places) ORDER BY b.id FOR SHARE;
  RETURN NOT EXISTS (
    SELECT 1 FROM app.base b WHERE b.id = ANY (places) AND b.archived_at IS NOT NULL);
END;
$$;

-- Whether the place takes files and folders. Like app.place_is_open it holds off the archiving.
CREATE FUNCTION app.place_takes_files(p uuid) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM app.base b WHERE b.id = p)
              THEN app.hold_bases(ARRAY[p]) ELSE app.place_is_open(p) END
$$;

-- As before, for a base as well.

CREATE OR REPLACE FUNCTION app.check_file_place() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.file f
              WHERE f.id = NEW.file_id AND COALESCE(f.teamspace_id, f.base_id) IS NOT NULL
                AND NOT app.place_takes_files(f.place_id)) THEN
    RAISE EXCEPTION 'an archived place takes no file' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION app.check_file_folder() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.place_takes_files(NEW.place_id) THEN
    RAISE EXCEPTION 'an archived place takes no folder' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION app.record_file_change(
  target uuid, of_version integer, attachment uuid, change_kind text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
BEGIN
  SELECT * INTO f FROM app.file WHERE id = target;
  IF NOT FOUND OR NOT app.has_place_permission(f.place_id, 'project.edit') THEN
    RAISE EXCEPTION 'no access to the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(f.workspace_id, f.place_id,
    CASE WHEN attachment IS NULL THEN 'file' ELSE 'task_attachment' END,
    COALESCE(attachment, target), change_kind, of_version,
    CASE WHEN f.only_for IS NOT NULL OR of_version <> f.version THEN app.acting_account() END);
END;
$$;

CREATE OR REPLACE FUNCTION app.lock_places(places uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.workspace w
    WHERE w.id IN (SELECT p.workspace_id FROM app.place p WHERE p.id = ANY (places))
    ORDER BY w.id FOR KEY SHARE;
  PERFORM 1 FROM app.project p WHERE p.id = ANY (places) ORDER BY p.id FOR KEY SHARE;
  PERFORM 1 FROM app.teamspace t WHERE t.id = ANY (places) ORDER BY t.id FOR KEY SHARE;
  PERFORM 1 FROM app.personal pe WHERE pe.id = ANY (places) ORDER BY pe.id FOR KEY SHARE;
  PERFORM 1 FROM app.base b WHERE b.id = ANY (places) ORDER BY b.id FOR KEY SHARE;
END;
$$;

CREATE OR REPLACE FUNCTION app.lock_file_in_order(target uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.lock_places(ARRAY(SELECT x.place_id FROM app.file x WHERE x.id = target));
  PERFORM 1 FROM app.file x WHERE x.id = target FOR KEY SHARE;
END;
$$;

CREATE OR REPLACE FUNCTION app.finish_file_scan(
  target uuid, version_number integer, result text, found_threat text, scanned timestamptz
) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  before app.file;
  now_is app.file;
  v app.file_version;
  attached record;
  appears boolean;
  vanishes boolean;
BEGIN
  SELECT * INTO before FROM app.file f WHERE f.id = target;
  -- From the outside in, like the deletion of a workspace or place.
  PERFORM app.lock_places(ARRAY[before.place_id]);
  SELECT * INTO before FROM app.file f WHERE f.id = target FOR NO KEY UPDATE;
  SELECT * INTO v FROM app.file_version x WHERE x.file_id = target AND x.number = version_number;
  -- Without a scan only what still waits is released.
  IF NOT FOUND OR (scanned IS NULL AND v.scan_state <> 'pending') THEN
    RETURN;
  END IF;
  UPDATE app.file_version x SET scan_state = result, scanned_at = scanned, threat = found_threat
   WHERE x.file_id = target AND x.number = version_number;
  IF result = v.scan_state THEN
    RETURN;
  END IF;
  IF result = 'blocked' THEN
    INSERT INTO app.file_finding (workspace_id, account_id, threat)
      VALUES (v.workspace_id, v.created_by, found_threat);
  END IF;
  PERFORM app.settle_file(target);
  SELECT * INTO now_is FROM app.file f WHERE f.id = target;
  appears := before.only_for IS NOT NULL AND now_is.only_for IS NULL;
  vanishes := before.only_for IS NULL AND now_is.only_for IS NOT NULL;

  -- The history of the tasks learns of an attachment only now, from whoever made it: the trigger
  -- app.stamp_actor takes the actor from the settings.
  IF appears THEN
    FOR attached IN
      SELECT a.* FROM app.task_attachment a
       WHERE a.file_id = target
         AND NOT EXISTS (SELECT 1 FROM app.task_history h
                          WHERE h.task_id = a.task_id AND h.field = 'attachments'
                            AND h.new_value ->> 'file' = target::text)
       ORDER BY a.created_at, a.id
    LOOP
      PERFORM set_config('buketz.acting_account', COALESCE(attached.created_by::text, ''), true),
              set_config('buketz.acting_token', COALESCE(attached.created_by_token::text, ''), true);
      INSERT INTO app.task_history (task_id, workspace_id, project_id, field, new_value)
        VALUES (attached.task_id, attached.workspace_id, attached.project_id, 'attachments',
                jsonb_build_object('file', target, 'name', now_is.name));
    END LOOP;
    PERFORM set_config('buketz.acting_account', '', true), set_config('buketz.acting_token', '', true);
  END IF;

  -- Nobody sees it in the trash. When it comes back, everybody is told what it is by then.
  IF now_is.deleted_at IS NOT NULL THEN
    RETURN;
  END IF;

  -- The sequence of the workspace at last, nothing waits for a lock from here on.
  IF vanishes THEN
    PERFORM app.append_change(now_is.workspace_id, now_is.place_id, 'file', target, 'delete', NULL, NULL);
  END IF;
  IF now_is.only_for IS NULL AND (appears OR before.version <> now_is.version OR now_is.version = version_number) THEN
    PERFORM app.append_change(now_is.workspace_id, now_is.place_id, 'file', target, 'upsert', now_is.version, NULL);
  ELSIF v.created_by IS NOT NULL THEN
    PERFORM app.append_change(now_is.workspace_id, now_is.place_id, 'file', target, 'upsert', now_is.version, v.created_by);
  END IF;
  IF appears OR vanishes THEN
    FOR attached IN
      SELECT a.id FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id
       WHERE a.file_id = target AND t.deleted_at IS NULL ORDER BY a.created_at, a.id
    LOOP
      PERFORM app.append_change(now_is.workspace_id, now_is.project_id, 'task_attachment', attached.id,
        CASE WHEN appears THEN 'upsert' ELSE 'delete' END, NULL, NULL);
      IF vanishes AND v.created_by IS NOT NULL THEN
        PERFORM app.append_change(now_is.workspace_id, now_is.project_id, 'task_attachment', attached.id,
          'upsert', NULL, v.created_by);
      END IF;
    END LOOP;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION app.put_files(files uuid[], folders uuid[], to_place uuid) RETURNS void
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
     SET project_id = target.project_id, teamspace_id = target.teamspace_id, personal_id = target.personal_id,
         base_id = target.base_id, folder_id = x.folder
    FROM unnest(files, folders) AS x (id, folder)
   WHERE f.id = x.id;
  UPDATE app.task_attachment a SET project_id = target.project_id WHERE a.file_id = ANY (leaving);
  SET CONSTRAINTS app.task_attachment_file_id_project_id_fkey IMMEDIATE;
  UPDATE app.file_upload u
     SET project_id = target.project_id, teamspace_id = target.teamspace_id, personal_id = target.personal_id,
         base_id = target.base_id
   WHERE u.file_id = ANY (leaving);
  -- Where it was imported from counts within one place, as for a page.
  DELETE FROM app.page_import_origin o WHERE o.file_id = ANY (leaving);
END;
$$;

-- As before, into a base as well, and out of an archived one goes nothing.

CREATE OR REPLACE FUNCTION app.move_files(files uuid[], folders uuid[], to_place uuid, to_folder uuid)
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
  SELECT p.* INTO target FROM app.place p WHERE p.id = to_place;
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
     AND NOT app.place_takes_files(to_place) THEN
    RAISE EXCEPTION 'an archived place takes no file' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT app.hold_bases(ARRAY(SELECT f.place_id FROM app.file f WHERE f.id = ANY (files)
                              UNION SELECT d.place_id FROM app.file_folder d WHERE d.id = ANY (folders))) THEN
    RAISE EXCEPTION 'an archived base keeps its files as they are' USING ERRCODE = 'check_violation';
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

CREATE OR REPLACE FUNCTION app.restore_files(files uuid[], to_place uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.place;
BEGIN
  SELECT p.* INTO target FROM app.place p WHERE p.id = to_place;
  IF NOT FOUND
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM unnest(files) AS x (id)
                 WHERE NOT EXISTS (SELECT 1 FROM app.file f
                                    WHERE f.id = x.id AND f.workspace_id = target.workspace_id
                                      AND app.may_restore_file(f))) THEN
    RAISE EXCEPTION 'may not restore the files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT app.place_takes_files(to_place)
     OR NOT app.hold_bases(ARRAY(SELECT f.place_id FROM app.file f WHERE f.id = ANY (files))) THEN
    RAISE EXCEPTION 'an archived place takes no file' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM app.attachments_ending(files, to_place)) THEN
    RAISE EXCEPTION 'a task would lose its attachment' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.note_moved_attachments(files, to_place);
  UPDATE app.file f SET deleted_at = NULL WHERE f.id = ANY (files);
  PERFORM app.put_files(files, '{}', to_place);
END;
$$;
