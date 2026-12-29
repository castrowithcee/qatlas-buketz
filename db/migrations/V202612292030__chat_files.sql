-- Files of the chat. Such a file belongs to its channel and lies in no place, so whatever asks a place for the right to a
-- file does not find it. Only app.sees_chat_file decides who reads it, and only what sets buketz.chat_files asks that:
-- lists, the search, the trash, the cleanup, moves and exports go on without these files.
--
-- Until it hangs on a message only whoever uploaded it sees a file. It has no trash: it goes with its message.
--
-- In the channel of a project or teamspace it leaves the channel when it is sent and becomes a file of that place, in the
-- folder "Chat". From then on it is one like any other there, and stays when the message goes.
--
-- The order of the locks: the workspace and its places as for any file, the head of the channel, files, versions. Whoever
-- changes a file of a channel or what it hangs on holds the head first, as for a message. Making a task from a message
-- takes the head late, so nothing of a task holds a file of the chat, see app.note_file_mentions.

-- So a file refers to the head, which whoever writes holds anyway, and never waits for the channel.
ALTER TABLE app.chat_head ADD UNIQUE (channel_id, workspace_id);

ALTER TABLE app.file
  ADD COLUMN channel_id uuid,
  DROP CONSTRAINT file_place_check,
  ADD CONSTRAINT file_place_check
    CHECK (num_nonnulls(project_id, teamspace_id, personal_id, base_id, channel_id) = 1),
  ADD CONSTRAINT file_chat_check CHECK (channel_id IS NULL OR num_nonnulls(folder_id, deleted_at) = 0),
  ADD FOREIGN KEY (channel_id, workspace_id) REFERENCES app.chat_head (channel_id, workspace_id) ON DELETE CASCADE;
CREATE INDEX file_channel_id_idx ON app.file (channel_id) WHERE channel_id IS NOT NULL;

ALTER TABLE app.file_upload
  ADD COLUMN channel_id uuid,
  DROP CONSTRAINT file_upload_place_check,
  ADD CONSTRAINT file_upload_place_check
    CHECK (num_nonnulls(project_id, teamspace_id, personal_id, base_id, channel_id) = 1),
  ADD FOREIGN KEY (channel_id, workspace_id) REFERENCES app.chat_head (channel_id, workspace_id) ON DELETE CASCADE;
CREATE INDEX file_upload_channel_id_idx ON app.file_upload (channel_id) WHERE channel_id IS NOT NULL;

-- What was uploaded for the messages of a channel, from the upload on. The file itself may lie in a place, whose rights
-- count for it then: only one with the channel in its own row goes with the message.
CREATE TABLE app.chat_message_file (
  file_id    uuid     PRIMARY KEY REFERENCES app.file (id) ON DELETE CASCADE,
  channel_id uuid     NOT NULL REFERENCES app.chat_head (channel_id) ON DELETE CASCADE,
  -- Null until it is sent.
  message_id uuid     REFERENCES app.chat_message (id) ON DELETE CASCADE,
  -- In the order in which they were attached.
  place      smallint CHECK (place BETWEEN 1 AND 10),
  UNIQUE (message_id, place),
  CHECK ((message_id IS NULL) = (place IS NULL))
);
CREATE INDEX chat_message_file_channel_idx ON app.chat_message_file (channel_id);
CREATE INDEX chat_message_file_spare_idx ON app.chat_message_file (channel_id) WHERE message_id IS NULL;

ALTER TABLE app.chat_message_file ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_message_file_select ON app.chat_message_file FOR SELECT
  USING (message_id IS NOT NULL AND channel_id IN (SELECT app.readable_chat_channels()));
-- Only the functions below write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_message_file FROM buketz_app;

-- Whether the acting account may read a file of the chat: whoever reads its message. A token never does.
CREATE FUNCTION app.sees_chat_file(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.file f JOIN app.chat_message_file a ON a.file_id = f.id
     WHERE f.id = target AND f.channel_id IN (SELECT app.readable_chat_channels())
       AND (f.only_for IS NULL OR f.only_for = app.acting_account())
       AND (a.message_id IS NOT NULL OR f.created_by = app.acting_account()))
$$;
-- Its version follows from this one.
CREATE POLICY file_chat_select ON app.file FOR SELECT
  USING ((SELECT current_setting('buketz.chat_files', true)) = 'on'
    AND channel_id IS NOT NULL AND app.sees_chat_file(id));

-- What a message has attached, also what the scan has not released yet or has blocked: whoever reads the message learns of
-- it, but gets no content.
CREATE FUNCTION app.chat_message_files(message uuid)
  RETURNS TABLE (id uuid, place smallint, name text, content_type text, size bigint, scan_state text)
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, a.place, f.name, v.content_type, v.size, v.scan_state
    FROM app.chat_message_file a
    JOIN app.chat_channel c ON c.id = a.channel_id
    JOIN app.file f ON f.id = a.file_id
    JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version
   WHERE a.message_id = message AND a.channel_id IN (SELECT app.readable_chat_channels())
     -- One of a place may be in the trash by now, or in another place.
     AND (f.channel_id = a.channel_id OR (f.deleted_at IS NULL AND (f.place_id = c.place_id OR app.sees_file(f.id))))
$$;

-- Registers a content that is about to arrive for a channel in which the acting account may write. What it says otherwise
-- is that of app.hold_chat_channel, and then nothing happened. bytes: null when the size is not known yet.
CREATE FUNCTION app.begin_chat_file(channel uuid, key text, bytes bigint) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  state CONSTANT text := app.hold_chat_channel(channel);
BEGIN
  IF state = 'open' THEN
    INSERT INTO app.file_upload (storage_key, workspace_id, channel_id, created_by, expected_size)
      SELECT key, h.workspace_id, channel, app.acting_account(), bytes
        FROM app.chat_head h WHERE h.channel_id = channel;
  END IF;
  RETURN state;
END;
$$;

-- Makes the arrived content of an own upload a file of its channel, when the acting account may still write there.
CREATE FUNCTION app.add_chat_file(file uuid, key text, file_name text, content_type text, bytes bigint, checksum text)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account CONSTANT uuid := app.acting_account();
  channel CONSTANT uuid := (
    SELECT u.channel_id FROM app.file_upload u WHERE u.storage_key = key AND u.created_by = account);
  state   CONSTANT text := app.hold_chat_channel(channel);
BEGIN
  IF state <> 'open' THEN
    RETURN state;
  END IF;
  INSERT INTO app.file (id, workspace_id, channel_id, name, created_by, only_for)
    SELECT file, h.workspace_id, channel, file_name, account, account FROM app.chat_head h WHERE h.channel_id = channel;
  INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, created_by,
                                scan_state)
    SELECT file, h.workspace_id, 1, file_name, add_chat_file.content_type, bytes, checksum, key, account, 'pending'
      FROM app.chat_head h WHERE h.channel_id = channel;
  INSERT INTO app.chat_message_file (file_id, channel_id) VALUES (file, channel);
  -- After the version, which tells the trigger that the content stays. The cleanup may have been faster.
  DELETE FROM app.file_upload u WHERE u.storage_key = key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the upload is no longer pending' USING ERRCODE = 'check_violation';
  END IF;
  RETURN state;
END;
$$;

-- Whether all of these are different own files of the channel that hang on no message yet. It stays so while the head is
-- held.
CREATE FUNCTION app.may_attach_chat_files(channel uuid, files uuid[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*) = cardinality(files)
    FROM app.chat_message_file a JOIN app.file f ON f.id = a.file_id
   WHERE a.file_id = ANY (files) AND a.channel_id = channel AND f.channel_id = channel AND a.message_id IS NULL
     AND f.created_by = app.acting_account() AND channel IN (SELECT app.readable_chat_channels())
$$;

-- Before the head of the channel: what app.attach_chat_files needs of its project or teamspace. Holds off the archiving,
-- and nothing for any other channel.
CREATE FUNCTION app.hold_place_of_chat(channel uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.chat_channel;
BEGIN
  SELECT c.* INTO target FROM app.chat_channel c
   WHERE c.id = channel AND c.place_id IS NOT NULL AND c.id IN (SELECT app.writable_chat_channels());
  IF FOUND THEN
    PERFORM app.lock_folder_tree(target.workspace_id);
    PERFORM app.lock_places(ARRAY[target.place_id]);
    PERFORM app.place_is_open(target.place_id);
  END IF;
END;
$$;

-- Puts own files that are just being sent into the place of their channel, whose rights count from then on. Whoever may
-- write there may do that, also without the right to edit the place.
CREATE FUNCTION app.put_chat_files_in_place(channel uuid, files uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.place;
  folder uuid;
  is_new boolean := false;
BEGIN
  SELECT p.* INTO target FROM app.chat_channel c JOIN app.place p ON p.id = c.place_id WHERE c.id = channel;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT d.id INTO folder FROM app.file_folder d
   WHERE d.place_id = target.id AND d.parent_id IS NULL AND d.name_key = 'chat' ORDER BY d.created_at, d.id LIMIT 1;
  IF NOT FOUND THEN
    INSERT INTO app.file_folder (workspace_id, place_id, name, created_by)
      VALUES (target.workspace_id, target.id, 'Chat', app.acting_account()) RETURNING id INTO folder;
    is_new := true;
  END IF;
  PERFORM 1 FROM app.file f WHERE f.id = ANY (files) ORDER BY f.id FOR UPDATE;
  -- In the place it begins now. In a statement of its own, so that the audit log takes the next one for that and not for
  -- a move, see app.audit_moved.
  UPDATE app.file f SET created_at = transaction_timestamp() WHERE f.id = ANY (files);
  UPDATE app.file f
     SET channel_id = NULL, project_id = target.project_id, teamspace_id = target.teamspace_id, folder_id = folder
   WHERE f.id = ANY (files);
  -- The sequence of the workspace at last.
  IF is_new THEN
    PERFORM app.append_change(target.workspace_id, target.id, 'file_folder', folder, 'upsert', 1, NULL);
  END IF;
  PERFORM app.append_change(f.workspace_id, f.place_id, 'file', f.id, 'upsert', f.version, f.only_for)
    FROM (SELECT x.* FROM app.file x WHERE x.id = ANY (files) ORDER BY x.id) f;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.put_chat_files_in_place(uuid, uuid[]) FROM PUBLIC;

-- Attaches them to an own message or reply that has none, in the transaction that writes it and as the last thing there.
-- app.hold_place_of_chat comes first.
CREATE FUNCTION app.attach_chat_files(message uuid, files uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  channel CONSTANT uuid := (
    SELECT m.channel_id FROM app.chat_message m
     WHERE m.id = message AND m.deleted_at IS NULL AND m.created_by = app.acting_account());
BEGIN
  IF app.hold_chat_channel(channel) <> 'open' OR app.may_attach_chat_files(channel, files) IS NOT TRUE
     OR EXISTS (SELECT 1 FROM app.chat_message_file a WHERE a.message_id = message) THEN
    RAISE EXCEPTION 'may not attach the files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.chat_message_file a SET message_id = message, place = n.place
    FROM unnest(files) WITH ORDINALITY n (id, place) WHERE a.file_id = n.id;
  PERFORM app.put_chat_files_in_place(channel, files);
END;
$$;

-- Deletes files of the chat for good. Triggers leave their contents to the worker.
CREATE FUNCTION app.delete_chat_files(files uuid[]) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  -- In the order in which everybody else locks files.
  SELECT 1 FROM app.file f WHERE f.id = ANY (files) AND f.channel_id IS NOT NULL ORDER BY f.id FOR UPDATE;
  DELETE FROM app.file f WHERE f.id = ANY (files) AND f.channel_id IS NOT NULL;
$$;
REVOKE EXECUTE ON FUNCTION app.delete_chat_files(uuid[]) FROM PUBLIC;

-- Deletes files of one channel that nobody has sent for as long as an upload may be pending. True as long as there may be
-- more.
CREATE FUNCTION app.purge_spare_chat_files() RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  channel uuid;
BEGIN
  PERFORM app.only_for_worker();
  SELECT a.channel_id INTO channel
    FROM app.chat_message_file a JOIN app.file f ON f.id = a.file_id AND f.channel_id = a.channel_id
   WHERE a.message_id IS NULL AND app.file_upload_until(f.created_at) <= now() LIMIT 1;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- Whoever is just sending one holds it too.
  PERFORM 1 FROM app.chat_head h WHERE h.channel_id = channel FOR NO KEY UPDATE;
  PERFORM app.delete_chat_files(ARRAY(
    SELECT f.id FROM app.chat_message_file a JOIN app.file f ON f.id = a.file_id AND f.channel_id = a.channel_id
     WHERE a.channel_id = channel AND a.message_id IS NULL AND app.file_upload_until(f.created_at) <= now() LIMIT 100));
  RETURN true;
END;
$$;

-- As before, but the end of a file of the chat is nobody's business: neither the audit log nor app.purged tells of it.
DROP TRIGGER file_note_purged ON app.file;
CREATE TRIGGER file_note_purged AFTER DELETE ON app.file
  FOR EACH ROW WHEN (OLD.channel_id IS NULL) EXECUTE FUNCTION app.note_purged();
DROP TRIGGER file_audit_purged ON app.file;
CREATE TRIGGER file_audit_purged BEFORE DELETE ON app.file
  FOR EACH ROW WHEN (OLD.channel_id IS NULL) EXECUTE FUNCTION app.audit_row('deleted', 'file', 'final');

-- As before, without the files of the chat.
CREATE OR REPLACE FUNCTION app.search_source_file(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, meta text, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.workspace_id, ARRAY[f.place_id], NULL, NULL::uuid, f.name,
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
   WHERE f.only_for IS NULL AND f.deleted_at IS NULL AND f.channel_id IS NULL AND (ids IS NULL OR f.id = ANY (ids))
$$;

-- As before, without the files of the chat, whose uses nobody asks for.
CREATE OR REPLACE FUNCTION app.note_file_mentions() RETURNS trigger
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
                    JOIN app.file f ON f.id = i.id AND f.workspace_id = %s AND f.channel_id IS NULL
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

-- As before. Of a file of the chat its message tells, with a new number, and nothing else unless it lies in a place. The scan
-- itself is over by then, so whoever writes in the channel waits only for the few rows here.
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
  channel app.chat_channel;
BEGIN
  SELECT * INTO before FROM app.file f WHERE f.id = target;
  SELECT c.* INTO channel FROM app.chat_message_file a JOIN app.chat_channel c ON c.id = a.channel_id
   WHERE a.file_id = target;
  -- From the outside in, like the deletion of a workspace or place. One that is just being sent may come into the place of
  -- its channel before the head is free.
  PERFORM app.lock_places(ARRAY[before.place_id, channel.place_id]);
  IF channel.id IS NOT NULL THEN
    PERFORM 1 FROM app.workspace w WHERE w.id = before.workspace_id FOR KEY SHARE;
    PERFORM 1 FROM app.chat_head h WHERE h.channel_id = channel.id FOR NO KEY UPDATE;
  END IF;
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
  PERFORM app.renumber_chat_message(a.message_id) FROM app.chat_message_file a
    WHERE a.file_id = target AND a.message_id IS NOT NULL;
  -- Only the message tells of it.
  IF before.channel_id IS NOT NULL THEN
    RETURN;
  END IF;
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

-- As before, also of a file of the chat, of which the copy knows nothing.
CREATE OR REPLACE FUNCTION app.copy_file(
  source uuid, source_version integer, copy uuid, to_place uuid, content_key text, checksum text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
  v app.file_version;
  target app.place;
BEGIN
  -- Until the end of the transaction no scan blocks the version, it finds the copy only later.
  SELECT x.* INTO f FROM app.file x WHERE x.id = source FOR SHARE;
  SELECT x.* INTO v FROM app.file_version x WHERE x.file_id = source AND x.number = source_version;
  SELECT p.* INTO target FROM app.place p WHERE p.id = to_place AND p.workspace_id = f.workspace_id;
  IF f.id IS NULL OR v.file_id IS NULL OR target.id IS NULL
     OR NOT (app.sees_file(source) OR app.sees_chat_file(source))
     OR NOT app.has_place_permission(to_place, 'project.edit') THEN
    RAISE EXCEPTION 'may not copy the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF f.only_for IS NOT NULL OR f.version <> source_version
     OR v.scan_state NOT IN ('clean', 'unscanned') OR v.sha256 <> checksum THEN
    RAISE EXCEPTION 'not the released content of the file' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO app.file (id, workspace_id, project_id, teamspace_id, personal_id, base_id, name, created_by, created_by_token)
  VALUES (copy, f.workspace_id, target.project_id, target.teamspace_id, target.personal_id, target.base_id,
          v.name, app.acting_account(), app.acting_token());
  INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key,
                                created_by, created_by_token, scan_state, scanned_at)
  VALUES (copy, f.workspace_id, 1, v.name, v.content_type, v.size, v.sha256, content_key,
          app.acting_account(), app.acting_token(), v.scan_state, v.scanned_at);
  -- After the version, which tells the trigger that the content stays.
  DELETE FROM app.file_upload u
   WHERE u.storage_key = content_key AND u.created_by = app.acting_account()
     AND u.created_by_token IS NOT DISTINCT FROM app.acting_token();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the upload is no longer pending' USING ERRCODE = 'check_violation';
  END IF;
  -- Without one the worker reads the copy like every version that has none.
  INSERT INTO app.file_text (file_id, number, state, content, truncated, reason, section_starts, section_ids)
    SELECT copy, 1, t.state, t.content, t.truncated, t.reason, t.section_starts, t.section_ids
      FROM app.file_text t
     WHERE t.file_id = source AND t.number = source_version AND t.state <> 'pending';
END;
$$;

-- As before. What is deleted also loses its files. One that lies in a place stays there.
CREATE OR REPLACE FUNCTION app.change_chat_message(message uuid, written text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  channel   CONSTANT uuid := (SELECT m.channel_id FROM app.chat_message m WHERE m.id = message);
  of_thread uuid;
BEGIN
  IF app.hold_chat_channel(channel) = 'open' THEN
    UPDATE app.chat_message m
       SET body = written, seq = h.last_seq + 1,
           edited_at = CASE WHEN written IS NULL THEN m.edited_at ELSE clock_timestamp() END,
           deleted_at = CASE WHEN written IS NULL THEN clock_timestamp() END,
           task_id = CASE WHEN written IS NOT NULL THEN m.task_id END
      FROM app.chat_head h
     WHERE m.id = message AND h.channel_id = m.channel_id AND m.deleted_at IS NULL
       AND (m.created_by = app.acting_account() OR (written IS NULL AND app.manages_chat_channel(channel)))
    RETURNING m.thread_id INTO of_thread;
    IF FOUND THEN
      UPDATE app.chat_head h SET last_seq = h.last_seq + 1 WHERE h.channel_id = channel;
      IF written IS NULL THEN
        DELETE FROM app.chat_reaction r WHERE r.message_id = message;
        DELETE FROM app.chat_message_link l WHERE l.message_id = message;
        DELETE FROM app.chat_message_mention x WHERE x.message_id = message;
        PERFORM app.delete_chat_files(ARRAY(
          SELECT f.id FROM app.chat_message_file a JOIN app.file f ON f.id = a.file_id AND f.channel_id = channel
           WHERE a.message_id = message));
        DELETE FROM app.chat_message_file a WHERE a.message_id = message;
        IF of_thread IS NOT NULL THEN
          UPDATE app.chat_thread t
             SET replies = t.replies - 1,
                 last_reply_at = (SELECT r.created_at FROM app.chat_message r
                                   WHERE r.thread_id = of_thread AND r.deleted_at IS NULL
                                   ORDER BY r.thread_position DESC LIMIT 1)
           WHERE t.id = of_thread;
          PERFORM app.renumber_chat_message(of_thread);
        END IF;
      END IF;
      RETURN;
    END IF;
  END IF;
  RAISE EXCEPTION 'may not change the message' USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- As before, and the files first.
CREATE OR REPLACE FUNCTION app.purge_chat_channel(channel uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.chat_channel;
  files  uuid[];
BEGIN
  PERFORM app.only_for_worker();
  -- Before the audit log, as everywhere.
  PERFORM 1 FROM app.workspace w
    WHERE w.id = (SELECT c.workspace_id FROM app.chat_channel c WHERE c.id = channel) FOR KEY SHARE;
  SELECT c.* INTO target FROM app.chat_channel c
   WHERE c.id = channel
     AND CASE WHEN c.kind = 'direct' THEN c.id IN (SELECT app.abandoned_direct_chats())
              ELSE c.deleted_at IS NOT NULL
                AND (c.purge_started_at IS NOT NULL OR app.trash_until(c.workspace_id, c.deleted_at) <= now()) END
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF target.purge_started_at IS NULL THEN
    UPDATE app.chat_channel c SET purge_started_at = now() WHERE c.id = channel;
    RETURN true;
  END IF;
  files := ARRAY(SELECT f.id FROM app.file f WHERE f.channel_id = channel LIMIT 400);
  IF cardinality(files) > 0 THEN
    PERFORM app.delete_chat_files(files);
    RETURN true;
  END IF;
  IF app.purge_rows(ARRAY[['chat_message', 'x.channel_id = ANY ($1)']], ARRAY[channel], 2000) THEN
    RETURN true;
  END IF;
  DELETE FROM app.chat_channel c WHERE c.id = channel;
  RETURN false;
END;
$$;

-- The files of the chat as a sum of their own, without a word about channels.
ALTER TABLE app.workspace_usage ADD COLUMN chat_bytes bigint NOT NULL DEFAULT 0;
ALTER TABLE app.workspace_usage ALTER COLUMN total_bytes SET EXPRESSION AS
  (places_bytes + trash_bytes + other_bytes + chat_bytes + COALESCE(personal_bytes, 0));

-- As before, and the chat apart from what is in no place.
CREATE OR REPLACE FUNCTION app.refresh_workspace_usage(ws uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  today CONSTANT date := (now() AT TIME ZONE 'UTC')::date;
  told app.workspace_usage;
  places uuid[];
  sizes bigint[];
BEGIN
  PERFORM app.only_for_worker();
  -- Another worker is at it.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('workspace-usage:' || ws::text, 0)) THEN
    RETURN;
  END IF;
  SELECT * INTO told FROM app.workspace_usage u WHERE u.workspace_id = ws;
  IF told.calculated_at > now() - interval '1 hour' THEN
    RETURN;
  END IF;

  told.workspace_id := ws;
  told.calculated_at := now();
  SELECT count(*) FILTER (WHERE r.key IS DISTINCT FROM 'guest'), count(*) FILTER (WHERE r.key = 'guest')
    INTO told.members, told.guests
    FROM app.workspace_member m LEFT JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL
   WHERE m.workspace_id = ws AND NOT app.is_agent_account(m.user_id);
  SELECT count(*) FILTER (WHERE p.archived_at IS NULL), count(p.archived_at)
    INTO told.projects, told.archived_projects
    FROM app.project p JOIN app.place pl ON pl.id = p.id
   WHERE p.workspace_id = ws AND pl.area_id IS NULL AND NOT app.is_place_trashed(p.id);
  told.pages := (
    SELECT count(*) FROM app.page g JOIN app.place pl ON pl.id = g.place_id
     WHERE g.workspace_id = ws AND g.deleted_at IS NULL AND pl.kind = 'teamspace' AND NOT app.is_place_trashed(pl.id));

  WITH team AS MATERIALIZED (
    SELECT s.place_id, s.in_trash, sum(s.bytes)::bigint AS bytes FROM app.stored_bytes(ws) s
     WHERE s.area_id IS NULL AND s.bytes > 0 GROUP BY 1, 2
  ), chat AS (
    SELECT COALESCE(sum(v.size), 0)::bigint AS bytes FROM app.file f JOIN app.file_version v ON v.file_id = f.id
     WHERE f.workspace_id = ws AND f.channel_id IS NOT NULL)
  SELECT array_agg(t.place_id ORDER BY t.place_id) FILTER (WHERE t.place_id IS NOT NULL AND NOT t.in_trash),
         array_agg(t.bytes ORDER BY t.place_id) FILTER (WHERE t.place_id IS NOT NULL AND NOT t.in_trash),
         COALESCE(sum(t.bytes) FILTER (WHERE t.place_id IS NOT NULL AND t.in_trash), 0),
         COALESCE(sum(t.bytes) FILTER (WHERE t.place_id IS NULL), 0) - (SELECT c.bytes FROM chat c),
         (SELECT c.bytes FROM chat c)
    INTO places, sizes, told.trash_bytes, told.other_bytes, told.chat_bytes
    FROM team t;

  IF told.weekly_at IS NULL OR told.weekly_at <= now() - interval '7 days' THEN
    told.weekly_at := now();
    told.first_day := today - 30;
    told.last_day := today - 1;
    -- People are the owners of the areas, also former ones, whoever has put a file there.
    told.personal_bytes := (
      SELECT app.told_number(sum(p.bytes), count(DISTINCT p.account_id), 104857600)
        FROM (SELECT COALESCE(pe.owner_id, d.member_id) AS account_id, s.bytes
                FROM app.stored_bytes(ws) s
                JOIN app.personal pe ON pe.id = s.area_id
                LEFT JOIN app.personal_departure d ON d.area_id = pe.id
              UNION ALL
              SELECT e.account_id, e.size FROM app.personal_export e WHERE e.workspace_id = ws) p
       WHERE p.bytes > 0);
    told.agents := (
      SELECT app.told_number(count(DISTINCT t.agent_id), count(DISTINCT t.user_id) FILTER (WHERE NOT a.is_agent), 5)
        FROM app.api_token t
        JOIN app.workspace_member m ON m.workspace_id = ws AND m.user_id = t.user_id
        JOIN app.auth_user a ON a.id = t.user_id AND a.locked_at IS NULL
       WHERE app.token_is_live(t.revoked_at, t.expires_at)
         AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR EXISTS (
           SELECT 1 FROM app.place pl
            WHERE pl.id = ANY (t.project_ids) AND pl.workspace_id = ws
              AND NOT app.is_private_place(pl.id) AND NOT app.is_place_trashed(pl.id))));
    WITH work AS MATERIALIZED (
      SELECT DISTINCT w.kind, w.object_id, (w.at AT TIME ZONE 'UTC')::date AS day, w.account_id, w.by_agent, w.completes
        FROM app.team_work(ws, told.first_day::timestamp AT TIME ZONE 'UTC', today::timestamp AT TIME ZONE 'UTC') w
    ), active AS (
      SELECT app.told_number(count(DISTINCT w.account_id), count(DISTINCT w.account_id), 5) AS members FROM work w
         WHERE NOT app.is_agent_account(w.account_id)
    ), completed AS (
      -- Those that are still done.
      SELECT app.told_number(count(DISTINCT w.object_id), count(DISTINCT w.account_id), 5) AS tasks
        FROM work w JOIN app.task t ON t.id = w.object_id
        JOIN app.task_status s ON s.id = t.status_id AND s.category = 'done'
       WHERE w.completes
    ), edited AS (
      SELECT app.told_number(count(DISTINCT w.object_id), count(DISTINCT w.account_id), 5) AS pages
        FROM work w WHERE w.kind = 'page'
    ), shared AS (
      -- An object that somebody changed on a day counts once, however often they did.
      SELECT CASE WHEN count(DISTINCT c.account_id) FILTER (WHERE c.by_agent) >= 3
                   AND count(DISTINCT c.account_id) FILTER (WHERE NOT c.by_agent) >= 3
                  THEN round(count(*) FILTER (WHERE c.by_agent) * 10.0 / count(*)) * 10 END AS percent
        FROM (SELECT DISTINCT w.kind, w.object_id, w.day, w.account_id, w.by_agent FROM work w) c)
    SELECT a.members, c.tasks, e.pages, s.percent
      INTO told.active_members, told.completed_tasks, told.edited_pages, told.agent_share
      FROM active a, completed c, edited e, shared s;
  END IF;

  -- Only now, so that nobody waits for the counting. From the outside in: the rows here go with their place and their
  -- workspace, and whoever deletes one of these holds it first.
  PERFORM 1 FROM app.workspace w WHERE w.id = ws FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM app.lock_places(places);
  DELETE FROM app.workspace_usage_place u WHERE u.workspace_id = ws;
  WITH added AS (
    INSERT INTO app.workspace_usage_place (place_id, workspace_id, bytes)
      SELECT pl.id, ws, n.bytes FROM unnest(places, sizes) AS n (id, bytes) JOIN app.place pl ON pl.id = n.id
      RETURNING bytes)
  SELECT COALESCE(sum(a.bytes), 0) INTO told.places_bytes FROM added a;
  INSERT INTO app.workspace_usage AS u (
      workspace_id, calculated_at, members, guests, projects, archived_projects, pages, places_bytes, trash_bytes,
      other_bytes, chat_bytes, weekly_at, first_day, last_day, personal_bytes, agents, active_members, completed_tasks,
      edited_pages, agent_share)
    VALUES (
      told.workspace_id, told.calculated_at, told.members, told.guests, told.projects, told.archived_projects,
      told.pages, told.places_bytes, told.trash_bytes, told.other_bytes, told.chat_bytes, told.weekly_at, told.first_day,
      told.last_day, told.personal_bytes, told.agents, told.active_members, told.completed_tasks,
      told.edited_pages, told.agent_share)
    ON CONFLICT (workspace_id) DO UPDATE SET
      calculated_at = excluded.calculated_at, members = excluded.members, guests = excluded.guests,
      projects = excluded.projects, archived_projects = excluded.archived_projects, pages = excluded.pages,
      places_bytes = excluded.places_bytes, trash_bytes = excluded.trash_bytes, other_bytes = excluded.other_bytes,
      chat_bytes = excluded.chat_bytes,
      weekly_at = excluded.weekly_at, first_day = excluded.first_day, last_day = excluded.last_day,
      personal_bytes = excluded.personal_bytes, agents = excluded.agents, active_members = excluded.active_members,
      completed_tasks = excluded.completed_tasks, edited_pages = excluded.edited_pages,
      agent_share = excluded.agent_share;
END;
$$;

-- As before, and the chat.
CREATE OR REPLACE FUNCTION app.read_workspace_usage(ws uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  u app.workspace_usage;
  seen jsonb;
  seen_bytes bigint;
  deleted_bytes bigint;
BEGIN
  IF NOT app.has_workspace_permission(ws, 'usage.view')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user a JOIN app.auth_two_factor f ON f.user_id = a.id
                     WHERE a.id = app.acting_account()
                       AND a.locked_at IS NULL AND a.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'may not see the usage' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO u FROM app.workspace_usage x WHERE x.workspace_id = ws;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.place_id, 'bytes', p.bytes)) FILTER (WHERE v.id IS NOT NULL), '[]'),
         COALESCE(sum(p.bytes) FILTER (WHERE v.id IS NOT NULL), 0),
         COALESCE(sum(p.bytes) FILTER (WHERE x.place_id IS NOT NULL), 0)
    INTO seen, seen_bytes, deleted_bytes
    FROM app.workspace_usage_place p
    LEFT JOIN app.places_with_permission('project.view') v (id) ON v.id = p.place_id
    LEFT JOIN app.trashed_place x ON x.place_id = p.place_id
   WHERE p.workspace_id = ws;
  RETURN jsonb_build_object(
    'calculatedAt', to_char(u.calculated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'counts', jsonb_build_object(
      'members', u.members, 'guests', u.guests, 'projects', u.projects, 'archivedProjects', u.archived_projects,
      'pages', u.pages),
    'storage', jsonb_build_object(
      'totalBytes', u.total_bytes, 'places', seen,
      'hiddenPlacesBytes', u.places_bytes - seen_bytes - deleted_bytes,
      'trashBytes', u.trash_bytes + deleted_bytes, 'otherBytes', u.other_bytes, 'chatBytes', u.chat_bytes,
      'personalBytes', u.personal_bytes,
      'limitBytes', (SELECT l.max_bytes FROM app.workspace_storage_limit l WHERE l.workspace_id = ws)),
    'activity', jsonb_build_object(
      'calculatedAt', to_char(u.weekly_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'from', u.first_day, 'to', u.last_day, 'activeMembers', u.active_members, 'completedTasks', u.completed_tasks,
      'editedPages', u.edited_pages, 'agentShare', u.agent_share, 'agents', u.agents));
END;
$$;
