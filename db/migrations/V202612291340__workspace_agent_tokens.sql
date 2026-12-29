-- Tokens of the agents of a workspace. Whoever creates one knows its secret and can act as the agent, so it must open
-- nothing to them that is closed to them otherwise. The rule:
--
-- Such a token names every place that it reaches. It reaches one only as long as whoever created it (issued_by) held
-- every right of the agent there when the token got the place, and again whenever the role of the agent there got
-- stronger. Whoever extends the token needs these rights as well.
--
-- So a role in another place adds that place only to the tokens whose creator has the rights there, and a stronger role
-- takes the place out of all others. What becomes of the creator later, or of whoever is responsible, changes nothing:
-- the agent works on. New rights just do not reach a token of somebody who does not have them, or who is gone.

ALTER TABLE app.api_token
  ADD COLUMN issued_by uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  -- Null for the token of a person. Whether it gets the places in which its agent gets a role later, by the rule above.
  ADD COLUMN follows_agent boolean,
  DROP CONSTRAINT api_token_scope_check,
  -- One of an agent may reach nothing yet.
  ADD CONSTRAINT api_token_scope_check CHECK (
    workspace_ids IS NULL AND project_ids IS NULL AND follows_agent IS NULL
    OR workspace_ids IS NOT NULL AND project_ids IS NOT NULL
      AND (cardinality(workspace_ids) + cardinality(project_ids) > 0 OR follows_agent IS NOT NULL));
CREATE INDEX api_token_issued_by_idx ON app.api_token (issued_by) WHERE issued_by IS NOT NULL;
GRANT UPDATE (follows_agent) ON app.api_token TO buketz_app;

-- Whether the person has every right that the role of the agent gives in the place. By the roles, so that what a project
-- keeps from editors makes no difference between two of them. True where the agent has no role. Internal.
CREATE FUNCTION app.holds_rights_of_agent(person uuid, account uuid, p uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = person AND u.locked_at IS NULL AND NOT u.is_agent)
     AND (EXISTS (SELECT 1 FROM app.owned_places(person) o WHERE o.place_id = p)
       OR NOT EXISTS (
         SELECT 1 FROM app.place_member pm JOIN app.role_permission rp ON rp.role_id = pm.role_id
          WHERE pm.place_id = p AND pm.user_id = account AND NOT EXISTS (
            SELECT 1 FROM app.place_roles(person) r JOIN app.role_permission h ON h.role_id = r.role_id
             WHERE r.place_id = p AND h.permission = rp.permission)))
$$;

-- For whoever manages the agent: its places, and whether the acting account can let a token reach them, a new one or this
-- one.
CREATE FUNCTION app.agent_places_in_reach(account uuid, of_token uuid) RETURNS TABLE (place_id uuid, reachable boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pm.place_id, app.holds_rights_of_agent(app.acting_account(), account, pm.place_id)
                  AND (of_token IS NULL OR EXISTS (
                    SELECT 1 FROM app.api_token t
                     WHERE t.id = of_token AND app.holds_rights_of_agent(t.issued_by, account, pm.place_id)))
    FROM app.place_member pm
   WHERE pm.user_id = account AND account IN (SELECT app.managed_agent_accounts())
     AND NOT app.is_place_trashed(pm.place_id)
$$;

-- Holds the rule. The lock is the one of whoever changes the role of the agent, see app.fit_agent_tokens.
CREATE FUNCTION app.check_agent_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- What may change without a new look at every place: everything else could widen the token, also what is added later.
  -- The levels and rights may only narrow without that look, which the condition below holds.
  harmless CONSTANT text[] := '{label,name,version,last_used_at,revoked_at,request_limit,change_limit,concurrency_limit,
                                project_ids,follows_agent,read_only,issued_by,projects_level,knowledge_level,bases_level,
                                can_delete,can_export,can_import}';
  ranked   CONSTANT text[] := '{none,read,comment,edit,manage}';
  acting   CONSTANT uuid := app.acting_account();
  judged   uuid[] := NEW.project_ids;
BEGIN
  IF NOT app.is_agent_account(NEW.user_id) THEN
    IF num_nonnulls(NEW.issued_by, NEW.follows_agent) > 0 THEN
      RAISE EXCEPTION 'only the token of a workspace agent has a creator' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.follows_agent IS NULL OR NEW.workspace_ids IS DISTINCT FROM '{}' OR NOT NEW.excludes_personal
     OR (TG_OP = 'INSERT' AND (NEW.issued_by IS NULL OR NEW.issued_by IS DISTINCT FROM acting
                            OR app.acting_token() IS NOT NULL))
     OR (TG_OP = 'UPDATE' AND NEW.issued_by IS NOT NULL AND NEW.issued_by IS DISTINCT FROM OLD.issued_by) THEN
    RAISE EXCEPTION 'the token of an agent names its places and who created it' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.lock_assignee(NEW.user_id);
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - harmless = to_jsonb(OLD) - harmless
     AND (NEW.read_only OR NOT OLD.read_only)
     AND array_position(ranked, NEW.projects_level) <= array_position(ranked, OLD.projects_level)
     AND array_position(ranked, NEW.knowledge_level) <= array_position(ranked, OLD.knowledge_level)
     AND array_position(ranked, NEW.bases_level) <= array_position(ranked, OLD.bases_level)
     AND NEW.can_delete <= OLD.can_delete AND NEW.can_export <= OLD.can_export AND NEW.can_import <= OLD.can_import THEN
    judged := ARRAY(SELECT unnest(NEW.project_ids) EXCEPT SELECT unnest(OLD.project_ids));
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(judged) p (id)
              WHERE NOT app.holds_rights_of_agent(NEW.issued_by, NEW.user_id, p.id)
                 OR (acting IS NOT NULL AND NOT app.holds_rights_of_agent(acting, NEW.user_id, p.id))) THEN
    RAISE EXCEPTION 'the token would open more than its creator may do'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'agent_token_rights';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER api_token_workspace_agent BEFORE INSERT ON app.api_token
  FOR EACH ROW EXECUTE FUNCTION app.check_agent_token();
CREATE TRIGGER api_token_workspace_agent_changed BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    NEW.revoked_at IS NULL
    AND to_jsonb(OLD.*) - '{last_used_at,label,name,version}'::text[]
        IS DISTINCT FROM to_jsonb(NEW.*) - '{last_used_at,label,name,version}'::text[])
  EXECUTE FUNCTION app.check_agent_token();

-- As before for the token of a person. Of one of an agent app.check_agent_token judges the change.
CREATE OR REPLACE FUNCTION app.api_token_keep_restriction() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  limits CONSTANT text[] := '{workspace_ids,project_ids}';
BEGIN
  IF OLD.follows_agent IS NOT NULL OR app.acting_account() IS NOT NULL THEN
    IF (OLD.follows_agent IS NOT NULL OR app.acting_account() = OLD.user_id) AND app.acting_token() IS NULL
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

-- Besides the tokens of the account itself those of the agents it manages.
CREATE POLICY api_token_agent_select ON app.api_token FOR SELECT
  USING (follows_agent IS NOT NULL AND user_id IN (SELECT app.managed_agent_accounts()));
CREATE POLICY api_token_agent_insert ON app.api_token FOR INSERT
  WITH CHECK (issued_by = app.acting_account() AND user_id IN (SELECT app.managed_agent_accounts()));
CREATE POLICY api_token_agent_update ON app.api_token FOR UPDATE
  USING (follows_agent IS NOT NULL AND revoked_at IS NULL AND user_id IN (SELECT app.managed_agent_accounts()))
  WITH CHECK (user_id IN (SELECT app.managed_agent_accounts()));

-- As before, and also for one of a workspace, whose row the app cannot lock.
CREATE OR REPLACE FUNCTION app.give_token_agent() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.label := COALESCE(NEW.label, NEW.name);
  IF NEW.agent_id IS NULL THEN
    NEW.agent_id := gen_random_uuid();
    NEW.name := app.free_agent_name(NEW.user_id, NEW.name);
    INSERT INTO app.agent (id, user_id, name) VALUES (NEW.agent_id, NEW.user_id, NEW.name);
    RETURN NEW;
  END IF;
  -- Waits for whoever renames or deletes it.
  IF NEW.follows_agent IS NOT NULL THEN
    NEW.name := app.hold_workspace_agent(NEW.agent_id, NEW.user_id);
  ELSE
    SELECT a.name INTO NEW.name FROM app.agent a
     WHERE a.id = NEW.agent_id AND a.user_id = NEW.user_id AND a.deleted_at IS NULL FOR SHARE;
  END IF;
  IF NEW.name IS NULL THEN
    RAISE EXCEPTION 'the token needs an agent of its account' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION app.hold_workspace_agent(of_agent uuid, account uuid) RETURNS text
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.name FROM app.agent a
   WHERE a.id = of_agent AND a.user_id = account AND a.workspace_id IS NOT NULL AND a.deleted_at IS NULL
     AND account IN (SELECT app.managed_agent_accounts()) FOR SHARE OF a
$$;

-- ------------------------------------------------------------------------------------- when the agent gets a role

-- Brings its tokens in line with its role in the place: they get it by the rule above, and with narrows those lose it
-- whose creator has less than the agent there.
CREATE FUNCTION app.fit_agent_tokens(account uuid, p uuid, narrows boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  acting CONSTANT uuid := app.acting_account();
BEGIN
  PERFORM app.lock_assignee(account);
  IF narrows THEN
    UPDATE app.api_token t SET project_ids = array_remove(t.project_ids, p)
     WHERE t.user_id = account AND t.revoked_at IS NULL AND p = ANY (t.project_ids)
       AND NOT app.holds_rights_of_agent(t.issued_by, account, p);
  END IF;
  UPDATE app.api_token t SET project_ids = t.project_ids || p
   WHERE t.user_id = account AND t.revoked_at IS NULL AND t.follows_agent AND p <> ALL (t.project_ids)
     AND app.holds_rights_of_agent(t.issued_by, account, p)
     AND (acting IS NULL OR app.holds_rights_of_agent(acting, account, p));
END;
$$;

CREATE FUNCTION app.follow_agent_role() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'role_permission' THEN
    PERFORM app.fit_agent_tokens(m.user_id, m.place_id, true)
       FROM (SELECT DISTINCT pm.user_id, pm.place_id
               FROM changed c
               -- A predefined one changes with the installation, for the creator of the token like for everybody else.
               JOIN app.role r ON r.id = c.role_id AND r.workspace_id IS NOT NULL
               JOIN app.place_member pm ON pm.role_id = r.id
               JOIN app.auth_user u ON u.id = pm.user_id AND u.is_agent
              ORDER BY pm.user_id, pm.place_id) m;
  ELSIF app.is_agent_account(NEW.user_id) THEN
    PERFORM app.fit_agent_tokens(NEW.user_id, NEW.place_id, TG_OP = 'INSERT' OR OLD.user_id <> NEW.user_id OR EXISTS (
      SELECT rp.permission FROM app.role_permission rp WHERE rp.role_id = NEW.role_id
      EXCEPT SELECT rp.permission FROM app.role_permission rp WHERE rp.role_id = OLD.role_id));
  END IF;
  RETURN NULL;
END;
$$;
-- By their name before the triggers that lock the sequence of the workspace.
CREATE TRIGGER place_member_0_agent_tokens AFTER INSERT ON app.place_member
  FOR EACH ROW EXECUTE FUNCTION app.follow_agent_role();
CREATE TRIGGER place_member_0_agent_tokens_changed AFTER UPDATE ON app.place_member
  FOR EACH ROW WHEN ((OLD.role_id, OLD.user_id) IS DISTINCT FROM (NEW.role_id, NEW.user_id))
  EXECUTE FUNCTION app.follow_agent_role();
CREATE TRIGGER role_permission_agent_tokens AFTER INSERT ON app.role_permission
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.follow_agent_role();

REVOKE EXECUTE ON FUNCTION app.holds_rights_of_agent(uuid, uuid, uuid), app.check_agent_token(),
  app.fit_agent_tokens(uuid, uuid, boolean), app.follow_agent_role() FROM PUBLIC;
