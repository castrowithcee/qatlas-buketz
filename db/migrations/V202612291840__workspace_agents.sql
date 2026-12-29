-- Agents of a workspace. Such an agent belongs to nobody and works on when the person who looks after it leaves. It acts
-- as an account of its own in app.auth_user, a virtual one: every right, every place and every entry goes by an account,
-- so all of that holds for it as it is. app.agent.user_id is that account, which has this one agent alone.
--
-- A virtual account is no person. It never signs in, has no address, no personal area and no right in the workspace
-- beyond those of a guest, and it belongs to the workspace of its agent only. The database keeps all of that, whoever
-- writes: see app.refuse_agent_account and app.check_agent_member.

ALTER TABLE app.auth_user
  ADD COLUMN is_agent boolean NOT NULL DEFAULT false,
  -- 'agent:' and the id is no address that anything could be sent to or that anybody could sign in with.
  ADD CONSTRAINT auth_user_agent_check CHECK (
    CASE WHEN is_agent THEN
      email = 'agent:' || id AND NOT email_verified AND image IS NULL AND two_factor_enabled IS NOT TRUE
        AND last_sign_in_at IS NULL AND deleted_at IS NULL
    ELSE email !~ '^agent:' END);
ALTER TABLE app.invitation ADD CONSTRAINT invitation_person_check CHECK (email !~ '^agent:');

ALTER TABLE app.agent
  -- Null for one of a person.
  ADD COLUMN workspace_id uuid REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Whom to ask. The agent depends on nothing of theirs. Null once they have left the workspace.
  ADD COLUMN responsible_id uuid,
  ADD CONSTRAINT agent_responsible_check CHECK (responsible_id IS NULL OR workspace_id IS NOT NULL),
  ADD CONSTRAINT agent_responsible_fkey FOREIGN KEY (workspace_id, responsible_id)
    REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE SET NULL (responsible_id);
CREATE UNIQUE INDEX agent_account_idx ON app.agent (user_id) WHERE workspace_id IS NOT NULL;
CREATE UNIQUE INDEX agent_workspace_name_idx ON app.agent (workspace_id, lower(name))
  WHERE workspace_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX agent_responsible_idx ON app.agent (workspace_id, responsible_id) WHERE responsible_id IS NOT NULL;

-- ------------------------------------------------------------------------------------- the virtual account

-- Whether an account is no person but an agent of a workspace. That never changes.
CREATE FUNCTION app.is_agent_account(account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = account AND u.is_agent) $$;

-- As whoever writes: only the functions below make one and change it, and it is locked exactly when its agent is deleted.
CREATE FUNCTION app.keep_agent_account() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF CURRENT_USER = 'buketz_app'
     OR (TG_OP = 'UPDATE' AND (NEW.id, NEW.is_agent) IS DISTINCT FROM (OLD.id, OLD.is_agent)) THEN
    RAISE EXCEPTION 'the account of an agent is not changed like this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.locked_at IS NOT NULL) <> EXISTS (
       SELECT 1 FROM app.agent a WHERE a.user_id = NEW.id AND a.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the account of an agent is locked with its agent' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER auth_user_agent_added BEFORE INSERT ON app.auth_user
  FOR EACH ROW WHEN (NEW.is_agent) EXECUTE FUNCTION app.keep_agent_account();
CREATE TRIGGER auth_user_agent_changed BEFORE UPDATE ON app.auth_user
  FOR EACH ROW WHEN (OLD.is_agent OR NEW.is_agent) EXECUTE FUNCTION app.keep_agent_account();

-- For everything that only a person can have or be, by the column that names the account.
CREATE FUNCTION app.refuse_agent_account() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  named CONSTANT text := to_jsonb(NEW) ->> TG_ARGV[0];
BEGIN
  -- Not every value names an account.
  IF named ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' AND app.is_agent_account(named::uuid) THEN
    RAISE EXCEPTION 'an agent is no person' USING ERRCODE = 'check_violation', CONSTRAINT = 'person_only';
  END IF;
  RETURN NEW;
END;
$$;
DO $$
DECLARE
  guarded record;
BEGIN
  FOR guarded IN SELECT * FROM (VALUES
      -- The ways in.
      ('auth_session', 'user_id'), ('auth_account', 'user_id'), ('auth_two_factor', 'user_id'),
      ('auth_verification', 'value'), ('instance_admin', 'user_id'), ('auth_oauth_client', 'user_id'),
      ('auth_oauth_refresh_token', 'user_id'), ('auth_oauth_access_token', 'user_id'), ('auth_oauth_consent', 'user_id'),
      -- What is of a person alone.
      ('personal', 'owner_id'), ('push_device', 'account_id'), ('notification_setting', 'account_id'),
      ('account_time_zone', 'account_id'), ('account_open_as', 'account_id'),
      -- Ways to a right besides a role in a place, and what acts for an account without any token.
      ('account_group_member', 'user_id'), ('chat_channel_member', 'user_id'), ('page_share', 'user_id'),
      ('chat_message_mention', 'user_id'),
      ('page_editor', 'user_id'), ('base_editor', 'user_id'), ('base_app_access', 'user_id'),
      ('webhook', 'account_id'), ('automation', 'account_id'),
      -- Fields for a person.
      ('project', 'lead_id'), ('field_value', 'account_id'), ('project_field', 'default_value'),
      ('base_field_with_trash', 'default_value')) t (name, col)
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %1$I BEFORE INSERT OR UPDATE OF %3$I ON app.%2$I FOR EACH ROW WHEN (NEW.%3$I IS NOT NULL)
         EXECUTE FUNCTION app.refuse_agent_account(%3$L)',
      guarded.name || '_person', guarded.name, guarded.col);
  END LOOP;
END;
$$;

-- What arises for everybody who has to do with something passes an agent by: nobody reads its notifications, so nothing
-- is sent to it either, and it watches nothing.
CREATE FUNCTION app.skip_agent_account() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN CASE WHEN NOT app.is_agent_account(NEW.account_id) THEN NEW END;
END;
$$;
CREATE TRIGGER notification_person BEFORE INSERT ON app.notification
  FOR EACH ROW EXECUTE FUNCTION app.skip_agent_account();
CREATE TRIGGER watch_person BEFORE INSERT ON app.watch
  FOR EACH ROW EXECUTE FUNCTION app.skip_agent_account();

-- Nobody is in charge then, as in app.check_task_assignee.
CREATE FUNCTION app.check_assigned_person() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.is_agent_account(NEW.assignee_id) THEN
    NEW.assignee_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER task_assignee_person BEFORE INSERT OR UPDATE OF assignee_id ON app.task
  FOR EACH ROW WHEN (NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION app.check_assigned_person();

-- ------------------------------------------------------------------------------------- its memberships

-- The one membership of a virtual account: in the workspace of its agent, as a guest, who has no right there. It begins
-- and ends with the agent, so the app itself never touches it.
CREATE FUNCTION app.check_agent_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.is_agent_account(NEW.user_id) AND NOT EXISTS (
       SELECT 1 FROM app.agent a JOIN app.role r ON r.id = NEW.role_id
        WHERE a.user_id = NEW.user_id AND a.workspace_id = NEW.workspace_id AND a.deleted_at IS NULL
          AND r.workspace_id IS NULL AND r.level = 'workspace' AND r.key = 'guest'
          AND NOT EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = r.id)) THEN
    RAISE EXCEPTION 'an agent is a guest of its own workspace alone'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'person_only';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER workspace_member_agent BEFORE INSERT OR UPDATE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.check_agent_member();

CREATE FUNCTION app.keep_agent_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.is_agent_account(CASE WHEN TG_OP = 'INSERT' THEN NEW.user_id ELSE OLD.user_id END) THEN
    RAISE EXCEPTION 'the membership of an agent goes with the agent' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER workspace_member_agent_kept BEFORE INSERT OR UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.keep_agent_member();

-- A role in a place comes from whoever manages it, like for everybody else, but never through a token. Never in a
-- personal area or what lies in it, and nothing is handed over from there to an agent.
CREATE FUNCTION app.check_agent_place_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its CONSTANT app.place_member := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
BEGIN
  IF app.is_agent_account(its.user_id) THEN
    IF app.acting_token() IS NOT NULL THEN
      RAISE EXCEPTION 'only a person gives an agent a role' USING ERRCODE = 'insufficient_privilege';
    ELSIF TG_OP <> 'DELETE' AND (app.is_private_place(its.place_id)
                              OR current_setting('buketz.hands_over', true) = 'on') THEN
      RAISE EXCEPTION 'an agent reaches no personal area'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'person_only';
    END IF;
  END IF;
  RETURN its;
END;
$$;
CREATE TRIGGER place_member_agent BEFORE INSERT OR UPDATE OR DELETE ON app.place_member
  FOR EACH ROW EXECUTE FUNCTION app.check_agent_place_member();

-- As before, but an agent is nobody who could be left with a place.
CREATE OR REPLACE FUNCTION app.place_has_other_manager(p uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_place_trashed(p) OR app.is_private_place(p) OR EXISTS (
    SELECT 1 FROM app.place_people(p) pp JOIN app.auth_user u ON u.id = pp.user_id
     WHERE pp.user_id IS DISTINCT FROM account AND u.locked_at IS NULL AND NOT u.is_agent
       AND app.role_has_permission(pp.role_id, 'project.manage')
  )
$$;

-- ------------------------------------------------------------------------------------- lists of people

-- As before, but only people. Everything that offers, names or looks up somebody in a place asks here. Whether an
-- account may do something is asked of app.account_has_place_permission, which holds for agents as well.
CREATE OR REPLACE FUNCTION app.accounts_with_permission(p uuid, perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.user_id
    FROM (SELECT pp.user_id FROM app.place_people(p) pp
          UNION
          SELECT wm.user_id FROM app.place pl JOIN app.workspace_member wm ON wm.workspace_id = pl.workspace_id
           WHERE pl.id = p AND app.role_has_permission(wm.role_id, 'places.manage')) c
   WHERE app.has_place_permission(p, 'project.view')
     AND NOT EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = c.user_id AND u.is_agent)
     AND app.account_has_place_permission(c.user_id, p, perm)
$$;
CREATE OR REPLACE FUNCTION app.project_member_accounts(p uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT pp.user_id
    FROM app.place_people(p) pp
    JOIN app.place pl ON pl.id = p AND pl.kind = 'project'
    JOIN app.workspace_member wm ON wm.workspace_id = pl.workspace_id AND wm.user_id = pp.user_id
    JOIN app.auth_user u ON u.id = pp.user_id AND NOT u.is_agent
   WHERE app.has_place_permission(p, 'project.view')
$$;

-- The same for guests: those of a workspace and, for an instance admin, those of the instance.
CREATE OR REPLACE FUNCTION app.external_accounts(ws uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE AS $$
  SELECT m.user_id FROM app.workspace_member m
    JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL AND r.key = 'guest'
    JOIN app.auth_user u ON u.id = m.user_id AND NOT u.is_agent
   WHERE m.workspace_id = ws
$$;
CREATE OR REPLACE FUNCTION app.guest_accounts() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.user_id
    FROM app.workspace_member m
    JOIN app.auth_user u ON u.id = m.user_id AND NOT u.is_agent
    LEFT JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL
   WHERE app.is_account_admin()
   GROUP BY m.user_id
  HAVING bool_and(r.key IS NOT DISTINCT FROM 'guest')
$$;

-- As before, but the numbers for an instance admin are those of people. Nobody outside learns of the agents of a workspace.
CREATE OR REPLACE FUNCTION app.read_workspace_totals() RETURNS TABLE (workspace_id uuid, members integer, bytes bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.id,
         (SELECT count(*)::integer FROM app.workspace_member m
            JOIN app.auth_user a ON a.id = m.user_id AND NOT a.is_agent WHERE m.workspace_id = w.id),
         u.total_bytes
    FROM app.workspace w LEFT JOIN app.workspace_usage u ON u.workspace_id = w.id
   WHERE app.is_account_admin()
$$;
CREATE OR REPLACE FUNCTION app.read_instance_overview() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.is_account_admin() THEN
    RAISE EXCEPTION 'only an instance admin sees the overview' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN (
    WITH spaces AS (
      SELECT w.id, w.name, u.total_bytes, u.calculated_at
        FROM app.workspace w LEFT JOIN app.workspace_usage u ON u.workspace_id = w.id
    ), previews AS (
      SELECT s.preview_bytes, s.calculated_at FROM app.instance_storage s
    ), people AS (
      -- A guest is a guest in every workspace it belongs to.
      SELECT a.locked_at IS NOT NULL AS locked, COALESCE(g.everywhere, false) AS guest
        FROM app.auth_user a
        LEFT JOIN (
          SELECT m.user_id, bool_and(r.key IS NOT DISTINCT FROM 'guest') AS everywhere
            FROM app.workspace_member m LEFT JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL
           GROUP BY m.user_id) g ON g.user_id = a.id
       WHERE a.deleted_at IS NULL AND NOT a.is_agent)
    SELECT jsonb_build_object(
      'accounts', (
        SELECT jsonb_build_object('total', count(*), 'locked', count(*) FILTER (WHERE p.locked),
                                  'guests', count(*) FILTER (WHERE p.guest AND NOT p.locked))
          FROM people p),
      'storage', jsonb_build_object(
        'calculatedAt', (
          SELECT to_char(min(t.calculated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            FROM (SELECT calculated_at FROM spaces WHERE NOT app.is_workspace_deleted(id)
                  UNION ALL SELECT calculated_at FROM previews) t),
        'totalBytes', (SELECT COALESCE(sum(s.total_bytes), 0) FROM spaces s)
                      + COALESCE((SELECT p.preview_bytes FROM previews p), 0),
        'previewBytes', COALESCE((SELECT p.preview_bytes FROM previews p), 0),
        'workspaces', (
          SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'bytes', s.total_bytes)
                                    ORDER BY s.total_bytes DESC NULLS LAST, lower(s.name), s.id), '[]')
            FROM spaces s))));
END;
$$;

-- As before, and the account of a field for a person is one.
CREATE OR REPLACE FUNCTION app.check_base_values(t uuid, entries jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id_form CONSTANT text := '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  accounts uuid[];
BEGIN
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'values') v(field, value)
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field
     WHERE NOT CASE
       WHEN f.id IS NULL OR f.type IN ('created_at', 'updated_at', 'created_by', 'updated_by', 'link', 'lookup', 'formula',
                                        'file', 'button')
         THEN false
       WHEN v.value = 'null'::jsonb THEN true
       WHEN f.type = 'number' THEN jsonb_typeof(v.value) = 'number'
       WHEN f.type = 'checkbox' THEN jsonb_typeof(v.value) = 'boolean'
       WHEN f.type = 'multi_select' THEN
         CASE WHEN jsonb_typeof(v.value) = 'array' THEN
           jsonb_array_length(v.value) > 0
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v.value) o(id)
                            WHERE jsonb_typeof(o.id) <> 'string' OR (o.id #>> '{}') !~ id_form)
         ELSE false END
       WHEN jsonb_typeof(v.value) <> 'string' THEN false
       WHEN f.type IN ('single_select', 'person') THEN (v.value #>> '{}') ~ id_form
       WHEN f.type = 'date' THEN (v.value #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       ELSE (v.value #>> '{}') ~ '\S'
     END) THEN
    RAISE EXCEPTION 'a value does not fit the fields of the table' USING ERRCODE = 'check_violation';
  END IF;
  accounts := ARRAY(
    SELECT DISTINCT (v.value #>> '{}')::uuid
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'values') v(field, value)
      JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field AND f.type = 'person'
     WHERE v.value <> 'null'::jsonb);
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (accounts) ORDER BY u.id FOR SHARE;
  IF EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = ANY (accounts) AND u.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the account is locked or deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_open';
  ELSIF EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = ANY (accounts) AND u.is_agent) THEN
    RAISE EXCEPTION 'an agent is no person' USING ERRCODE = 'check_violation', CONSTRAINT = 'person_only';
  END IF;
END;
$$;

-- ------------------------------------------------------------------------------------- the agent itself

-- An agent of a workspace has a virtual account and any other one has a person, for good. Somebody responsible is a
-- person whose account is open, and stays that when it is locked later.
CREATE FUNCTION app.check_agent_owner() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (NEW.workspace_id IS NOT NULL) <> app.is_agent_account(NEW.user_id)
     OR (TG_OP = 'UPDATE' AND (NEW.workspace_id, NEW.user_id) IS DISTINCT FROM (OLD.workspace_id, OLD.user_id)) THEN
    RAISE EXCEPTION 'an agent belongs to a person or to a workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.responsible_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.responsible_id IS DISTINCT FROM OLD.responsible_id)
     AND NOT EXISTS (SELECT 1 FROM app.auth_user u
                      WHERE u.id = NEW.responsible_id AND u.locked_at IS NULL AND NOT u.is_agent) THEN
    RAISE EXCEPTION 'a person is responsible for an agent'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'person_only';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER agent_owner BEFORE INSERT OR UPDATE ON app.agent
  FOR EACH ROW EXECUTE FUNCTION app.check_agent_owner();

-- The virtual account goes with the workspace, when that is deleted for good.
CREATE FUNCTION app.remove_agent_account() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.auth_user u WHERE u.id = OLD.user_id AND u.is_agent;
  RETURN NULL;
END;
$$;
CREATE TRIGGER agent_account_removed AFTER DELETE ON app.agent
  FOR EACH ROW WHEN (OLD.workspace_id IS NOT NULL) EXECUTE FUNCTION app.remove_agent_account();

-- Whoever manages the members of a workspace manages its agents: in person, with a confirmed second factor.
CREATE FUNCTION app.may_manage_agents(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND app.has_workspace_permission(ws, 'members.manage')
     AND app.acting_totp_is_confirmed()
$$;
-- The accounts of all agents that the acting account manages, as a set for the policies.
CREATE FUNCTION app.managed_agent_accounts() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.user_id FROM app.workspace_member m JOIN app.agent a ON a.workspace_id = m.workspace_id
   WHERE m.user_id = app.acting_account() AND app.may_manage_agents(m.workspace_id)
$$;

-- Besides those of the account itself: the agents it manages and those that share a place with it, in person. Written only
-- by the functions below.
CREATE POLICY agent_workspace_select ON app.agent FOR SELECT
  USING (workspace_id IS NOT NULL AND (SELECT app.acting_token()) IS NULL
    AND (user_id IN (SELECT app.managed_agent_accounts())
      OR user_id IN (SELECT pm.user_id FROM app.place_member pm)));

-- Which agents of the workspace can get a role in a place: for whoever manages it, in person. Those that have one are
-- missing. Name and description are what the workspace says of them.
CREATE FUNCTION app.addable_agents(p uuid) RETURNS TABLE (account_id uuid, name text, description text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.user_id, a.name, a.description
    FROM app.place pl JOIN app.agent a ON a.workspace_id = pl.workspace_id AND a.deleted_at IS NULL
   WHERE pl.id = p AND app.acting_token() IS NULL AND app.has_place_permission(p, 'project.manage')
     AND NOT app.is_private_place(p)
     AND NOT EXISTS (SELECT 1 FROM app.place_member pm WHERE pm.place_id = p AND pm.user_id = a.user_id)
$$;

-- What a new name or person is refused for, null for nothing. Under the lock of the members of the workspace. Internal.
CREATE FUNCTION app.agent_refusal(ws uuid, of_agent uuid, new_name text, responsible uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN responsible IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id
       WHERE m.workspace_id = ws AND m.user_id = responsible AND u.locked_at IS NULL AND NOT u.is_agent)
      THEN 'unknown_person'
    WHEN EXISTS (SELECT 1 FROM app.agent a
                  WHERE a.workspace_id = ws AND a.deleted_at IS NULL AND lower(a.name) = lower(new_name)
                    AND a.id IS DISTINCT FROM of_agent) THEN 'name_taken' END
$$;

-- { status, id }: created, forbidden, unknown_person, name_taken or limit_reached.
CREATE FUNCTION app.create_workspace_agent(ws uuid, new_name text, new_description text, responsible uuid)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account CONSTANT uuid := gen_random_uuid();
  added   uuid;
  refusal text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  IF NOT app.may_manage_agents(ws) THEN
    RETURN jsonb_build_object('status', 'forbidden');
  END IF;
  refusal := CASE WHEN responsible IS NULL THEN 'unknown_person'
                  ELSE app.agent_refusal(ws, NULL, new_name, responsible) END;
  -- A bound against runaway creation, not a security limit.
  IF refusal IS NULL AND (SELECT count(*) FROM app.agent a
                           WHERE a.workspace_id = ws AND a.deleted_at IS NULL) >= 200 THEN
    refusal := 'limit_reached';
  END IF;
  IF refusal IS NOT NULL THEN
    RETURN jsonb_build_object('status', refusal);
  END IF;
  INSERT INTO app.auth_user (id, name, email, email_verified, is_agent)
    VALUES (account, new_name, 'agent:' || account, false, true);
  INSERT INTO app.agent (user_id, workspace_id, responsible_id, name, description)
    VALUES (account, ws, responsible, new_name, new_description) RETURNING id INTO added;
  INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
    SELECT ws, account, r.id FROM app.role r
     WHERE r.workspace_id IS NULL AND r.level = 'workspace' AND r.key = 'guest';
  RETURN jsonb_build_object('status', 'created', 'id', added);
END;
$$;

-- Null keeps what is there. changed, not_found, unknown_person or name_taken. A new name also stands in what the agent did
-- before, as for one of a person.
CREATE FUNCTION app.change_workspace_agent(of_agent uuid, new_name text, new_description text, responsible uuid)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws      CONSTANT uuid := (SELECT a.workspace_id FROM app.agent a WHERE a.id = of_agent);
  target  app.agent;
  refusal text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  SELECT * INTO target FROM app.agent a WHERE a.id = of_agent AND a.deleted_at IS NULL;
  IF NOT FOUND OR ws IS NULL OR NOT app.may_manage_agents(ws) THEN
    RETURN 'not_found';
  END IF;
  refusal := app.agent_refusal(ws, of_agent, COALESCE(new_name, target.name), responsible);
  IF refusal IS NOT NULL THEN
    RETURN refusal;
  END IF;
  UPDATE app.agent a
     SET name = COALESCE(new_name, a.name), description = COALESCE(new_description, a.description),
         responsible_id = COALESCE(responsible, a.responsible_id)
   WHERE a.id = of_agent;
  UPDATE app.auth_user u SET name = new_name, updated_at = now()
   WHERE u.id = target.user_id AND u.name IS DISTINCT FROM new_name AND new_name IS NOT NULL;
  RETURN 'changed';
END;
$$;

-- Ends its tokens, its roles and what it is entered for. Its name stays in what it did. deleted or not_found.
CREATE FUNCTION app.delete_workspace_agent(of_agent uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws      CONSTANT uuid := (SELECT a.workspace_id FROM app.agent a WHERE a.id = of_agent);
  account CONSTANT uuid := (SELECT a.user_id FROM app.agent a WHERE a.id = of_agent);
BEGIN
  -- As lockAccountTokens in src/lib/tokens, so that no token comes to it meanwhile.
  PERFORM pg_advisory_xact_lock(hashtext('api_token:' || account));
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  IF ws IS NULL OR NOT app.may_manage_agents(ws)
     OR NOT EXISTS (SELECT 1 FROM app.agent a WHERE a.id = of_agent AND a.deleted_at IS NULL) THEN
    RETURN 'not_found';
  END IF;
  PERFORM app.lock_managed_places(account, ws);
  PERFORM app.lock_assignee(account);
  UPDATE app.api_token SET revoked_at = now() WHERE user_id = account AND revoked_at IS NULL;
  -- Takes its roles in the places along, and those what it is entered for.
  DELETE FROM app.workspace_member m WHERE m.workspace_id = ws AND m.user_id = account;
  UPDATE app.agent a SET deleted_at = now(), responsible_id = NULL WHERE a.id = of_agent;
  UPDATE app.auth_user u SET locked_at = now(), updated_at = now() WHERE u.id = account;
  RETURN 'deleted';
END;
$$;

REVOKE EXECUTE ON FUNCTION app.keep_agent_account(), app.refuse_agent_account(), app.skip_agent_account(),
  app.check_assigned_person(), app.check_agent_member(), app.keep_agent_member(), app.check_agent_place_member(),
  app.check_agent_owner(), app.remove_agent_account(), app.agent_refusal(uuid, uuid, text, uuid) FROM PUBLIC;

-- ------------------------------------------------------------------------------------- when nobody is responsible

ALTER TABLE app.notification
  ADD COLUMN agent_id uuid REFERENCES app.agent (id) ON DELETE CASCADE,
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change', 'deadline_near',
                    'deadline_overdue', 'automation', 'inspection', 'inspection_rule', 'area_deletion',
                    'domain_lost', 'domain_ended', 'workspace_deleted', 'workspace_restored', 'app_limit',
                    'mass_action', 'token_expiry', 'agent_unattended']
    AND event = ANY (events)),
  ADD CONSTRAINT notification_agent_check CHECK ((agent_id IS NOT NULL) = (event = 'agent_unattended'));
CREATE INDEX notification_agent_id_idx ON app.notification (agent_id) WHERE agent_id IS NOT NULL;
-- Nobody turns it off.
ALTER TABLE app.notification_setting
  DROP CONSTRAINT notification_setting_choice_check,
  ADD CONSTRAINT notification_setting_choice_check CHECK (
    event NOT IN ('inspection', 'inspection_rule', 'area_deletion', 'domain_lost', 'domain_ended',
                  'workspace_deleted', 'workspace_restored', 'app_limit', 'mass_action', 'agent_unattended'));

-- The workspaces that the acting account owns, in person.
CREATE FUNCTION app.owned_workspaces_in_person() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.workspace_id FROM app.workspace_member m
   WHERE m.user_id = app.acting_account() AND app.acting_token() IS NULL
     AND app.role_has_permission(m.role_id, 'places.manage')
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = m.workspace_id)
$$;
CREATE POLICY notification_agent_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND agent_id IS NOT NULL
    AND workspace_id IN (SELECT app.owned_workspaces_in_person()));
CREATE POLICY notification_agent_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND agent_id IS NOT NULL
    AND workspace_id IN (SELECT app.owned_workspaces_in_person()));
-- Its name there, also for an owner who may not manage agents for want of a second factor.
CREATE POLICY agent_owner_select ON app.agent FOR SELECT
  USING (workspace_id IS NOT NULL AND workspace_id IN (SELECT app.owned_workspaces_in_person()));

-- Tells the owners when whoever was responsible has left the workspace, which the foreign key notices. By whom stays
-- open: an instance admin who deletes an account is nobody in the workspace.
CREATE FUNCTION app.tell_of_unattended_agent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.notification (account_id, event, events, workspace_id, agent_id)
  SELECT u.id, 'agent_unattended', '{agent_unattended}', NEW.workspace_id, NEW.id
    FROM app.workspace w
    JOIN app.workspace_member m ON m.workspace_id = w.id AND app.role_has_permission(m.role_id, 'places.manage')
    JOIN app.auth_user u ON u.id = m.user_id AND u.locked_at IS NULL
   WHERE w.id = NEW.workspace_id AND NOT app.is_workspace_deleted(w.id)
   ORDER BY u.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER agent_unattended AFTER UPDATE ON app.agent
  FOR EACH ROW WHEN (OLD.responsible_id IS NOT NULL AND NEW.responsible_id IS NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.tell_of_unattended_agent();
REVOKE EXECUTE ON FUNCTION app.tell_of_unattended_agent() FROM PUBLIC;
