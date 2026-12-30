-- Templates: the content of pages or of a board as it was when somebody saved it, with copies of its files, to begin
-- new ones with. Every member of the workspace sees them, a guest never. Whoever saves one manages the place of the
-- original, because everybody gets to see what is in it.
--
-- A template is made of parts, one for each page or board, whose ids are their own: the content names other parts of the
-- template by them. What it names outside stands there by its id alone. Another kind of template gets its kind in the
-- constraints and in the three functions about rights, and its parts can be of both kinds.
--
-- Its files lie in no place, so whatever asks a place for the right to a file does not find them, and only what sets
-- buketz.template_files gets them, as with the files of the chat.

CREATE TABLE app.template (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  kind             text        NOT NULL CHECK (kind IN ('page', 'board')),
  name             text        NOT NULL CHECK (name <> '' AND length(name) <= 200),
  description      text        NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  -- Of what the parts hold besides the content, whose format each of them tells.
  format           integer     NOT NULL CHECK (format > 0),
  -- What it was saved from, to save it anew. It may be gone or somewhere else by now.
  source_id        uuid        NOT NULL,
  with_subpages    boolean     NOT NULL,
  -- An agent may save one too.
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- When the content was taken from the original.
  saved_at         timestamptz NOT NULL DEFAULT now(),
  version          integer     NOT NULL DEFAULT 1,
  UNIQUE (id, workspace_id)
);
CREATE INDEX template_workspace_idx ON app.template (workspace_id, lower(name), id);
CREATE INDEX template_created_by_idx ON app.template (created_by);
CREATE INDEX template_created_by_token_idx ON app.template (created_by_token);

CREATE TABLE app.template_part (
  template_id       uuid    NOT NULL,
  workspace_id      uuid    NOT NULL,
  id                uuid    NOT NULL,
  kind              text    NOT NULL CHECK (kind IN ('page', 'board')),
  -- Of a page the one above it.
  parent_id         uuid,
  -- Each behind its parent and those in front of it.
  position          integer NOT NULL,
  title             text    NOT NULL,
  -- Of the content: that of pages or that of boards.
  format            integer NOT NULL,
  -- Labels, values of fields, the look of a board and the symbol.
  details           jsonb   NOT NULL,
  content           json    NOT NULL,
  symbol_image      bytea   CHECK (octet_length(symbol_image) <= 262144),
  symbol_image_type text,
  PRIMARY KEY (template_id, id),
  UNIQUE (template_id, position),
  CHECK ((symbol_image IS NULL) = (symbol_image_type IS NULL)),
  FOREIGN KEY (template_id, workspace_id) REFERENCES app.template (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (template_id, parent_id) REFERENCES app.template_part (template_id, id) ON DELETE CASCADE
);
CREATE INDEX template_part_workspace_id_idx ON app.template_part (workspace_id);

-- ------------------------------------------------------------------------------------- who may do what

-- A token needs access to all places that a template of the kind can come from: it reads what was in one of them.
CREATE FUNCTION app.sees_template(ws uuid, of_kind text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT of_kind IN ('page', 'board') AND app.is_workspace_member(ws) AND app.is_full_member(ws, app.acting_account())
     AND app.token_covers_workspace(ws, ARRAY['project', 'teamspace'])
$$;

-- And the level manage in all of them to change one for whoever saved it.
CREATE FUNCTION app.token_manages_templates(ws uuid, of_kind text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT of_kind IN ('page', 'board') AND app.token_leaves(ws, 'projects.create') AND app.token_leaves(ws, 'teamspaces.create')
$$;

CREATE FUNCTION app.may_change_template(ws uuid, of_kind text, creator uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.sees_template(ws, of_kind)
     AND ((creator IS NOT DISTINCT FROM app.acting_account() AND app.token_manages_templates(ws, of_kind))
          OR app.has_workspace_permission(ws, 'workspace_settings.manage'))
$$;

-- Whether the acting account may let everybody see what is in the original. In a personal area only its owner may.
CREATE FUNCTION app.may_save_template(ws uuid, of_kind text, source uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.sees_template(ws, of_kind) AND app.token_manages_templates(ws, of_kind)
     AND CASE of_kind
           WHEN 'page' THEN EXISTS (
             SELECT 1 FROM app.page p WHERE p.id = source AND p.workspace_id = ws AND p.deleted_at IS NULL
                AND app.has_place_permission(p.place_id, 'project.manage'))
           WHEN 'board' THEN EXISTS (
             SELECT 1 FROM app.board b WHERE b.id = source AND b.workspace_id = ws AND b.deleted_at IS NULL
                AND app.has_place_permission(b.place_id, 'project.manage'))
           ELSE false END
$$;

-- Keeps the original where it is until the end of the transaction, for whoever may save it. Otherwise its deletion could
-- end that right between two statements. Whether it is still there, the next statement tells.
CREATE FUNCTION app.hold_template_source(of_kind text, source uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF of_kind = 'page' THEN
    PERFORM 1 FROM app.page p WHERE p.id = source AND app.may_save_template(p.workspace_id, of_kind, source) FOR SHARE;
  ELSIF of_kind = 'board' THEN
    PERFORM 1 FROM app.board b WHERE b.id = source AND app.may_save_template(b.workspace_id, of_kind, source) FOR SHARE;
  END IF;
END;
$$;

ALTER TABLE app.template ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.template_part ENABLE ROW LEVEL SECURITY;

CREATE POLICY template_select ON app.template FOR SELECT USING (app.sees_template(workspace_id, kind));
CREATE POLICY template_insert ON app.template FOR INSERT
  WITH CHECK (created_by = app.acting_account() AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND app.may_save_template(workspace_id, kind, source_id));
CREATE POLICY template_update ON app.template FOR UPDATE
  USING (app.may_change_template(workspace_id, kind, created_by))
  WITH CHECK (app.may_change_template(workspace_id, kind, created_by));
CREATE POLICY template_delete ON app.template FOR DELETE
  USING (app.may_change_template(workspace_id, kind, created_by));
REVOKE UPDATE ON app.template FROM buketz_app;
GRANT UPDATE (name, description, format, saved_at) ON app.template TO buketz_app;

-- The subselects are subject to the policies of app.template.
CREATE POLICY template_part_select ON app.template_part FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.template t WHERE t.id = template_id));
CREATE POLICY template_part_insert ON app.template_part FOR INSERT
  WITH CHECK (EXISTS (
    SELECT 1 FROM app.template t
     WHERE t.id = template_id AND app.may_change_template(t.workspace_id, t.kind, t.created_by)
       AND app.may_save_template(t.workspace_id, t.kind, t.source_id)));
-- They only go with their template or through app.empty_template.
REVOKE UPDATE, DELETE ON app.template_part FROM buketz_app;

-- Not when the account that saved it goes.
CREATE TRIGGER template_version BEFORE UPDATE OF name, description, saved_at ON app.template
  FOR EACH ROW EXECUTE FUNCTION app.count_version();

-- ------------------------------------------------------------------------------------- files

ALTER TABLE app.file
  ADD COLUMN template_id uuid,
  DROP CONSTRAINT file_place_check,
  ADD CONSTRAINT file_place_check
    CHECK (num_nonnulls(project_id, teamspace_id, personal_id, base_id, channel_id, template_id) = 1),
  ADD CONSTRAINT file_template_check CHECK (template_id IS NULL OR num_nonnulls(folder_id, deleted_at) = 0),
  ADD FOREIGN KEY (template_id, workspace_id) REFERENCES app.template (id, workspace_id) ON DELETE CASCADE;
CREATE INDEX file_template_id_idx ON app.file (template_id) WHERE template_id IS NOT NULL;

-- Its version follows from this one. The subselect is subject to the policy of app.template.
CREATE POLICY file_template_select ON app.file FOR SELECT
  USING ((SELECT current_setting('buketz.template_files', true)) = 'on'
    AND template_id IS NOT NULL AND only_for IS NULL
    AND EXISTS (SELECT 1 FROM app.template t WHERE t.id = template_id));

-- As before, and the end of a file of a template is told with the template.
DROP TRIGGER file_note_purged ON app.file;
CREATE TRIGGER file_note_purged AFTER DELETE ON app.file
  FOR EACH ROW WHEN (OLD.channel_id IS NULL AND OLD.template_id IS NULL) EXECUTE FUNCTION app.note_purged();
DROP TRIGGER file_audit_purged ON app.file;
CREATE TRIGGER file_audit_purged BEFORE DELETE ON app.file
  FOR EACH ROW WHEN (OLD.channel_id IS NULL AND OLD.template_id IS NULL)
  EXECUTE FUNCTION app.audit_row('deleted', 'file', 'final');

-- Keeps a template that the acting account sees as it is until the end of the transaction, and tells its version. Null
-- when there is none. Before any of its files is locked.
CREATE FUNCTION app.hold_template(of_template uuid) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.version FROM app.template t WHERE t.id = of_template AND app.sees_template(t.workspace_id, t.kind) FOR SHARE
$$;

-- Like app.copy_file, from a place into a template or from a template into a place. The other one of the two is null.
CREATE FUNCTION app.copy_template_file(
  source uuid, source_version integer, copy uuid, to_template uuid, to_place uuid, content_key text, checksum text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
  v app.file_version;
  target app.place;
  may boolean;
BEGIN
  -- Until the end of the transaction no scan blocks the version, it finds the copy only later.
  SELECT x.* INTO f FROM app.file x WHERE x.id = source FOR SHARE;
  SELECT x.* INTO v FROM app.file_version x WHERE x.file_id = source AND x.number = source_version;
  SELECT p.* INTO target FROM app.place p WHERE p.id = to_place AND p.workspace_id = f.workspace_id;
  IF to_place IS NULL THEN
    may := app.sees_file(source) AND EXISTS (
      SELECT 1 FROM app.template t
       WHERE t.id = to_template AND t.workspace_id = f.workspace_id
         AND app.may_change_template(t.workspace_id, t.kind, t.created_by));
  ELSE
    may := to_template IS NULL AND target.id IS NOT NULL AND app.has_place_permission(to_place, 'project.edit')
      AND EXISTS (SELECT 1 FROM app.template t WHERE t.id = f.template_id AND app.sees_template(t.workspace_id, t.kind));
  END IF;
  IF may IS NOT TRUE OR v.file_id IS NULL THEN
    RAISE EXCEPTION 'may not copy the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF f.only_for IS NOT NULL OR f.version <> source_version
     OR v.scan_state NOT IN ('clean', 'unscanned') OR v.sha256 <> checksum THEN
    RAISE EXCEPTION 'not the released content of the file' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO app.file (id, workspace_id, project_id, teamspace_id, personal_id, base_id, template_id, name,
                        created_by, created_by_token)
  VALUES (copy, f.workspace_id, target.project_id, target.teamspace_id, target.personal_id, target.base_id, to_template,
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

-- Takes the parts and files out of a template that is about to get new ones. Triggers leave the contents to the worker.
CREATE FUNCTION app.empty_template(of_template uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.template t
    WHERE t.id = of_template AND app.may_change_template(t.workspace_id, t.kind, t.created_by) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'may not change the template' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- In the order in which everybody else locks files.
  PERFORM 1 FROM app.file f WHERE f.template_id = of_template ORDER BY f.id FOR UPDATE;
  DELETE FROM app.file f WHERE f.template_id = of_template;
  DELETE FROM app.template_part p WHERE p.template_id = of_template;
END;
$$;

-- As before, without the files of templates.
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
   WHERE f.only_for IS NULL AND f.deleted_at IS NULL AND f.channel_id IS NULL AND f.template_id IS NULL
     AND (ids IS NULL OR f.id = ANY (ids))
$$;

-- As before. Nobody is told of a file of a template.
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
  -- Only the message tells of it, and nobody of a file of a template.
  IF before.channel_id IS NOT NULL OR before.template_id IS NOT NULL THEN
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

-- As before, and the templates, whose files are gone by then.
CREATE OR REPLACE FUNCTION app.purge_workspace(ws uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Each of them takes many small rows along.
  most_objects CONSTANT integer := greatest(most / 5, 1);
  target      app.deleted_workspace;
  batch       uuid[];
  inner_place app.place;
BEGIN
  PERFORM app.only_for_worker();
  -- Whoever takes it back holds it too. Every statement below sees what they did.
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  SELECT * INTO target FROM app.deleted_workspace d
   WHERE d.workspace_id = ws
     AND (d.purge_started_at IS NOT NULL OR app.workspace_deletion_until(d.deleted_at) <= now());
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF target.purge_started_at IS NULL THEN
    -- Long over, although the worker looks every hour: none ran, or this is a backup from before somebody took it back.
    -- So the owners hear of it again and have a whole week, see app.purge_area. app.account_event tells when it was.
    IF app.workspace_deletion_until(target.deleted_at) < now() - interval '6 hours' THEN
      UPDATE app.deleted_workspace d
         SET deleted_at = d.deleted_at + (now() + interval '7 days' - app.workspace_deletion_until(d.deleted_at))
       WHERE d.workspace_id = ws;
      DELETE FROM app.notification n WHERE n.workspace_id = ws AND n.event = 'workspace_deleted';
      PERFORM app.tell_workspace_owners(ws, 'workspace_deleted');
      RETURN false;
    END IF;
    UPDATE app.deleted_workspace d SET purge_started_at = now() WHERE d.workspace_id = ws;
    PERFORM app.purge_workspace_jobs(ws);
    -- For app.purge_workspace_tokens, when the places are gone.
    INSERT INTO app.purged (id, workspace_id) SELECT pl.id, ws FROM app.place pl WHERE pl.workspace_id = ws
      ON CONFLICT DO NOTHING;
    WITH gone AS (
      DELETE FROM app.public_base b WHERE b.workspace_id = ws RETURNING b.id, b.table_id
    ), noted AS (
      DELETE FROM app.public_base_change c USING gone WHERE c.table_id = gone.table_id
    )
    DELETE FROM app.public_base_ended e USING gone WHERE e.id = gone.id;
    RETURN true;
  END IF;

  IF target.emptied_at IS NOT NULL THEN
    -- Nothing hangs on these.
    IF app.purge_rows(ARRAY[
         ['audit_item', 'x.workspace_id = ANY ($1)'],
         ['audit_entry', 'x.workspace_id = ANY ($1)'],
         ['change', 'x.workspace_id = ANY ($1)'],
         ['search_word', 'x.workspace_id = ANY ($1)'],
         ['purged', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most * 10) THEN
      RETURN true;
    END IF;
    DELETE FROM app.workspace w WHERE w.id = ws;
    INSERT INTO app.account_event (workspace_id, action) VALUES (ws, 'workspace_purged');
    RETURN false;
  END IF;

  -- Imports, so that none that still runs adds anything.
  batch := ARRAY(
    SELECT i.id FROM app.place pl JOIN app.base_import i ON i.base_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT i.id FROM app.place pl JOIN app.page_import i ON i.place_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT i.id FROM app.place pl JOIN app.task_import i ON i.project_id = pl.id WHERE pl.workspace_id = ws);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['base_import_link', 'x.import_id = ANY ($1)'],
      ['base_import_item', 'x.import_id = ANY ($1)'],
      ['page_import_item', 'x.import_id = ANY ($1)'],
      ['task_import_item', 'x.import_id = ANY ($1)'],
      ['base_import', 'x.id = ANY ($1)'],
      ['page_import', 'x.id = ANY ($1)'],
      ['task_import', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(
    SELECT a.id FROM app.place pl JOIN app.automation a ON a.place_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT w.id FROM app.place pl JOIN app.webhook w ON pl.id IN (w.project_id, w.base_id) WHERE pl.workspace_id = ws);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['automation_run', 'x.automation_id = ANY ($1)'],
      ['webhook_delivery', 'x.webhook_id = ANY ($1)'],
      ['automation', 'x.id = ANY ($1)'],
      ['webhook', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(SELECT l.id FROM app.base_history_line l WHERE l.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['base_undo_entry', 'x.undo_id IN (SELECT u.id FROM app.base_undo u WHERE u.line_id = ANY ($1))'],
      ['base_history_part', 'x.line_id = ANY ($1)'],
      ['base_history_change', 'x.line_id = ANY ($1)'],
      ['base_history_line', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(
    SELECT e.id FROM app.place pl
      JOIN app.base_table_with_trash t ON t.base_id = pl.id
      JOIN app.base_entry_with_trash e ON e.table_id = t.id
     WHERE pl.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['base_entry_link_with_trash', 'x.entry_id = ANY ($1)'],
         ['base_entry_link_with_trash', 'x.target_entry_id = ANY ($1)'],
         ['base_comment', 'x.entry_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.base_entry_with_trash e WHERE e.id = ANY (batch);
      DELETE FROM app.search_waiting_entry s WHERE s.entry_id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT t.id FROM app.task t WHERE t.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['task_history', 'x.task_id = ANY ($1)'],
         ['task_version_actor', 'x.task_id = ANY ($1)'],
         ['task_version', 'x.task_id = ANY ($1)'],
         ['task_description_change', 'x.task_id = ANY ($1)'],
         ['task_comment', 'x.task_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.task t WHERE t.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  IF EXISTS (SELECT 1 FROM app.page p WHERE p.workspace_id = ws) THEN
    PERFORM app.lock_page_tree(ws);
    -- Those without a page below, so that every call finds some.
    batch := ARRAY(
      SELECT p.id FROM app.page p
       WHERE p.workspace_id = ws AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = p.id) LIMIT most_objects);
    IF NOT app.purge_rows(ARRAY[
         ['page_change', 'x.page_id = ANY ($1)'],
         ['page_version_actor', 'x.page_id = ANY ($1)'],
         -- The page needs the one that has its title.
         ['page_version', 'x.page_id = ANY ($1) AND x.number <> (SELECT p.title_version FROM app.page p WHERE p.id = x.page_id)']],
         batch, most) THEN
      DELETE FROM app.page p WHERE p.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT b.id FROM app.board b WHERE b.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['board_change', 'x.board_id = ANY ($1)'],
         ['board_version_actor', 'x.board_id = ANY ($1)'],
         ['board_version', 'x.board_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.board b WHERE b.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT f.id FROM app.file f WHERE f.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['file_version', 'x.file_id = ANY ($1) AND x.number <> (SELECT f.version FROM app.file f WHERE f.id = x.file_id)']],
         batch, most) THEN
      DELETE FROM app.file f WHERE f.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT t.id FROM app.template t WHERE t.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[['template_part', 'x.template_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.template t WHERE t.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT c.id FROM app.chat_channel c WHERE c.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['chat_message', 'x.channel_id = ANY ($1)'],
         ['chat_channel_member', 'x.channel_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.chat_channel c WHERE c.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  -- What is in a personal area before the area.
  SELECT pl.* INTO inner_place FROM app.place pl WHERE pl.workspace_id = ws ORDER BY pl.kind = 'personal', pl.id LIMIT 1;
  IF FOUND THEN
    IF NOT app.purge_rows(ARRAY[
         ['base_app_version', 'x.app_id IN (SELECT a.id FROM app.base_app a WHERE a.base_id = ANY ($1))'],
         ['base_import_origin', 'x.base_id = ANY ($1)'],
         ['page_import_origin', 'x.place_id = ANY ($1)']], ARRAY[inner_place.id], most) THEN
      EXECUTE format('DELETE FROM app.%I x WHERE x.id = $1', inner_place.kind) USING inner_place.id;
    END IF;
    RETURN true;
  END IF;

  IF app.purge_rows(ARRAY[
       ['file_upload', 'x.workspace_id = ANY ($1)'],
       ['link_preview', 'x.workspace_id = ANY ($1)'],
       ['search_entry', 'x.workspace_id = ANY ($1)'],
       ['search_trash_entry', 'x.workspace_id = ANY ($1)'],
       ['notification', 'x.workspace_id = ANY ($1)'],
       ['inspection_event', 'x.workspace_id = ANY ($1)'],
       ['inspection', 'x.workspace_id = ANY ($1)'],
       ['invitation', 'x.workspace_id = ANY ($1)'],
       ['file_finding', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most)
     OR app.purge_rows(ARRAY[['workspace_member', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most_objects) THEN
    RETURN true;
  END IF;

  PERFORM app.purge_workspace_tokens(ws);
  -- Again, for what arose meanwhile.
  PERFORM app.purge_workspace_jobs(ws);
  -- Where app.remove_unused_words is. It starts over.
  UPDATE app.search_word_round r SET workspace_id = DEFAULT, word = DEFAULT WHERE r.workspace_id = ws;
  UPDATE app.deleted_workspace d SET emptied_at = now() WHERE d.workspace_id = ws;
  RETURN true;
END;
$$;

-- ------------------------------------------------------------------------------------- the audit log

-- A template lies in no place, so whoever may read the log sees its name, as they see the template. Of the description and
-- the content only that they changed.
CREATE FUNCTION app.audit_template() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its    CONSTANT app.template := COALESCE(NEW, OLD);
  told   CONSTANT app.audit_object[] :=
    ARRAY[ROW(its.workspace_id, NULL, its.id, NULL, its.name, NULL, NULL)::app.audit_object];
  before jsonb;
  after  jsonb;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    before := CASE WHEN OLD.name <> NEW.name THEN jsonb_build_object('name', OLD.name) ELSE '{}' END;
    after := jsonb_strip_nulls(jsonb_build_object(
      'name', CASE WHEN OLD.name <> NEW.name THEN NEW.name END,
      'description', app.audit_word(NULLIF(OLD.description, ''), NULLIF(NEW.description, '')),
      'content', CASE WHEN OLD.saved_at <> NEW.saved_at THEN 'changed' END));
  ELSIF TG_OP = 'INSERT' THEN
    after := jsonb_build_object('name', NEW.name);
  ELSE
    before := jsonb_build_object('name', OLD.name);
  END IF;
  IF app.acting_account() IS NOT NULL AND before IS DISTINCT FROM after THEN
    PERFORM app.write_audit('settings', 'template', false, NULL, told, before, after);
  END IF;
  IF TG_OP = 'DELETE' THEN
    PERFORM app.end_audit_titles(told);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.audit_template() FROM PUBLIC;
CREATE TRIGGER template_audit AFTER INSERT OR DELETE ON app.template
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_template();
CREATE TRIGGER template_audit_changed AFTER UPDATE OF name, description, saved_at ON app.template
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_template();
