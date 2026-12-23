-- The description of a task as a log of its changes, like the content of a page. What counts is
-- app.task_description_head, whose text is the current one, character for character. The log holds
-- each change as a Yjs update, and a checkpoint in app.task_description_state the whole state at one
-- revision.
--
-- A task gets its head with the first change of the description. Without one the text in app.task is
-- its revision 0. Later app.task follows: at once with a change that counts as a version of the task,
-- otherwise by a job.

ALTER TABLE app.task
  -- Of the description in this row.
  ADD COLUMN description_revision         integer NOT NULL DEFAULT 0,
  -- description_revision when the current version of the task arose. Whoever names that version has
  -- read this revision or a later one. The log has to reach back to it: to delete more of the log,
  -- give the task a new version first.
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
  -- Highest revision that an entry in app.task_version covers. A new task has one.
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

DROP TRIGGER task_touch ON app.task;
CREATE TRIGGER task_touch BEFORE UPDATE ON app.task
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.* AND NOT app.only_follows_description(OLD.*, NEW.*))
  EXECUTE FUNCTION app.touch_task();
DROP TRIGGER task_version ON app.task;
CREATE TRIGGER task_version BEFORE UPDATE ON app.task
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.* AND NOT app.only_follows_description(OLD.*, NEW.*))
  EXECUTE FUNCTION app.count_task_version();

-- As before, and the head learns up to where the versions reach.
CREATE OR REPLACE FUNCTION app.add_task_version() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.task_version (task_id, workspace_id, number, title, description)
  SELECT NEW.id, NEW.workspace_id, COALESCE(max(v.number), 0) + 1, NEW.title, NEW.description
    FROM app.task_version v WHERE v.task_id = NEW.id;
  UPDATE app.task_description_head h SET covered_revision = NEW.description_revision
   WHERE h.task_id = NEW.id AND h.covered_revision < NEW.description_revision;
  RETURN NULL;
END;
$$;
DROP TRIGGER task_content_changed ON app.task;
CREATE TRIGGER task_content_changed AFTER UPDATE ON app.task
  FOR EACH ROW WHEN ((OLD.title IS DISTINCT FROM NEW.title
    OR OLD.description IS DISTINCT FROM NEW.description)
    AND NOT app.only_follows_description(OLD.*, NEW.*))
  EXECUTE FUNCTION app.add_task_version();

ALTER TABLE app.task_description_head ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_description_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_description_change ENABLE ROW LEVEL SECURITY;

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

-- For the job that follows the description, which may have to tell about a task whose last writer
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
