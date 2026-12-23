-- The description of a task as a log of its changes, like the content of a page. What counts is
-- app.task_description_head, whose text is the current one, character for character. The log holds
-- each change as a Yjs update, and a checkpoint in app.task_description_state the whole state at one
-- revision.
--
-- A task gets its head with the first change of the description. Without one the text in app.task is
-- its revision 0. Later app.task follows: at once with a change that counts as a version of the task,
-- otherwise by a job.
--
-- The entries in app.task_version and in the history, and thereby the events of the webhooks, tell of
-- many small changes once. app.save_task_description makes them.

ALTER TABLE app.task
  -- Of the description in this row.
  ADD COLUMN description_revision         integer NOT NULL DEFAULT 0,
  -- description_revision when the current version of the task arose. Whoever names that version has
  -- read this revision or a later one. The log has to reach back to it: with more of the log deleted
  -- the task gets a new version.
  ADD COLUMN version_description_revision integer NOT NULL DEFAULT 0;

-- One row per task that was written to. Its lock orders the changes, which leaves no gap between the
-- revisions. The row of the task is locked before it.
CREATE TABLE app.task_description_head (
  task_id           uuid        NOT NULL PRIMARY KEY,
  workspace_id      uuid        NOT NULL,
  revision          integer     NOT NULL DEFAULT 0 CHECK (revision >= 0),
  text              text        NOT NULL,
  -- Revision of the last checkpoint.
  state_revision    integer     CHECK (state_revision BETWEEN 0 AND revision),
  CHECK (revision = 0 OR state_revision IS NOT NULL),
  -- Highest revision that the entries in app.task_version cover: the last one holds its text. A new
  -- task has one.
  covered_revision  integer     NOT NULL DEFAULT 0 CHECK (covered_revision BETWEEN 0 AND revision),
  -- Last change by somebody in person, not by a token.
  person_changed_at timestamptz,
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE
);

CREATE TABLE app.task_description_state (
  task_id      uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  revision     integer     NOT NULL CHECK (revision >= 0),
  -- Of the blocks, see src/lib/pages/format.
  format       integer     NOT NULL CHECK (format > 0),
  state        bytea       NOT NULL CHECK (octet_length(state) > 0),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_id, revision),
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE
);
-- Deferred, because both rows go together with their task.
ALTER TABLE app.task_description_head ADD CONSTRAINT task_description_head_state_fkey
  FOREIGN KEY (task_id, state_revision)
  REFERENCES app.task_description_state (task_id, revision) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE app.task_description_change (
  task_id          uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  revision         integer     NOT NULL CHECK (revision > 0),
  yjs_update       bytea       NOT NULL CHECK (octet_length(yjs_update) > 0),
  -- IDs of the blocks it added, changed, moved or removed.
  blocks           text[]      NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  -- Not the start of the transaction, which may have waited for the lock of the task.
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_id, revision),
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX task_description_change_created_by_idx ON app.task_description_change (created_by);
CREATE INDEX task_description_change_created_by_token_idx ON app.task_description_change (created_by_token);

-- Whether an update of a task does nothing but bring its description to a newer revision. Such a
-- text was written before and is no change of the task: version and time stay, so that nobody who
-- changes something else runs into a conflict.
CREATE FUNCTION app.only_follows_description(old_task app.task, new_task app.task) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF new_task.description_revision <= old_task.description_revision THEN
    RETURN false;
  END IF;
  old_task.description := new_task.description;
  old_task.description_revision := new_task.description_revision;
  RETURN old_task IS NOT DISTINCT FROM new_task;
END;
$$;

CREATE FUNCTION app.count_task_version() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.version := OLD.version + 1;
  NEW.version_description_revision := NEW.description_revision;
  RETURN NEW;
END;
$$;

-- An update that sets version_description_revision wants nothing but a new version, which is no change
-- of the task either. For all others task_version sets it, which fires after this one.
DROP TRIGGER task_touch ON app.task;
CREATE TRIGGER task_touch BEFORE UPDATE ON app.task
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*
    AND OLD.version_description_revision = NEW.version_description_revision
    AND NOT app.only_follows_description(OLD.*, NEW.*))
  EXECUTE FUNCTION app.touch_task();
DROP TRIGGER task_version ON app.task;
CREATE TRIGGER task_version BEFORE UPDATE ON app.task
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.* AND NOT app.only_follows_description(OLD.*, NEW.*))
  EXECUTE FUNCTION app.count_task_version();

-- Everybody who contributed to a version. Its created_by is who wrote last.
CREATE TABLE app.task_version_actor (
  task_id      uuid    NOT NULL,
  workspace_id uuid    NOT NULL,
  number       integer NOT NULL,
  -- In the order of their first change.
  position     integer NOT NULL,
  account_id   uuid    REFERENCES app.auth_user (id) ON DELETE SET NULL,
  token_id     uuid    REFERENCES app.api_token (id) ON DELETE SET NULL,
  token_name   text,
  PRIMARY KEY (task_id, number, position),
  FOREIGN KEY (task_id, number) REFERENCES app.task_version (task_id, number) ON DELETE CASCADE,
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX task_version_actor_account_id_idx ON app.task_version_actor (account_id);
CREATE INDEX task_version_actor_token_id_idx ON app.task_version_actor (token_id);
INSERT INTO app.task_version_actor (task_id, workspace_id, number, position, account_id, token_id, token_name)
SELECT v.task_id, v.workspace_id, v.number, 1, v.created_by, v.created_by_token, v.token_name
  FROM app.task_version v WHERE v.created_by IS NOT NULL;

-- app.delete_account renames the tokens of the account. The copy of the name here follows.
CREATE FUNCTION app.rename_task_version_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.task_version_actor SET token_name = NEW.name WHERE token_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_task_version_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION app.rename_task_version_token();

-- As before, with the acting account as the only actor, and the head learns up to where the versions
-- reach. Whoever changes a title calls app.save_task_description first, so that the version covers
-- nothing of others.
CREATE OR REPLACE FUNCTION app.add_task_version() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  added app.task_version;
BEGIN
  INSERT INTO app.task_version (task_id, workspace_id, number, title, description)
  SELECT NEW.id, NEW.workspace_id, COALESCE(max(v.number), 0) + 1, NEW.title, NEW.description
    FROM app.task_version v WHERE v.task_id = NEW.id
  RETURNING * INTO added;
  INSERT INTO app.task_version_actor (task_id, workspace_id, number, position, account_id, token_id, token_name)
  SELECT added.task_id, added.workspace_id, added.number, 1, added.created_by, added.created_by_token,
         added.token_name
   WHERE added.created_by IS NOT NULL;
  UPDATE app.task_description_head h SET covered_revision = NEW.description_revision
   WHERE h.task_id = NEW.id AND h.covered_revision < NEW.description_revision;
  RETURN NULL;
END;
$$;
-- A description with a new revision is in the log and gets its version from there.
DROP TRIGGER task_content_changed ON app.task;
CREATE TRIGGER task_content_changed AFTER UPDATE ON app.task
  FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title
    OR (OLD.description IS DISTINCT FROM NEW.description
      AND OLD.description_revision = NEW.description_revision))
  EXECUTE FUNCTION app.add_task_version();

-- The length of a text as JavaScript counts it, where a character above U+FFFF is two.
CREATE FUNCTION app.utf16_length(value text) RETURNS integer
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT char_length(value) + regexp_count(value, '[^\u0001-\uFFFF]') $$;

-- Makes one version of everything in the log that none covers yet, and its entry in the history unless
-- the caller writes that together with others of the same change. Both belong to who wrote last,
-- whoever acts now. Returns whether there is a new version: a text that is again what the last one
-- holds needs none, but is covered from then on.
--
-- It locks the task, then its head, and in the end the accounts and tokens that it names.
--
-- Definer and the only way to such a version, so that nobody makes up its actors. An account needs the
-- right to edit, but not the one to see the history. The worker acts for none, so that nothing stays
-- unsaved because a writer lost the right or is gone.
CREATE FUNCTION app.save_task_description(of_task uuid, tells boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  acting_account CONSTANT text := COALESCE(current_setting('buketz.acting_account', true), '');
  acting_token CONSTANT text := COALESCE(current_setting('buketz.acting_token', true), '');
  webhooks CONSTANT text := COALESCE(current_setting('buketz.webhooks', true), '');
  head record;
  saved record;
  -- Both of one length, one entry per actor.
  accounts uuid[];
  tokens uuid[];
BEGIN
  IF acting_account <> '' AND NOT app.has_task_permission(of_task, 'project.edit') THEN
    RAISE EXCEPTION 'the task cannot be edited' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Holds off a change of the title, which adds a version as well.
  PERFORM 1 FROM app.task t WHERE t.id = of_task AND t.deleted_at IS NULL FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  SELECT h.workspace_id, h.text, h.revision, h.covered_revision, t.title INTO head
    FROM app.task_description_head h JOIN app.task t ON t.id = h.task_id
   WHERE h.task_id = of_task FOR UPDATE OF h;
  IF NOT FOUND OR head.covered_revision = head.revision THEN
    RETURN false;
  END IF;
  UPDATE app.task_description_head h SET covered_revision = h.revision WHERE h.task_id = of_task;
  SELECT v.number, v.description INTO saved
    FROM app.task_version v WHERE v.task_id = of_task ORDER BY v.number DESC LIMIT 1;
  IF saved.description = head.text THEN
    RETURN false;
  END IF;

  SELECT array_agg(o.created_by ORDER BY o.began), array_agg(o.created_by_token ORDER BY o.began)
    INTO accounts, tokens
    FROM (SELECT c.created_by, c.created_by_token, min(c.revision) AS began
            FROM app.task_description_change c
           WHERE c.task_id = of_task AND c.revision > head.covered_revision
           GROUP BY c.created_by, c.created_by_token) o;
  -- In the order of app.delete_account, which could otherwise miss a name that is copied here.
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (accounts) ORDER BY u.id FOR KEY SHARE;
  PERFORM 1 FROM app.api_token a WHERE a.id = ANY (tokens) ORDER BY a.id FOR KEY SHARE;

  -- app.stamp_actor takes the actor from the settings.
  PERFORM set_config('buketz.acting_account', COALESCE(c.created_by::text, ''), true),
          set_config('buketz.acting_token', COALESCE(c.created_by_token::text, ''), true)
     FROM app.task_description_change c WHERE c.task_id = of_task AND c.revision = head.revision;
  INSERT INTO app.task_version (task_id, workspace_id, number, title, description)
  VALUES (of_task, head.workspace_id, saved.number + 1, head.title, head.text);
  INSERT INTO app.task_version_actor (task_id, workspace_id, number, position, account_id, token_id, token_name)
  SELECT of_task, head.workspace_id, saved.number + 1, o.position, o.account_id, o.token_id,
         (SELECT a.name FROM app.api_token a WHERE a.id = o.token_id)
    FROM unnest(accounts, tokens) WITH ORDINALITY o (account_id, token_id, position)
   WHERE o.account_id IS NOT NULL;
  IF tells THEN
    -- An import raises no events for what it does itself, but this was written before.
    PERFORM set_config('buketz.webhooks', '', true);
    INSERT INTO app.task_history (task_id, workspace_id, field, old_value, new_value)
    VALUES (of_task, head.workspace_id, 'description',
            jsonb_build_object('length', app.utf16_length(saved.description)),
            jsonb_build_object('length', app.utf16_length(head.text)));
    PERFORM set_config('buketz.webhooks', webhooks, true);
  END IF;
  PERFORM set_config('buketz.acting_account', acting_account, true),
          set_config('buketz.acting_token', acting_token, true);
  RETURN true;
END;
$$;

ALTER TABLE app.task_description_head ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_description_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_description_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_version_actor ENABLE ROW LEVEL SECURITY;

-- The current text is for everybody who sees the task, the subselect is subject to its policies.
CREATE POLICY task_description_head_select ON app.task_description_head FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL));
CREATE POLICY task_description_head_insert ON app.task_description_head FOR INSERT
  WITH CHECK (app.has_task_permission(task_id, 'project.edit'));
CREATE POLICY task_description_head_update ON app.task_description_head FOR UPDATE
  USING (app.has_task_permission(task_id, 'project.edit'))
  WITH CHECK (app.has_task_permission(task_id, 'project.edit'));

-- Only for those who edit, whose changes are based on it. No update and no delete policy for both.
CREATE POLICY task_description_state_select ON app.task_description_state FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_description_state.task_id
              AND (tp.project_id IN (SELECT app.places_with_permission('project.edit'))) IS TRUE));
CREATE POLICY task_description_state_insert ON app.task_description_state FOR INSERT
  WITH CHECK (app.has_task_permission(task_id, 'project.edit'));
CREATE POLICY task_description_change_select ON app.task_description_change FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_description_change.task_id
              AND (tp.project_id IN (SELECT app.places_with_permission('project.edit'))) IS TRUE));
CREATE POLICY task_description_change_insert ON app.task_description_change FOR INSERT
  WITH CHECK (
    created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND app.has_task_permission(task_id, 'project.edit')
  );

-- As for the versions. No policy for writing: only the functions above do.
CREATE POLICY task_version_actor_select ON app.task_version_actor FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_version_actor.task_id
              AND (tp.project_id IN (SELECT app.places_with_permission('project.history'))) IS TRUE));

-- For the jobs that follow and save the description, which may have to tell about a task whose last writer
-- may no longer see it. Definer: the caller names a task and nothing else, so all it can say is that
-- this task changed.
CREATE FUNCTION app.record_description_change(of_task uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_version integer;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker records this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Locked before the head of the sequence, so that it does not change in between.
  SELECT t.version INTO found_version
    FROM app.task t WHERE t.id = of_task AND t.deleted_at IS NULL FOR SHARE;
  IF FOUND THEN
    PERFORM app.append_task_change(of_task, 'task', of_task, 'upsert', found_version);
  END IF;
END;
$$;

-- Removes the changes and checkpoints that no base needs any more and that the versions cover, of at
-- most `batch` tasks. Returns how many tasks there were. As with the pages, the newest checkpoint
-- that every base reaches stays, and so does what follows it.
--
-- Whoever names the version of a task may have read any revision since version_description_revision.
-- When the rest does not reach back to that, the task gets a new version, so that they have to read
-- it again. Its revision is the one in app.task, so a task that is behind the checkpoint waits. So
-- does one in the trash, because restoring it needs the version that the trash shows.
--
-- A task that somebody works on is left for the next time. Only the sequences of the workspaces are
-- waited for, and those come last.
CREATE FUNCTION app.delete_covered_task_descriptions(batch integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Both of one length: the tasks and the checkpoint of each that stays.
  tasks uuid[];
  kept integer[];
  renewed uuid[];
BEGIN
  SELECT array_agg(d.id), array_agg(d.revision) INTO tasks, kept
    FROM (
      SELECT t.id, k.revision
        FROM app.task_description_head h
        JOIN app.task t ON t.id = h.task_id
       CROSS JOIN LATERAL (
         SELECT max(s.revision) AS revision FROM app.task_description_state s
          WHERE s.task_id = h.task_id
            AND s.revision <= LEAST(h.covered_revision,
                  -- The oldest revision that may still be a base.
                  COALESCE((SELECT min(c.revision) - 1 FROM app.task_description_change c
                             WHERE c.task_id = h.task_id
                               AND c.created_at > now() - interval '25 hours'), h.revision))) k
       WHERE EXISTS (SELECT 1 FROM app.task_description_state s
                      WHERE s.task_id = h.task_id AND s.revision < h.state_revision)
         AND EXISTS (SELECT 1 FROM app.task_description_state s
                      WHERE s.task_id = h.task_id AND s.revision < k.revision)
         AND (t.version_description_revision >= k.revision
           OR (t.description_revision >= k.revision AND t.deleted_at IS NULL))
       LIMIT batch
         FOR NO KEY UPDATE OF t SKIP LOCKED
    ) d;
  IF tasks IS NULL THEN
    RETURN 0;
  END IF;

  WITH behind AS (
    UPDATE app.task t SET version_description_revision = t.description_revision
      FROM unnest(tasks, kept) d (id, revision)
     WHERE t.id = d.id AND t.version_description_revision < d.revision
    RETURNING t.id
  )
  SELECT array_agg(b.id) INTO renewed FROM behind b;
  DELETE FROM app.task_description_change c USING unnest(tasks, kept) d (id, revision)
   WHERE c.task_id = d.id AND c.revision <= d.revision;
  DELETE FROM app.task_description_state s USING unnest(tasks, kept) d (id, revision)
   WHERE s.task_id = d.id AND s.revision < d.revision;
  PERFORM app.append_task_change(r.id, 'task', r.id, 'upsert', r.version)
     FROM (SELECT t.id, t.version FROM app.task t WHERE t.id = ANY (renewed)
            ORDER BY t.workspace_id, t.id) r;
  RETURN cardinality(tasks);
END;
$$;
