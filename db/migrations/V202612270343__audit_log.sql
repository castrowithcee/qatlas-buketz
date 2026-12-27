-- The audit log of a workspace: who did what to its contents, where and when. Only the triggers and functions of the
-- database write it, so that no way around the operations of the app is missing.
--
-- It is shown as lines. A line holds what the same actor does in the same way at the same place with less than ten
-- minutes in between, see app.write_audit. What happened is never changed: every statement adds an entry with its objects,
-- and a line is what has the same line_id. So nobody waits for somebody else who adds to the same line.
--
-- Accounts, tokens, rules, places and objects are ids without foreign keys: whoever reads the log finds their names, or
-- that they are gone. Only the title of an object is kept, and that it is gone.

CREATE TABLE app.audit_entry (
  id            bigint      NOT NULL GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  line_id       uuid        NOT NULL,
  -- What a line has in common, as a hash. By it the next entry finds the line that it goes on with.
  line_key      uuid        NOT NULL,
  -- Those that begin a line are the list of lines. Of two at the same time the one with the lower id counts.
  starts_line   boolean     NOT NULL,
  workspace_id  uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  action        text        NOT NULL CHECK (action IN (
    'deleted', 'restored', 'moved', 'exported', 'shared', 'members', 'roles', 'groups', 'access', 'tokens', 'settings')),
  -- Null for what concerns the workspace itself. Never a personal area or a place in one.
  place_id      uuid,
  -- public: somebody without an account through a public app. system: the worker.
  actor         text        NOT NULL CHECK (actor IN ('person', 'token', 'automation', 'public', 'system')),
  account_id    uuid,
  token_id      uuid,
  automation_id uuid,
  channel       text        NOT NULL CHECK (channel IN ('app', 'api')),
  -- Why the system did it: its time in the trash was over, or nothing uses it.
  reason        text        CHECK (reason IN ('trash_expired', 'unused')),
  object_kind   text        NOT NULL,
  -- Cannot be restored.
  is_final      boolean     NOT NULL,
  -- How many rows of app.audit_item it has.
  objects       integer     NOT NULL,
  at            timestamptz NOT NULL,
  CHECK ((actor IN ('person', 'token', 'automation')) = (account_id IS NOT NULL)),
  CHECK (actor <> 'token' OR token_id IS NOT NULL),
  CHECK ((actor = 'automation') = (automation_id IS NOT NULL)),
  CHECK (actor = 'system' OR reason IS NULL)
);
CREATE INDEX audit_entry_key_idx ON app.audit_entry (line_key, at);
-- With all that a line sums up.
CREATE INDEX audit_entry_line_idx ON app.audit_entry (line_id, id) INCLUDE (at, object_kind, is_final, objects);
CREATE INDEX audit_entry_age_idx ON app.audit_entry (workspace_id, at, id);

CREATE TABLE app.audit_item (
  id              bigint  NOT NULL GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id        bigint  NOT NULL REFERENCES app.audit_entry (id) ON DELETE CASCADE,
  -- As in its entry.
  workspace_id    uuid    NOT NULL,
  place_id        uuid,
  -- The other projects of a task. Whoever sees one of all these places sees the title.
  other_place_ids uuid[]  CHECK (cardinality(other_place_ids) > 0),
  -- Of a version its file, of a comment the comment itself.
  object_id       uuid    NOT NULL,
  -- Of a version of a file.
  number          integer,
  -- As it was then. Of a comment that of its task or entry. Null without one.
  title           text,
  -- As it is searched. Kept, because a search may have to compare every title.
  search_title    text    GENERATED ALWAYS AS (lower(normalize(title, NFC))) STORED,
  -- What the title is of: the task or entry of a comment, otherwise the object.
  title_id        uuid    NOT NULL,
  -- That is deleted for good, see app.end_audit_titles.
  is_gone         boolean NOT NULL DEFAULT false,
  -- How much is in a place or a table. None of that is listed.
  contents        integer
);
CREATE INDEX audit_item_entry_idx ON app.audit_item (entry_id, id);
CREATE INDEX audit_item_workspace_idx ON app.audit_item (workspace_id, id);

-- Restored tasks and files, whose place is only certain at the end of the transaction. Empty after it.
CREATE TABLE app.audit_restored (
  id          bigint NOT NULL GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  object_kind text   NOT NULL,
  ids         uuid[] NOT NULL
);

-- Goes into the id of a line. Without it, whoever knows the id of a place could try whether a line that hides its
-- place is about that one.
CREATE TABLE app.audit_salt (salt uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO app.audit_salt DEFAULT VALUES;

-- No policies: the functions that read decide what somebody sees.
ALTER TABLE app.audit_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.audit_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.audit_restored ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.audit_salt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.audit_entry, app.audit_item, app.audit_restored, app.audit_salt FROM buketz_app;
REVOKE ALL ON SEQUENCE app.audit_entry_id_seq, app.audit_item_id_seq, app.audit_restored_id_seq FROM buketz_app;

-- What a source tells of an object. place_ids: all places that it is at, also those that nobody may learn of. Null for
-- what concerns the workspace itself. title_id: null when the title is that of the object.
CREATE TYPE app.audit_object AS (
  workspace_id uuid, place_ids uuid[], object_id uuid, number integer, title text, contents integer, title_id uuid
);

-- The one way into the log: adds what a statement did. Leaves out
--   personal areas and the places in them, and what is nowhere else, without a trace
--   what goes with a place that is being deleted for good, which has told of all of it
--   workspaces that are being deleted for good
CREATE FUNCTION app.write_audit(of_action text, of_kind text, final boolean, of_reason text, objects app.audit_object[])
  RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  account    CONSTANT uuid := app.acting_account();
  token      CONSTANT uuid := app.acting_token();
  automation CONSTANT uuid := CASE WHEN account IS NOT NULL THEN
                                NULLIF(current_setting('buketz.automation', true), '')::uuid END;
  -- A place that is deleted makes a line of its own, apart from what is deleted in it.
  is_place   CONSTANT boolean := of_kind IN ('project', 'teamspace', 'base');
  who        CONSTANT text := CASE WHEN automation IS NOT NULL THEN 'automation'
                                   WHEN account IS NOT NULL AND token IS NOT NULL THEN 'token'
                                   WHEN account IS NOT NULL THEN 'person'
                                   WHEN app.acts_without_account() THEN 'public'
                                   ELSE 'system' END;
  why        CONSTANT text := CASE who WHEN 'system' THEN of_reason END;
  moment     CONSTANT timestamptz := clock_timestamp();
  told       uuid[];
  ending     uuid[];
BEGIN
  IF cardinality(objects) = 0 THEN
    RETURN;
  END IF;
  told := ARRAY(
    SELECT pl.id FROM app.place pl
     WHERE pl.id IN (SELECT p.id FROM unnest(objects) o CROSS JOIN LATERAL unnest(o.place_ids) p (id))
       AND pl.kind <> 'personal' AND pl.area_id IS NULL
       -- Gone when it takes everything along at once.
       AND EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = pl.workspace_id)
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d
                        WHERE d.workspace_id = pl.workspace_id AND d.purge_started_at IS NOT NULL));
  ending := ARRAY(SELECT x.place_id FROM app.trashed_place x WHERE x.place_id = ANY (told) AND x.purge_started_at IS NOT NULL);

  WITH object AS MATERIALIZED (
    SELECT o.workspace_id, o.object_id, o.number, o.title, COALESCE(o.title_id, o.object_id) AS title_id, o.contents,
           o.n, o.place_ids IS NULL AS is_general,
           ARRAY(SELECT p.id FROM unnest(o.place_ids) p (id)
                  WHERE p.id = ANY (told) AND (p.id <> ALL (ending) OR p.id = o.object_id)) AS places
      FROM unnest(objects) WITH ORDINALITY o (workspace_id, place_ids, object_id, number, title, contents, title_id, n)
  ), frequent AS MATERIALIZED (
    SELECT p.id, count(*) AS objects FROM object o CROSS JOIN LATERAL unnest(o.places) p (id) GROUP BY p.id
  ), placed AS MATERIALIZED (
    -- Of several projects the one that most of the tasks are in, so that a tree of them makes one line.
    SELECT o.*, (SELECT f.id FROM frequent f WHERE f.id = ANY (o.places) ORDER BY f.objects DESC, f.id LIMIT 1) AS place_id
      FROM object o WHERE o.is_general OR cardinality(o.places) > 0
  ), entry AS (
    INSERT INTO app.audit_entry
      (line_id, line_key, starts_line, workspace_id, action, place_id, actor, account_id, token_id, automation_id,
       channel, reason, object_kind, is_final, objects, at)
    SELECT COALESCE(before.line_id,
             -- Two transactions that begin a line at the same time do not see each other, so both get the same id by the
             -- time. The line before it ended ten minutes ago, hence with an earlier number.
             md5(concat_ws(' ', (SELECT s.salt FROM app.audit_salt s), k.key,
                           floor(extract(epoch FROM moment) / 600)))::uuid),
           k.key, before.line_id IS NULL, g.workspace_id, of_action, g.place_id, who, account, token, automation,
           CASE WHEN token IS NULL THEN 'app' ELSE 'api' END, why, of_kind, final, g.objects, moment
      FROM (SELECT p.workspace_id, p.place_id, count(*) AS objects FROM placed p GROUP BY p.workspace_id, p.place_id) g
     CROSS JOIN LATERAL (
       SELECT md5(jsonb_build_array(g.workspace_id, of_action, g.place_id, is_place, who, account, token,
                                    automation, why)::text)::uuid AS key) k
      LEFT JOIN LATERAL (
       SELECT e.line_id FROM app.audit_entry e
        WHERE e.line_key = k.key AND e.at > moment - interval '10 minutes'
        ORDER BY e.at DESC, e.id DESC LIMIT 1) before ON true
    RETURNING id, workspace_id, place_id
  )
  INSERT INTO app.audit_item
    (entry_id, workspace_id, place_id, other_place_ids, object_id, number, title, title_id, contents)
  SELECT e.id, p.workspace_id, p.place_id, NULLIF(array_remove(p.places, p.place_id), '{}'), p.object_id, p.number,
         left(p.title, 200), p.title_id, p.contents
    FROM placed p JOIN entry e ON e.workspace_id = p.workspace_id AND e.place_id IS NOT DISTINCT FROM p.place_id
   ORDER BY p.n;
END;
$$;

-- These are deleted for good: from now on only owners see their titles. Leaves out what is in a personal area alone by
-- now, so that its end there does not show.
CREATE FUNCTION app.end_audit_titles(objects app.audit_object[]) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
  UPDATE app.audit_item i SET is_gone = true
   WHERE NOT i.is_gone AND i.title_id = ANY (ARRAY(
     SELECT o.object_id FROM unnest(objects) o
      WHERE NOT COALESCE((SELECT bool_and(app.is_private_place(p.id)) FROM unnest(o.place_ids) p (id)), false)
        AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d
                         WHERE d.workspace_id = o.workspace_id AND d.purge_started_at IS NOT NULL)))
$$;
REVOKE EXECUTE ON FUNCTION app.write_audit(text, text, boolean, text, app.audit_object[]),
  app.end_audit_titles(app.audit_object[]) FROM PUBLIC;

-- As before, and takes the log along.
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
