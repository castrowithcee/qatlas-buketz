-- What the audit log hears of the agents of a workspace, and how it tells them apart from people.

-- As before (V202612270733), and the membership of an agent is the agent itself: created or deleted, not a guest who
-- joins or leaves.

CREATE FUNCTION app.audit_agent_name(account uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT jsonb_build_object('name', u.name) FROM app.auth_user u WHERE u.id = account $$;

CREATE OR REPLACE FUNCTION app.audit_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its    CONSTANT app.workspace_member := COALESCE(NEW, OLD);
  joins  boolean := false;
BEGIN
  IF app.acting_account() IS NULL THEN
    joins := TG_OP = 'INSERT' AND EXISTS (
      SELECT 1 FROM app.invitation i JOIN app.auth_user u ON u.email = i.email
       WHERE u.id = its.user_id AND i.workspace_id = its.workspace_id);
    IF NOT joins THEN
      RETURN NULL;
    END IF;
  END IF;
  -- The holders of a role that is deleted get another one, which its own line tells.
  IF app.audit_closed(its.workspace_id)
     OR TG_OP = 'UPDATE' AND NOT EXISTS (SELECT 1 FROM app.role r WHERE r.id = OLD.role_id) THEN
    RETURN NULL;
  END IF;
  IF joins THEN
    PERFORM set_config('buketz.acting_account', its.user_id::text, true);
  END IF;
  IF app.is_agent_account(its.user_id) THEN
    PERFORM app.write_audit('members', 'agent', false, NULL,
      ARRAY[ROW(its.workspace_id, NULL, its.user_id, NULL, NULL, NULL, NULL)::app.audit_object],
      CASE WHEN TG_OP = 'DELETE' THEN app.audit_agent_name(its.user_id) END,
      CASE WHEN TG_OP = 'INSERT' THEN app.audit_agent_name(its.user_id) END,
      NULL, app.audit_holder(its.user_id, NULL, NULL));
    RETURN NULL;
  END IF;
  PERFORM app.write_audit('members', 'member', false, NULL,
    ARRAY[ROW(its.workspace_id, NULL, its.user_id, NULL, NULL, NULL, NULL)::app.audit_object],
    CASE WHEN TG_OP <> 'INSERT' THEN jsonb_build_object('role', app.audit_role(OLD.role_id)) END,
    CASE WHEN TG_OP <> 'DELETE' THEN jsonb_build_object('role', app.audit_role(NEW.role_id)) END,
    NULL, app.audit_holder(its.user_id, NULL, NULL));
  IF joins THEN
    PERFORM set_config('buketz.acting_account', '', true);
  END IF;
  RETURN NULL;
END;
$$;

-- Its name and who is responsible for it. That the latter has left the workspace follows from a membership.
CREATE FUNCTION app.audit_agent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  before jsonb := '{}';
  after  jsonb := '{}';
BEGIN
  IF app.acting_account() IS NULL OR app.audit_closed(NEW.workspace_id) THEN
    RETURN NULL;
  END IF;
  IF OLD.name <> NEW.name THEN
    before := jsonb_build_object('name', OLD.name);
    after := jsonb_build_object('name', NEW.name);
  END IF;
  IF OLD.responsible_id IS DISTINCT FROM NEW.responsible_id THEN
    before := before || jsonb_build_object('person', OLD.responsible_id);
    after := after || jsonb_build_object('person', NEW.responsible_id);
  END IF;
  PERFORM app.write_audit('members', 'agent', false, NULL,
    ARRAY[ROW(NEW.workspace_id, NULL, NEW.user_id, NULL, NULL, NULL, NULL)::app.audit_object],
    before, after, NULL, app.audit_holder(NEW.user_id, NULL, NULL));
  RETURN NULL;
END;
$$;
CREATE TRIGGER agent_audit AFTER UPDATE OF name, responsible_id ON app.agent
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND OLD.workspace_id IS NOT NULL AND NEW.deleted_at IS NULL
    AND (OLD.name, OLD.responsible_id) IS DISTINCT FROM (NEW.name, NEW.responsible_id))
  EXECUTE FUNCTION app.audit_agent();

-- Whether everybody who edits a task of the project can choose the agent.
CREATE FUNCTION app.audit_project_agent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its CONSTANT app.project_agent := COALESCE(NEW, OLD);
BEGIN
  IF app.acting_account() IS NULL OR app.audit_closed(its.workspace_id) THEN
    RETURN NULL;
  END IF;
  PERFORM app.write_audit('access', 'project', false, NULL,
    ARRAY[ROW(its.workspace_id, ARRAY[its.project_id], its.project_id, NULL,
              (SELECT p.name FROM app.project p WHERE p.id = its.project_id), NULL, NULL)::app.audit_object],
    CASE WHEN TG_OP = 'DELETE' THEN '{"offered": true}'::jsonb END,
    CASE WHEN TG_OP = 'INSERT' THEN '{"offered": true}'::jsonb END,
    NULL, app.audit_holder(its.account_id, NULL, NULL));
  RETURN NULL;
END;
$$;
CREATE TRIGGER project_agent_audit AFTER INSERT OR DELETE ON app.project_agent
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_project_agent();

-- The instructions of an agent of the workspace are its settings. Those of an agent of a person stay its account's alone.
CREATE FUNCTION app.audit_agent_instructions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.agent;
BEGIN
  SELECT * INTO target FROM app.agent a WHERE a.id = NEW.agent_id AND a.workspace_id IS NOT NULL;
  IF FOUND THEN
    PERFORM app.write_audit('settings', 'agent', false, NULL,
      ARRAY[ROW(target.workspace_id, NULL, target.user_id, NULL, target.name, NULL, NULL)::app.audit_object],
      '{}', jsonb_build_object('instructions', app.audit_word(NULLIF(OLD.text, ''), NULLIF(NEW.text, ''))));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER instructions_audit_agent AFTER UPDATE OF text ON app.instructions
  FOR EACH ROW WHEN (NEW.agent_id IS NOT NULL AND OLD.text <> NEW.text AND app.acting_account() IS NOT NULL
                 AND pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_agent_instructions();

-- ------------------------------------------------------------------------------------- reading

-- As before (V202612290458).
CREATE OR REPLACE FUNCTION app.audit_actor(e app.audit_entry, is_owner boolean, places uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
BEGIN
  RETURN (SELECT jsonb_build_object(
    'type', e.actor,
    'account', CASE WHEN e.account_id IS NOT NULL THEN COALESCE((
      SELECT jsonb_build_object('id', u.id, 'name', u.name, 'deleted', u.deleted_at IS NOT NULL)
             || CASE WHEN u.is_agent THEN '{"workspaceAgent": true}'::jsonb ELSE '{}' END
        FROM app.auth_user u WHERE u.id = e.account_id),
      jsonb_build_object('id', e.account_id, 'name', 'Gelöschtes Konto', 'deleted', true)) END,
    'token', CASE WHEN e.token_id IS NOT NULL THEN COALESCE((
      SELECT jsonb_build_object('id', t.id, 'name', COALESCE(e.token_name, t.name), 'deleted', u.deleted_at IS NOT NULL)
        FROM app.api_token t JOIN app.auth_user u ON u.id = t.user_id WHERE t.id = e.token_id),
      jsonb_build_object('id', e.token_id, 'name', 'Gelöschtes Token', 'deleted', true)) END,
    'automation', CASE WHEN e.automation_id IS NOT NULL THEN jsonb_build_object('id', (
      SELECT a.id FROM app.automation a
       WHERE a.id = e.automation_id AND app.audit_shows(is_owner, places, a.place_id, NULL, false))) END));
END;
$$;

-- As before (V202612270733).
CREATE OR REPLACE FUNCTION app.audit_subject_of(i app.audit_item) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
BEGIN
  IF i.subject_account_id IS NOT NULL THEN
    RETURN COALESCE((
      SELECT jsonb_build_object('type', 'account', 'id', u.id, 'name', u.name, 'deleted', u.deleted_at IS NOT NULL)
             || CASE WHEN u.is_agent THEN '{"workspaceAgent": true}'::jsonb ELSE '{}' END
        FROM app.auth_user u WHERE u.id = i.subject_account_id),
      jsonb_build_object('type', 'account', 'id', i.subject_account_id, 'name', 'Gelöschtes Konto', 'deleted', true));
  ELSIF i.subject_group_id IS NOT NULL THEN
    RETURN jsonb_build_object('type', 'group', 'id', i.subject_group_id, 'name', i.subject_name,
      'deleted', NOT EXISTS (SELECT 1 FROM app.account_group g WHERE g.id = i.subject_group_id));
  ELSIF i.address IS NOT NULL THEN
    RETURN jsonb_build_object('type', 'invitation', 'id', NULL, 'deleted', false, 'name',
      CASE WHEN app.acting_token() IS NULL AND app.has_workspace_permission(i.workspace_id, 'members.manage')
           THEN i.address END);
  END IF;
  RETURN NULL;
END;
$$;

-- As before (V202612290504).
CREATE OR REPLACE FUNCTION app.read_audit_filters(ws uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  reader record;
BEGIN
  IF NOT app.may_read_audit(ws) THEN
    RAISE EXCEPTION 'may not read the audit log' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO reader FROM app.audit_reader(ws);
  RETURN (
    WITH actors AS MATERIALIZED (
      SELECT DISTINCT e.account_id, e.token_id FROM app.audit_entry e
       WHERE e.workspace_id = ws AND e.starts_line AND e.account_id IS NOT NULL
         AND (app.acting_token() IS NULL OR e.object_kind <> 'chat_channel')),
    accounts AS (
      SELECT a.account_id AS id, COALESCE(u.name, 'Gelöschtes Konto') AS name, COALESCE(u.is_agent, false) AS agent
        FROM (SELECT DISTINCT account_id FROM actors) a LEFT JOIN app.auth_user u ON u.id = a.account_id)
    SELECT jsonb_build_object(
      'accounts', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name)
                     || CASE WHEN a.agent THEN '{"workspaceAgent": true}'::jsonb ELSE '{}' END
                     ORDER BY lower(a.name), a.id), '[]') FROM accounts a),
      'tokens', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                     'id', o.token_id, 'name', COALESCE(o.name, 'Gelöschtes Token'), 'account', o.account)
                     || CASE WHEN o.agent THEN '{"workspaceAgent": true}'::jsonb ELSE '{}' END
                     ORDER BY lower(o.account), lower(o.name), o.token_id), '[]')
                   FROM (SELECT DISTINCT ON (x.account_id, COALESCE(t.agent_id, x.token_id))
                                x.token_id, t.name, a.name AS account, a.agent
                           FROM actors x JOIN accounts a ON a.id = x.account_id
                           LEFT JOIN app.api_token t ON t.id = x.token_id
                          WHERE x.token_id IS NOT NULL
                          ORDER BY x.account_id, COALESCE(t.agent_id, x.token_id), t.created_at, x.token_id) o),
      'places', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'name', n.name)
                     ORDER BY lower(n.name), n.id), '[]')
                   FROM (SELECT p.id, 'project' AS kind, p.name FROM app.project p WHERE p.workspace_id = ws
                         UNION ALL
                         SELECT t.id, 'teamspace', t.name FROM app.teamspace t WHERE t.workspace_id = ws
                         UNION ALL
                         SELECT b.id, 'base', b.name FROM app.base b WHERE b.workspace_id = ws) n
                  WHERE app.audit_shows(reader.is_owner, reader.places, n.id, NULL, false)
                    AND NOT EXISTS (SELECT 1 FROM app.trashed_place x
                                     WHERE x.place_id = n.id AND x.purge_started_at IS NOT NULL))));
END;
$$;

-- As before (V202612270846).
CREATE OR REPLACE FUNCTION app.audit_state(state jsonb, is_owner boolean, places uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
DECLARE
  named uuid;
  ids   uuid[];
  seen  integer;
BEGIN
  IF state ->> 'parent' IS NOT NULL THEN
    named := (state ->> 'parent')::uuid;
    RETURN jsonb_set(state, '{parent}', COALESCE(
      (SELECT jsonb_build_object('id', p.id, 'title', p.title) FROM app.page p
        WHERE p.id = named AND app.audit_shows(is_owner, places, p.place_id, NULL, false)),
      '{"id": null, "title": null}'));
  ELSIF state ->> 'folder' IS NOT NULL THEN
    named := (state ->> 'folder')::uuid;
    RETURN jsonb_set(state, '{folder}', COALESCE(
      (SELECT jsonb_build_object('id', d.id, 'title', d.name) FROM app.file_folder d
        WHERE d.id = named AND app.audit_shows(is_owner, places, d.place_id, NULL, false)),
      '{"id": null, "title": null}'));
  ELSIF state ->> 'base' IS NOT NULL THEN
    named := (state ->> 'base')::uuid;
    RETURN jsonb_set(state, '{base}', app.audit_place(named, app.audit_shows(is_owner, places, named, NULL, false)));
  ELSIF state ->> 'person' IS NOT NULL THEN
    named := (state ->> 'person')::uuid;
    RETURN jsonb_set(state, '{person}', COALESCE(
      (SELECT jsonb_build_object('id', u.id, 'name', u.name) FROM app.auth_user u WHERE u.id = named),
      jsonb_build_object('id', named, 'name', 'Gelöschtes Konto')));
  ELSIF state ->> 'places' IS NOT NULL THEN
    ids := ARRAY(SELECT p.id::uuid FROM jsonb_array_elements_text(state -> 'places') p (id));
    seen := (SELECT count(*) FROM unnest(ids) p (id) WHERE app.audit_shows(is_owner, places, p.id, NULL, false));
    RETURN jsonb_set(state, '{places}', app.audit_side(ids, is_owner, places)
      || CASE WHEN NOT is_owner AND seen > 0 AND seen < cardinality(ids)
              THEN jsonb_build_array(app.audit_place(ids[1], false)) ELSE '[]' END);
  END IF;
  RETURN state;
END;
$$;

-- A token of an agent of the workspace is told there also while it reaches no place yet.

-- As before (V202612270846).
CREATE OR REPLACE FUNCTION app.audit_token_reach(t app.api_token, OUT workspace_id uuid, OUT places uuid[]) RETURNS SETOF record
  LANGUAGE sql STABLE
AS $$
  SELECT m.workspace_id, CASE WHEN w.is_whole IS NOT TRUE THEN s.places END
    FROM app.workspace_member m
   CROSS JOIN LATERAL (SELECT t.workspace_ids IS NULL OR m.workspace_id = ANY (t.workspace_ids) AS is_whole) w
   CROSS JOIN LATERAL (
     SELECT ARRAY(SELECT pl.id FROM app.place pl
                   WHERE pl.id = ANY (t.project_ids) AND pl.workspace_id = m.workspace_id
                     AND NOT app.is_private_place(pl.id)
                   ORDER BY pl.id) AS places) s
   WHERE m.user_id = t.user_id
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = m.workspace_id)
     AND (w.is_whole OR cardinality(s.places) > 0 OR t.follows_agent IS NOT NULL)
$$;

-- As before (V202612291541).
CREATE OR REPLACE FUNCTION app.audit_token()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Only app.follow_password revokes from a trigger. app.lock_account locks the account first.
  cause   CONSTANT text := CASE
    WHEN TG_OP = 'INSERT' THEN NULL
    WHEN pg_trigger_depth() > 1 THEN 'password'
    WHEN EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = NEW.user_id AND u.locked_at IS NOT NULL) THEN 'locked'
    WHEN app.acting_account() IS NOT NULL OR NEW.client_id IS NULL THEN NULL
    WHEN app.is_connection_unused(NEW) THEN 'unused'
    ELSE 'reused' END;
  -- Whoever sets a new password for themselves acts for no account yet.
  is_self CONSTANT boolean := cause = 'password' AND app.acting_account() IS NULL;
  reached record;
  scope   jsonb;
BEGIN
  IF is_self THEN
    PERFORM set_config('buketz.acting_account', NEW.user_id::text, true);
  ELSIF app.acting_account() IS NULL AND COALESCE(cause, '') NOT IN ('unused', 'reused') THEN
    RETURN NULL;
  END IF;
  FOR reached IN SELECT * FROM app.audit_token_reach(NEW) LOOP
    scope := app.audit_token_state(NEW, reached.places);
    PERFORM app.write_audit('tokens', 'token', false, NULL,
      ARRAY[ROW(reached.workspace_id, NULL, NEW.id, NULL, NEW.name, NULL, NULL)::app.audit_object],
      CASE WHEN TG_OP = 'UPDATE' THEN scope END,
      CASE WHEN TG_OP = 'INSERT' THEN scope WHEN cause IS NOT NULL THEN jsonb_build_object('cause', cause) END,
      NULL, app.audit_holder(NEW.user_id, NULL, NULL));
    -- It is something of the workspace itself. In other_place_ids search and filter by place find it.
    UPDATE app.audit_item i SET other_place_ids = reached.places
     WHERE i.entry_id = currval('app.audit_entry_id_seq') AND cardinality(reached.places) > 0;
  END LOOP;
  IF is_self THEN
    PERFORM set_config('buketz.acting_account', '', true);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.audit_agent_name(uuid), app.audit_agent(), app.audit_project_agent(),
  app.audit_agent_instructions() FROM PUBLIC;
