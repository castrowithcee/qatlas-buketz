-- Templates of whole projects and teamspaces. They have one part of their own kind, which holds what belongs to the
-- place itself, and one for each task, page and board. See V202612300401 for the rest.

ALTER TABLE app.template
  DROP CONSTRAINT template_kind_check,
  ADD CONSTRAINT template_kind_check CHECK (kind IN ('page', 'board', 'project', 'teamspace')),
  -- What was not to be saved. Saving it anew leaves out the same. Always empty for a page or a board.
  ADD COLUMN leaves_out text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT template_leaves_out_check CHECK (
    leaves_out <@ ARRAY['tasks', 'pages', 'boards', 'files']
    AND (kind IN ('project', 'teamspace') OR leaves_out = '{}'));
ALTER TABLE app.template_part
  DROP CONSTRAINT template_part_kind_check,
  ADD CONSTRAINT template_part_kind_check CHECK (kind IN ('page', 'board', 'task', 'project', 'teamspace'));

-- As before. One of a project or teamspace can only come from there, so a token needs no access to the other places.
CREATE OR REPLACE FUNCTION app.sees_template(ws uuid, of_kind text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
           WHEN of_kind IN ('page', 'board') THEN app.token_covers_workspace(ws, ARRAY['project', 'teamspace'])
           WHEN of_kind IN ('project', 'teamspace') THEN app.token_covers_workspace(ws, ARRAY[of_kind])
           ELSE false END
     AND app.is_workspace_member(ws) AND app.is_full_member(ws, app.acting_account())
$$;
CREATE OR REPLACE FUNCTION app.token_manages_templates(ws uuid, of_kind text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
           WHEN of_kind IN ('page', 'board') THEN app.token_leaves(ws, 'projects.create') AND app.token_leaves(ws, 'teamspaces.create')
           WHEN of_kind = 'project' THEN app.token_leaves(ws, 'projects.create')
           WHEN of_kind = 'teamspace' THEN app.token_leaves(ws, 'teamspaces.create')
           ELSE false END
$$;
CREATE OR REPLACE FUNCTION app.may_save_template(ws uuid, of_kind text, source uuid) RETURNS boolean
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
           WHEN 'project' THEN EXISTS (
             SELECT 1 FROM app.project p WHERE p.id = source AND p.workspace_id = ws
                AND app.has_place_permission(p.id, 'project.manage'))
           WHEN 'teamspace' THEN EXISTS (
             SELECT 1 FROM app.teamspace t WHERE t.id = source AND t.workspace_id = ws
                AND app.has_place_permission(t.id, 'project.manage'))
           ELSE false END
$$;

-- As before. Places have no trash, so only their end has to wait.
CREATE OR REPLACE FUNCTION app.hold_template_source(of_kind text, source uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF of_kind = 'page' THEN
    PERFORM 1 FROM app.page p WHERE p.id = source AND app.may_save_template(p.workspace_id, of_kind, source) FOR SHARE;
  ELSIF of_kind = 'board' THEN
    PERFORM 1 FROM app.board b WHERE b.id = source AND app.may_save_template(b.workspace_id, of_kind, source) FOR SHARE;
  ELSIF of_kind = 'project' THEN
    PERFORM 1 FROM app.project p WHERE p.id = source AND app.may_save_template(p.workspace_id, of_kind, source) FOR KEY SHARE;
  ELSIF of_kind = 'teamspace' THEN
    PERFORM 1 FROM app.teamspace t WHERE t.id = source AND app.may_save_template(t.workspace_id, of_kind, source) FOR KEY SHARE;
  END IF;
END;
$$;

-- ------------------------------------------------------------------------------------- files of a place to come

-- Copies of files are written in front of the transaction that creates the place for them. Until then they belong to
-- the workspace alone, for whoever may create places there.
ALTER TABLE app.file_upload
  DROP CONSTRAINT file_upload_place_check,
  ADD CONSTRAINT file_upload_place_check
    CHECK (num_nonnulls(project_id, teamspace_id, personal_id, base_id, channel_id) <= 1);
ALTER POLICY file_upload_insert ON app.file_upload
  WITH CHECK (
    (app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id, base_id), 'project.edit')
     OR (num_nonnulls(project_id, teamspace_id, personal_id, base_id, channel_id, file_id) = 0
         AND (app.has_workspace_permission(workspace_id, 'projects.create')
              OR app.has_workspace_permission(workspace_id, 'teamspaces.create'))))
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND (file_id IS NULL OR EXISTS (
      SELECT 1 FROM app.file f
       WHERE f.id = file_upload.file_id AND app.has_place_permission(f.place_id, 'project.edit')))
  );

-- ------------------------------------------------------------------------------------- large ones

-- The creation of a project or teamspace that takes longer than a request may. The worker does it in one transaction,
-- which also ends this row, so that a second attempt creates nothing twice. Only whoever asked for it sees it.
CREATE TABLE app.template_use (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id     uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Without a foreign key: whether the template is still there, the worker finds out.
  template_id      uuid        NOT NULL,
  kind             text        NOT NULL CHECK (kind IN ('project', 'teamspace')),
  name             text        NOT NULL,
  -- Cascade instead of SET NULL: without its token it would pass to the account in person. An agent may ask too.
  created_by       uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE CASCADE,
  status           text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  -- Why it failed.
  reason           text,
  -- What was made.
  result           jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  CHECK ((status = 'pending') = (finished_at IS NULL)),
  CHECK ((status = 'failed') = (reason IS NOT NULL)),
  CHECK ((status = 'done') = (result IS NOT NULL))
);
CREATE INDEX template_use_workspace_id_idx ON app.template_use (workspace_id);
CREATE INDEX template_use_created_by_idx ON app.template_use (created_by);
CREATE INDEX template_use_created_by_token_idx ON app.template_use (created_by_token);

ALTER TABLE app.template_use ENABLE ROW LEVEL SECURITY;
CREATE POLICY template_use_select ON app.template_use FOR SELECT
  USING (created_by = (SELECT app.acting_account())
         AND created_by_token IS NOT DISTINCT FROM (SELECT app.acting_token())
         AND app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id));
CREATE POLICY template_use_insert ON app.template_use FOR INSERT
  WITH CHECK (created_by = app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND app.has_workspace_permission(workspace_id,
                CASE kind WHEN 'project' THEN 'projects.create' ELSE 'teamspaces.create' END));
CREATE POLICY template_use_update ON app.template_use FOR UPDATE
  USING (created_by = app.acting_account() AND created_by_token IS NOT DISTINCT FROM app.acting_token())
  WITH CHECK (created_by = app.acting_account() AND created_by_token IS NOT DISTINCT FROM app.acting_token());
REVOKE UPDATE, DELETE ON app.template_use FROM buketz_app;
GRANT UPDATE (status, reason, result, finished_at) ON app.template_use TO buketz_app;

-- Ends what no job works on any more, because the worker stopped in its last attempt or the token has ended, and
-- forgets what ended a week ago.
CREATE FUNCTION app.clean_template_uses() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  UPDATE app.template_use u SET status = 'failed', reason = 'internal', finished_at = now()
   WHERE u.status = 'pending'
     AND NOT EXISTS (SELECT 1 FROM app.job j
                      WHERE j.type = 'templates.use' AND j.status IN ('queued', 'running')
                        AND j.payload ->> 'useId' = u.id::text);
  DELETE FROM app.template_use u WHERE u.finished_at < now() - interval '7 days';
END;
$$;
