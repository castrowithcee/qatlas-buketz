-- Templates of whole bases. They have one part of their own kind, with the tables, their fields and views and what else
-- everybody shares in the base, and below it the draft of each app and on demand the entries of each table in parts of
-- some hundred. See V202612300401 for the rest.

ALTER TABLE app.template
  DROP CONSTRAINT template_kind_check,
  ADD CONSTRAINT template_kind_check CHECK (kind IN ('page', 'board', 'project', 'teamspace', 'base')),
  -- Whether the entries of a base came along. Saving it anew does the same.
  ADD COLUMN with_entries boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT template_with_entries_check CHECK (NOT with_entries OR kind = 'base');
ALTER TABLE app.template_part
  DROP CONSTRAINT template_part_kind_check,
  ADD CONSTRAINT template_part_kind_check CHECK (kind IN ('page', 'board', 'task', 'project', 'teamspace', 'base', 'base_app', 'base_entries'));

-- As before. One of a base can only come from there, so a token needs access to bases alone.
CREATE OR REPLACE FUNCTION app.sees_template(ws uuid, of_kind text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
           WHEN of_kind IN ('page', 'board') THEN app.token_covers_workspace(ws, ARRAY['project', 'teamspace'])
           WHEN of_kind IN ('project', 'teamspace', 'base') THEN app.token_covers_workspace(ws, ARRAY[of_kind])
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
           WHEN of_kind = 'base' THEN app.token_leaves(ws, 'bases.create')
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
           WHEN 'base' THEN EXISTS (
             SELECT 1 FROM app.base b WHERE b.id = source AND b.workspace_id = ws
                AND app.has_place_permission(b.id, 'project.manage'))
           ELSE false END
$$;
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
  ELSIF of_kind = 'base' THEN
    PERFORM 1 FROM app.base b WHERE b.id = source AND app.may_save_template(b.workspace_id, of_kind, source) FOR KEY SHARE;
  END IF;
END;
$$;

-- An entry can have files of any place, whose copies everybody gets who sees the template. So a token also needs access to
-- all projects and teamspaces.
CREATE POLICY template_with_entries ON app.template AS RESTRICTIVE
  USING (NOT with_entries OR app.token_covers_workspace(workspace_id, ARRAY['project', 'teamspace']));

-- What a draft of an app holds back from others only those who manage its base know. A template tells it to everybody who
-- sees that, but to a token only with the level that it takes in the base.
CREATE POLICY template_part_apps ON app.template_part AS RESTRICTIVE FOR SELECT
  USING (kind <> 'base_app' OR app.token_manages_templates(workspace_id, 'base'));

-- As before, and for a base to come, also one in the personal area.
ALTER POLICY file_upload_insert ON app.file_upload
  WITH CHECK (
    (app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id, base_id), 'project.edit')
     OR (num_nonnulls(project_id, teamspace_id, personal_id, base_id, channel_id, file_id) = 0
         AND (app.has_workspace_permission(workspace_id, 'projects.create')
              OR app.has_workspace_permission(workspace_id, 'teamspaces.create')
              OR app.has_workspace_permission(workspace_id, 'bases.create')
              OR app.may_create_own(workspace_id, 'base'))))
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND (file_id IS NULL OR EXISTS (
      SELECT 1 FROM app.file f
       WHERE f.id = file_upload.file_id AND app.has_place_permission(f.place_id, 'project.edit')))
  );

-- A base can also be made in the personal area of whoever asks for it.
ALTER TABLE app.template_use
  DROP CONSTRAINT template_use_kind_check,
  ADD CONSTRAINT template_use_kind_check CHECK (kind IN ('project', 'teamspace', 'base')),
  ADD COLUMN personal boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT template_use_personal_check CHECK (NOT personal OR kind = 'base');
ALTER POLICY template_use_insert ON app.template_use
  WITH CHECK (created_by = app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND CASE WHEN personal THEN app.may_create_own(workspace_id, kind)
                       ELSE app.has_workspace_permission(workspace_id,
                         CASE kind WHEN 'project' THEN 'projects.create' WHEN 'teamspace' THEN 'teamspaces.create'
                                   ELSE 'bases.create' END) END);
