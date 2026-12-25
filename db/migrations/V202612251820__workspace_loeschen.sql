-- Deletes a workspace for 30 days, in which an owner can take it back. Only the mark below tells of it,
-- nothing in the workspace is touched: memberships, shares, tokens, webhooks and links stay as they are and
-- count again with the mark gone. Only the time of single objects in the trash goes on.
--
-- What everything rests on, from the bottom up:
--   app.account_places_with_trash  no account has a right in a place of it
--   app.is_place_trashed           its places count as deleted, for what asks for no account, such as public
--                                  links, guests, apps, rules and webhooks
--   app.is_workspace_member, app.has_workspace_permission, app.workspaces_in_person and what else asks for the
--                                  membership itself
-- What asks app.workspace_member directly still finds the memberships, because they can end meanwhile.

-- A table of its own: whoever reads app.workspace must not learn of it, but for the instance admin.
CREATE TABLE app.deleted_workspace (
  workspace_id uuid NOT NULL PRIMARY KEY REFERENCES app.workspace (id) ON DELETE CASCADE,
  deleted_at timestamptz NOT NULL DEFAULT now(),
  -- Always a person.
  deleted_by uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  -- From then on it is being deleted for good, and nothing brings it back. Whoever sets it holds the lock on
  -- the members, as app.restore_workspace does.
  purge_started_at timestamptz
);
CREATE INDEX deleted_workspace_deleted_by_idx ON app.deleted_workspace (deleted_by);
ALTER TABLE app.deleted_workspace ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON app.deleted_workspace FROM buketz_app;
-- Owners read their own through app.own_deleted_workspaces.
CREATE POLICY deleted_workspace_admin_select ON app.deleted_workspace FOR SELECT
  USING ((SELECT app.is_account_admin()));

-- The one place that tells how long.
CREATE FUNCTION app.workspace_deletion_until(deleted timestamptz) RETURNS timestamptz
  LANGUAGE sql STABLE
AS $$ SELECT deleted + interval '30 days' $$;

CREATE FUNCTION app.is_workspace_deleted(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws) $$;

-- Nobody reaches anything in it.

-- The same array in both branches: NOT EXISTS or <> ALL (...) for the owner took the planner up to ten times as long.
CREATE OR REPLACE FUNCTION app.account_places_with_trash(account uuid, perm text)
  RETURNS TABLE (place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE
AS $$
  SELECT r.place_id, r.workspace_id FROM app.place_roles(account) r
   WHERE r.workspace_id = ANY (ARRAY(
           SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account
           EXCEPT SELECT d.workspace_id FROM app.deleted_workspace d))
     AND r.role_id = ANY (ARRAY(
           SELECT x.id FROM app.role x JOIN app.role_permission rp ON rp.role_id = x.id
            WHERE x.level = 'project' AND rp.permission = perm))
     AND (perm <> 'project.history'
       OR r.role_id = ANY (ARRAY(
            SELECT x.id FROM app.role x JOIN app.role_permission rp ON rp.role_id = x.id
             WHERE x.level = 'project' AND rp.permission = 'project.manage'))
       OR NOT (r.place_id = ANY (ARRAY(
            SELECT p.id FROM app.project p
             WHERE p.history_access = 'managers'
               AND p.workspace_id = ANY (ARRAY(
                     SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account))))))
     AND (perm IN ('project.view', 'project.history')
       OR r.place_id <> ALL (ARRAY(SELECT c.place_id FROM app.read_only_personal(account) c)))
  UNION ALL
  SELECT o.place_id, o.workspace_id FROM app.owned_places(account) o
   WHERE o.workspace_id = ANY (ARRAY(
           SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account
           EXCEPT SELECT d.workspace_id FROM app.deleted_workspace d))
     AND EXISTS (
       SELECT 1 FROM app.role_permission m JOIN app.role_permission rp ON rp.role_id = m.role_id
        WHERE m.permission = 'project.manage' AND rp.permission = perm)
$$;

-- Without a join: the planner takes it into the query that asks only this way.
CREATE OR REPLACE FUNCTION app.is_place_trashed(p uuid) RETURNS boolean
  LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (SELECT 1 FROM app.trashed_place x WHERE x.place_id = p)
      OR EXISTS (SELECT 1 FROM app.deleted_workspace d
                  WHERE d.workspace_id = (SELECT pl.workspace_id FROM app.place pl WHERE pl.id = p))
$$;

CREATE OR REPLACE FUNCTION app.is_workspace_member(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_member
    WHERE workspace_id = ws
      AND user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
  ) AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws)
    AND app.token_reaches_workspace(ws)
$$;

CREATE OR REPLACE FUNCTION app.has_workspace_permission(ws uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.workspace_member m
    JOIN app.role_permission rp ON rp.role_id = m.role_id
    WHERE m.workspace_id = ws
      AND m.user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
      AND rp.permission = perm
  ) AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws)
    AND app.token_covers_workspace(ws)
    AND (perm <> 'personal.inspect' OR (app.acting_token() IS NULL
      AND app.inspection_right_missing(app.acting_account(), ws) IS NULL))
$$;

-- For the notices that tell of the deletion itself.
CREATE FUNCTION app.workspaces_in_person_with_deleted() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.workspace_id FROM app.workspace_member m
   WHERE m.user_id = app.acting_account() AND app.acting_token() IS NULL
$$;

CREATE OR REPLACE FUNCTION app.workspaces_in_person() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.workspace_id FROM app.workspace_member m
   WHERE m.user_id = app.acting_account() AND app.acting_token() IS NULL
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = m.workspace_id)
$$;

CREATE OR REPLACE FUNCTION app.workspaces_to_inspect() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.workspace_id FROM app.workspace_member m
   WHERE m.user_id = app.acting_account() AND app.acting_token() IS NULL
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = m.workspace_id)
     AND app.inspection_right_missing(m.user_id, m.workspace_id) IS NULL
$$;

CREATE OR REPLACE FUNCTION app.visible_roles() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r.id
    FROM app.workspace_member own JOIN app.role r ON r.workspace_id = own.workspace_id
   WHERE own.user_id = app.acting_account()
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = own.workspace_id)
     AND ((r.id = own.role_id AND app.token_reaches_workspace(own.workspace_id))
       OR (app.token_covers_workspace(own.workspace_id) AND EXISTS (
         SELECT 1 FROM app.role_permission rp
          WHERE rp.role_id = own.role_id
            AND (rp.permission LIKE '%.manage' OR (r.level = 'project'
              AND rp.permission IN ('projects.create', 'teamspaces.create', 'bases.create')))))
       OR (r.level = 'project' AND (
         EXISTS (SELECT 1 FROM app.place pl
                  WHERE pl.workspace_id = own.workspace_id AND pl.kind <> 'personal' AND pl.area_id IS NULL
                    AND pl.id IN (SELECT app.places_with_permission('project.manage')))
         OR EXISTS (SELECT 1 FROM app.place_member pm
                     WHERE pm.role_id = r.id AND pm.place_id IN (SELECT app.places_with_permission('project.view')))
         OR EXISTS (SELECT 1 FROM app.place_group pg
                     WHERE pg.role_id = r.id AND pg.place_id IN (SELECT app.places_with_permission('project.view'))))))
$$;

CREATE OR REPLACE FUNCTION app.visible_groups() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.id FROM app.account_group g
   WHERE g.workspace_id IN (
     SELECT wm.workspace_id
       FROM app.workspace_member wm JOIN app.role_permission rp ON rp.role_id = wm.role_id
      WHERE wm.user_id = app.acting_account() AND app.token_covers_workspace(wm.workspace_id)
        AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = wm.workspace_id)
        AND (rp.permission = 'groups.manage' OR EXISTS (
          SELECT 1 FROM app.account_places(app.acting_account(), 'project.manage') a
           WHERE a.workspace_id = wm.workspace_id
             AND NOT app.is_private_place(a.place_id))))
  UNION
  SELECT pg.group_id FROM app.place_group pg
   WHERE pg.place_id IN (SELECT app.places_with_permission('project.view'))
$$;

-- Reading ends with app.places_of_area. This keeps the log from telling of an access that shows nothing.
CREATE OR REPLACE FUNCTION app.open_inspected_object(inspection uuid, what text, object uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  i app.inspection;
  entry uuid;
BEGIN
  SELECT * INTO i FROM app.inspection x
   WHERE x.id = inspection AND x.account_id = app.acting_account() AND x.state = 'open';
  IF i.id IS NULL OR app.acting_token() IS NOT NULL OR app.inspection_lapsed(i) IS NOT NULL
     OR app.is_workspace_deleted(i.workspace_id)
     OR app.is_in_area(i.area_id, what, object) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  SELECT e.id INTO entry FROM app.inspection_event e
   WHERE e.inspection_id = i.id AND e.kind = 'object_opened' AND e.object_kind = what AND e.object_id = object
     AND e.at > statement_timestamp() - interval '5 minutes'
   ORDER BY e.seq DESC LIMIT 1;
  IF entry IS NULL THEN
    INSERT INTO app.inspection_event (workspace_id, inspection_id, kind, account_id, object_kind, object_id)
    VALUES (i.workspace_id, i.id, 'object_opened', i.account_id, what, object) RETURNING id INTO entry;
  END IF;
  RETURN entry;
END;
$$;

-- An invitation waits meanwhile: its link leads nowhere, and an account that arises from another one leaves it open.
-- The one that is being accepted was checked before, see acceptInvitation in src/lib/invitations.
CREATE OR REPLACE FUNCTION app.accept_open_workspace_invitations(p_accepted uuid, p_user uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  address text;
  invitations uuid[];
  workspaces uuid[];
BEGIN
  SELECT i.email INTO address
  FROM app.invitation i
  JOIN app.auth_user u ON u.id = p_user AND u.email = i.email
  WHERE i.id = p_accepted AND i.accepted_at = now();
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  -- Fixed here once: an invitation issued meanwhile must not add a workspace that is not locked.
  invitations := ARRAY(
    SELECT o.id
    FROM app.invitation o
    WHERE o.workspace_id IS NOT NULL
      AND (o.id = p_accepted
           OR (o.email = address AND o.accepted_at IS NULL AND o.expires_at > now()
               AND NOT app.is_workspace_deleted(o.workspace_id)))
    ORDER BY o.id
    FOR UPDATE
  );
  workspaces := ARRAY(
    SELECT DISTINCT o.workspace_id FROM app.invitation o WHERE o.id = ANY (invitations)
  );

  -- Who holds one of them, to end it with its page or app, waits for the head later.
  PERFORM 1 FROM app.page_share s WHERE s.invitation_id = ANY (invitations) ORDER BY s.id FOR UPDATE;
  PERFORM 1 FROM app.base_app_access s WHERE s.invitation_id = ANY (invitations) ORDER BY s.id FOR UPDATE;
  -- What the foreign keys of the memberships would lock later: whoever holds a head must not wait
  -- for another lock.
  PERFORM 1 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id FOR KEY SHARE;
  -- An upsert, so that a workspace without a head yet is locked as well. It consumes no number.
  INSERT INTO app.change_head AS h (workspace_id, last_seq)
  SELECT w.id, 0 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id
  ON CONFLICT (workspace_id) DO UPDATE SET last_seq = h.last_seq;

  INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT o.workspace_id, p_user, o.role_id
  FROM app.invitation o
  WHERE o.id = ANY (invitations)
  ON CONFLICT (workspace_id, user_id) DO NOTHING;
  -- Whoever was a member already may have a share of the page or access to the app.
  DELETE FROM app.page_share s
   WHERE s.invitation_id = ANY (invitations)
     AND EXISTS (SELECT 1 FROM app.page_share o WHERE o.page_id = s.page_id AND o.user_id = p_user);
  UPDATE app.page_share s SET user_id = p_user, invitation_id = NULL WHERE s.invitation_id = ANY (invitations);
  DELETE FROM app.base_app_access s
   WHERE s.invitation_id = ANY (invitations)
     AND EXISTS (SELECT 1 FROM app.base_app_access o WHERE o.app_id = s.app_id AND o.user_id = p_user);
  UPDATE app.base_app_access s SET user_id = p_user, invitation_id = NULL WHERE s.invitation_id = ANY (invitations);
  UPDATE app.invitation SET accepted_at = now()
  WHERE id = ANY (invitations) AND accepted_at IS NULL;
  RETURN cardinality(invitations);
END;
$$;

CREATE OR REPLACE FUNCTION app.accept_workspace_invitation(p_invitation uuid, p_token_hash text, p_user uuid)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  created integer;
BEGIN
  INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT i.workspace_id, u.id, i.role_id
  FROM app.invitation i
  JOIN app.auth_user u ON u.id = p_user AND u.email = i.email
  WHERE i.id = p_invitation
    AND i.token_hash = p_token_hash
    AND i.accepted_at IS NULL
    AND i.expires_at > now()
    AND i.workspace_id IS NOT NULL
    AND NOT app.is_workspace_deleted(i.workspace_id)
  ON CONFLICT (workspace_id, user_id) DO NOTHING;
  GET DIAGNOSTICS created = ROW_COUNT;
  RETURN created > 0;
END;
$$;

-- A member may leave with its account or be locked while the workspace is deleted, even its last owner. Nobody can
-- take the workspace back then, and it ends with its time. app.place_has_other_manager says the same of its places.

CREATE OR REPLACE FUNCTION app.workspace_has_other_owner(ws uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_workspace_deleted(ws) OR EXISTS (
    SELECT 1 FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id
     WHERE m.workspace_id = ws AND m.user_id IS DISTINCT FROM account AND u.locked_at IS NULL
       AND app.role_has_permission(m.role_id, 'places.manage')
  )
$$;

CREATE OR REPLACE FUNCTION app.workspace_has_other_manager(ws uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_workspace_deleted(ws) OR EXISTS (
    SELECT 1 FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id
     WHERE m.workspace_id = ws AND m.user_id IS DISTINCT FROM account AND u.locked_at IS NULL
       AND app.role_has_permission(m.role_id, 'members.manage')
  )
$$;

-- So that the instance admin does not appoint a first owner of one that nobody is left in.
CREATE OR REPLACE FUNCTION app.workspace_has_members(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_workspace_deleted(ws) OR EXISTS (SELECT 1 FROM app.workspace_member WHERE workspace_id = ws)
$$;

-- What the worker does by itself. Apps, rules, webhooks and guests rest with app.is_place_trashed. Whatever would end
-- something because an account has lost its right must not take the deletion for that.

CREATE OR REPLACE FUNCTION app.end_lost_public_bases() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  affected uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.public_base) THEN
    RETURN NULL;
  END IF;
  CASE TG_TABLE_NAME
    WHEN 'auth_user' THEN
      affected := ARRAY(SELECT b.id FROM app.public_base b JOIN app.auth_user u ON u.id = b.created_by
                         WHERE u.locked_at IS NOT NULL OR u.deleted_at IS NOT NULL);
    WHEN 'role_permission' THEN
      affected := ARRAY(SELECT b.id FROM app.public_base b
                         WHERE b.workspace_id IN (SELECT r.workspace_id FROM app.role r JOIN changed c ON c.role_id = r.id)
                            OR EXISTS (SELECT 1 FROM app.role r JOIN changed c ON c.role_id = r.id
                                        WHERE r.workspace_id IS NULL));
    WHEN 'place_group' THEN
      affected := ARRAY(SELECT b.id FROM app.public_base b JOIN changed c ON c.place_id IN (b.place_id, b.base_id));
    ELSE
      affected := ARRAY(SELECT b.id FROM app.public_base b
                         WHERE b.created_by IN (SELECT c.user_id FROM changed c));
  END CASE;
  INSERT INTO app.public_base_ended
  SELECT b.id FROM app.public_base b WHERE b.id = ANY (affected) AND NOT app.is_public_base_valid(b)
     AND NOT app.is_workspace_deleted(b.workspace_id);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app.end_invalid_public_bases() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker ends them' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM app.public_base b
   WHERE b.id IN (SELECT n.id FROM app.public_base n
                   WHERE NOT app.is_public_base_valid(n) AND NOT app.is_workspace_deleted(n.workspace_id)
                     FOR UPDATE SKIP LOCKED);
  DELETE FROM app.public_base_ended e WHERE NOT EXISTS (SELECT 1 FROM app.public_base b WHERE b.id = e.id);
END;
$$;

CREATE OR REPLACE FUNCTION app.end_lapsed_claims() RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ended uuid[];
BEGIN
  WITH gone AS (
    DELETE FROM app.task_claim c
     WHERE NOT app.claim_holds(c.task_id, c.created_by, c.created_by_token, c.expires_at)
       AND NOT app.is_workspace_deleted(c.workspace_id)
    RETURNING c.task_id
  )
  SELECT COALESCE(array_agg(task_id), '{}') INTO ended FROM gone;
  PERFORM app.append_change(e.workspace_id, e.project_id, 'task', e.id, 'upsert', e.version, NULL)
     FROM (SELECT t.workspace_id, tp.project_id, t.id, t.version
             FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id AND tp.grants
            WHERE t.id = ANY (ended) AND t.deleted_at IS NULL
            ORDER BY t.workspace_id, t.id, tp.project_id) e;
  RETURN cardinality(ended);
END;
$$;

CREATE OR REPLACE FUNCTION app.workspaces_with_usage_due() RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  RETURN QUERY
    SELECT w.id FROM app.workspace w LEFT JOIN app.workspace_usage u ON u.workspace_id = w.id
     WHERE (u.workspace_id IS NULL OR u.calculated_at <= now() - interval '1 hour')
       AND NOT app.is_workspace_deleted(w.id)
     ORDER BY u.calculated_at NULLS FIRST, w.id;
END;
$$;

CREATE OR REPLACE FUNCTION app.inspection_mail(inspection uuid)
  RETURNS TABLE (email text, account text, workspace_id uuid, workspace text, reason text, opened_at timestamptz,
                 ends_at timestamptz, closed_at timestamptz, notice text, time_zone text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.email, COALESCE((SELECT a.name FROM app.auth_user a WHERE a.id = i.account_id), 'Gelöschtes Konto'),
         w.id, w.name, i.reason, i.opened_at, i.ends_at, i.closed_at, app.inspection_rule(i.workspace_id, 'notice'),
         (SELECT z.time_zone FROM app.account_time_zone z WHERE z.account_id = u.id)
    FROM app.inspection i
    JOIN app.workspace w ON w.id = i.workspace_id
    JOIN app.workspace_member m ON m.workspace_id = i.workspace_id AND m.user_id = i.member_id
    JOIN app.auth_user u ON u.id = i.member_id AND u.locked_at IS NULL
   WHERE i.id = inspection AND i.notified_at IS NOT NULL AND app.acting_account() IS NULL
     AND NOT app.is_workspace_deleted(i.workspace_id)
$$;

CREATE OR REPLACE FUNCTION app.tend_inspections() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
  due app.inspection;
BEGIN
  PERFORM app.only_for_worker();
  FOR ws IN
    SELECT i.workspace_id FROM app.inspection i WHERE i.closed_at IS NULL
    UNION
    SELECT i.workspace_id FROM app.inspection i
      JOIN app.workspace_member m ON m.workspace_id = i.workspace_id AND m.user_id = i.member_id
     WHERE i.closed_at IS NOT NULL AND i.opened_at IS NOT NULL AND i.notified_at IS NULL
     ORDER BY 1
  LOOP
    CONTINUE WHEN app.is_workspace_deleted(ws);
    -- Not the lock of the operations, which this could wait for behind the one of another workspace.
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
    PERFORM app.end_lapsed_inspections(ws);
    PERFORM app.tell_inspected_member(u.id)
       FROM (SELECT i.id FROM app.inspection i
              WHERE i.workspace_id = ws AND i.opened_at IS NOT NULL AND i.notified_at IS NULL
                AND (i.closed_at IS NOT NULL OR i.notify = 'now')
              ORDER BY i.id) u;
    FOR due IN
      SELECT * FROM app.inspection i WHERE i.workspace_id = ws AND i.state = 'open' ORDER BY i.id
    LOOP
      IF due.opened_at <= now() - interval '30 days' THEN
        PERFORM app.tell_inspected_member(due.id);
      END IF;
      IF due.ends_at IS NULL AND COALESCE(due.reminded_at, due.opened_at) <= now() - interval '30 days' THEN
        UPDATE app.inspection i SET reminded_at = now() WHERE i.id = due.id;
        PERFORM app.tell_of_inspection(ARRAY[due.account_id],
          (SELECT e.id FROM app.inspection_event e WHERE e.inspection_id = due.id AND e.kind = 'opened'));
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

-- The time of a former member goes on, but nothing ends without its notice: with the workspace back the owners have
-- the whole week again, see app.purge_area.
CREATE OR REPLACE FUNCTION app.tend_departures() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
BEGIN
  PERFORM app.only_for_worker();
  FOR ws IN
    SELECT DISTINCT d.workspace_id FROM app.personal_departure d
     WHERE d.warned_at IS NULL AND d.delete_at <= now() + interval '7 days' ORDER BY 1
  LOOP
    CONTINUE WHEN app.is_workspace_deleted(ws);
    -- As in app.tend_inspections.
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
    PERFORM app.announce_deletion(d.area_id)
       FROM (SELECT x.area_id FROM app.personal_departure x
              WHERE x.workspace_id = ws AND x.warned_at IS NULL AND x.delete_at <= now() + interval '7 days'
              ORDER BY x.area_id) d;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION app.purge_area(area uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws CONSTANT uuid := (SELECT d.workspace_id FROM app.personal_departure d WHERE d.area_id = area);
  target app.personal_departure;
  inner_place app.place;
BEGIN
  PERFORM app.only_for_worker();
  IF ws IS NULL THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  SELECT * INTO target FROM app.personal_departure d WHERE d.area_id = area FOR UPDATE;
  IF target.area_id IS NULL OR app.is_workspace_deleted(ws) THEN
    RETURN false;
  END IF;
  IF target.purge_started_at IS NULL THEN
    IF target.delete_at > now() OR target.warned_at IS NULL OR EXISTS (
         SELECT 1 FROM app.workspace_member m JOIN app.personal pe ON pe.id = area
          WHERE m.workspace_id = ws AND m.user_id IN (target.member_id, pe.owner_id)) THEN
      RETURN false;
    -- Long over, although the worker looks every hour: none ran, or this is a backup that knows nothing of a
    -- return or of more time since. So the owners get the whole week again.
    ELSIF target.delete_at < now() - interval '6 hours' THEN
      UPDATE app.personal_departure d SET warned_at = NULL WHERE d.area_id = area;
      PERFORM app.announce_deletion(area);
      RETURN false;
    END IF;
    UPDATE app.personal_departure d SET purge_started_at = now() WHERE d.area_id = area;
    UPDATE app.personal pe SET owner_id = NULL WHERE pe.id = area;
    PERFORM app.close_inspection(i.id, 'ended', NULL, 'area_gone')
       FROM (SELECT x.id FROM app.inspection x WHERE x.area_id = area AND x.closed_at IS NULL ORDER BY x.id) i;
    RETURN true;
  END IF;

  SELECT pl.* INTO inner_place FROM app.place pl WHERE pl.area_id = area ORDER BY pl.id LIMIT 1;
  -- As in app.purge_place.
  PERFORM app.lock_place_members(COALESCE(inner_place.id, area));
  PERFORM app.lock_places(ARRAY[COALESCE(inner_place.id, area)]);
  IF app.purge_place_content(COALESCE(inner_place.id, area), ws, NULL, most) THEN
    RETURN true;
  ELSIF inner_place.id IS NOT NULL THEN
    EXECUTE format('DELETE FROM app.%I x WHERE x.id = $1', inner_place.kind) USING inner_place.id;
    RETURN true;
  END IF;
  DELETE FROM app.personal pe WHERE pe.id = area;
  INSERT INTO app.inspection_event (workspace_id, kind, member_id) VALUES (ws, 'area_deleted', target.member_id);
  RETURN false;
END;
$$;

-- Who holds a task in a place that ends goes by the rights of the accounts, and there are none now.
CREATE OR REPLACE FUNCTION app.purge_place(p uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.trashed_place;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Whoever restores the place holds it too. Every statement below sees what they did.
  PERFORM app.lock_place_members(p);
  -- From the outside in, like app.lock_file_in_order.
  PERFORM app.lock_places(ARRAY[p]);
  SELECT x.* INTO target FROM app.trashed_place x
   WHERE x.place_id = p
     AND (x.purge_started_at IS NOT NULL OR app.trash_until(x.workspace_id, x.deleted_at) <= now())
     AND NOT app.is_workspace_deleted(x.workspace_id);
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF target.purge_started_at IS NULL THEN
    UPDATE app.trashed_place x SET purge_started_at = now() WHERE x.place_id = p;
  END IF;

  IF app.purge_place_content(p, target.workspace_id, target.deleted_by, most) THEN
    RETURN true;
  END IF;
  EXECUTE format('DELETE FROM app.%I x WHERE x.id = $1', target.kind) USING p;
  RETURN false;
END;
$$;

-- What is indexed meanwhile must be found again later, so these ask for the place alone.

CREATE OR REPLACE FUNCTION app.search_source_project(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, p.workspace_id, ARRAY[p.id], NULL, NULL::uuid, p.name, '', NULL::uuid, NULL,
         false, p.updated_at, NULL::uuid, '{}'::uuid[], p.archived_at IS NOT NULL
    FROM app.project p WHERE (ids IS NULL OR p.id = ANY (ids))
     AND NOT EXISTS (SELECT 1 FROM app.trashed_place x WHERE x.place_id = p.id)
$$;

CREATE OR REPLACE FUNCTION app.search_source_teamspace(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id, t.workspace_id, ARRAY[t.id], NULL, NULL::uuid, t.name, t.description, NULL::uuid, NULL,
         false, t.updated_at, NULL::uuid, '{}'::uuid[], t.archived_at IS NOT NULL
    FROM app.teamspace t WHERE (ids IS NULL OR t.id = ANY (ids))
     AND NOT EXISTS (SELECT 1 FROM app.trashed_place x WHERE x.place_id = t.id)
$$;

CREATE OR REPLACE FUNCTION app.search_source_base(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT b.id, b.workspace_id, ARRAY[b.id], NULL, NULL::uuid, b.name,
         concat_ws(chr(10), NULLIF(b.description, ''), t.body), NULL::uuid, NULL,
         false, greatest(b.updated_at, t.updated_at), NULL::uuid, '{}'::uuid[], b.archived_at IS NOT NULL
    FROM app.base b CROSS JOIN LATERAL app.search_base_text(b.id) t
   WHERE (ids IS NULL OR b.id = ANY (ids)) AND NOT EXISTS (SELECT 1 FROM app.trashed_place x WHERE x.place_id = b.id)
$$;

-- The log of the instance: which workspace, when and by whom, nothing else. It outlives the workspace.
ALTER TABLE app.account_event
  ALTER COLUMN target_id DROP NOT NULL,
  ADD COLUMN workspace_id uuid,
  DROP CONSTRAINT account_event_action_check,
  ADD CONSTRAINT account_event_action_check CHECK (CASE
    WHEN action IN ('locked', 'unlocked', 'password_reset', 'second_factor_reset', 'deleted')
      THEN target_id IS NOT NULL AND workspace_id IS NULL
    ELSE action IN ('workspace_deleted', 'workspace_restored') AND target_id IS NULL AND workspace_id IS NOT NULL END);

-- The notice for the owners.
ALTER TABLE app.notification
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (events <@ ARRAY['mention', 'assignment', 'comment', 'status',
    'new_task', 'page_change', 'deadline_near', 'deadline_overdue', 'automation', 'inspection', 'inspection_rule',
    'area_deletion', 'domain_lost', 'domain_ended', 'workspace_deleted', 'workspace_restored'] AND event = ANY (events)),
  ADD CONSTRAINT notification_workspace_check CHECK (event NOT IN ('workspace_deleted', 'workspace_restored')
    OR workspace_id IS NOT NULL AND deadline_day IS NULL);
-- Nobody turns it off.
ALTER TABLE app.notification_setting
  DROP CONSTRAINT notification_setting_choice_check,
  ADD CONSTRAINT notification_setting_choice_check
    CHECK (event NOT IN ('inspection', 'inspection_rule', 'area_deletion', 'domain_lost', 'domain_ended',
      'workspace_deleted', 'workspace_restored'));

CREATE OR REPLACE FUNCTION app.notification_default(what text, OUT in_app boolean, OUT on_phone boolean)
  RETURNS record
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT true, what IN ('mention', 'assignment', 'deadline_near', 'automation', 'inspection',
                       'workspace_deleted', 'workspace_restored')
$$;

-- Only for the person, never for a token.
CREATE POLICY notification_workspace_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND event IN ('workspace_deleted', 'workspace_restored')
         AND workspace_id IN (SELECT app.workspaces_in_person_with_deleted()));
CREATE POLICY notification_workspace_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND event IN ('workspace_deleted', 'workspace_restored')
         AND workspace_id IN (SELECT app.workspaces_in_person_with_deleted()));

-- Whoever calls it takes the notice of the opposite away, so that the one that is left is true.
CREATE FUNCTION app.tell_workspace_owners(ws uuid, what text) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.notification (account_id, event, events, workspace_id, actor_id)
  SELECT u.id, what, ARRAY[what], ws, app.acting_account()
    FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id AND u.deleted_at IS NULL
   WHERE m.workspace_id = ws AND app.role_has_permission(m.role_id, 'places.manage')
   ORDER BY u.id
$$;

-- Tells every member that the workspace is gone or back, like app.record_membership_change. Call it last, as it locks
-- the sequence of the workspace.
CREATE FUNCTION app.record_workspace_access(ws uuid, change_kind text) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.append_change(ws, NULL, 'workspace', ws, change_kind, NULL, m.user_id)
    FROM (SELECT x.user_id FROM app.workspace_member x WHERE x.workspace_id = ws ORDER BY x.user_id) m
$$;

-- The deleted workspaces of which the acting account is an owner. restorable: whether it can still take it back.
CREATE FUNCTION app.own_deleted_workspaces()
  RETURNS TABLE (id uuid, name text, deleted_at timestamptz, deleted_until timestamptz, restorable boolean)
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 1
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.id, w.name, d.deleted_at, u.until, d.purge_started_at IS NULL AND u.until > clock_timestamp()
    FROM app.deleted_workspace d
    JOIN app.workspace w ON w.id = d.workspace_id
    JOIN app.workspace_member m ON m.workspace_id = w.id AND m.user_id = app.acting_account()
   CROSS JOIN LATERAL app.workspace_deletion_until(d.deleted_at) u (until)
   WHERE app.acting_token() IS NULL AND app.role_has_permission(m.role_id, 'places.manage')
$$;

CREATE FUNCTION app.acting_totp_is_confirmed() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                  WHERE u.id = app.acting_account() AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified)
$$;

-- Tells why not, or 'deleted'. The caller has checked a code of the second factor right before.
CREATE FUNCTION app.delete_workspace(ws uuid, named text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Whoever changes a membership, takes the workspace back or deletes it for good holds it too. Every statement
  -- below sees what they did.
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  IF NOT app.is_workspace_member(ws) THEN
    RETURN 'not_found';
  ELSIF app.acting_token() IS NOT NULL OR NOT app.has_workspace_permission(ws, 'places.manage') THEN
    RETURN 'forbidden';
  ELSIF NOT app.acting_totp_is_confirmed() THEN
    RETURN 'totp_required';
  ELSIF named IS DISTINCT FROM (SELECT w.name FROM app.workspace w WHERE w.id = ws) THEN
    RETURN 'name_mismatch';
  END IF;
  INSERT INTO app.deleted_workspace (workspace_id, deleted_by) VALUES (ws, app.acting_account());
  INSERT INTO app.account_event (actor_id, workspace_id, action)
  VALUES (app.acting_account(), ws, 'workspace_deleted');
  DELETE FROM app.notification n WHERE n.workspace_id = ws AND n.event = 'workspace_restored';
  PERFORM app.tell_workspace_owners(ws, 'workspace_deleted');
  -- Ends the connections to open pages, descriptions and boards, of guests too, see app.notify_access.
  PERFORM pg_notify('buketz_access', ws::text);
  PERFORM app.record_workspace_access(ws, 'access_lost');
  RETURN 'deleted';
END;
$$;

-- Tells why not, or 'restored'. For every owner of it, also another one than who deleted it.
CREATE FUNCTION app.restore_workspace(ws uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  can_restore boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  SELECT d.restorable INTO can_restore FROM app.own_deleted_workspaces() d WHERE d.id = ws;
  IF NOT FOUND THEN
    RETURN 'not_found';
  ELSIF NOT app.acting_totp_is_confirmed() THEN
    RETURN 'totp_required';
  ELSIF NOT can_restore THEN
    RETURN 'expired';
  END IF;
  DELETE FROM app.deleted_workspace d WHERE d.workspace_id = ws;

  -- Nothing is made up for: neither what waited to be sent nor what a rule would have done meanwhile.
  UPDATE app.automation r SET active_since = now() WHERE r.workspace_id = ws;
  UPDATE app.automation_run x SET status = 'canceled', reason = 'at_rest', finished_at = now()
   WHERE x.workspace_id = ws AND x.status = 'waiting';
  UPDATE app.webhook_delivery x SET status = 'canceled', payload = NULL
   WHERE x.workspace_id = ws AND x.status = 'pending';
  -- Nobody heard of a domain whose record went missing meanwhile. The next check tells it and its week starts anew.
  UPDATE app.public_domain d SET loss_told = false
   WHERE d.workspace_id = ws AND d.verified_at IS NOT NULL AND d.lost_at IS NOT NULL;
  -- Who published them may have lost the right meanwhile, which app.end_lost_public_bases left aside.
  INSERT INTO app.public_base_ended
    SELECT b.id FROM app.public_base b WHERE b.workspace_id = ws AND NOT app.is_public_base_valid(b)
    ON CONFLICT DO NOTHING;

  INSERT INTO app.account_event (actor_id, workspace_id, action)
  VALUES (app.acting_account(), ws, 'workspace_restored');
  DELETE FROM app.notification n WHERE n.workspace_id = ws AND n.event = 'workspace_deleted';
  PERFORM app.tell_workspace_owners(ws, 'workspace_restored');
  PERFORM app.record_workspace_access(ws, 'access_gained');
  RETURN 'restored';
END;
$$;

REVOKE EXECUTE ON FUNCTION app.tell_workspace_owners(uuid, text), app.record_workspace_access(uuid, text) FROM PUBLIC;
