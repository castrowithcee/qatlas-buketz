-- Own roles of a workspace. The functions below are the only way to write app.role and
-- app.role_permission: there is no policy for it any more, so each limit holds against plain SQL too.
ALTER TABLE app.role ADD COLUMN version integer NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX role_workspace_name_idx ON app.role (workspace_id, level, lower(name))
  WHERE workspace_id IS NOT NULL;
DROP POLICY role_insert ON app.role;
DROP POLICY role_update ON app.role;
DROP POLICY role_delete ON app.role;

-- Deleting a role no longer takes its open invitations along. NO ACTION, as a deleted workspace ends both.
ALTER TABLE app.invitation
  DROP CONSTRAINT invitation_role_id_fkey,
  ADD CONSTRAINT invitation_role_id_fkey FOREIGN KEY (role_id) REFERENCES app.role (id);

-- The own roles whose names the acting account may know: that of its membership and those in the places it
-- sees, as the memberships there show them. Unused ones only for whoever gives roles of that level.
CREATE FUNCTION app.visible_roles() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r.id
    FROM app.workspace_member own JOIN app.role r ON r.workspace_id = own.workspace_id
   WHERE own.user_id = app.acting_account()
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

ALTER POLICY role_select ON app.role
  USING ((SELECT app.acting_account()) IS NOT NULL
         AND (workspace_id IS NULL OR id IN (SELECT app.visible_roles())));

CREATE FUNCTION app.may_manage_roles(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT app.acting_token() IS NULL AND app.has_workspace_permission(ws, 'roles.manage') $$;

-- One permission of app.may_give_place_role.
CREATE FUNCTION app.may_give_place_permission(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_place_permission_with_trash(p, perm)
      OR (perm = 'project.history' AND EXISTS (
        SELECT 1 FROM app.place_roles(app.acting_account()) r
         WHERE r.place_id = p AND app.role_has_permission(r.role_id, 'project.history')))
$$;

CREATE OR REPLACE FUNCTION app.may_give_place_role(p uuid, role_uuid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.role_permission rp
                      WHERE rp.role_id = role_uuid AND NOT app.may_give_place_permission(p, rp.permission))
$$;

-- Giving a role -----------------------------------------------------------------------------------------

-- Whoever gives an own role holds it until commit, so that it is not changed or deleted between the check
-- and the write. The predefined ones never change.
CREATE FUNCTION app.hold_role(role_uuid uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT 1 FROM app.role r WHERE r.id = role_uuid AND r.workspace_id IS NOT NULL FOR SHARE $$;

CREATE OR REPLACE FUNCTION app.check_member_role() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.hold_role(NEW.role_id);
  IF NOT EXISTS (
    SELECT 1 FROM app.role
    WHERE id = NEW.role_id AND level = 'workspace'
      AND (workspace_id IS NULL OR workspace_id = NEW.workspace_id)
  ) THEN
    RAISE EXCEPTION 'role does not belong to the workspace' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION app.check_place_member_role() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.hold_role(NEW.role_id);
  IF NOT EXISTS (
    SELECT 1 FROM app.role
    WHERE id = NEW.role_id AND level = 'project'
      AND (workspace_id IS NULL OR workspace_id = NEW.workspace_id)
  ) THEN
    RAISE EXCEPTION 'role is not a project role of the workspace' USING ERRCODE = 'check_violation';
  END IF;
  -- Else changing the role would move rights in a place that nobody but its owner may touch.
  IF app.is_private_place(NEW.place_id)
     AND EXISTS (SELECT 1 FROM app.role WHERE id = NEW.role_id AND workspace_id IS NOT NULL) THEN
    RAISE EXCEPTION 'a personal area takes predefined roles only'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'private_place_role';
  END IF;
  RETURN NEW;
END;
$$;

-- The runtime role may move a membership to another place or account without naming the role.
DROP TRIGGER place_member_role_check ON app.place_member;
CREATE TRIGGER place_member_role_check BEFORE INSERT OR UPDATE ON app.place_member
  FOR EACH ROW EXECUTE FUNCTION app.check_place_member_role();
DROP TRIGGER workspace_member_role_check ON app.workspace_member;
CREATE TRIGGER workspace_member_role_check BEFORE INSERT OR UPDATE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.check_member_role();

-- The policies judge with the snapshot of the statement, which may be older than the role now held.
CREATE FUNCTION app.check_member_right() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.role WHERE id = NEW.role_id AND workspace_id IS NOT NULL)
     AND NOT app.may_assign_role(NEW.workspace_id, NEW.role_id) THEN
    RAISE EXCEPTION 'the role is beyond the rights of the acting account'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER workspace_member_role_right BEFORE INSERT OR UPDATE ON app.workspace_member
  FOR EACH ROW WHEN (current_user = 'buketz_app') EXECUTE FUNCTION app.check_member_right();

-- An invitation waits for changes to the roles at the lock of the workspace: a change of a role locks the
-- open invitations before the role.
CREATE OR REPLACE FUNCTION app.check_invitation_role() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.role WHERE id = NEW.role_id AND workspace_id IS NOT NULL) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || NEW.workspace_id::text, 0));
  END IF;
  IF NEW.role_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.role
    WHERE id = NEW.role_id AND level = 'workspace'
      AND (workspace_id IS NULL OR workspace_id = NEW.workspace_id)
  ) THEN
    RAISE EXCEPTION 'role is not a workspace role of the workspace' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
-- By its name after invitation_role_check, so that it judges behind that lock.
ALTER TRIGGER invitation_right ON app.invitation RENAME TO invitation_role_right;

-- What a change of a role does ----------------------------------------------------------------------------

CREATE FUNCTION app.record_area_use(ws uuid, account uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.append_change(pe.workspace_id, pe.id, 'personal', pe.id, 'upsert', NULL, NULL)
     FROM app.personal pe WHERE pe.workspace_id = ws AND pe.owner_id = account;
  PERFORM app.append_change(p.workspace_id, p.id, 'project', p.id, 'upsert', p.version, NULL)
     FROM (SELECT pr.workspace_id, pr.id, pr.version
             FROM app.personal pe JOIN app.place pl ON pl.area_id = pe.id JOIN app.project pr ON pr.id = pl.id
            WHERE pe.workspace_id = ws AND pe.owner_id = account ORDER BY pr.id) p;
END;
$$;

CREATE OR REPLACE FUNCTION app.record_personal_use() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  m app.workspace_member := COALESCE(NEW, OLD);
  had boolean := TG_OP <> 'INSERT' AND app.role_has_permission(OLD.role_id, 'personal.use');
  has boolean := TG_OP <> 'DELETE' AND app.role_has_permission(NEW.role_id, 'personal.use');
BEGIN
  IF had = has OR NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = m.workspace_id) THEN
    RETURN NULL;
  END IF;
  IF had THEN
    PERFORM pg_notify('buketz_access', i.user_id::text)
       FROM (SELECT DISTINCT pm.user_id
               FROM app.personal pe
               JOIN app.place pl ON pl.id = pe.id OR pl.area_id = pe.id
               JOIN app.place_member pm ON pm.place_id = pl.id
              WHERE pe.workspace_id = m.workspace_id AND pe.owner_id = m.user_id) i;
  END IF;
  PERFORM app.record_area_use(m.workspace_id, m.user_id);
  RETURN NULL;
END;
$$;

-- Every change of the permissions ends with a new version of the role, so the claims are judged and the
-- released tasks recorded after everything else.
CREATE TRIGGER role_claims AFTER UPDATE ON app.role
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_claims_soon();
CREATE TRIGGER role_released AFTER UPDATE ON app.role
  FOR EACH STATEMENT EXECUTE FUNCTION app.record_released_tasks();

-- Locks an own role behind everything that changing or deleting it touches, in the order that all changes to
-- memberships keep. The caller holds the lock of the workspace. Whoever gives the role at the same moment
-- holds it, so what has come up since the first look shows only then.
CREATE FUNCTION app.lock_role(role_uuid uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  groups uuid[] := ARRAY(
    SELECT DISTINCT pg.group_id FROM app.place_group pg WHERE pg.role_id = role_uuid ORDER BY pg.group_id);
  places uuid[];
  accounts uuid[];
  id uuid;
BEGIN
  FOREACH id IN ARRAY groups LOOP
    PERFORM app.lock_group(id);
  END LOOP;
  places := ARRAY(
    SELECT pm.place_id FROM app.place_member pm WHERE pm.role_id = role_uuid
    UNION SELECT pg.place_id FROM app.place_group pg WHERE pg.role_id = role_uuid ORDER BY 1);
  FOREACH id IN ARRAY places LOOP
    PERFORM app.lock_place_members(id);
  END LOOP;
  accounts := ARRAY(
    SELECT pm.user_id FROM app.place_member pm WHERE pm.role_id = role_uuid
    UNION SELECT gm.user_id FROM app.account_group_member gm WHERE gm.group_id = ANY (groups)
    UNION SELECT wm.user_id FROM app.workspace_member wm WHERE wm.role_id = role_uuid
    -- Without personal.use nobody edits in the projects of the area either.
    UNION SELECT pm.user_id
            FROM app.workspace_member wm
            JOIN app.personal pe ON pe.workspace_id = wm.workspace_id AND pe.owner_id = wm.user_id
            JOIN app.place pl ON pl.area_id = pe.id
            JOIN app.place_member pm ON pm.place_id = pl.id
           WHERE wm.role_id = role_uuid
    ORDER BY 1);
  FOREACH id IN ARRAY accounts LOOP
    PERFORM app.lock_assignee(id);
  END LOOP;
  -- Accepting an invitation holds it before anything else.
  PERFORM 1 FROM app.invitation i WHERE i.role_id = role_uuid ORDER BY i.id FOR UPDATE;
  PERFORM 1 FROM app.role r WHERE r.id = role_uuid FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.place_group pg
              WHERE pg.role_id = role_uuid AND (pg.group_id <> ALL (groups) OR pg.place_id <> ALL (places)))
     OR EXISTS (SELECT 1 FROM app.place_member pm
                 WHERE pm.role_id = role_uuid AND (pm.place_id <> ALL (places) OR pm.user_id <> ALL (accounts)))
     OR EXISTS (SELECT 1 FROM app.workspace_member wm
                 WHERE wm.role_id = role_uuid AND wm.user_id <> ALL (accounts)) THEN
    RAISE EXCEPTION 'could not serialize the change of a role' USING ERRCODE = 'serialization_failure';
  END IF;
END;
$$;

-- Whether the acting account holds each of these permissions in the workspace.
CREATE FUNCTION app.holds_all(ws uuid, permissions text[]) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM unnest(permissions) p WHERE NOT app.has_workspace_permission(ws, p))
$$;

-- Whether the acting account could give each of these permissions in every place where the role is used.
CREATE FUNCTION app.may_give_where_used(role_uuid uuid, permissions text[]) RETURNS boolean
  LANGUAGE sql
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1
      FROM (SELECT pm.place_id FROM app.place_member pm WHERE pm.role_id = role_uuid
            UNION SELECT pg.place_id FROM app.place_group pg WHERE pg.role_id = role_uuid) used
     CROSS JOIN unnest(permissions) p
     WHERE NOT app.may_give_place_permission(used.place_id, p))
$$;

CREATE FUNCTION app.role_permissions(role_uuid uuid) RETURNS text[]
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT ARRAY(SELECT rp.permission FROM app.role_permission rp WHERE rp.role_id = role_uuid) $$;

-- Why an own role cannot look like this, null when it can.
CREATE FUNCTION app.role_refusal(ws uuid, role_level text, except_role uuid, new_name text, permissions text[])
  RETURNS text
  LANGUAGE sql
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN permissions IS NULL OR array_position(permissions, NULL) IS NOT NULL OR (CASE role_level
      WHEN 'workspace' THEN EXISTS (
        SELECT 1 FROM unnest(permissions) p WHERE p = 'places.manage' OR p LIKE 'project.%')
      WHEN 'project' THEN NOT (
        permissions <@ ARRAY['project.view', 'project.comment', 'project.edit', 'project.history', 'project.manage']
        AND 'project.view' = ANY (permissions)
        AND ('project.edit' <> ALL (permissions) OR 'project.comment' = ANY (permissions))
        AND ('project.manage' <> ALL (permissions)
          OR permissions @> ARRAY['project.comment', 'project.edit', 'project.history']))
      ELSE true END) THEN 'invalid_permissions'
    WHEN role_level = 'workspace' AND NOT app.holds_all(ws, permissions) THEN 'permission_not_held'
    WHEN EXISTS (SELECT 1 FROM app.role r
                  WHERE (r.workspace_id IS NULL OR r.workspace_id = ws) AND r.level = role_level
                    AND lower(r.name) = lower(new_name) AND r.id IS DISTINCT FROM except_role) THEN 'name_taken'
  END
$$;

CREATE FUNCTION app.keep_managers_of_role(role_uuid uuid, ws uuid, removed text[]) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF 'members.manage' = ANY (removed)
     AND EXISTS (SELECT 1 FROM app.workspace_member wm WHERE wm.workspace_id = ws AND wm.role_id = role_uuid)
     AND NOT app.workspace_has_other_manager(ws, NULL) THEN
    RAISE EXCEPTION 'the last manager of the members stays'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'workspace_keeps_manager';
  END IF;
  IF 'project.manage' = ANY (removed) AND EXISTS (
       SELECT 1
         FROM (SELECT pm.place_id FROM app.place_member pm WHERE pm.role_id = role_uuid
               UNION SELECT pg.place_id
                       FROM app.place_group pg JOIN app.account_group_member gm ON gm.group_id = pg.group_id
                      WHERE pg.role_id = role_uuid) used
        WHERE NOT app.place_has_other_manager(used.place_id, NULL)) THEN
    RAISE EXCEPTION 'the last manager of a place stays'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'place_keeps_manager';
  END IF;
END;
$$;

-- The operations --------------------------------------------------------------------------------------------
-- Each answers with its outcome. A refusal has written nothing.

CREATE FUNCTION app.create_role(ws uuid, role_uuid uuid, role_level text, new_name text, permissions text[])
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  refusal text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  IF NOT app.may_manage_roles(ws) THEN
    RETURN 'forbidden';
  END IF;
  refusal := app.role_refusal(ws, role_level, NULL, new_name, permissions);
  IF refusal IS NOT NULL THEN
    RETURN refusal;
  END IF;
  INSERT INTO app.role (id, workspace_id, level, key, name)
  VALUES (role_uuid, ws, role_level, 'own_' || replace(role_uuid::text, '-', ''), new_name);
  INSERT INTO app.role_permission (role_id, permission) SELECT DISTINCT role_uuid, unnest(permissions);
  RETURN 'created';
END;
$$;

CREATE FUNCTION app.change_role(ws uuid, role_uuid uuid, expected integer, new_name text, permissions text[])
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.role;
  before text[];
  added text[];
  removed text[];
  refusal text;
  gone record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  IF NOT app.may_manage_roles(ws) THEN
    RETURN 'forbidden';
  END IF;
  SELECT * INTO target FROM app.role r WHERE r.id = role_uuid AND (r.workspace_id IS NULL OR r.workspace_id = ws);
  IF NOT FOUND THEN
    RETURN 'not_found';
  ELSIF target.workspace_id IS NULL THEN
    RETURN 'predefined';
  ELSIF target.version IS DISTINCT FROM expected THEN
    RETURN 'version_conflict';
  END IF;
  PERFORM app.lock_role(role_uuid);
  before := app.role_permissions(role_uuid);
  added := ARRAY(SELECT unnest(permissions) EXCEPT SELECT unnest(before));
  removed := ARRAY(SELECT unnest(before) EXCEPT SELECT unnest(permissions));
  refusal := app.role_refusal(ws, target.level, role_uuid, new_name, permissions);
  IF refusal IS NOT NULL THEN
    RETURN refusal;
  ELSIF target.level = 'workspace' AND NOT app.holds_all(ws, before) THEN
    RETURN 'permission_not_held';
  ELSIF NOT app.may_give_where_used(role_uuid, added) THEN
    RETURN 'permission_not_held_where_used';
  END IF;

  DELETE FROM app.role_permission rp WHERE rp.role_id = role_uuid AND rp.permission = ANY (removed);
  INSERT INTO app.role_permission (role_id, permission) SELECT role_uuid, unnest(added);
  PERFORM app.keep_managers_of_role(role_uuid, ws, removed);
  IF 'project.edit' = ANY (removed) THEN
    FOR gone IN
      SELECT u.user_id, array_agg(u.place_id) AS places
        FROM (SELECT pm.user_id, pm.place_id FROM app.place_member pm WHERE pm.role_id = role_uuid
              UNION
              SELECT gm.user_id, pg.place_id
                FROM app.place_group pg JOIN app.account_group_member gm ON gm.group_id = pg.group_id
               WHERE pg.role_id = role_uuid) u
       -- No group has the id of a role, so none of the other ways is left out.
       WHERE NOT app.edits_place_otherwise(u.user_id, u.place_id, role_uuid)
       GROUP BY u.user_id ORDER BY u.user_id
    LOOP
      PERFORM app.release_place_tasks(gone.user_id, gone.places);
    END LOOP;
  END IF;
  IF 'personal.use' = ANY (removed) THEN
    PERFORM app.release_area(wm.user_id, ws, role_uuid)
       FROM (SELECT m.user_id FROM app.workspace_member m WHERE m.role_id = role_uuid ORDER BY m.user_id) wm;
  END IF;
  UPDATE app.role SET name = new_name, version = version + 1 WHERE id = role_uuid;

  IF cardinality(added) + cardinality(removed) > 0 THEN
    PERFORM pg_notify('buketz_access', ws::text);
    PERFORM app.append_change(ws, NULL, 'workspace_member', m.user_id, 'upsert', NULL, NULL)
       FROM (SELECT wm.user_id FROM app.workspace_member wm WHERE wm.role_id = role_uuid ORDER BY wm.user_id) m;
    PERFORM app.append_change(ws, m.place_id, m.kind || '_member', m.user_id, 'upsert', NULL, NULL)
       FROM (SELECT pm.place_id, pm.kind, pm.user_id FROM app.place_member pm
              WHERE pm.role_id = role_uuid ORDER BY pm.place_id, pm.user_id) m;
    PERFORM app.append_change(ws, g.place_id, g.kind || '_group', g.group_id, 'upsert', g.version, NULL)
       FROM (SELECT pg.place_id, pg.kind, pg.group_id, pg.version FROM app.place_group pg
              WHERE pg.role_id = role_uuid ORDER BY pg.place_id, pg.group_id) g;
  END IF;
  IF 'personal.use' = ANY (added || removed) THEN
    PERFORM app.record_area_use(ws, m.user_id)
       FROM (SELECT wm.user_id FROM app.workspace_member wm WHERE wm.role_id = role_uuid ORDER BY wm.user_id) m;
  END IF;
  RETURN 'changed';
END;
$$;

-- Whoever has the role gets the replacement, on every way to it. The triggers of the memberships do the rest.
CREATE FUNCTION app.delete_role(ws uuid, role_uuid uuid, expected integer, replacement uuid) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.role;
  before text[];
  after text[] := app.role_permissions(replacement);
  managed boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  IF NOT app.may_manage_roles(ws) THEN
    RETURN 'forbidden';
  END IF;
  SELECT * INTO target FROM app.role r WHERE r.id = role_uuid AND (r.workspace_id IS NULL OR r.workspace_id = ws);
  IF NOT FOUND THEN
    RETURN 'not_found';
  ELSIF target.workspace_id IS NULL THEN
    RETURN 'predefined';
  ELSIF target.version IS DISTINCT FROM expected THEN
    RETURN 'version_conflict';
  END IF;
  PERFORM app.lock_role(role_uuid);
  before := app.role_permissions(role_uuid);
  IF target.level = 'workspace' AND NOT app.holds_all(ws, before) THEN
    RETURN 'permission_not_held';
  END IF;
  IF replacement IS NULL THEN
    IF EXISTS (SELECT 1 FROM app.workspace_member m WHERE m.role_id = role_uuid)
       OR EXISTS (SELECT 1 FROM app.place_member m WHERE m.role_id = role_uuid)
       OR EXISTS (SELECT 1 FROM app.place_group g WHERE g.role_id = role_uuid)
       OR EXISTS (SELECT 1 FROM app.invitation i WHERE i.role_id = role_uuid AND i.accepted_at IS NULL) THEN
      RETURN 'role_in_use';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM app.role r
                     WHERE r.id = replacement AND r.id <> role_uuid AND r.level = target.level
                       AND (r.workspace_id IS NULL OR r.workspace_id = ws)) THEN
    RETURN 'invalid_replacement';
  ELSIF (target.level = 'workspace' AND NOT app.holds_all(ws, after))
     OR (target.level = 'project' AND NOT app.may_give_where_used(
           role_uuid, ARRAY(SELECT unnest(after) EXCEPT SELECT unnest(before)))) THEN
    RETURN 'replacement_not_assignable';
  END IF;

  managed := 'members.manage' = ANY (before)
         AND EXISTS (SELECT 1 FROM app.workspace_member m WHERE m.role_id = role_uuid);
  -- What is left of the accepted ones serves nobody.
  DELETE FROM app.invitation i WHERE i.role_id = role_uuid AND i.accepted_at IS NOT NULL;
  UPDATE app.invitation SET role_id = replacement WHERE role_id = role_uuid;
  UPDATE app.workspace_member SET role_id = replacement WHERE role_id = role_uuid;
  UPDATE app.place_member SET role_id = replacement WHERE role_id = role_uuid;
  UPDATE app.place_group SET role_id = replacement WHERE role_id = role_uuid;
  IF managed AND NOT app.workspace_has_other_manager(ws, NULL) THEN
    RAISE EXCEPTION 'the last manager of the members stays'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'workspace_keeps_manager';
  END IF;
  DELETE FROM app.role WHERE id = role_uuid;
  RETURN 'deleted';
END;
$$;

-- How often each role of the workspace is used, for whoever manages the roles. Nothing of personal areas counts.
CREATE FUNCTION app.role_usage(ws uuid)
  RETURNS TABLE (role_id uuid, members integer, groups integer, invitations integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r.id,
         (SELECT count(*)::integer FROM app.workspace_member m WHERE m.role_id = r.id AND m.workspace_id = ws)
         + (SELECT count(*)::integer
              FROM app.place_member m JOIN app.place pl ON pl.id = m.place_id
             WHERE m.role_id = r.id AND m.workspace_id = ws AND pl.kind <> 'personal' AND pl.area_id IS NULL),
         (SELECT count(*)::integer FROM app.place_group g WHERE g.role_id = r.id AND g.workspace_id = ws),
         (SELECT count(*)::integer FROM app.invitation i
           WHERE i.role_id = r.id AND i.workspace_id = ws AND i.accepted_at IS NULL)
    FROM app.role r
   WHERE (r.workspace_id IS NULL OR r.workspace_id = ws) AND app.has_workspace_permission(ws, 'roles.manage')
$$;

ALTER POLICY change_select ON app.change
  USING (
    CASE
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
