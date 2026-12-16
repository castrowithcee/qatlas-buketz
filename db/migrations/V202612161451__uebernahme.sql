-- Claims: who works on a task, as an account in person or an agent with a token, until when.
--
-- The primary key allows one claim per task. A claim holds until it expires or its claimant may no
-- longer edit the task, whatever the reason. app.claim_holds judges that at every read, so it ends
-- at once. The job claims.end then removes the row, which ends it for good, and records the change.

CREATE TABLE app.task_claim (
  task_id          uuid        NOT NULL PRIMARY KEY,
  workspace_id     uuid        NOT NULL,
  -- The claimant, from app.stamp_actor.
  created_by       uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE CASCADE,
  token_name       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX task_claim_created_by_idx ON app.task_claim (created_by);
CREATE INDEX task_claim_created_by_token_idx ON app.task_claim (created_by_token);
CREATE TRIGGER task_claim_actor BEFORE INSERT ON app.task_claim
  FOR EACH ROW EXECUTE FUNCTION app.stamp_actor();

-- The columns of a claim as arguments. Asks for the claimant what app.has_task_permission and
-- app.token_covers_project ask for the acting account and token.
CREATE FUNCTION app.claim_holds(t uuid, account uuid, token uuid, expires timestamptz) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT expires > now()
     AND EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NULL)
     AND EXISTS (
       SELECT 1
         FROM app.task_project tp
         JOIN app.project_member pm ON pm.project_id = tp.project_id AND pm.user_id = account
         JOIN app.role_permission rp ON rp.role_id = pm.role_id AND rp.permission = 'project.edit'
        WHERE tp.task_id = t
          AND (token IS NULL OR EXISTS (
            SELECT 1 FROM app.api_token a
             WHERE a.id = token AND a.user_id = account AND a.revoked_at IS NULL AND NOT a.read_only
               AND (a.workspace_ids IS NULL
                 OR tp.workspace_id = ANY (a.workspace_ids)
                 OR tp.project_id = ANY (a.project_ids))))
     )
$$;

-- Extending and releasing: the claimant, the account in person also for its agents, and whoever
-- manages a project of the task.
CREATE FUNCTION app.may_change_claim(t uuid, account uuid, token uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (account = app.acting_account()
          AND (app.acting_token() IS NULL OR token IS NOT DISTINCT FROM app.acting_token()))
      OR app.has_task_permission(t, 'project.manage')
$$;

ALTER TABLE app.task_claim ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_claim_select ON app.task_claim FOR SELECT
  USING (app.has_task_permission(task_id, 'project.view'));
CREATE POLICY task_claim_insert ON app.task_claim FOR INSERT
  WITH CHECK (app.has_task_permission(task_id, 'project.edit'));
CREATE POLICY task_claim_update ON app.task_claim FOR UPDATE
  USING (app.has_task_permission(task_id, 'project.edit')
         AND app.may_change_claim(task_id, created_by, created_by_token));
-- A claim that no longer holds makes way for the next one.
CREATE POLICY task_claim_delete ON app.task_claim FOR DELETE
  USING (app.has_task_permission(task_id, 'project.edit')
         AND (app.may_change_claim(task_id, created_by, created_by_token)
           OR NOT app.claim_holds(task_id, created_by, created_by_token, expires_at)));

-- The worker looks again when a claim expires.
CREATE FUNCTION app.schedule_claim_end() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.job (type, run_at) VALUES ('claims.end', NEW.expires_at);
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_claim_end AFTER INSERT OR UPDATE ON app.task_claim
  FOR EACH ROW EXECUTE FUNCTION app.schedule_claim_end();

-- And at once when a claimant loses the right. Only a job: removing claims here would wait for
-- their rows while the membership triggers hold the sequence of the workspace.
CREATE FUNCTION app.end_claims_soon() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.job (type)
  SELECT 'claims.end' WHERE EXISTS (
    SELECT 1 FROM app.task_claim c
     WHERE NOT app.claim_holds(c.task_id, c.created_by, c.created_by_token, c.expires_at)
  );
  RETURN NULL;
END;
$$;
CREATE TRIGGER project_member_claims AFTER DELETE ON app.project_member
  FOR EACH ROW EXECUTE FUNCTION app.end_claims_soon();
CREATE TRIGGER project_member_role_claims AFTER UPDATE ON app.project_member
  FOR EACH ROW WHEN (OLD.role_id IS DISTINCT FROM NEW.role_id)
  EXECUTE FUNCTION app.end_claims_soon();
CREATE TRIGGER task_project_claims AFTER DELETE ON app.task_project
  FOR EACH ROW EXECUTE FUNCTION app.end_claims_soon();
CREATE TRIGGER api_token_claims AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.revoked_at IS DISTINCT FROM NEW.revoked_at)
  EXECUTE FUNCTION app.end_claims_soon();
CREATE TRIGGER task_deletion_claims AFTER UPDATE ON app.task
  FOR EACH ROW WHEN (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION app.end_claims_soon();

-- For the worker, which acts for no account. Definer: removes the claims that no longer hold,
-- records their tasks in every project, and returns nothing but their number. All claims go
-- first, because nothing may wait for a lock after app.append_change.
CREATE FUNCTION app.end_lapsed_claims() RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ended uuid[];
BEGIN
  WITH gone AS (
    DELETE FROM app.task_claim c
     WHERE NOT app.claim_holds(c.task_id, c.created_by, c.created_by_token, c.expires_at)
    RETURNING c.task_id
  )
  SELECT COALESCE(array_agg(task_id), '{}') INTO ended FROM gone;
  PERFORM app.append_change(e.workspace_id, e.project_id, 'task', e.id, 'upsert', e.version, NULL)
     FROM (SELECT t.workspace_id, tp.project_id, t.id, t.version
             FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id
            WHERE t.id = ANY (ended) AND t.deleted_at IS NULL
            ORDER BY t.workspace_id, t.id, tp.project_id) e;
  RETURN cardinality(ended);
END;
$$;
