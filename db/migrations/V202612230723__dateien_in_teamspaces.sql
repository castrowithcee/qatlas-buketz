-- A file and a pending upload lie in a project or a teamspace. What named the project of a file now
-- takes its place, whichever of the two columns is set.

ALTER TABLE app.file
  ADD COLUMN teamspace_id uuid,
  DROP CONSTRAINT file_place_check,
  ADD CONSTRAINT file_place_check CHECK (num_nonnulls(project_id, teamspace_id) = 1),
  ADD FOREIGN KEY (teamspace_id, workspace_id)
    REFERENCES app.teamspace (id, workspace_id) ON DELETE CASCADE;
CREATE INDEX file_teamspace_name_idx ON app.file (teamspace_id, lower(left(name, 60)), id);

ALTER TABLE app.file_upload
  ADD COLUMN teamspace_id uuid,
  DROP CONSTRAINT file_upload_place_check,
  ADD CONSTRAINT file_upload_place_check CHECK (num_nonnulls(project_id, teamspace_id) = 1),
  ADD FOREIGN KEY (teamspace_id, workspace_id)
    REFERENCES app.teamspace (id, workspace_id) ON DELETE CASCADE;
CREATE INDEX file_upload_teamspace_id_idx ON app.file_upload (teamspace_id);

-- An archived teamspace takes no content, neither a new file nor a new version.
CREATE FUNCTION app.check_file_place() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.file f
              WHERE f.id = NEW.file_id AND f.teamspace_id IS NOT NULL
                AND NOT app.place_is_open(f.teamspace_id)) THEN
    RAISE EXCEPTION 'an archived place takes no file' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER file_version_place BEFORE INSERT ON app.file_version
  FOR EACH ROW EXECUTE FUNCTION app.check_file_place();

ALTER POLICY file_select ON app.file
  USING (COALESCE(project_id, teamspace_id) IN (SELECT app.places_with_permission('project.view'))
         AND (only_for IS NULL OR only_for = (SELECT app.acting_account())));
ALTER POLICY file_insert ON app.file
  WITH CHECK (
    app.has_place_permission(COALESCE(project_id, teamspace_id), 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND only_for = app.acting_account()
  );
ALTER POLICY file_update ON app.file
  USING (app.has_place_permission(COALESCE(project_id, teamspace_id), 'project.edit'))
  WITH CHECK (app.has_place_permission(COALESCE(project_id, teamspace_id), 'project.edit'));

ALTER POLICY file_version_select ON app.file_version
  USING (EXISTS (
    SELECT 1 FROM app.file f
     WHERE f.id = file_id
       AND (f.version = number
         OR (scan_state IN ('clean', 'unscanned')
             AND COALESCE(f.project_id, f.teamspace_id)
                 IN (SELECT app.places_with_permission('project.edit')))
         OR (scan_state IN ('pending', 'blocked')
             AND file_version.created_by = (SELECT app.acting_account())))));
ALTER POLICY file_version_insert ON app.file_version
  WITH CHECK (
    scan_state = 'pending'
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND EXISTS (SELECT 1 FROM app.file f
                 WHERE f.id = file_id
                   AND app.has_place_permission(COALESCE(f.project_id, f.teamspace_id), 'project.edit'))
    AND EXISTS (SELECT 1 FROM app.file_upload u WHERE u.storage_key = file_version.storage_key)
  );

ALTER POLICY file_upload_insert ON app.file_upload
  WITH CHECK (
    app.has_place_permission(COALESCE(project_id, teamspace_id), 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
  );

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
  IF NOT FOUND OR NOT app.has_place_permission(COALESCE(f.project_id, f.teamspace_id), 'project.edit') THEN
    RAISE EXCEPTION 'no access to the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(f.workspace_id, COALESCE(f.project_id, f.teamspace_id),
    CASE WHEN attachment IS NULL THEN 'file' ELSE 'task_attachment' END,
    COALESCE(attachment, target), change_kind, of_version,
    CASE WHEN f.only_for IS NOT NULL OR of_version <> f.version THEN app.acting_account() END);
END;
$$;

CREATE OR REPLACE FUNCTION app.next_file_version(target uuid) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT max(v.number) + 1
    FROM app.file f JOIN app.file_version v ON v.file_id = f.id
   WHERE f.id = target AND app.has_place_permission(COALESCE(f.project_id, f.teamspace_id), 'project.edit')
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
  -- From the outside in, like the deletion of a workspace, project or teamspace.
  PERFORM 1 FROM app.workspace w WHERE w.id = before.workspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.project p WHERE p.id = before.project_id FOR KEY SHARE;
  PERFORM 1 FROM app.teamspace t WHERE t.id = before.teamspace_id FOR KEY SHARE;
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

  -- The sequence of the workspace at last, nothing waits for a lock from here on.
  IF vanishes THEN
    PERFORM app.append_change(now_is.workspace_id, COALESCE(now_is.project_id, now_is.teamspace_id), 'file', target, 'delete', NULL, NULL);
  END IF;
  IF now_is.only_for IS NULL AND (appears OR before.version <> now_is.version OR now_is.version = version_number) THEN
    PERFORM app.append_change(now_is.workspace_id, COALESCE(now_is.project_id, now_is.teamspace_id), 'file', target, 'upsert', now_is.version, NULL);
  ELSIF v.created_by IS NOT NULL THEN
    PERFORM app.append_change(now_is.workspace_id, COALESCE(now_is.project_id, now_is.teamspace_id), 'file', target, 'upsert', now_is.version, v.created_by);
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

CREATE OR REPLACE FUNCTION app.search_source_file(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.workspace_id, ARRAY[COALESCE(f.project_id, f.teamspace_id)], NULL, NULL::uuid, f.name, v.content_type, v.created_by,
         (SELECT a.name FROM app.api_token a WHERE a.id = v.created_by_token),
         false, v.created_at, NULL::uuid, '{}'::uuid[], false
    FROM app.file f JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version
   -- Until a version is released, only whoever uploaded it knows of the file.
   WHERE f.only_for IS NULL AND (ids IS NULL OR f.id = ANY (ids))
$$;
