-- The lead of a group and the group responsible for a place: whoever leads the group manages the
-- place, also a new one, as long as both hold. Both are marks on rows that exist anyway, so they end
-- with the membership in the group and with the role of the group in the place.

ALTER TABLE app.account_group_member ADD COLUMN lead boolean NOT NULL DEFAULT false;
CREATE INDEX account_group_member_lead_idx ON app.account_group_member (user_id) INCLUDE (group_id) WHERE lead;
GRANT UPDATE (lead) ON app.account_group_member TO buketz_app;

-- Only checked at the end, see app.replace_responsible_group.
ALTER TABLE app.place_group
  ADD COLUMN responsible boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT place_group_responsible_key EXCLUDE USING btree (place_id WITH =) WHERE (responsible)
    DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX place_group_responsible_idx ON app.place_group (group_id) INCLUDE (place_id, workspace_id)
  WHERE responsible;
GRANT UPDATE (responsible) ON app.place_group TO buketz_app;

-- What a lead holds, and whoever creates a place: the predefined role with project.manage.
CREATE FUNCTION app.manager_role() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r.id FROM app.role r
   WHERE r.workspace_id IS NULL AND r.level = 'project' AND app.role_has_permission(r.id, 'project.manage')
   ORDER BY (SELECT count(*) FROM app.role_permission rp WHERE rp.role_id = r.id) LIMIT 1
$$;

-- As before, and the role of a lead besides the one of the group. Everything about rights asks these two.
CREATE OR REPLACE FUNCTION app.place_roles(account uuid)
  RETURNS TABLE (place_id uuid, workspace_id uuid, role_id uuid, group_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pm.place_id, pm.workspace_id, pm.role_id, NULL::uuid
    FROM app.place_member pm WHERE pm.user_id = account
  UNION ALL
  SELECT pg.place_id, pg.workspace_id, pg.role_id, pg.group_id
    FROM app.account_group_member gm JOIN app.place_group pg ON pg.group_id = gm.group_id
   WHERE gm.user_id = account
  UNION ALL
  SELECT pg.place_id, pg.workspace_id, (SELECT app.manager_role()), pg.group_id
    FROM app.account_group_member gm JOIN app.place_group pg ON pg.group_id = gm.group_id
   WHERE gm.user_id = account AND gm.lead AND pg.responsible
$$;

CREATE OR REPLACE FUNCTION app.place_people(p uuid) RETURNS TABLE (user_id uuid, role_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pm.user_id, pm.role_id FROM app.place_member pm WHERE pm.place_id = p
  UNION ALL
  SELECT gm.user_id, pg.role_id
    FROM app.place_group pg JOIN app.account_group_member gm ON gm.group_id = pg.group_id
   WHERE pg.place_id = p
  UNION ALL
  SELECT gm.user_id, (SELECT app.manager_role())
    FROM app.place_group pg JOIN app.account_group_member gm ON gm.group_id = pg.group_id
   WHERE pg.place_id = p AND pg.responsible AND gm.lead
$$;

-- Who sets the two marks. Never a token, see app.may_manage_groups and app.may_manage_place_groups.

-- Like app.may_fill_group: making somebody lead, also oneself, gives the rights of a manager in every
-- place the group is responsible for, so it takes them there. VOLATILE for the reason given there.
CREATE FUNCTION app.may_lead_group(g uuid) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.place_group pg
                      WHERE pg.group_id = g AND pg.responsible
                        AND NOT app.may_give_place_role(pg.place_id, app.manager_role()))
$$;

ALTER POLICY account_group_member_insert ON app.account_group_member
  WITH CHECK (app.may_manage_groups(workspace_id) AND app.may_fill_group(group_id) AND NOT lead);
CREATE POLICY account_group_member_update ON app.account_group_member FOR UPDATE
  USING (app.may_manage_groups(workspace_id))
  WITH CHECK (app.may_manage_groups(workspace_id) AND (NOT lead OR app.may_lead_group(group_id)));

-- Whoever creates a place names only a group of their own, afterwards a manager names any that has a
-- role there. The leads get the rights of a manager, which nobody gives without holding them.
CREATE FUNCTION app.may_make_responsible(p uuid, g uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.may_manage_place_groups(p) AND app.may_give_place_role(p, app.manager_role())
     AND (NOT app.place_is_new(p) OR EXISTS (
       SELECT 1 FROM app.account_group_member gm WHERE gm.group_id = g AND gm.user_id = app.acting_account()))
$$;

-- No policy, because a policy cannot tell a new mark from one that was there. Binds the runtime role
-- alone, as a policy does.
CREATE FUNCTION app.check_responsible_right() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.may_make_responsible(NEW.place_id, NEW.group_id) THEN
    RAISE EXCEPTION 'making the group responsible is beyond the rights of the acting account'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER place_group_responsible_right BEFORE INSERT OR UPDATE OF responsible ON app.place_group
  FOR EACH ROW WHEN (NEW.responsible AND current_user = 'buketz_app')
  EXECUTE FUNCTION app.check_responsible_right();

-- The groups of the acting account, to choose from for a place that does not exist yet, with what the
-- confirmation shows. Definer: before the place is there, the account may see none of them. Only for
-- whoever may create a place, and never for a token.
CREATE FUNCTION app.own_groups(ws uuid)
  RETURNS TABLE (id uuid, name text, description text, member_count integer, external_count integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.id, g.name, g.description, c.members, c.external
    FROM app.account_group_member own
    JOIN app.account_group g ON g.id = own.group_id
   CROSS JOIN LATERAL (
     SELECT count(*)::integer AS members, (count(*) FILTER (WHERE r.workspace_id IS NULL AND r.key = 'guest'))::integer AS external
       FROM app.account_group_member gm
       JOIN app.workspace_member wm ON wm.workspace_id = gm.workspace_id AND wm.user_id = gm.user_id
       JOIN app.role r ON r.id = wm.role_id
      WHERE gm.group_id = g.id) c
   WHERE own.user_id = app.acting_account() AND own.workspace_id = ws AND app.acting_token() IS NULL
     AND (app.has_workspace_permission(ws, 'projects.create')
       OR app.has_workspace_permission(ws, 'teamspaces.create'))
$$;

-- Locks, in the order of the migration of the groups.

-- The group that becomes responsible and the one that is, before the place. With null for none.
CREATE FUNCTION app.lock_place_groups(p uuid, g uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id uuid;
BEGIN
  FOR id IN
    SELECT pg.group_id FROM app.place_group pg WHERE pg.place_id = p AND pg.responsible
    UNION SELECT g WHERE g IS NOT NULL ORDER BY 1
  LOOP
    PERFORM app.lock_group(id);
  END LOOP;
END;
$$;

-- For a new place with a responsible group: its first membership already locks the sequence of the
-- workspace, so the members are locked before it.
CREATE FUNCTION app.lock_group_accounts(g uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.lock_group(g);
  PERFORM app.lock_assignee(x.user_id)
     FROM (SELECT gm.user_id FROM app.account_group_member gm WHERE gm.group_id = g ORDER BY gm.user_id) x;
END;
$$;

-- As before, and the places the group is responsible for.
CREATE OR REPLACE FUNCTION app.lock_behind_group(g uuid, account uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id uuid;
BEGIN
  FOR id IN
    SELECT pg.place_id FROM app.place_group pg
     WHERE pg.group_id = g
       AND (account IS NULL OR pg.responsible OR app.role_has_permission(pg.role_id, 'project.manage'))
     ORDER BY pg.place_id
  LOOP
    PERFORM app.lock_place_members(id);
  END LOOP;
  FOR id IN
    SELECT gm.user_id FROM app.account_group_member gm
     WHERE gm.group_id = g AND (account IS NULL OR gm.user_id = account) ORDER BY gm.user_id
  LOOP
    PERFORM app.lock_assignee(id);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION app.lock_group_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  m app.account_group_member := COALESCE(NEW, OLD);
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace WHERE id = m.workspace_id) THEN
    PERFORM app.lock_group(m.group_id);
    IF TG_OP <> 'INSERT' THEN
      PERFORM app.lock_behind_group(m.group_id, m.user_id);
    ELSE
      PERFORM 1 FROM app.workspace_member w
        WHERE w.workspace_id = m.workspace_id AND w.user_id = m.user_id FOR KEY SHARE;
      PERFORM app.lock_assignee(m.user_id);
    END IF;
  END IF;
  RETURN m;
END;
$$;
CREATE OR REPLACE TRIGGER account_group_member_0_lock BEFORE INSERT OR UPDATE OR DELETE ON app.account_group_member
  FOR EACH ROW EXECUTE FUNCTION app.lock_group_member();

-- As before, and with a group that becomes responsible the one it replaces.
CREATE OR REPLACE FUNCTION app.lock_place_group() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g app.place_group := COALESCE(NEW, OLD);
  replaces boolean := TG_OP <> 'DELETE' AND NEW.responsible;
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace WHERE id = g.workspace_id)
     AND EXISTS (SELECT 1 FROM app.place WHERE id = g.place_id) THEN
    IF replaces THEN
      PERFORM app.lock_place_groups(g.place_id, g.group_id);
    ELSE
      PERFORM app.lock_group(g.group_id);
    END IF;
    PERFORM app.lock_place_members(g.place_id);
    PERFORM app.lock_assignee(x.user_id)
       FROM (SELECT DISTINCT gm.user_id FROM app.account_group_member gm
              WHERE gm.group_id = g.group_id
                 OR (replaces AND gm.group_id IN (
                      SELECT pg.group_id FROM app.place_group pg WHERE pg.place_id = g.place_id AND pg.responsible))
              ORDER BY gm.user_id) x;
  END IF;
  RETURN g;
END;
$$;

-- A place has one responsible group: naming another ends the former. AFTER, so that somebody who leads
-- both keeps what the new one gives, but before the entries in the sequence, which come per statement.
CREATE FUNCTION app.replace_responsible_group() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.place_group SET responsible = false
   WHERE place_id = NEW.place_id AND group_id <> NEW.group_id AND responsible;
  RETURN NULL;
END;
$$;
CREATE TRIGGER place_group_0_replace AFTER INSERT OR UPDATE OF responsible ON app.place_group
  FOR EACH ROW WHEN (NEW.responsible) EXECUTE FUNCTION app.replace_responsible_group();

-- The last manager of a place can be a lead.
CREATE OR REPLACE FUNCTION app.keep_group_manager() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  managed uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id) THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'account_group_member' THEN
    managed := ARRAY(SELECT pg.place_id FROM app.place_group pg
                      WHERE pg.group_id = OLD.group_id
                        AND ((OLD.lead AND pg.responsible)
                          OR (TG_OP = 'DELETE' AND app.role_has_permission(pg.role_id, 'project.manage'))));
  ELSIF EXISTS (SELECT 1 FROM app.account_group_member gm
                 WHERE gm.group_id = OLD.group_id
                   AND ((OLD.responsible AND gm.lead) OR app.role_has_permission(OLD.role_id, 'project.manage'))) THEN
    managed := ARRAY[OLD.place_id];
  END IF;
  IF EXISTS (SELECT 1 FROM app.place pl
              WHERE pl.id = ANY (managed) AND NOT app.place_has_other_manager(pl.id, NULL)) THEN
    RAISE EXCEPTION 'the last manager of a place stays'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'place_keeps_manager';
  END IF;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE TRIGGER account_group_member_0_manager_check AFTER UPDATE OR DELETE ON app.account_group_member
  FOR EACH ROW EXECUTE FUNCTION app.keep_group_manager();

-- As before, and a lead edits whatever the role of the group allows.
CREATE OR REPLACE FUNCTION app.release_group_tasks() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_TABLE_NAME = 'account_group_member' THEN
    IF TG_OP = 'UPDATE' AND NEW.lead THEN
      RETURN NEW;
    END IF;
    PERFORM app.release_place_tasks(OLD.user_id, ARRAY(
      SELECT pg.place_id FROM app.place_group pg
       WHERE pg.group_id = OLD.group_id
         AND CASE WHEN app.role_has_permission(pg.role_id, 'project.edit') THEN TG_OP = 'DELETE'
                  ELSE OLD.lead AND pg.responsible END
         AND NOT app.edits_place_otherwise(OLD.user_id, pg.place_id, OLD.group_id)));
  ELSE
    FOR account IN
      SELECT gm.user_id FROM app.account_group_member gm
       WHERE gm.group_id = OLD.group_id
         AND ((OLD.responsible AND gm.lead) OR app.role_has_permission(OLD.role_id, 'project.edit'))
         AND NOT (TG_OP = 'UPDATE'
           AND ((NEW.responsible AND gm.lead) OR app.role_has_permission(NEW.role_id, 'project.edit')))
         AND NOT app.edits_place_otherwise(gm.user_id, OLD.place_id, OLD.group_id)
       ORDER BY gm.user_id
    LOOP
      PERFORM app.release_place_tasks(account, ARRAY[OLD.place_id]);
    END LOOP;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE OR REPLACE TRIGGER account_group_member_assignee BEFORE UPDATE OR DELETE ON app.account_group_member
  FOR EACH ROW EXECUTE FUNCTION app.release_group_tasks();
CREATE OR REPLACE TRIGGER account_group_member_claims AFTER UPDATE OR DELETE ON app.account_group_member
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_claims_soon();
CREATE OR REPLACE TRIGGER account_group_member_released AFTER UPDATE OR DELETE ON app.account_group_member
  FOR EACH STATEMENT EXECUTE FUNCTION app.record_released_tasks();

-- As before. A new or former lead stays a member, so the access to no place begins or ends.
CREATE OR REPLACE FUNCTION app.record_group_member_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Not when the group or the workspace itself is being deleted.
  PERFORM app.append_change(g.workspace_id, NULL, 'group', g.id, 'upsert', g.version, NULL)
     FROM (SELECT x.id, x.workspace_id, x.version FROM app.account_group x
             JOIN app.workspace w ON w.id = x.workspace_id
            WHERE x.id IN (SELECT c.group_id FROM changed c) ORDER BY x.workspace_id, x.id) g;
  PERFORM app.append_change(p.workspace_id, p.place_id, p.kind || '_group', p.group_id, 'upsert', p.version, NULL)
     FROM (SELECT pg.* FROM app.place_group pg JOIN app.workspace w ON w.id = pg.workspace_id
            WHERE pg.group_id IN (SELECT c.group_id FROM changed c)
            ORDER BY pg.workspace_id, pg.place_id, pg.group_id) p;
  IF TG_OP = 'UPDATE' THEN
    RETURN NULL;
  END IF;
  PERFORM app.append_change(a.workspace_id, a.place_id, a.kind, a.place_id,
            CASE WHEN TG_OP = 'DELETE' THEN 'access_lost' ELSE 'access_gained' END, NULL, a.user_id)
     FROM (SELECT DISTINCT pg.workspace_id, pg.place_id, pg.kind, c.user_id
             FROM changed c
             JOIN app.place_group pg ON pg.group_id = c.group_id
             JOIN app.workspace w ON w.id = pg.workspace_id
            WHERE NOT EXISTS (SELECT 1 FROM app.place_member pm
                               WHERE pm.place_id = pg.place_id AND pm.user_id = c.user_id)
              AND NOT app.reaches_place_otherwise(c.user_id, pg.place_id, ARRAY(
                    SELECT o.group_id FROM changed o WHERE o.user_id = c.user_id))
              AND NOT (TG_OP = 'DELETE' AND app.loss_is_recorded(c.user_id, pg.place_id))
            ORDER BY pg.workspace_id, pg.place_id, c.user_id) a;
  RETURN NULL;
END;
$$;
CREATE TRIGGER account_group_member_changed AFTER UPDATE ON app.account_group_member
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.record_group_member_change();
