-- Comments and history of tasks, both with who acted.
--
-- The name of the token is kept with the entry: only its account sees app.api_token, and an entry
-- made by an agent must never look like one its account made in person.

INSERT INTO app.role_permission (role_id, permission)
SELECT id, 'project.history' FROM app.role
 WHERE workspace_id IS NULL AND key IN ('project_manager', 'project_editor');

CREATE TABLE app.task_comment (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  task_id          uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  token_name       text,
  body             text        NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  edited_at        timestamptz,
  deleted_at       timestamptz,
  version          integer     NOT NULL DEFAULT 1,
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  -- Deleting a comment removes its text.
  CHECK ((deleted_at IS NOT NULL) = (body = ''))
);
CREATE INDEX task_comment_task_id_idx ON app.task_comment (task_id, created_at, id);
CREATE INDEX task_comment_created_by_idx ON app.task_comment (created_by);
CREATE INDEX task_comment_created_by_token_idx ON app.task_comment (created_by_token);

CREATE TABLE app.task_history (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  -- The order of the entries; those of one change share their time.
  seq              bigint      NOT NULL GENERATED ALWAYS AS IDENTITY,
  task_id          uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  token_name       text,
  field            text        NOT NULL CHECK (field <> ''),
  old_value        jsonb,
  new_value        jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX task_history_task_id_idx ON app.task_history (task_id, seq);
CREATE INDEX task_history_created_by_idx ON app.task_history (created_by);
CREATE INDEX task_history_created_by_token_idx ON app.task_history (created_by_token);

-- Definer: a token that was restricted or revoked in the meantime still has to be named.
CREATE FUNCTION app.stamp_actor() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.created_by := app.acting_account();
  NEW.created_by_token := app.acting_token();
  NEW.token_name := (
    SELECT name FROM app.api_token
     WHERE id = NEW.created_by_token AND user_id = NEW.created_by
  );
  RETURN NEW;
END;
$$;
CREATE TRIGGER task_comment_actor BEFORE INSERT ON app.task_comment
  FOR EACH ROW EXECUTE FUNCTION app.stamp_actor();
CREATE TRIGGER task_history_actor BEFORE INSERT ON app.task_history
  FOR EACH ROW EXECUTE FUNCTION app.stamp_actor();
CREATE TRIGGER task_comment_version BEFORE UPDATE ON app.task_comment
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

ALTER TABLE app.task_comment ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_history ENABLE ROW LEVEL SECURITY;

CREATE POLICY task_comment_select ON app.task_comment FOR SELECT
  USING (app.has_task_permission(task_id, 'project.view'));
CREATE POLICY task_comment_insert ON app.task_comment FOR INSERT
  WITH CHECK (
    app.has_task_permission(task_id, 'project.comment')
    AND created_by IS NOT NULL
    AND deleted_at IS NULL
  );
-- The text changes only through whoever wrote it, be it the account in person or one of its
-- agents. Everybody else who gets this far can only delete.
CREATE POLICY task_comment_update ON app.task_comment FOR UPDATE
  USING (
    (created_by = app.acting_account() AND app.has_task_permission(task_id, 'project.comment'))
    OR app.has_task_permission(task_id, 'project.manage')
  )
  WITH CHECK (
    app.has_task_permission(task_id, 'project.comment')
    AND (deleted_at IS NOT NULL
      OR (created_by = app.acting_account()
        AND created_by_token IS NOT DISTINCT FROM app.acting_token()))
  );

-- No policy for changing or deleting: an entry stays as it is, for everybody.
CREATE POLICY task_history_select ON app.task_history FOR SELECT
  USING (app.has_task_permission(task_id, 'project.history'));
-- Whoever makes a task wait for another one needs no right to edit that other one.
CREATE POLICY task_history_insert ON app.task_history FOR INSERT
  WITH CHECK (
    created_by IS NOT NULL
    AND (app.has_task_permission(task_id, 'project.edit')
      OR (field = 'blocks' AND app.has_task_permission(task_id, 'project.view')))
  );
