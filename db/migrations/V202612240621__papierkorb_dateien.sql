-- The trash for files. A deleted file keeps its versions, its folder and everything that points to it
-- for as long as its workspace keeps the trash (app.trash_until). Meanwhile it is hidden on every way
-- except the trash: the select policy of app.file excludes it, and the policies of versions, text,
-- attachments and usages ask app.file. Attachments and blocks of pages stay and work again when it
-- comes back. Then the worker deletes it for good, and the foreign keys and triggers clean up.
--
-- The worker goes on scanning and reading it: what comes back has to be safe, and the search of the
-- trash finds its text.

-- With deleted_at, which is there already.
ALTER TABLE app.file
  ADD COLUMN deleted_by         uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN deleted_by_token   uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN deleted_token_name text,
  ADD CONSTRAINT file_deletion_check CHECK (
    deleted_at IS NOT NULL OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name) = 0);
CREATE INDEX file_trash_idx ON app.file (place_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX file_deleted_at_idx ON app.file (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX file_deleted_by_idx ON app.file (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX file_deleted_by_token_idx ON app.file (deleted_by_token) WHERE deleted_by_token IS NOT NULL;

-- Who deleted it, by the same function as for pages: the columns have the same names.
CREATE TRIGGER file_deletion BEFORE UPDATE ON app.file
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL))
  EXECUTE FUNCTION app.stamp_page_deletion();

-- As before, also for files.
CREATE OR REPLACE FUNCTION app.rename_page_deletion_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.page SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.file SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  RETURN NULL;
END;
$$;

ALTER POLICY file_select ON app.file
  USING (deleted_at IS NULL
         AND place_id IN (SELECT app.places_with_permission('project.view'))
         AND (only_for IS NULL OR only_for = (SELECT app.acting_account())));
-- Only inside withTrash of src/lib/files/trash.ts, which sets buketz.file_trash, as for pages.
CREATE POLICY file_trash_select ON app.file FOR SELECT
  USING (
    (SELECT current_setting('buketz.file_trash', true)) = 'on'
    AND app.trash_until(workspace_id, deleted_at) > now()
    AND place_id IN (SELECT app.places_with_permission('project.edit'))
    AND (only_for IS NULL OR only_for = (SELECT app.acting_account()))
  );
-- The worker acts for no account. All it reaches are files whose time in the trash is over.
CREATE POLICY file_expired_select ON app.file FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL AND app.trash_until(workspace_id, deleted_at) <= now());
GRANT UPDATE (deleted_at) ON app.file TO buketz_app;

-- As before, without what is in the trash. Those that move, copy, rename or hold files ask these.
CREATE OR REPLACE FUNCTION app.sees_file(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.file f
     WHERE f.id = target AND f.deleted_at IS NULL
       AND app.has_place_permission(COALESCE(f.project_id, f.teamspace_id), 'project.view')
       AND (f.only_for IS NULL OR f.only_for = app.acting_account()))
$$;

CREATE OR REPLACE FUNCTION app.next_file_version(target uuid) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT max(v.number) + 1
    FROM app.file f JOIN app.file_version v ON v.file_id = f.id
   WHERE f.id = target AND f.deleted_at IS NULL
     AND app.has_place_permission(COALESCE(f.project_id, f.teamspace_id), 'project.edit')
$$;

CREATE OR REPLACE FUNCTION app.files_shown(pages uuid[], from_place uuid, read_now jsonb) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH r AS (
    SELECT * FROM jsonb_to_recordset(read_now) AS x (page uuid, files uuid[])
  )
  SELECT f.id FROM app.file f
   WHERE COALESCE(f.project_id, f.teamspace_id) = from_place
     AND f.deleted_at IS NULL
     AND f.id IN (
       SELECT u.file_id FROM app.page_file_usage u
        WHERE u.page_id = ANY (pages) AND NOT EXISTS (SELECT 1 FROM r WHERE r.page = u.page_id)
       UNION
       SELECT unnest(r.files) FROM r WHERE r.page = ANY (pages))
$$;

CREATE OR REPLACE FUNCTION app.search_source_file(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, meta text, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.workspace_id, ARRAY[COALESCE(f.project_id, f.teamspace_id)], NULL, NULL::uuid, f.name,
         coalesce(x.text || E'\n', '') || v.content_type, v.created_by,
         (SELECT a.name FROM app.api_token a WHERE a.id = v.created_by_token),
         false, v.created_at, NULL::uuid, '{}'::uuid[], false, v.content_type,
         CASE WHEN x.text IS NULL THEN '{1}' ELSE coalesce(s.found_at, '{1}') || (length(x.text) + 2) END,
         CASE WHEN x.text IS NULL THEN ARRAY[NULL::text]
              ELSE coalesce(s.found_ids, ARRAY[NULL::text]) || NULL::text END
    FROM app.file f JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version
    LEFT JOIN app.file_text t ON t.file_id = v.file_id AND t.number = v.number
                             AND app.file_version_is_readable(v)
   -- Cut here, so that the content type is within what app.search_index takes.
   CROSS JOIN LATERAL (
     SELECT normalize(left(t.content, 99999 - length(v.content_type)), NFC) AS text OFFSET 0) x
   CROSS JOIN LATERAL (
     SELECT array_agg(u.start ORDER BY u.n) AS found_at, array_agg(u.id ORDER BY u.n) AS found_ids
       FROM unnest(t.section_starts, t.section_ids) WITH ORDINALITY u (start, id, n)
      WHERE u.start <= length(x.text)) s
   -- Until a version is released, only whoever uploaded it knows of the file.
   WHERE f.only_for IS NULL AND f.deleted_at IS NULL AND (ids IS NULL OR f.id = ANY (ids))
$$;

-- As before, but nobody is told of a file in the trash.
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

  -- Nobody sees it in the trash. When it comes back, everybody is told what it is by then.
  IF now_is.deleted_at IS NOT NULL THEN
    RETURN;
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

-- Brings files from the trash back into another place than the one they were deleted in, at its top.
-- Definer: attachments and pending uploads of others go along. The caller has opened the trash, called
-- app.hold_moving_files and refused what is refused here.
CREATE FUNCTION app.restore_files(files uuid[], to_place uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.place;
BEGIN
  SELECT p.* INTO target FROM app.place p WHERE p.id = to_place AND p.kind IN ('project', 'teamspace');
  IF NOT FOUND
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM unnest(files) AS x (id)
                 WHERE NOT EXISTS (SELECT 1 FROM app.file f
                                    WHERE f.id = x.id AND f.workspace_id = target.workspace_id
                                      AND app.may_restore_file(f))) THEN
    RAISE EXCEPTION 'may not restore the files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT app.place_is_open(to_place) THEN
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

-- Tells of files that have gone into the trash (delete) or come out of it (upsert), and of their
-- attachments, which nobody sees meanwhile. Of what is not released only whoever uploaded it.
CREATE FUNCTION app.record_trashed_files(files uuid[], change_kind text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  IF EXISTS (SELECT 1 FROM app.file f
              WHERE f.id = ANY (files) AND NOT app.has_place_permission(f.place_id, 'project.edit')) THEN
    RAISE EXCEPTION 'no access to the files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  -- One workspace after the other, always in the same order: each has a sequence that locks.
  FOR r IN
    SELECT f.workspace_id, f.place_id, 'file' AS type, f.id, f.version, f.only_for
      FROM app.file f WHERE f.id = ANY (files)
    UNION ALL
    SELECT f.workspace_id, f.place_id, 'task_attachment', a.id, NULL, f.only_for
      FROM app.file f
      JOIN app.task_attachment a ON a.file_id = f.id
      JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
     WHERE f.id = ANY (files)
     ORDER BY workspace_id, type, id
  LOOP
    PERFORM app.append_change(r.workspace_id, r.place_id, r.type, r.id, change_kind, r.version, r.only_for);
  END LOOP;
END;
$$;

-- Deletes a file for good whose time in the trash is over, for the worker. The locks come from the
-- outside in, see app.lock_file_in_order.
CREATE FUNCTION app.purge_file(target uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_file_in_order(target);
  DELETE FROM app.file x
   WHERE x.id = target AND app.trash_until(x.workspace_id, x.deleted_at) <= now()
   RETURNING x.* INTO f;
  -- Of what was not released nobody else may learn, and whoever uploaded it knows since the deletion.
  IF FOUND AND f.only_for IS NULL THEN
    PERFORM app.append_change(f.workspace_id, f.place_id, 'file', f.id, 'delete', f.version, NULL);
  END IF;
END;
$$;

-- As before, also for files.
CREATE OR REPLACE FUNCTION app.unconfirmed_trash_loss(
  ws uuid, own integer, most jsonb, shorter boolean, confirmed integer
) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lost.entries
    FROM (SELECT count(*)::integer AS entries
            FROM (SELECT workspace_id, deleted_at FROM app.task WHERE deleted_at IS NOT NULL
                  UNION ALL
                  SELECT workspace_id, deleted_at FROM app.page WHERE deleted_at IS NOT NULL
                  UNION ALL
                  SELECT workspace_id, deleted_at FROM app.file WHERE deleted_at IS NOT NULL) e
            JOIN app.workspace_setting s ON s.workspace_id = e.workspace_id
           WHERE (ws IS NULL OR e.workspace_id = ws)
             AND app.trash_end(e.deleted_at, app.effective_trash_days(
                   CASE WHEN ws IS NULL THEN s.trash_days ELSE own END, most)) <= now()
             AND app.trash_until(e.workspace_id, e.deleted_at) > now()) lost
   WHERE (shorter OR lost.entries > 0) AND confirmed IS DISTINCT FROM lost.entries
$$;

-- The trash of the search. As in the search itself, what is not released is not found.
CREATE FUNCTION app.search_trash_source_file(ids uuid[]) RETURNS SETOF app.search_trash_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.workspace_id, ARRAY[f.place_id], f.name, coalesce(t.content, ''), NULL::uuid, '{}'::uuid[],
         NULL::uuid, f.deleted_at, f.deleted_by, f.deleted_token_name, NULL::uuid, f.version
    FROM app.file f
    JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version
    LEFT JOIN app.file_text t ON t.file_id = v.file_id AND t.number = v.number
                             AND app.file_version_is_readable(v)
   WHERE f.deleted_at IS NOT NULL AND f.only_for IS NULL AND (ids IS NULL OR f.id = ANY (ids))
$$;
UPDATE app.search_kind SET has_trash = true WHERE kind IN ('file');
