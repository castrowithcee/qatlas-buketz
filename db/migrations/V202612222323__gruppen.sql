-- Groups: accounts of a workspace that hold a role in a place together. A group has members and,
-- per place, one role, which every member has as long as they belong to it. Of several roles in a
-- place, own or through groups, the strongest one counts, because rights add up.

CREATE TABLE app.account_group (
  id           uuid        NOT NULL PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  description  text        NOT NULL DEFAULT '',
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id)
);
CREATE INDEX account_group_workspace_id_idx ON app.account_group (workspace_id);

CREATE TABLE app.account_group_member (
  group_id     uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  user_id      uuid        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id),
  FOREIGN KEY (group_id, workspace_id) REFERENCES app.account_group (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX account_group_member_account_idx ON app.account_group_member (user_id, workspace_id)
  INCLUDE (group_id);

CREATE TABLE app.place_group (
  place_id     uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  -- Repeats that of the place, for the entry of a role that ends together with its place.
  kind         text        NOT NULL,
  group_id     uuid        NOT NULL,
  role_id      uuid        NOT NULL REFERENCES app.role (id) ON DELETE RESTRICT,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (place_id, group_id),
  FOREIGN KEY (place_id, workspace_id, kind) REFERENCES app.place (id, workspace_id, kind) ON DELETE CASCADE,
  FOREIGN KEY (group_id, workspace_id) REFERENCES app.account_group (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX place_group_group_id_idx ON app.place_group (group_id)
  INCLUDE (place_id, workspace_id, role_id);
CREATE INDEX place_group_role_id_idx ON app.place_group (role_id);

-- What identifies a row never changes.
REVOKE UPDATE ON app.account_group, app.account_group_member, app.place_group FROM buketz_app;
GRANT UPDATE (name, description) ON app.account_group TO buketz_app;
GRANT UPDATE (role_id) ON app.place_group TO buketz_app;

CREATE TRIGGER account_group_version BEFORE UPDATE ON app.account_group
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();
CREATE TRIGGER place_group_version BEFORE UPDATE ON app.place_group
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();
CREATE TRIGGER place_group_role_check BEFORE INSERT OR UPDATE OF role_id ON app.place_group
  FOR EACH ROW EXECUTE FUNCTION app.check_place_member_role();
CREATE TRIGGER account_group_member_account BEFORE INSERT ON app.account_group_member
  FOR EACH ROW EXECUTE FUNCTION app.check_account_open('user_id');

-- The two ways to a role in a place, from the account and from the place. group_id is null for a
-- membership of its own. Owners have no role, see app.owned_places. For the planner to inline,
-- hence no definer and no search_path. Internal.

CREATE FUNCTION app.place_roles(account uuid)
  RETURNS TABLE (place_id uuid, workspace_id uuid, role_id uuid, group_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pm.place_id, pm.workspace_id, pm.role_id, NULL::uuid
    FROM app.place_member pm WHERE pm.user_id = account
  UNION ALL
  SELECT pg.place_id, pg.workspace_id, pg.role_id, pg.group_id
    FROM app.account_group_member gm JOIN app.place_group pg ON pg.group_id = gm.group_id
   WHERE gm.user_id = account
$$;

CREATE FUNCTION app.place_people(p uuid) RETURNS TABLE (user_id uuid, role_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pm.user_id, pm.role_id FROM app.place_member pm WHERE pm.place_id = p
  UNION ALL
  SELECT gm.user_id, pg.role_id
    FROM app.place_group pg JOIN app.account_group_member gm ON gm.group_id = pg.group_id
   WHERE pg.place_id = p
$$;
REVOKE EXECUTE ON FUNCTION app.place_roles(uuid), app.place_people(uuid) FROM PUBLIC;

-- As before, but with the roles through groups. ARRAY keeps the conditions lookups in small sets
-- instead of joins, and is faster than IN ... IS TRUE.
CREATE OR REPLACE FUNCTION app.account_places(account uuid, perm text)
  RETURNS TABLE (place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT r.place_id, r.workspace_id FROM app.place_roles(account) r
   WHERE r.workspace_id = ANY (ARRAY(
           SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account))
     AND r.role_id = ANY (ARRAY(
           SELECT x.id FROM app.role x JOIN app.role_permission rp ON rp.role_id = x.id
            WHERE x.level = 'project' AND rp.permission = perm))
  UNION ALL
  SELECT o.place_id, o.workspace_id FROM app.owned_places(account) o
   WHERE EXISTS (
     SELECT 1 FROM app.role_permission m JOIN app.role_permission rp ON rp.role_id = m.role_id
      WHERE m.permission = 'project.manage' AND rp.permission = perm)
$$;

-- As before, but each place once before the token is asked.
CREATE OR REPLACE FUNCTION app.places_with_permission(perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.place_id
    FROM (SELECT DISTINCT a.place_id, a.workspace_id
            FROM app.account_places(app.acting_account(), perm) a) p
   WHERE (SELECT app.acting_token()) IS NULL
      OR EXISTS (SELECT 1 FROM app.acting_token_covers(p.place_id, p.workspace_id))
$$;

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
     AND app.account_has_place_permission(c.user_id, p, perm)
$$;

CREATE OR REPLACE FUNCTION app.place_has_other_manager(p uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.place_people(p) pp JOIN app.auth_user u ON u.id = pp.user_id
     WHERE pp.user_id IS DISTINCT FROM account AND u.locked_at IS NULL
       AND app.role_has_permission(pp.role_id, 'project.manage')
  )
$$;

-- Who sees and changes groups. Not a token: an agent must not extend its own rights.

-- The groups an account sees, with their members: all for whoever manages members, those with a
-- role in a visible place, and to choose from, all for whoever manages a place. The last one needs
-- some right in the workspace, so that a guest does not learn who else the workspace deals with.
CREATE FUNCTION app.visible_groups() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.id FROM app.account_group g
   WHERE g.workspace_id IN (
     SELECT wm.workspace_id
       FROM app.workspace_member wm JOIN app.role_permission rp ON rp.role_id = wm.role_id
      WHERE wm.user_id = app.acting_account() AND app.token_covers_workspace(wm.workspace_id)
        AND (rp.permission = 'members.manage' OR EXISTS (
          SELECT 1 FROM app.account_places(app.acting_account(), 'project.manage') a
           WHERE a.workspace_id = wm.workspace_id)))
  UNION
  SELECT pg.group_id FROM app.place_group pg
   WHERE pg.place_id IN (SELECT app.places_with_permission('project.view'))
$$;

CREATE FUNCTION app.may_manage_groups(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT app.acting_token() IS NULL AND app.has_workspace_permission(ws, 'members.manage') $$;

CREATE FUNCTION app.may_manage_place_groups(p uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT app.acting_token() IS NULL AND app.has_place_permission(p, 'project.manage') $$;

-- Nobody gives more than they hold in the place themselves.
CREATE FUNCTION app.may_give_place_role(p uuid, role_uuid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM app.role_permission rp
     WHERE rp.role_id = role_uuid AND NOT app.has_place_permission(p, rp.permission))
$$;

-- The one rule for adding somebody to a group, also oneself: that gives them the roles of the group,
-- so it takes the same rights in every place. Managing members alone opens no content. An owner
-- holds them everywhere. VOLATILE, so that it sees a role that was given while the insert waited
-- for the lock of the group. Tells nothing about the places.
CREATE FUNCTION app.may_fill_group(g uuid) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.place_group pg
                      WHERE pg.group_id = g AND NOT app.may_give_place_role(pg.place_id, pg.role_id))
$$;

ALTER TABLE app.account_group ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_group_select ON app.account_group FOR SELECT
  USING (id IN (SELECT app.visible_groups()));
CREATE POLICY account_group_insert ON app.account_group FOR INSERT
  WITH CHECK (app.may_manage_groups(workspace_id));
CREATE POLICY account_group_update ON app.account_group FOR UPDATE
  USING (app.may_manage_groups(workspace_id)) WITH CHECK (app.may_manage_groups(workspace_id));
CREATE POLICY account_group_delete ON app.account_group FOR DELETE
  USING (app.may_manage_groups(workspace_id));

ALTER TABLE app.account_group_member ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_group_member_select ON app.account_group_member FOR SELECT
  USING (group_id IN (SELECT app.visible_groups()));
CREATE POLICY account_group_member_insert ON app.account_group_member FOR INSERT
  WITH CHECK (app.may_manage_groups(workspace_id) AND app.may_fill_group(group_id));
CREATE POLICY account_group_member_delete ON app.account_group_member FOR DELETE
  USING (app.may_manage_groups(workspace_id));

ALTER TABLE app.place_group ENABLE ROW LEVEL SECURITY;
CREATE POLICY place_group_select ON app.place_group FOR SELECT
  USING (place_id IN (SELECT app.places_with_permission('project.view')));
CREATE POLICY place_group_insert ON app.place_group FOR INSERT
  WITH CHECK (app.may_manage_place_groups(place_id) AND app.may_give_place_role(place_id, role_id)
              AND group_id IN (SELECT app.visible_groups()));
CREATE POLICY place_group_update ON app.place_group FOR UPDATE
  USING (app.may_manage_place_groups(place_id))
  WITH CHECK (app.may_manage_place_groups(place_id) AND app.may_give_place_role(place_id, role_id));
CREATE POLICY place_group_delete ON app.place_group FOR DELETE
  USING (app.may_manage_place_groups(place_id));

-- As before, but not every member of the workspace sees every group.
ALTER POLICY change_select ON app.change
  USING (
    CASE
      WHEN kind = 'access_lost' THEN
        account_id = (SELECT app.acting_account())
        AND CASE WHEN project_id IS NULL THEN app.token_reaches_workspace(workspace_id)
                 ELSE app.token_covers_project(project_id) END
      WHEN account_id <> (SELECT app.acting_account()) THEN false
      WHEN object_type = 'saved_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.saved_view v WHERE v.shared)
      WHEN project_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
      WHEN object_type = 'workspace_member' AND object_id <> (SELECT app.acting_account()) THEN
        app.has_workspace_permission(workspace_id, 'members.manage')
      WHEN object_type = 'group' THEN
        object_id IN (SELECT app.visible_groups())
        OR app.has_workspace_permission(workspace_id, 'members.manage')
      ELSE app.is_workspace_member(workspace_id)
    END);

-- Locks. The order for everybody: workspace, groups, places, rows of memberships, accounts
-- (app.lock_assignee), each by id, then tasks and at last the sequence of the workspace.

-- Whoever changes the members of a group or its roles goes one after the other, src/lib/groups too.
CREATE FUNCTION app.lock_group(g uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT pg_advisory_xact_lock(hashtextextended('account-group:' || g, 0)) $$;

-- For the end of a membership in the group: the places the group manages, then the account. With null
-- for the end of the group: all its places, then all its members.
CREATE FUNCTION app.lock_behind_group(g uuid, account uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id uuid;
BEGIN
  FOR id IN
    SELECT pg.place_id FROM app.place_group pg
     WHERE pg.group_id = g AND (account IS NULL OR app.role_has_permission(pg.role_id, 'project.manage'))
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
REVOKE EXECUTE ON FUNCTION app.lock_behind_group(uuid, uuid) FROM PUBLIC;

-- As before, and first the groups of the account, whose roles then stay as they are. Whoever ends a
-- workspace membership calls it before the statement: a BEFORE trigger runs with the row locked.
CREATE OR REPLACE FUNCTION app.lock_managed_places(account uuid, ws uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id uuid;
BEGIN
  FOR id IN
    SELECT gm.group_id FROM app.account_group_member gm
     WHERE gm.user_id = account AND (ws IS NULL OR gm.workspace_id = ws) ORDER BY gm.group_id
  LOOP
    PERFORM app.lock_group(id);
  END LOOP;
  FOR id IN
    SELECT DISTINCT r.place_id FROM app.place_roles(account) r
     WHERE (ws IS NULL OR r.workspace_id = ws) AND app.role_has_permission(r.role_id, 'project.manage')
     ORDER BY r.place_id
  LOOP
    PERFORM app.lock_place_members(id);
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION app.lock_managed_places(uuid, uuid) TO buketz_app;

CREATE OR REPLACE FUNCTION app.lock_account_roles(account uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  workspaces uuid[] := ARRAY(
    SELECT m.workspace_id FROM app.workspace_member m WHERE m.user_id = account ORDER BY m.workspace_id);
  groups uuid[];
  places uuid[];
  id uuid;
BEGIN
  FOREACH id IN ARRAY workspaces LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || id, 0));
  END LOOP;
  groups := ARRAY(
    SELECT m.group_id FROM app.account_group_member m WHERE m.user_id = account ORDER BY m.group_id);
  FOREACH id IN ARRAY groups LOOP
    PERFORM app.lock_group(id);
  END LOOP;
  places := ARRAY(
    SELECT DISTINCT r.place_id FROM app.place_roles(account) r
     WHERE app.role_has_permission(r.role_id, 'project.manage') ORDER BY r.place_id);
  FOREACH id IN ARRAY places LOOP
    PERFORM app.lock_place_members(id);
  END LOOP;
  RETURN workspaces || groups || places;
END;
$$;

CREATE OR REPLACE FUNCTION app.check_account_roles(account uuid, locked uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace_member m
              WHERE m.user_id = account AND m.workspace_id <> ALL (locked))
     OR EXISTS (SELECT 1 FROM app.account_group_member m
                 WHERE m.user_id = account AND m.group_id <> ALL (locked))
     OR EXISTS (SELECT 1 FROM app.place_roles(account) r
                 WHERE app.role_has_permission(r.role_id, 'project.manage')
                   AND r.place_id <> ALL (locked)) THEN
    RAISE EXCEPTION 'could not serialize the change of an account' USING ERRCODE = 'serialization_failure';
  END IF;
END;
$$;

-- As before, and a place counts once, however many roles the account manages it with.
CREATE OR REPLACE FUNCTION app.last_holder_of(account uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH held AS (
    SELECT EXISTS (SELECT 1 FROM app.instance_admin WHERE user_id = account)
           AND NOT EXISTS (
             SELECT 1 FROM app.instance_admin a JOIN app.auth_user u ON u.id = a.user_id
              WHERE a.user_id <> account AND u.locked_at IS NULL) AS instance,
           (SELECT jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'lastOwner', l.owner)
                             ORDER BY lower(w.name), w.id)
              FROM (SELECT m.workspace_id,
                           app.role_has_permission(m.role_id, 'places.manage')
                             AND NOT app.workspace_has_other_owner(m.workspace_id, account) AS owner,
                           app.role_has_permission(m.role_id, 'members.manage')
                             AND NOT app.workspace_has_other_manager(m.workspace_id, account) AS manager
                      FROM app.workspace_member m WHERE m.user_id = account) l
              JOIN app.workspace w ON w.id = l.workspace_id
             WHERE l.owner OR l.manager) AS workspaces,
           (SELECT jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'places', l.places)
                             ORDER BY lower(w.name), w.id)
              FROM (SELECT r.workspace_id, count(DISTINCT r.place_id) AS places FROM app.place_roles(account) r
                     WHERE app.role_has_permission(r.role_id, 'project.manage')
                       AND NOT app.place_has_other_manager(r.place_id, account)
                     GROUP BY r.workspace_id) l
              JOIN app.workspace w ON w.id = l.workspace_id) AS places
  )
  SELECT jsonb_build_object(
           'status', 'last_holder',
           'instanceAdmin', instance,
           'workspaces', COALESCE(workspaces, '[]'),
           'places', COALESCE(places, '[]'))
    FROM held
   WHERE instance OR workspaces IS NOT NULL OR places IS NOT NULL
$$;

-- The triggers of the two tables take the locks themselves, also for a change past the operations.
-- The names sort first. With the workspace everything goes, and with the place its lock is moot.
-- The accounts are locked for every change, so that two that touch the access of one account see
-- each other: otherwise two losses at the same moment could each count on the other role. The row
-- of the workspace membership comes before, the foreign key would lock it only afterwards.
CREATE FUNCTION app.lock_group_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  m app.account_group_member := COALESCE(NEW, OLD);
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace WHERE id = m.workspace_id) THEN
    PERFORM app.lock_group(m.group_id);
    IF TG_OP = 'DELETE' THEN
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
CREATE TRIGGER account_group_member_0_lock BEFORE INSERT OR DELETE ON app.account_group_member
  FOR EACH ROW EXECUTE FUNCTION app.lock_group_member();

CREATE FUNCTION app.lock_place_group() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g app.place_group := COALESCE(NEW, OLD);
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace WHERE id = g.workspace_id)
     AND EXISTS (SELECT 1 FROM app.place WHERE id = g.place_id) THEN
    PERFORM app.lock_group(g.group_id);
    PERFORM app.lock_place_members(g.place_id);
    PERFORM app.lock_assignee(x.user_id)
       FROM (SELECT gm.user_id FROM app.account_group_member gm
              WHERE gm.group_id = g.group_id ORDER BY gm.user_id) x;
  END IF;
  RETURN g;
END;
$$;
CREATE TRIGGER place_group_0_lock BEFORE INSERT OR UPDATE OR DELETE ON app.place_group
  FOR EACH ROW EXECUTE FUNCTION app.lock_place_group();

-- A membership of its own can now be one of several roles, too.
CREATE FUNCTION app.lock_place_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.workspace_member w
    WHERE w.workspace_id = NEW.workspace_id AND w.user_id = NEW.user_id FOR KEY SHARE;
  PERFORM app.lock_assignee(NEW.user_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER place_member_0_access_lock BEFORE INSERT ON app.place_member
  FOR EACH ROW EXECUTE FUNCTION app.lock_place_member();

-- The roles of a group end before its members do: the triggers below ask for the members of a role
-- that ends, and the cascades keep no order.
CREATE FUNCTION app.end_group_roles() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id) THEN
    PERFORM app.lock_group(OLD.id);
    PERFORM app.lock_behind_group(OLD.id, NULL);
    DELETE FROM app.place_group WHERE group_id = OLD.id;
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER account_group_roles BEFORE DELETE ON app.account_group
  FOR EACH ROW EXECUTE FUNCTION app.end_group_roles();

-- The last manager of a place, see app.keep_place_manager. Counts after the statement. An empty
-- group manages nothing, so its role can go.
CREATE FUNCTION app.keep_group_manager() RETURNS trigger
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
                      WHERE pg.group_id = OLD.group_id AND app.role_has_permission(pg.role_id, 'project.manage'));
  ELSIF app.role_has_permission(OLD.role_id, 'project.manage')
        AND EXISTS (SELECT 1 FROM app.account_group_member gm WHERE gm.group_id = OLD.group_id) THEN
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
CREATE TRIGGER account_group_member_0_manager_check AFTER DELETE ON app.account_group_member
  FOR EACH ROW EXECUTE FUNCTION app.keep_group_manager();
CREATE TRIGGER place_group_0_manager_check AFTER UPDATE OR DELETE ON app.place_group
  FOR EACH ROW EXECUTE FUNCTION app.keep_group_manager();

-- Tasks of somebody who may no longer edit them. BEFORE, because the AFTER triggers lock the
-- sequence of the workspace, and nothing may wait for a task then.

-- Whether the account keeps the right to edit in the place without the role through the group, or
-- without its own membership with null. Asked while that row is still there.
CREATE FUNCTION app.edits_place_otherwise(account uuid, p uuid, without uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.place_roles(account) r
                  WHERE r.place_id = p AND r.group_id IS DISTINCT FROM without
                    AND app.role_has_permission(r.role_id, 'project.edit'))
      OR EXISTS (SELECT 1 FROM app.owned_places(account) o WHERE o.place_id = p)
$$;

-- Releases the tasks of the account that only the given places allowed it to edit. The caller holds
-- app.lock_assignee.
CREATE FUNCTION app.release_place_tasks(account uuid, places uuid[]) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.release_tasks(account, ARRAY(
    SELECT t.id FROM app.task t
     WHERE t.assignee_id = account
       AND EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = t.id AND tp.project_id = ANY (places))
       AND NOT EXISTS (SELECT 1 FROM app.task_project tp
                        WHERE tp.task_id = t.id AND tp.project_id <> ALL (places)
                          AND app.account_has_place_permission(account, tp.project_id, 'project.edit'))))
$$;
REVOKE EXECUTE ON FUNCTION app.edits_place_otherwise(uuid, uuid, uuid), app.release_place_tasks(uuid, uuid[])
  FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.release_assigned_tasks() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- The workspace itself is being deleted, or the new role allows editing as well.
  IF NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id)
     OR (TG_OP = 'UPDATE' AND app.role_has_permission(NEW.role_id, 'project.edit')) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  PERFORM app.lock_assignee(OLD.user_id);
  IF NOT app.edits_place_otherwise(OLD.user_id, OLD.place_id, NULL) THEN
    PERFORM app.release_place_tasks(OLD.user_id, ARRAY[OLD.place_id]);
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE FUNCTION app.release_group_tasks() RETURNS trigger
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
    PERFORM app.release_place_tasks(OLD.user_id, ARRAY(
      SELECT pg.place_id FROM app.place_group pg
       WHERE pg.group_id = OLD.group_id AND app.role_has_permission(pg.role_id, 'project.edit')
         AND NOT app.edits_place_otherwise(OLD.user_id, pg.place_id, OLD.group_id)));
  ELSIF app.role_has_permission(OLD.role_id, 'project.edit')
        AND NOT (TG_OP = 'UPDATE' AND app.role_has_permission(NEW.role_id, 'project.edit')) THEN
    FOR account IN
      SELECT gm.user_id FROM app.account_group_member gm
       WHERE gm.group_id = OLD.group_id
         AND NOT app.edits_place_otherwise(gm.user_id, OLD.place_id, OLD.group_id)
       ORDER BY gm.user_id
    LOOP
      PERFORM app.release_place_tasks(account, ARRAY[OLD.place_id]);
    END LOOP;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER account_group_member_assignee BEFORE DELETE ON app.account_group_member
  FOR EACH ROW EXECUTE FUNCTION app.release_group_tasks();
CREATE TRIGGER place_group_assignee BEFORE UPDATE OR DELETE ON app.place_group
  FOR EACH ROW EXECUTE FUNCTION app.release_group_tasks();

CREATE OR REPLACE FUNCTION app.release_owned_tasks() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id)
     AND NOT (TG_OP = 'UPDATE' AND app.role_has_permission(NEW.role_id, 'places.manage')) THEN
    PERFORM app.lock_assignee(OLD.user_id);
    PERFORM app.release_tasks(OLD.user_id, ARRAY(
      SELECT t.id FROM app.task t
       WHERE t.workspace_id = OLD.workspace_id AND t.assignee_id = OLD.user_id
         AND NOT (TG_OP = 'UPDATE' AND EXISTS (
           SELECT 1 FROM app.task_project tp
             JOIN app.place_roles(OLD.user_id) r ON r.place_id = tp.project_id
            WHERE tp.task_id = t.id AND app.role_has_permission(r.role_id, 'project.edit')))));
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- Claims and the entries of released tasks. Once per statement: a group has many members.
CREATE TRIGGER account_group_member_claims AFTER DELETE ON app.account_group_member
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_claims_soon();
CREATE TRIGGER place_group_claims AFTER UPDATE OR DELETE ON app.place_group
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_claims_soon();
CREATE TRIGGER account_group_member_released AFTER DELETE ON app.account_group_member
  FOR EACH STATEMENT EXECUTE FUNCTION app.record_released_tasks();
CREATE TRIGGER place_group_released AFTER UPDATE OR DELETE ON app.place_group
  FOR EACH STATEMENT EXECUTE FUNCTION app.record_released_tasks();

-- The entries about access. A role tells of it only when it is the first or the last way into the
-- place. When several end together, by cascade, each finds the others gone, so the first one
-- records the loss and the others find that entry.

CREATE INDEX change_access_idx ON app.change (account_id, project_id, seq) WHERE account_id IS NOT NULL;

CREATE FUNCTION app.loss_is_recorded(account uuid, p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE((SELECT c.kind = 'access_lost' FROM app.change c
                    WHERE c.account_id = account AND c.project_id = p AND c.created_at >= now()
                    ORDER BY c.seq DESC LIMIT 1), false)
$$;

-- Whether the account reaches the place, leaving aside its own membership and the given groups.
CREATE FUNCTION app.reaches_place_otherwise(account uuid, p uuid, without uuid[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.place_roles(account) r
                  WHERE r.place_id = p AND r.group_id IS NOT NULL AND r.group_id <> ALL (without))
      OR EXISTS (SELECT 1 FROM app.owned_places(account) o WHERE o.place_id = p)
$$;
REVOKE EXECUTE ON FUNCTION app.loss_is_recorded(uuid, uuid), app.reaches_place_otherwise(uuid, uuid, uuid[])
  FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.record_membership_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  m jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  ws uuid := m ->> 'workspace_id';
  account uuid := m ->> 'user_id';
  place uuid := m ->> 'place_id';
  scope text := CASE WHEN place IS NULL THEN 'workspace' ELSE m ->> 'kind' END;
BEGIN
  -- The workspace itself is being deleted.
  IF NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = ws) THEN
    RETURN NULL;
  END IF;
  PERFORM app.append_change(ws, place, scope || '_member', account,
    CASE WHEN TG_OP = 'DELETE' THEN 'delete' ELSE 'upsert' END, NULL, NULL);
  IF TG_OP <> 'UPDATE' AND (place IS NULL OR NOT (
       app.reaches_place_otherwise(account, place, '{}')
       OR (TG_OP = 'DELETE' AND app.loss_is_recorded(account, place)))) THEN
    PERFORM app.append_change(ws, place, scope, COALESCE(place, ws),
      CASE WHEN TG_OP = 'DELETE' THEN 'access_lost' ELSE 'access_gained' END, NULL, account);
  END IF;
  RETURN NULL;
END;
$$;

-- As before, but a role through a group counts like a membership. When the workspace membership ends,
-- both kinds are gone by now, and their own triggers follow, see app.loss_is_recorded.
CREATE OR REPLACE FUNCTION app.record_owner_access() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  m app.workspace_member := COALESCE(NEW, OLD);
  was boolean := TG_OP <> 'INSERT' AND app.role_has_permission(OLD.role_id, 'places.manage');
  is_owner boolean := TG_OP <> 'DELETE' AND app.role_has_permission(NEW.role_id, 'places.manage');
BEGIN
  IF was = is_owner OR NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = m.workspace_id) THEN
    RETURN NULL;
  END IF;
  PERFORM app.append_change(m.workspace_id, p.id, p.kind, p.id,
            CASE WHEN was THEN 'access_lost' ELSE 'access_gained' END, NULL, m.user_id)
     FROM (SELECT pl.id, pl.kind FROM app.place pl
            WHERE pl.workspace_id = m.workspace_id AND app.owner_reaches(pl.kind)
              AND NOT EXISTS (SELECT 1 FROM app.place_roles(m.user_id) r WHERE r.place_id = pl.id)
            ORDER BY pl.id) p;
  RETURN NULL;
END;
$$;

-- Per statement, so that rows that arise together do not count on each other. The members of a
-- group are part of it and of every place where it has a role, hence an entry for each.
CREATE FUNCTION app.record_group_member_change() RETURNS trigger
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
CREATE TRIGGER account_group_member_added AFTER INSERT ON app.account_group_member
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.record_group_member_change();
CREATE TRIGGER account_group_member_removed AFTER DELETE ON app.account_group_member
  REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.record_group_member_change();

CREATE FUNCTION app.record_place_group_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.append_change(p.workspace_id, p.place_id, p.kind || '_group', p.group_id,
            CASE WHEN TG_OP = 'DELETE' THEN 'delete' ELSE 'upsert' END, p.version, NULL)
     FROM (SELECT c.* FROM changed c JOIN app.workspace w ON w.id = c.workspace_id
            ORDER BY c.workspace_id, c.place_id, c.group_id) p;
  IF TG_OP = 'UPDATE' THEN
    RETURN NULL;
  END IF;
  PERFORM app.append_change(a.workspace_id, a.place_id, a.kind, a.place_id,
            CASE WHEN TG_OP = 'DELETE' THEN 'access_lost' ELSE 'access_gained' END, NULL, a.user_id)
     FROM (SELECT DISTINCT c.workspace_id, c.place_id, c.kind, gm.user_id
             FROM changed c
             JOIN app.account_group_member gm ON gm.group_id = c.group_id
             JOIN app.workspace w ON w.id = c.workspace_id
            WHERE NOT EXISTS (SELECT 1 FROM app.place_member pm
                               WHERE pm.place_id = c.place_id AND pm.user_id = gm.user_id)
              AND NOT app.reaches_place_otherwise(gm.user_id, c.place_id, ARRAY(
                    SELECT o.group_id FROM changed o WHERE o.place_id = c.place_id))
              AND NOT (TG_OP = 'DELETE' AND app.loss_is_recorded(gm.user_id, c.place_id))
            ORDER BY c.workspace_id, c.place_id, gm.user_id) a;
  RETURN NULL;
END;
$$;
CREATE TRIGGER place_group_added AFTER INSERT ON app.place_group
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.record_place_group_change();
CREATE TRIGGER place_group_changed AFTER UPDATE ON app.place_group
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.record_place_group_change();
CREATE TRIGGER place_group_removed AFTER DELETE ON app.place_group
  REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.record_place_group_change();
