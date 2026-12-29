-- A person changes what a token of their own may do. Its secret stays, and every call asks anew, so the change counts from
-- the next one on. A token changes neither itself nor another one, and a revoked one stays as it is.

-- For the form: a change from an older state is refused.
ALTER TABLE app.api_token ADD COLUMN version integer NOT NULL DEFAULT 1;
CREATE TRIGGER api_token_version BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.label, OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal,
     OLD.request_limit, OLD.change_limit, OLD.concurrency_limit)
    IS DISTINCT FROM (NEW.label, NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal,
     NEW.request_limit, NEW.change_limit, NEW.concurrency_limit)
  )
  EXECUTE FUNCTION app.count_version();

-- The secret, the account and the agent of a token are fixed for the app.
REVOKE UPDATE ON app.api_token FROM buketz_app;
GRANT UPDATE (label, read_only, workspace_ids, project_ids, excludes_personal, request_limit, change_limit,
  concurrency_limit, last_used_at, revoked_at) ON app.api_token TO buketz_app;

-- As before, but a revoked token does not change any more.
ALTER POLICY api_token_update ON app.api_token
  USING (user_id = app.acting_account() AND app.acting_token() IS NULL AND revoked_at IS NULL);

-- As before for what is being deleted for good, which the worker takes off, acting for no account. And the account itself
-- changes its valid tokens.
CREATE OR REPLACE FUNCTION app.api_token_keep_restriction() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  limits CONSTANT text[] := '{workspace_ids,project_ids}';
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    IF app.acting_account() = OLD.user_id AND app.acting_token() IS NULL
       AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NULL
       AND (NEW.id, NEW.user_id, NEW.agent_id, NEW.token_hash, NEW.prefix)
           = (OLD.id, OLD.user_id, OLD.agent_id, OLD.token_hash, OLD.prefix) THEN
      RETURN NEW;
    END IF;
  ELSIF to_jsonb(NEW) - limits = to_jsonb(OLD) - limits
     AND NEW.workspace_ids <@ OLD.workspace_ids AND NEW.project_ids <@ OLD.project_ids
     AND NOT EXISTS (
       SELECT 1 FROM unnest(OLD.workspace_ids) o (id)
        WHERE o.id <> ALL (NEW.workspace_ids) AND NOT EXISTS (
          SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = o.id AND d.purge_started_at IS NOT NULL))
     AND NOT EXISTS (
       SELECT 1 FROM unnest(OLD.project_ids) o (id)
        WHERE o.id <> ALL (NEW.project_ids) AND NOT EXISTS (
          SELECT 1 FROM app.purged g JOIN app.deleted_workspace d ON d.workspace_id = g.workspace_id
           WHERE g.id = o.id AND d.purge_started_at IS NOT NULL)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'the restriction of a token cannot change' USING ERRCODE = 'check_violation';
END;
$$;

-- ------------------------------------------------------------------------------------- what ends with a right

-- As before, also when the token may no longer edit the task.
DROP TRIGGER api_token_claims ON app.api_token;
CREATE TRIGGER api_token_claims AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.revoked_at, OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal)
    IS DISTINCT FROM (NEW.revoked_at, NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal)
  )
  EXECUTE FUNCTION app.end_claims_soon();

-- As before, also when the token reaches something else.
DROP TRIGGER api_token_revocation_notify ON app.api_token;
CREATE TRIGGER api_token_revocation_notify AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.revoked_at, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal)
    IS DISTINCT FROM (NEW.revoked_at, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal)
  )
  EXECUTE FUNCTION app.notify_streams('user_id');

-- What a single token lost or got while its account still has it. Only that token sees the entry: nothing changed for the
-- person and the other tokens.
ALTER TABLE app.change ADD COLUMN token_id uuid;
ALTER TABLE app.change DROP CONSTRAINT change_check;
ALTER TABLE app.change ADD CONSTRAINT change_check CHECK (
  CASE WHEN token_id IS NOT NULL THEN account_id IS NULL AND kind IN ('access_lost', 'access_gained')
       WHEN kind IN ('access_lost', 'access_gained') THEN account_id IS NOT NULL
       WHEN object_type = 'workspace_view' THEN account_id IS NOT NULL
       ELSE account_id IS NULL
            OR object_type IN ('saved_view', 'project_list_view', 'base_view', 'file', 'task_attachment', 'task')
       END);

-- As before, and with the entries for a single token.
ALTER POLICY change_select ON app.change
  USING (
    CASE
      WHEN token_id IS NOT NULL THEN token_id = (SELECT app.acting_token())
      WHEN object_type IN ('chat_channel', 'chat_channel_member') THEN
        (SELECT app.acting_token()) IS NULL
        AND CASE WHEN kind = 'access_lost' THEN account_id = (SELECT app.acting_account())
                 ELSE COALESCE(account_id = (SELECT app.acting_account()), true)
                      AND object_id IN (SELECT app.readable_chat_channels()) END
      WHEN kind = 'access_lost' THEN
        account_id = (SELECT app.acting_account())
        AND CASE WHEN project_id IS NULL THEN app.token_reaches_workspace(workspace_id)
                 ELSE app.token_covers_project(project_id) END
      WHEN account_id <> (SELECT app.acting_account()) THEN false
      WHEN object_type = 'task' AND account_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND (kind = 'delete' OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = object_id))
      WHEN object_type = 'task_attachment' AND kind = 'upsert' THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND NOT app.is_unreached_attachment(object_id)
      WHEN object_type = 'workspace_view' THEN
        app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
      WHEN object_type = 'project_list_view' THEN
        app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
        AND (kind <> 'upsert' OR account_id IS NOT NULL
             OR object_id IN (SELECT v.id FROM app.project_list_view v WHERE v.shared))
      WHEN object_type = 'saved_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.saved_view v WHERE v.shared)
      WHEN object_type = 'base_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.base_view v WHERE v.shared)
      WHEN object_type = 'base_app_draft' THEN
        project_id IN (SELECT app.places_with_permission('project.manage'))
      WHEN project_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
      WHEN object_type = 'workspace_member' AND object_id <> (SELECT app.acting_account()) THEN
        app.has_workspace_permission(workspace_id, 'members.manage')
      WHEN object_type = 'group' THEN
        object_id IN (SELECT app.visible_groups())
        OR app.has_workspace_permission(workspace_id, 'groups.manage')
      WHEN object_type = 'role' THEN
        object_id IN (SELECT app.visible_roles())
        OR app.has_workspace_permission(workspace_id, 'roles.manage')
      ELSE app.is_workspace_member(workspace_id)
    END);

-- One entry for a workspace that the token lost or got, otherwise one for each such place in it. All numbers of a
-- workspace are taken at once, and the workspaces always in the same order.
CREATE FUNCTION app.record_token_access() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  WITH reach AS MATERIALIZED (
    SELECT m.workspace_id,
           OLD.workspace_ids IS NULL OR m.workspace_id = ANY (OLD.workspace_ids) OR EXISTS (
             SELECT 1 FROM app.place pl
              WHERE pl.id = ANY (OLD.project_ids) AND pl.workspace_id = m.workspace_id) AS had,
           NEW.workspace_ids IS NULL OR m.workspace_id = ANY (NEW.workspace_ids) OR EXISTS (
             SELECT 1 FROM app.place pl
              WHERE pl.id = ANY (NEW.project_ids) AND pl.workspace_id = m.workspace_id) AS has
      FROM app.workspace_member m
     WHERE m.user_id = NEW.user_id
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = m.workspace_id)
  ), spot AS MATERIALIZED (
    SELECT pl.id, pl.workspace_id, pl.kind,
           (OLD.workspace_ids IS NULL OR pl.workspace_id = ANY (OLD.workspace_ids) OR pl.id = ANY (OLD.project_ids))
             AND NOT (OLD.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)) AS had,
           (NEW.workspace_ids IS NULL OR pl.workspace_id = ANY (NEW.workspace_ids) OR pl.id = ANY (NEW.project_ids))
             AND NOT (NEW.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)) AS has
      FROM app.place pl
     WHERE pl.id IN (SELECT a.place_id FROM app.account_places(NEW.user_id, 'project.view') a)
  ), told AS MATERIALIZED (
    SELECT r.workspace_id, NULL::uuid AS place_id, 'workspace' AS type, r.workspace_id AS object_id, r.had
      FROM reach r WHERE r.had <> r.has
    UNION ALL
    SELECT s.workspace_id, s.id, s.kind, s.id, s.had
      FROM spot s JOIN reach r ON r.workspace_id = s.workspace_id AND r.had AND r.has
     WHERE s.had <> s.has
  ), head AS (
    INSERT INTO app.change_head AS h (workspace_id, last_seq)
      SELECT t.workspace_id, count(*) FROM told t GROUP BY t.workspace_id ORDER BY t.workspace_id
    ON CONFLICT (workspace_id) DO UPDATE SET last_seq = h.last_seq + excluded.last_seq
    RETURNING h.workspace_id, h.last_seq
  )
  INSERT INTO app.change (workspace_id, seq, project_id, object_type, object_id, kind, token_id)
    SELECT t.workspace_id,
           head.last_seq + 1 - row_number() OVER (PARTITION BY t.workspace_id ORDER BY t.object_id DESC),
           t.place_id, t.type, t.object_id, CASE WHEN t.had THEN 'access_lost' ELSE 'access_gained' END, NEW.id
      FROM told t JOIN head ON head.workspace_id = t.workspace_id;
  RETURN NULL;
END;
$$;
-- Triggers of one event run in name order. This one is the last, as it locks the sequences of the workspaces.
CREATE TRIGGER api_token_scope_access AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    app.acting_account() IS NOT NULL AND NEW.revoked_at IS NULL
    AND (OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal)
        IS DISTINCT FROM (NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal)
  )
  EXECUTE FUNCTION app.record_token_access();

-- ------------------------------------------------------------------------------------- the audit log

-- Each workspace hears of the change of what the token reaches there, see app.audit_token. One where that stays the same
-- hears nothing: it would tell that the token reaches more. For the same reason a workspace that is lost or added gets
-- what it gets of a token that is revoked or created.
CREATE FUNCTION app.audit_token_scope() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  reached record;
BEGIN
  FOR reached IN
    SELECT COALESCE(o.workspace_id, n.workspace_id) AS workspace_id,
           CASE WHEN o.workspace_id IS NOT NULL THEN
             jsonb_build_object('readOnly', OLD.read_only, 'places', to_jsonb(o.places)) END AS old_scope,
           CASE WHEN n.workspace_id IS NOT NULL THEN
             jsonb_build_object('readOnly', NEW.read_only, 'places', to_jsonb(n.places)) END AS new_scope,
           NULLIF(ARRAY(SELECT DISTINCT p.id FROM unnest(o.places || n.places) p (id)), '{}') AS places
      FROM app.audit_token_reach(OLD) o
      FULL JOIN app.audit_token_reach(NEW) n ON n.workspace_id = o.workspace_id
     ORDER BY 1
  LOOP
    CONTINUE WHEN reached.old_scope IS NOT DISTINCT FROM reached.new_scope;
    PERFORM app.write_audit('tokens', 'token', false, NULL,
      ARRAY[ROW(reached.workspace_id, NULL, NEW.id, NULL, NEW.name, NULL, NULL)::app.audit_object],
      reached.old_scope, reached.new_scope, NULL, app.audit_holder(NEW.user_id, NULL, NULL));
    UPDATE app.audit_item i SET other_place_ids = reached.places
     WHERE i.entry_id = currval('app.audit_entry_id_seq') AND reached.places IS NOT NULL;
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_audit_scope AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    app.acting_account() IS NOT NULL AND NEW.revoked_at IS NULL
    AND (OLD.read_only, OLD.workspace_ids, OLD.project_ids)
        IS DISTINCT FROM (NEW.read_only, NEW.workspace_ids, NEW.project_ids)
  )
  EXECUTE FUNCTION app.audit_token_scope();

REVOKE EXECUTE ON FUNCTION app.record_token_access(), app.audit_token_scope() FROM PUBLIC;
