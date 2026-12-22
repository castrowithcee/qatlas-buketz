-- Import of tasks: the import itself with what was uploaded, and where the imported tasks and
-- comments come from.
--
-- An import belongs to whoever uploaded it, the account in person or one of its tokens, and nobody
-- else sees it. It is only reached with project.edit in its project. What has not been executed
-- until expires_at, the worker deletes with everything uploaded.

CREATE TABLE app.task_import (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id     uuid        NOT NULL,
  project_id       uuid        NOT NULL,
  -- Cascade instead of SET NULL: without its token the import would pass to the account in person.
  created_by       uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE CASCADE,
  source           text        NOT NULL CHECK (source <> ''),
  format_version   integer     NOT NULL,
  -- previewing and executing: the worker is at it. failed: it gave up, error_code says why.
  status           text        NOT NULL DEFAULT 'uploaded' CHECK (status IN (
    'uploaded', 'previewing', 'previewed', 'executing', 'executed', 'failed')),
  error_code       text,
  -- What was decided about the values of the source (src/lib/import/mapping.ts), NULL until then. A
  -- value without a decision goes to what has the same name.
  mapping          jsonb,
  -- Totals of the preview over all tasks, only while the preview is complete and counts.
  summary          jsonb,
  task_count       integer     NOT NULL,
  comment_count    integer     NOT NULL,
  version          integer     NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz DEFAULT now() + interval '7 days',
  UNIQUE (id, workspace_id),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  CHECK (error_code IS NULL OR status = 'failed'),
  CHECK (expires_at IS NOT NULL OR status IN ('executing', 'executed'))
);
CREATE INDEX task_import_list_idx ON app.task_import (project_id, created_by, created_at DESC, id DESC);
CREATE INDEX task_import_created_by_idx ON app.task_import (created_by);
CREATE INDEX task_import_created_by_token_idx ON app.task_import (created_by_token);
CREATE INDEX task_import_expires_at_idx ON app.task_import (expires_at);

CREATE TRIGGER task_import_version BEFORE UPDATE ON app.task_import
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- One row per uploaded task, so that preview and execution go through a large import in parts.
CREATE TABLE app.task_import_item (
  import_id    uuid    NOT NULL,
  workspace_id uuid    NOT NULL,
  -- From 1, in the order of the upload.
  number       integer NOT NULL,
  -- The task as uploaded, checked against the format (src/lib/import/format.ts).
  data         jsonb   NOT NULL,
  -- The preview of this task, NULL until it is made. It only counts while the import is previewed.
  outcome      text CHECK (outcome IN ('new', 'same', 'different', 'trashed', 'invalid')),
  -- What differs, which values cannot be mapped and what is wrong.
  result       jsonb,
  PRIMARY KEY (import_id, number),
  FOREIGN KEY (import_id, workspace_id) REFERENCES app.task_import (id, workspace_id) ON DELETE CASCADE
);

-- Where an imported task or comment comes from. It counts within one project: the same source
-- imported into another project makes tasks of its own there.
--
-- The entry of a task hangs on its assignment to the project. It goes with it when the task leaves
-- the project or is deleted for good, and stays while the task is in the trash.
CREATE TABLE app.task_origin (
  workspace_id uuid NOT NULL,
  project_id   uuid NOT NULL,
  source       text NOT NULL CHECK (source <> ''),
  kind         text NOT NULL GENERATED ALWAYS AS (
    CASE WHEN comment_id IS NULL THEN 'task' ELSE 'comment' END) STORED,
  -- The id in the source.
  origin_id    text NOT NULL CHECK (origin_id <> ''),
  task_id      uuid NOT NULL,
  -- Only for a comment, task_id names its task then.
  comment_id   uuid REFERENCES app.task_comment (id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, source, kind, origin_id),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (task_id, project_id) REFERENCES app.task_project (task_id, project_id) ON DELETE CASCADE
);
CREATE INDEX task_origin_task_id_idx ON app.task_origin (task_id, project_id);
CREATE INDEX task_origin_comment_id_idx ON app.task_origin (comment_id) WHERE comment_id IS NOT NULL;

ALTER TABLE app.task_import ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_import_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_origin ENABLE ROW LEVEL SECURITY;

CREATE POLICY task_import_select ON app.task_import FOR SELECT
  USING (created_by = (SELECT app.acting_account())
         AND created_by_token IS NOT DISTINCT FROM (SELECT app.acting_token())
         AND project_id IN (SELECT app.places_with_permission('project.edit')));
CREATE POLICY task_import_insert ON app.task_import FOR INSERT
  WITH CHECK (created_by = app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND app.has_project_permission(project_id, 'project.edit'));
CREATE POLICY task_import_update ON app.task_import FOR UPDATE
  USING (created_by = app.acting_account()
         AND created_by_token IS NOT DISTINCT FROM app.acting_token()
         AND app.has_project_permission(project_id, 'project.edit'))
  WITH CHECK (created_by = app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND app.has_project_permission(project_id, 'project.edit'));
CREATE POLICY task_import_delete ON app.task_import FOR DELETE
  USING (created_by = app.acting_account()
         AND created_by_token IS NOT DISTINCT FROM app.acting_token()
         AND app.has_project_permission(project_id, 'project.edit'));
-- The worker acts for no account when it cleans up. All it reaches are imports whose time is over.
CREATE POLICY task_import_expired_select ON app.task_import FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL AND expires_at <= now());
CREATE POLICY task_import_expired_delete ON app.task_import FOR DELETE
  USING (app.acting_account() IS NULL AND expires_at <= now());

-- The subselects are subject to the policies of app.task_import. No delete policy: the rows go with
-- their import.
CREATE POLICY task_import_item_select ON app.task_import_item FOR SELECT
  USING (import_id IN (SELECT i.id FROM app.task_import i));
CREATE POLICY task_import_item_insert ON app.task_import_item FOR INSERT
  WITH CHECK (import_id IN (SELECT i.id FROM app.task_import i));
CREATE POLICY task_import_item_update ON app.task_import_item FOR UPDATE
  USING (import_id IN (SELECT i.id FROM app.task_import i))
  WITH CHECK (import_id IN (SELECT i.id FROM app.task_import i));

-- For everybody who sees the project. The entry of a task in the trash tells that there is one, which
-- only those may know who can open the trash there.
CREATE POLICY task_origin_select ON app.task_origin FOR SELECT
  USING (project_id IN (SELECT app.places_with_permission('project.view'))
         AND (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
           OR project_id IN (SELECT app.places_with_permission('project.edit'))));
-- No update and no delete policy: an entry changes with nothing and goes with what it names.
CREATE POLICY task_origin_insert ON app.task_origin FOR INSERT
  WITH CHECK (
    app.has_project_permission(project_id, 'project.edit')
    AND app.has_task_permission(task_id, 'project.edit')
    AND (comment_id IS NULL
      OR EXISTS (SELECT 1 FROM app.task_comment c
                  WHERE c.id = comment_id AND c.task_id = task_origin.task_id))
  );

-- The dependencies or parents that can be followed from the given tasks, for the search for cycles
-- of an import. Definer: the way may lead through hidden and deleted tasks. Whatever is not one of
-- the given tasks, or is not visible itself, comes as a number without meaning outside the result.
-- hidden: whether the acting account does not see the next task.
CREATE FUNCTION app.task_links_from(tasks uuid[], dependencies boolean)
  RETURNS TABLE (task text, next text, hidden boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE given (id) AS MATERIALIZED (
    SELECT t.id FROM app.task t
     WHERE t.id = ANY (tasks) AND t.deleted_at IS NULL AND EXISTS (
       SELECT 1 FROM app.task_project tp
        WHERE tp.task_id = t.id
          AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE)
  ), reached (id) AS (
    SELECT id FROM given
    UNION
    SELECT l.id FROM reached r CROSS JOIN LATERAL (
      SELECT d.blocker_id AS id FROM app.task_dependency d WHERE dependencies AND d.task_id = r.id
      UNION ALL
      SELECT h.parent_id FROM app.task_parent h WHERE NOT dependencies AND h.task_id = r.id) l
  ), node AS MATERIALIZED (
    SELECT r.id, COALESCE(g.id::text, (row_number() OVER (ORDER BY r.id))::text) AS name,
           NOT EXISTS (
             SELECT 1 FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id
              WHERE t.id = r.id AND t.deleted_at IS NULL
                AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE
           ) AS hidden
      FROM reached r LEFT JOIN given g ON g.id = r.id
  ), link (task_id, next_id) AS (
    SELECT d.task_id, d.blocker_id FROM app.task_dependency d JOIN node n ON n.id = d.task_id
     WHERE dependencies
    UNION ALL
    SELECT h.task_id, h.parent_id FROM app.task_parent h JOIN node n ON n.id = h.task_id
     WHERE NOT dependencies
  )
  SELECT a.name, b.name, b.hidden
    FROM link l JOIN node a ON a.id = l.task_id JOIN node b ON b.id = l.next_id
$$;
