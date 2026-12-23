-- The virus scan. A version is pending until the worker has the result, and until then it exists
-- only for whoever uploaded it. app.file.version stays on the newest released version meanwhile, so
-- everybody else keeps reading that one. The numbers of released versions can therefore have gaps.

-- pending:   no result yet
-- clean:     scanned without a finding
-- unscanned: usable, but not known to be clean. scanned_at tells whether the scanner could not look
--            inside (password, limits) or has never seen it.
-- blocked:   malware, named by threat
ALTER TABLE app.file_version
  -- What is there already stays usable and still has to be scanned.
  ADD COLUMN scan_state text NOT NULL DEFAULT 'unscanned'
    CHECK (scan_state IN ('pending', 'clean', 'unscanned', 'blocked')),
  ADD COLUMN scanned_at timestamptz,
  ADD COLUMN threat     text,
  -- When the worker last took the version up, so that one that fails does not come first again.
  ADD COLUMN scan_tried_at timestamptz,
  ADD CONSTRAINT file_version_scan_check CHECK (
    (scan_state = 'blocked') = (threat IS NOT NULL)
    AND CASE scan_state WHEN 'pending' THEN scanned_at IS NULL
                        WHEN 'unscanned' THEN true
                        ELSE scanned_at IS NOT NULL END);

CREATE INDEX file_version_pending_idx ON app.file_version (created_at) WHERE scan_state = 'pending';
CREATE INDEX file_version_rescan_idx ON app.file_version (scanned_at NULLS FIRST)
  WHERE scan_state IN ('clean', 'unscanned');

-- Set while the file has no released version: the only account that sees it. No foreign key, because
-- the file must not become visible with the end of the account.
ALTER TABLE app.file ADD COLUMN only_for uuid;

-- Findings for the instance admin. No foreign keys and no names, as in app.account_event: an entry
-- outlives the file, and nothing tells what it was called.
CREATE TABLE app.file_finding (
  id           bigint      NOT NULL GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  found_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  workspace_id uuid        NOT NULL,
  -- Who uploaded it.
  account_id   uuid,
  threat       text        NOT NULL
);
REVOKE INSERT, UPDATE, DELETE ON app.file_finding FROM buketz_app;
ALTER TABLE app.file_finding ENABLE ROW LEVEL SECURITY;
CREATE POLICY file_finding_select ON app.file_finding FOR SELECT
  USING (app.is_account_admin());

-- Whether a file exists that the acting account must not learn of.
CREATE FUNCTION app.file_is_withheld(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.file f
                  WHERE f.id = target AND f.only_for IS NOT NULL
                    AND f.only_for IS DISTINCT FROM app.acting_account())
$$;

-- Only the functions below release a version or take it back. The name is left for the lock of a
-- row, which needs a column to update.
REVOKE UPDATE ON app.file FROM buketz_app;
GRANT UPDATE (name) ON app.file TO buketz_app;

ALTER POLICY file_select ON app.file
  USING (project_id IN (SELECT app.places_with_permission('project.view'))
         AND (only_for IS NULL OR only_for = (SELECT app.acting_account())));
ALTER POLICY file_insert ON app.file
  WITH CHECK (
    app.has_place_permission(project_id, 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND only_for = app.acting_account()
  );

-- The current version of a file that others see is always a released one.
ALTER POLICY file_version_select ON app.file_version
  USING (EXISTS (
    SELECT 1 FROM app.file f
     WHERE f.id = file_id
       AND (f.version = number
         OR (scan_state IN ('clean', 'unscanned')
             AND f.project_id IN (SELECT app.places_with_permission('project.edit')))
         OR (scan_state IN ('pending', 'blocked')
             AND file_version.created_by = (SELECT app.acting_account())))));
ALTER POLICY file_version_insert ON app.file_version
  WITH CHECK (
    scan_state = 'pending'
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND EXISTS (SELECT 1 FROM app.file f
                 WHERE f.id = file_id AND app.has_place_permission(f.project_id, 'project.edit'))
    AND EXISTS (SELECT 1 FROM app.file_upload u WHERE u.storage_key = file_version.storage_key)
  );

-- The subselects on app.file are subject to its policy.
ALTER POLICY task_attachment_select ON app.task_attachment
  USING (project_id IN (SELECT app.places_with_permission('project.view'))
         AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (SELECT 1 FROM app.file f WHERE f.id = file_id));
ALTER POLICY task_attachment_insert ON app.task_attachment
  WITH CHECK (
    app.has_place_permission(project_id, 'project.edit')
    AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
    AND EXISTS (SELECT 1 FROM app.file f WHERE f.id = file_id)
    AND created_by IS NOT NULL
  );

-- An entry about an attachment carries the name of the file. It is written with the release, this
-- hides it again when a later scan finds something.
ALTER POLICY task_history_select ON app.task_history
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_history.task_id
              AND (tp.project_id IN (SELECT app.places_with_permission('project.history'))) IS TRUE)
         AND (project_id IS NULL
           OR project_id IN (SELECT app.places_with_permission('project.history')))
         AND CASE WHEN field = 'attachments'
                  THEN NOT app.file_is_withheld((COALESCE(new_value, old_value) ->> 'file')::uuid)
                  ELSE true END);
CREATE INDEX task_history_attached_file_idx ON app.task_history (task_id, (new_value ->> 'file'))
  WHERE field = 'attachments';

-- Entries about a file that is not released are for whoever uploaded it alone, as those about a
-- personal view are for its author.
ALTER TABLE app.change DROP CONSTRAINT change_check;
ALTER TABLE app.change ADD CONSTRAINT change_check CHECK (
  CASE WHEN kind IN ('access_lost', 'access_gained') THEN account_id IS NOT NULL
       ELSE account_id IS NULL OR object_type IN ('saved_view', 'file', 'task_attachment') END);

-- For the domain operations, through recordFileChange in src/lib/sync: an entry about a version of
-- the file, or about an attachment of it. Decides itself who gets it.
CREATE FUNCTION app.record_file_change(
  target uuid, of_version integer, attachment uuid, change_kind text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
BEGIN
  SELECT * INTO f FROM app.file WHERE id = target;
  IF NOT FOUND OR NOT app.has_place_permission(f.project_id, 'project.edit') THEN
    RAISE EXCEPTION 'no access to the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(f.workspace_id, f.project_id,
    CASE WHEN attachment IS NULL THEN 'file' ELSE 'task_attachment' END,
    COALESCE(attachment, target), change_kind, of_version,
    CASE WHEN f.only_for IS NOT NULL OR of_version <> f.version THEN app.acting_account() END);
END;
$$;

-- The number of the next version, which also counts those the acting account does not see. The caller
-- has locked the file.
CREATE FUNCTION app.next_file_version(target uuid) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT max(v.number) + 1
    FROM app.file f JOIN app.file_version v ON v.file_id = f.id
   WHERE f.id = target AND app.has_place_permission(f.project_id, 'project.edit')
$$;

-- Moves the file to its newest released version, or without one to its newest, which then only
-- whoever uploaded it sees. The nil uuid is for nobody: the account can be gone. Internal.
CREATE FUNCTION app.settle_file(target uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.file f
     SET version = v.number,
         name = CASE WHEN f.version = v.number THEN f.name ELSE v.name END,
         only_for = CASE WHEN NOT v.released
                         THEN COALESCE(v.created_by, '00000000-0000-0000-0000-000000000000') END
    FROM (SELECT x.number, x.name, x.created_by, x.scan_state IN ('clean', 'unscanned') AS released
            FROM app.file_version x WHERE x.file_id = target
           ORDER BY released DESC, x.number DESC LIMIT 1) v
   WHERE f.id = target
$$;

-- Releases a pending version that is not scanned because the scan is turned off: for the upload in
-- its transaction, which records the change itself, and for the worker with what still waits.
CREATE FUNCTION app.release_unscanned_file(target uuid, version_number integer) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NULL THEN
    PERFORM app.finish_file_scan(target, version_number, 'unscanned', NULL, NULL);
    RETURN;
  END IF;
  UPDATE app.file_version v SET scan_state = 'unscanned'
   WHERE v.file_id = target AND v.number = version_number AND v.scan_state = 'pending'
     AND v.created_by = app.acting_account();
  IF FOUND THEN
    PERFORM app.settle_file(target);
  END IF;
END;
$$;

-- What the worker needs to scan a version. It acts for no account.
CREATE FUNCTION app.file_version_to_scan(target uuid, version_number integer)
  RETURNS TABLE (storage_key text, size bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT v.storage_key, v.size FROM app.file_version v
   WHERE v.file_id = target AND v.number = version_number AND app.acting_account() IS NULL
$$;

-- The result of a scan, the first one or a later one of any version. Nothing happens for a version
-- that is gone.
CREATE FUNCTION app.record_file_scan(
  target uuid, version_number integer, result text, found_threat text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker records a scan' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.finish_file_scan(target, version_number, result, found_threat, clock_timestamp());
END;
$$;

-- Queues a scan for pending versions that have none waiting or running: after an outage of the
-- scanner, or when the scan was turned off. The payload is that of src/lib/files/scan.ts.
CREATE FUNCTION app.requeue_pending_scans(batch integer) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH due AS MATERIALIZED (
    SELECT v.file_id, v.number FROM app.file_version v
     WHERE v.scan_state = 'pending' AND app.acting_account() IS NULL
       AND (v.scan_tried_at IS NULL OR v.scan_tried_at < clock_timestamp() - interval '10 minutes')
       AND NOT EXISTS (
         SELECT 1 FROM app.job j
          WHERE j.type = 'files.scan' AND j.status IN ('queued', 'running')
            AND j.payload ->> 'fileId' = v.file_id::text
            AND j.payload ->> 'version' = v.number::text)
     ORDER BY v.created_at
     LIMIT batch
     FOR NO KEY UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE app.file_version v SET scan_tried_at = clock_timestamp()
      FROM due WHERE v.file_id = due.file_id AND v.number = due.number
    RETURNING v.file_id, v.number
  )
  INSERT INTO app.job (type, payload)
    SELECT 'files.scan', jsonb_build_object('fileId', file_id, 'version', number) FROM taken
$$;

-- Takes up the next usable version that is due for another scan: never scanned ones first, then
-- the longest ago. Nothing while a job is due, new uploads go first.
CREATE FUNCTION app.claim_rescan()
  RETURNS TABLE (file_id uuid, number integer)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  -- Materialized: a join may read a subquery again for every row, and each time take up another one.
  WITH due AS MATERIALIZED (
    SELECT x.file_id, x.number FROM app.file_version x
     WHERE x.scan_state IN ('clean', 'unscanned') AND app.acting_account() IS NULL
       AND (x.scanned_at IS NULL OR x.scanned_at < clock_timestamp() - interval '7 days')
       AND (x.scan_tried_at IS NULL OR x.scan_tried_at < clock_timestamp() - interval '1 day')
       AND NOT EXISTS (SELECT 1 FROM app.job j
                        WHERE j.status = 'queued' AND j.run_at <= now()
                          AND j.attempts < j.max_attempts)
     ORDER BY x.scanned_at NULLS FIRST
     LIMIT 1
     FOR NO KEY UPDATE SKIP LOCKED
  )
  UPDATE app.file_version v SET scan_tried_at = clock_timestamp()
    FROM due WHERE v.file_id = due.file_id AND v.number = due.number
  RETURNING v.file_id, v.number
$$;

-- Internal. Writes the state, moves the file and tells whom it concerns: everybody of what they see
-- differently now, only whoever uploaded it of the rest.
CREATE FUNCTION app.finish_file_scan(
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
  -- From the outside in, like the deletion of a workspace or project.
  PERFORM 1 FROM app.workspace w WHERE w.id = before.workspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.project p WHERE p.id = before.project_id FOR KEY SHARE;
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
    PERFORM app.append_change(now_is.workspace_id, now_is.project_id, 'file', target, 'delete', NULL, NULL);
  END IF;
  IF now_is.only_for IS NULL AND (appears OR before.version <> now_is.version OR now_is.version = version_number) THEN
    PERFORM app.append_change(now_is.workspace_id, now_is.project_id, 'file', target, 'upsert', now_is.version, NULL);
  ELSIF v.created_by IS NOT NULL THEN
    PERFORM app.append_change(now_is.workspace_id, now_is.project_id, 'file', target, 'upsert', now_is.version, v.created_by);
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
REVOKE EXECUTE ON FUNCTION app.settle_file(uuid),
  app.finish_file_scan(uuid, integer, text, text, timestamptz) FROM PUBLIC;
