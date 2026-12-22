-- Earlier versions of the title and description of a task, each with who wrote it. A trigger on the
-- task writes them, so that no way of writing can skip it. Nothing changes a version afterwards,
-- and it goes only together with its task.

CREATE TABLE app.task_version (
  task_id          uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  number           integer     NOT NULL CHECK (number > 0),
  title            text        NOT NULL,
  description      text        NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  token_name       text,
  -- Null when nothing tells who wrote the text and when.
  created_at       timestamptz DEFAULT clock_timestamp(),
  PRIMARY KEY (task_id, number),
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX task_version_created_by_idx ON app.task_version (created_by);
CREATE INDEX task_version_created_by_token_idx ON app.task_version (created_by_token);

-- The current text of every task, also of those in the trash. The history records every change of
-- it since it exists, so its last entry about the text names the author. Without one it is unknown.
INSERT INTO app.task_version
  (task_id, workspace_id, number, title, description, created_by, created_by_token, token_name, created_at)
SELECT t.id, t.workspace_id, 1, t.title, t.description,
       h.created_by, h.created_by_token, h.token_name, h.created_at
  FROM app.task t
  LEFT JOIN LATERAL (
    SELECT created_by, created_by_token, token_name, created_at FROM app.task_history
     WHERE task_id = t.id AND field IN ('created', 'title', 'description')
     ORDER BY seq DESC
     LIMIT 1
  ) h ON true;

-- After the rows above, which must not be stamped with the migration as their author.
CREATE TRIGGER task_version_actor BEFORE INSERT ON app.task_version
  FOR EACH ROW EXECUTE FUNCTION app.stamp_actor();

-- Definer: the runtime role has no policy to write versions. The lock on the task row keeps the
-- numbers of concurrent changes apart.
CREATE FUNCTION app.add_task_version() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.task_version (task_id, workspace_id, number, title, description)
  SELECT NEW.id, NEW.workspace_id, COALESCE(max(v.number), 0) + 1, NEW.title, NEW.description
    FROM app.task_version v WHERE v.task_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_content_added AFTER INSERT ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.add_task_version();
CREATE TRIGGER task_content_changed AFTER UPDATE ON app.task
  FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title
    OR OLD.description IS DISTINCT FROM NEW.description)
  EXECUTE FUNCTION app.add_task_version();

ALTER TABLE app.task_version ENABLE ROW LEVEL SECURITY;

-- No policy for writing: a version stays as it is, for everybody.
CREATE POLICY task_version_select ON app.task_version FOR SELECT
  USING (app.has_task_permission(task_id, 'project.history'));
