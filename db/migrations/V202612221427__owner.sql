-- Owners: the workspace role above admin. places.manage gives the rights of a manager in every
-- place of the workspace, without a membership there. Whoever holds it is an owner, every check
-- asks for the permission. Only the first owner of a new workspace hangs on the predefined role.

INSERT INTO app.role (key, name) VALUES ('owner', 'Owner');
INSERT INTO app.role_permission (role_id, permission)
SELECT o.id, p.permission
  FROM app.role o
 CROSS JOIN (SELECT 'places.manage' AS permission
             UNION
             SELECT rp.permission FROM app.role a JOIN app.role_permission rp ON rp.role_id = a.id
              WHERE a.workspace_id IS NULL AND a.key = 'admin') p
 WHERE o.workspace_id IS NULL AND o.key = 'owner';

-- The kinds of place an owner reaches. Named one by one, so that a new kind stays closed until it
-- is added here. The next two are for the planner to inline, hence no definer and no search_path.
CREATE FUNCTION app.owner_reaches(kind text) RETURNS boolean
  LANGUAGE sql IMMUTABLE AS $$ SELECT kind IN ('project', 'teamspace') $$;

CREATE FUNCTION app.owned_places(account uuid) RETURNS TABLE (place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pl.id, pl.workspace_id
    FROM app.workspace_member wm
    JOIN app.role_permission rp ON rp.role_id = wm.role_id AND rp.permission = 'places.manage'
    JOIN app.place pl ON pl.workspace_id = wm.workspace_id
   WHERE wm.user_id = account AND app.owner_reaches(pl.kind)
$$;
REVOKE EXECUTE ON FUNCTION app.owned_places(uuid) FROM PUBLIC;

-- As before, and the places of an owner with every permission that comes with project.manage. An
-- owner who is a member too can appear twice.
CREATE OR REPLACE FUNCTION app.account_places(account uuid, perm text)
  RETURNS TABLE (place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pm.place_id, pm.workspace_id FROM app.place_member pm
   WHERE pm.user_id = account
     AND (pm.workspace_id IN (
           SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account)) IS TRUE
     AND (pm.role_id IN (
           SELECT r.id FROM app.role r JOIN app.role_permission rp ON rp.role_id = r.id
            WHERE r.level = 'project' AND rp.permission = perm)) IS TRUE
  UNION ALL
  SELECT o.place_id, o.workspace_id FROM app.owned_places(account) o
   WHERE EXISTS (
     SELECT 1 FROM app.role_permission m JOIN app.role_permission rp ON rp.role_id = m.role_id
      WHERE m.permission = 'project.manage' AND rp.permission = perm)
$$;

-- As before, each place once.
CREATE OR REPLACE FUNCTION app.places_with_permission(perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT a.place_id FROM app.account_places(app.acting_account(), perm) a
   WHERE (SELECT app.acting_token()) IS NULL
      OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id))
$$;

-- Everybody who holds the permission in the place: its members and the owners. For the lists of
-- people to choose from, asked by who sees the place.
CREATE FUNCTION app.accounts_with_permission(p uuid, perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.user_id
    FROM (SELECT pm.user_id FROM app.place_member pm WHERE pm.place_id = p
          UNION
          SELECT wm.user_id FROM app.place pl JOIN app.workspace_member wm ON wm.workspace_id = pl.workspace_id
           WHERE pl.id = p AND app.role_has_permission(wm.role_id, 'places.manage')) c
   WHERE app.has_place_permission(p, 'project.view')
     AND app.account_has_place_permission(c.user_id, p, perm)
$$;

-- Who manages members gives only roles whose permissions they hold themselves, and only an owner
-- changes an owner.

CREATE FUNCTION app.may_assign_role(ws uuid, role_uuid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_workspace_permission(ws, 'members.manage') AND NOT EXISTS (
    SELECT 1 FROM app.role_permission rp
     WHERE rp.role_id = role_uuid AND NOT app.has_workspace_permission(ws, rp.permission))
$$;

CREATE FUNCTION app.may_change_holder(ws uuid, role_uuid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_workspace_permission(ws, 'members.manage')
     AND (NOT app.role_has_permission(role_uuid, 'places.manage')
       OR app.has_workspace_permission(ws, 'places.manage'))
$$;

CREATE FUNCTION app.is_owner_role(role_uuid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.role WHERE id = role_uuid AND workspace_id IS NULL AND key = 'owner')
$$;

-- The instance admin sees the owners of any workspace and adds the first one, instead of the admins.
ALTER POLICY workspace_member_select ON app.workspace_member
  USING (
    app.is_workspace_member(workspace_id)
    OR (app.is_instance_admin() AND app.is_owner_role(role_id))
  );
ALTER POLICY workspace_member_insert ON app.workspace_member
  WITH CHECK (
    app.may_assign_role(workspace_id, role_id)
    OR (
      app.is_instance_admin()
      AND app.is_owner_role(role_id)
      AND NOT app.workspace_has_members(workspace_id)
    )
  );
ALTER POLICY workspace_member_update ON app.workspace_member
  USING (app.may_change_holder(workspace_id, role_id))
  WITH CHECK (app.may_assign_role(workspace_id, role_id));
ALTER POLICY workspace_member_delete ON app.workspace_member
  USING (app.may_change_holder(workspace_id, role_id));
DROP FUNCTION app.is_admin_role(uuid);

-- The same for invitations. They have no policies, because accepting one has no acting account.
-- That only sets accepted_at, which is not checked. Like a policy this binds the runtime role alone,
-- not the deletion of an account, which runs as the owner of the tables.
CREATE FUNCTION app.check_invitation_right() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (OLD.workspace_id IS NOT NULL AND NOT app.may_change_holder(OLD.workspace_id, OLD.role_id))
     OR (NEW.workspace_id IS NOT NULL AND NOT app.may_assign_role(NEW.workspace_id, NEW.role_id)) THEN
    RAISE EXCEPTION 'the invitation is beyond the rights of the acting account'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER invitation_right
  BEFORE INSERT OR DELETE OR UPDATE OF email, token_hash, expires_at, workspace_id, role_id ON app.invitation
  FOR EACH ROW WHEN (current_user = 'buketz_app')
  EXECUTE FUNCTION app.check_invitation_right();

-- The last owner of a workspace stays, like the last manager of a place: on every way, and only an
-- account that is not locked counts. With the workspace itself its members go.

CREATE FUNCTION app.workspace_has_other_owner(ws uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id
     WHERE m.workspace_id = ws AND m.user_id IS DISTINCT FROM account AND u.locked_at IS NULL
       AND app.role_has_permission(m.role_id, 'places.manage')
  )
$$;

-- Locks before the change, with the key of src/lib/workspaces/members.ts and app.lock_account_roles,
-- and counts after the statement, with a snapshot taken then.
CREATE FUNCTION app.keep_workspace_owner() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id) THEN
    IF TG_WHEN = 'BEFORE' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || OLD.workspace_id, 0));
    ELSIF NOT app.workspace_has_other_owner(OLD.workspace_id, NULL) THEN
      RAISE EXCEPTION 'the last owner of a workspace stays'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'workspace_keeps_owner';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
-- The names sort before workspace_member_0_place_locks: workspaces are locked before places.
CREATE TRIGGER workspace_member_0_owner_lock BEFORE UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW WHEN (app.role_has_permission(OLD.role_id, 'places.manage'))
  EXECUTE FUNCTION app.keep_workspace_owner();
CREATE TRIGGER workspace_member_0_owner_check AFTER UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW WHEN (app.role_has_permission(OLD.role_id, 'places.manage'))
  EXECUTE FUNCTION app.keep_workspace_owner();

-- As before, and the workspaces without another owner. lastOwner tells which of the two it is.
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
              FROM (SELECT m.workspace_id, count(*) AS places FROM app.place_member m
                     WHERE m.user_id = account AND app.role_has_permission(m.role_id, 'project.manage')
                       AND NOT app.place_has_other_manager(m.place_id, account)
                     GROUP BY m.workspace_id) l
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

-- What ends with the right to edit. The caller holds app.lock_assignee. Who records the change is
-- app.record_released_tasks, once nothing waits for a lock any more. Internal.
CREATE FUNCTION app.release_tasks(account uuid, tasks uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  released uuid[];
BEGIN
  WITH gone AS (
    UPDATE app.task t SET assignee_id = NULL
     WHERE t.id = ANY (tasks) AND t.assignee_id = account
    RETURNING t.id, t.workspace_id
  ), entries AS (
    INSERT INTO app.task_history (task_id, workspace_id, field, old_value)
    SELECT id, workspace_id, 'assignee', to_jsonb(account) FROM gone
  )
  SELECT array_agg(id ORDER BY id) INTO released FROM gone;
  IF released IS NOT NULL THEN
    PERFORM set_config('buketz.released_tasks',
      (COALESCE(NULLIF(current_setting('buketz.released_tasks', true), '')::uuid[], '{}') || released)::text,
      true);
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.release_tasks(uuid, uuid[]) FROM PUBLIC;

-- As before, but an owner keeps the tasks without the membership. The lock comes first: this and
-- the end of the ownership then see each other.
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
  IF NOT EXISTS (SELECT 1 FROM app.owned_places(OLD.user_id) o WHERE o.place_id = OLD.place_id) THEN
    PERFORM app.release_tasks(OLD.user_id, ARRAY(
      SELECT t.id FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id
       WHERE tp.project_id = OLD.place_id AND t.assignee_id = OLD.user_id
         AND NOT app.account_has_task_permission(OLD.user_id, t.id, 'project.edit', OLD.place_id)));
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- An owner who no longer is one keeps the tasks that a membership in one of their places still
-- allows to edit. BEFORE for the reason given at app.release_assigned_tasks.
CREATE FUNCTION app.release_owned_tasks() RETURNS trigger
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
             JOIN app.place_member pm ON pm.place_id = tp.project_id AND pm.user_id = OLD.user_id
            WHERE tp.task_id = t.id AND app.role_has_permission(pm.role_id, 'project.edit')))));
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER workspace_member_assignee BEFORE UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW WHEN (app.role_has_permission(OLD.role_id, 'places.manage'))
  EXECUTE FUNCTION app.release_owned_tasks();
CREATE TRIGGER workspace_member_released AFTER UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW WHEN (app.role_has_permission(OLD.role_id, 'places.manage'))
  EXECUTE FUNCTION app.record_released_tasks();
CREATE TRIGGER workspace_member_claims AFTER UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW WHEN (app.role_has_permission(OLD.role_id, 'places.manage'))
  EXECUTE FUNCTION app.end_claims_soon();

-- As before, but a membership in a place neither gives nor takes the access of an owner, and one that
-- ended together with the ownership is recorded by app.record_owner_access already.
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
  IF TG_OP <> 'UPDATE'
     AND NOT EXISTS (SELECT 1 FROM app.owned_places(account) o WHERE o.place_id = place)
     AND NOT (TG_OP = 'DELETE' AND place IS NOT NULL
       AND strpos(COALESCE(current_setting('buketz.ended_owners', true), ''), ws || ':' || account) > 0) THEN
    PERFORM app.append_change(ws, place, scope, COALESCE(place, ws),
      CASE WHEN TG_OP = 'DELETE' THEN 'access_lost' ELSE 'access_gained' END, NULL, account);
  END IF;
  RETURN NULL;
END;
$$;

-- Becoming and no longer being an owner opens and closes every place without a membership of the
-- account. When the workspace membership ends, that is every place: those in the places are gone by
-- now, and app.record_membership_change, which runs for them afterwards, does not repeat it: it finds
-- the owner in buketz.ended_owners, a list because an account can go from several workspaces at once.
CREATE FUNCTION app.record_owner_access() RETURNS trigger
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
              AND NOT EXISTS (SELECT 1 FROM app.place_member pm
                               WHERE pm.place_id = pl.id AND pm.user_id = m.user_id)
            ORDER BY pl.id) p;
  IF TG_OP = 'DELETE' THEN
    PERFORM set_config('buketz.ended_owners',
      concat_ws(' ', current_setting('buketz.ended_owners', true), m.workspace_id || ':' || m.user_id), true);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_member_owner_access AFTER INSERT OR UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.record_owner_access();

-- Existing workspaces, last, so that the new owners find their places in the sequence. The admin
-- who was there first becomes the owner, without a single first one all of them. Locked accounts
-- step back: they do not count as owners.
WITH admins AS (
  SELECT m.workspace_id, m.user_id, m.created_at,
         rank() OVER (PARTITION BY m.workspace_id ORDER BY u.locked_at IS NOT NULL) AS choice
    FROM app.workspace_member m
    JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL AND r.key = 'admin'
    JOIN app.auth_user u ON u.id = m.user_id
), ranked AS (
  SELECT a.*, rank() OVER (PARTITION BY a.workspace_id ORDER BY a.created_at) AS place
    FROM admins a WHERE a.choice = 1
), counted AS (
  SELECT r.*, count(*) FILTER (WHERE r.place = 1) OVER (PARTITION BY r.workspace_id) AS firsts FROM ranked r
)
UPDATE app.workspace_member m
   SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner')
  FROM counted c
 WHERE c.workspace_id = m.workspace_id AND c.user_id = m.user_id AND (c.place = 1 OR c.firsts > 1);

-- Whoever accepts the invitation as admin of a workspace without members becomes its first owner.
UPDATE app.invitation i
   SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner')
 WHERE i.accepted_at IS NULL
   AND i.role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'admin')
   AND NOT app.workspace_has_members(i.workspace_id);
