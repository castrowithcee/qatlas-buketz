-- What agents are told about how to work: a text of the workspace, of a project and of an agent. Every version stays.
-- The app hands the texts out, nothing here makes an agent follow them.

CREATE TABLE app.instructions (
  -- Either a workspace, with or without one of its projects, or an agent, which belongs to its account alone.
  workspace_id uuid    REFERENCES app.workspace (id) ON DELETE CASCADE,
  project_id   uuid,
  agent_id     uuid    REFERENCES app.agent (id) ON DELETE CASCADE,
  -- That of the object it belongs to, so there is one at most.
  id           uuid    NOT NULL PRIMARY KEY
    GENERATED ALWAYS AS (COALESCE(project_id, agent_id, workspace_id)) STORED,
  -- Plain text with line breaks and tabs. The limit is that of src/lib/instructions/text.ts.
  text         text    NOT NULL DEFAULT ''
    CHECK (char_length(text) <= 8000 AND text !~ '[\u0001-\u0008\u000b-\u001f\u007f-\u009f]'),
  -- 0: nothing was written yet.
  version      integer NOT NULL DEFAULT 0,
  CHECK (num_nonnulls(workspace_id, agent_id) = 1),
  CHECK (project_id IS NULL OR workspace_id IS NOT NULL),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX instructions_workspace_id_idx ON app.instructions (workspace_id) WHERE workspace_id IS NOT NULL;
CREATE INDEX instructions_project_id_idx ON app.instructions (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX instructions_agent_id_idx ON app.instructions (agent_id) WHERE agent_id IS NOT NULL;

CREATE TRIGGER instructions_count BEFORE UPDATE ON app.instructions
  FOR EACH ROW WHEN (OLD.text IS DISTINCT FROM NEW.text) EXECUTE FUNCTION app.count_version();

-- Every text there was, the current one included. No token writes one, so the account says who it was.
CREATE TABLE app.instructions_version (
  instructions_id uuid        NOT NULL REFERENCES app.instructions (id) ON DELETE CASCADE,
  -- The version that the text had.
  number          integer     NOT NULL CHECK (number > 0),
  text            text        NOT NULL,
  created_by      uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instructions_id, number)
);
CREATE INDEX instructions_version_created_by_idx ON app.instructions_version (created_by);

-- Definer: the runtime role has no policy to write versions.
CREATE FUNCTION app.add_instructions_version() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.instructions_version (instructions_id, number, text, created_by)
  VALUES (NEW.id, NEW.version, NEW.text, app.acting_account());
  RETURN NULL;
END;
$$;
CREATE TRIGGER instructions_changed AFTER UPDATE ON app.instructions
  FOR EACH ROW WHEN (OLD.text IS DISTINCT FROM NEW.text) EXECUTE FUNCTION app.add_instructions_version();

-- An agent keeps its row when it is deleted, also with its account. What it was told goes.
CREATE FUNCTION app.end_agent_instructions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.instructions i WHERE i.agent_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER agent_instructions_end AFTER UPDATE OF deleted_at ON app.agent
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.end_agent_instructions();

-- ------------------------------------------------------------------------------------- rights

-- Never with a token: the texts direct the agents of others. For a workspace also only with a confirmed second factor,
-- as everything in its administration.
CREATE FUNCTION app.may_change_instructions(ws uuid, project uuid, agent uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND CASE
    WHEN agent IS NOT NULL THEN EXISTS (
      SELECT 1 FROM app.agent a WHERE a.id = agent AND a.user_id = app.acting_account() AND a.deleted_at IS NULL)
    WHEN project IS NOT NULL THEN app.has_place_permission(project, 'project.manage')
    ELSE app.has_workspace_permission(ws, 'workspace_settings.manage') AND EXISTS (
      SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
       WHERE u.id = app.acting_account() AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) END
$$;

ALTER TABLE app.instructions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.instructions_version ENABLE ROW LEVEL SECURITY;

-- For everybody who sees the workspace or project. Those of an agent only for its account in person and for itself, never
-- for its other agents.
CREATE POLICY instructions_select ON app.instructions FOR SELECT
  USING (
    project_id IN (SELECT app.places_with_permission('project.view'))
    OR project_id IS NULL AND workspace_id IS NOT NULL AND app.is_workspace_member(workspace_id)
    OR agent_id IN (SELECT a.id FROM app.agent a
                     WHERE a.user_id = app.acting_account()
                       AND (app.acting_token() IS NULL
                         OR a.id = (SELECT t.agent_id FROM app.api_token t WHERE t.id = app.acting_token())))
  );
CREATE POLICY instructions_insert ON app.instructions FOR INSERT
  WITH CHECK (app.may_change_instructions(workspace_id, project_id, agent_id));
CREATE POLICY instructions_update ON app.instructions FOR UPDATE
  USING (app.may_change_instructions(workspace_id, project_id, agent_id))
  WITH CHECK (app.may_change_instructions(workspace_id, project_id, agent_id));
-- The text comes with an update alone, which is what writes the versions.
REVOKE INSERT, UPDATE, DELETE ON app.instructions FROM buketz_app;
GRANT INSERT (workspace_id, project_id, agent_id), UPDATE (text) ON app.instructions TO buketz_app;

-- They tell who wrote and when: in a project for whoever sees its history, otherwise for whoever may write, in person.
CREATE POLICY instructions_version_select ON app.instructions_version FOR SELECT
  USING (
    instructions_id IN (SELECT app.places_with_permission('project.history'))
    OR app.acting_token() IS NULL AND (
      instructions_id IN (SELECT a.id FROM app.agent a WHERE a.user_id = app.acting_account())
      OR app.has_workspace_permission(instructions_id, 'workspace_settings.manage'))
  );
REVOKE INSERT, UPDATE, DELETE ON app.instructions_version FROM buketz_app;

-- ------------------------------------------------------------------------------------- the audit log

-- Only that it changed, the versions have the text. Nothing is told of an agent, which is nobody's business but that of
-- its account.
CREATE FUNCTION app.audit_instructions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.write_audit('settings', CASE WHEN NEW.project_id IS NULL THEN 'workspace' ELSE 'project' END, false, NULL,
    CASE WHEN NEW.project_id IS NULL THEN app.audit_workspace(NEW.workspace_id)
         ELSE ARRAY[ROW(NEW.workspace_id, ARRAY[NEW.project_id], NEW.project_id, NULL,
                        (SELECT p.name FROM app.project p WHERE p.id = NEW.project_id), NULL, NULL)::app.audit_object] END,
    '{}', jsonb_build_object('instructions', app.audit_word(NULLIF(OLD.text, ''), NULLIF(NEW.text, ''))));
  RETURN NULL;
END;
$$;
CREATE TRIGGER instructions_audit AFTER UPDATE OF text ON app.instructions
  FOR EACH ROW WHEN (NEW.agent_id IS NULL AND OLD.text <> NEW.text AND app.acting_account() IS NOT NULL
                 AND pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_instructions();

REVOKE EXECUTE ON FUNCTION app.add_instructions_version(), app.end_agent_instructions(), app.audit_instructions()
  FROM PUBLIC;
