-- Projects of the own: a project in the personal area of a member. It is a place of the kind project
-- like any other, with a mark that names the area. The rights follow from the ownership of the area,
-- so nobody else sees one without an invitation, not even an owner of the workspace.
--
-- A task can lie in one of them and in a project of the team at once. Whoever only sees it in the team
-- must not notice anything of the other one. Concealed is what the acting account does not see and must
-- not learn of either: it is left out where a hidden project of the team is counted or refuses.
--
-- As long as a project of the team has a task, the one in a personal area gives no right to it. It only
-- shows the task there, to whoever reaches it through the team.

ALTER TABLE app.place
  ADD COLUMN area_id uuid,
  ADD CONSTRAINT place_area_check CHECK (area_id IS NULL OR kind = 'project'),
  ADD CONSTRAINT place_area_fkey FOREIGN KEY (area_id, workspace_id)
    REFERENCES app.personal (id, workspace_id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX place_area_id_idx ON app.place (area_id) WHERE area_id IS NOT NULL;

-- The mark is only set in the transaction that makes the place.
CREATE OR REPLACE FUNCTION app.place_keep() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.area_id IS NULL AND NEW.area_id IS NOT NULL AND app.place_is_new(OLD.id)
     AND (OLD.id, OLD.workspace_id, OLD.kind) = (NEW.id, NEW.workspace_id, NEW.kind) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'a place cannot change' USING ERRCODE = 'check_violation';
END;
$$;

-- Internal helpers.

-- A personal area or a project in one.
CREATE FUNCTION app.is_private_place(p uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM app.place pl WHERE pl.id = p AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL))
$$;
CREATE FUNCTION app.is_concealed(p uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT app.is_private_place(p) AND NOT app.has_place_permission(p, 'project.view')
$$;
-- For the shares of single pages: a project in a personal area is as private as the area.
CREATE OR REPLACE FUNCTION app.private_area(p uuid) RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT COALESCE(pl.personal_id, pl.area_id) FROM app.place pl WHERE pl.id = p $$;
-- The same as a set, of the projects in the workspaces of the acting account.
CREATE FUNCTION app.concealed_projects() RETURNS SETOF uuid
  LANGUAGE sql STABLE AS $$
  SELECT pl.id FROM app.place pl
   WHERE pl.area_id IS NOT NULL
     AND pl.workspace_id IN (SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = app.acting_account())
     AND pl.id NOT IN (SELECT app.places_with_permission('project.view'))
$$;
-- In projects of personal areas alone.
CREATE FUNCTION app.is_private_task(t uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                  WHERE tp.task_id = t AND pl.area_id IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                      WHERE tp.task_id = t AND pl.area_id IS NULL)
$$;
-- Also in the trash.
CREATE FUNCTION app.is_concealed_task(t uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT app.is_private_task(t) AND NOT EXISTS (
    SELECT 1 FROM app.task_project tp WHERE tp.task_id = t AND app.has_place_permission(tp.project_id, 'project.view'))
$$;
REVOKE EXECUTE ON FUNCTION app.is_private_place(uuid), app.is_concealed(uuid), app.concealed_projects(),
  app.is_private_task(uuid), app.is_concealed_task(uuid) FROM PUBLIC;

-- Whether the project gives rights to the task. Every question for a right at a task asks these rows alone.
-- The trigger decides, so the runtime role may write every column but this one.
ALTER TABLE app.task_project ADD COLUMN grants boolean NOT NULL DEFAULT true;
REVOKE UPDATE ON app.task_project FROM buketz_app;
GRANT UPDATE (task_id, project_id, workspace_id, created_at, section_id, position, version)
  ON app.task_project TO buketz_app;
CREATE INDEX task_project_shown_idx ON app.task_project (project_id) WHERE NOT grants;

-- When the last project of the team lets a task go, those in personal areas that remain give rights again. So
-- the ones that the acting account does not see end with it: nobody gets the task from somebody who does not
-- know of them. Who saw it there is noted for app.record_lost_tasks.
CREATE FUNCTION app.set_task_grants() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  tasks CONSTANT uuid[] := ARRAY(SELECT DISTINCT c.task_id FROM changed c);
  lost jsonb;
BEGIN
  -- The trigger also fires for a statement without rows, such as the one below.
  IF cardinality(tasks) = 0 THEN
    RETURN NULL;
  END IF;
  -- Two projects at the same time do not see each other otherwise. A new task has no row yet.
  PERFORM 1 FROM app.task t WHERE t.id = ANY (tasks) ORDER BY t.id FOR NO KEY UPDATE;
  IF TG_OP = 'DELETE' THEN
    WITH ended AS (
      DELETE FROM app.task_project tp
       WHERE tp.task_id = ANY (tasks) AND NOT tp.grants AND app.is_concealed(tp.project_id)
         AND NOT EXISTS (SELECT 1 FROM app.task_project o JOIN app.place p ON p.id = o.project_id
                          WHERE o.task_id = tp.task_id AND p.area_id IS NULL)
      RETURNING tp.workspace_id, tp.project_id, tp.task_id
    )
    SELECT jsonb_agg(jsonb_build_object('ws', e.workspace_id, 'project', e.project_id, 'task', e.task_id,
                                        'account', r.user_id))
      INTO lost
      FROM ended e
     CROSS JOIN LATERAL (SELECT DISTINCT pp.user_id FROM app.place_people(e.project_id) pp) r
     WHERE app.account_has_place_permission(r.user_id, e.project_id, 'project.view')
       AND EXISTS (SELECT 1 FROM changed c
                    WHERE c.task_id = e.task_id AND c.grants
                      AND app.account_has_place_permission(r.user_id, c.project_id, 'project.view'));
    IF lost IS NOT NULL THEN
      PERFORM set_config('buketz.lost_tasks',
        (COALESCE(NULLIF(current_setting('buketz.lost_tasks', true), ''), '[]')::jsonb || lost)::text, true);
    END IF;
  END IF;
  UPDATE app.task_project tp SET grants = NOT tp.grants
    FROM app.place pl
   WHERE tp.task_id = ANY (tasks) AND pl.id = tp.project_id
     AND tp.grants <> (pl.area_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM app.task_project o JOIN app.place p ON p.id = o.project_id
        WHERE o.task_id = tp.task_id AND p.area_id IS NULL));
  -- What is known of a task of personal areas alone, everybody there knows, see app.field_value.
  UPDATE app.field_value v SET private_in = g.projects
    FROM (SELECT tp.task_id, array_agg(tp.project_id ORDER BY tp.project_id) AS projects
            FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
           WHERE tp.task_id = ANY (tasks)
           GROUP BY tp.task_id HAVING bool_and(pl.area_id IS NOT NULL)) g
   WHERE v.task_id = g.task_id AND (v.private_in IS NULL OR v.private_in && g.projects)
     AND v.private_in IS DISTINCT FROM g.projects;
  RETURN NULL;
END;
$$;
-- By their names before the triggers of the search, which reads the result.
CREATE TRIGGER task_project_grants_added AFTER INSERT ON app.task_project REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.set_task_grants();
CREATE TRIGGER task_project_grants_ended AFTER DELETE ON app.task_project REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.set_task_grants();
-- Nobody changed where the task stands.
DROP TRIGGER task_project_version ON app.task_project;
CREATE TRIGGER task_project_version BEFORE UPDATE ON app.task_project
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.* AND OLD.grants = NEW.grants)
  EXECUTE FUNCTION app.count_version();
-- What ends with a right to the task ends here too.
CREATE TRIGGER task_project_grants_claims AFTER UPDATE OF grants ON app.task_project
  FOR EACH ROW EXECUTE FUNCTION app.end_claims_soon();
CREATE TRIGGER task_project_grants_access AFTER UPDATE OF grants ON app.task_project
  FOR EACH ROW EXECUTE FUNCTION app.notify_access('workspace_id');

-- Rights, which follow those in the area of the owner.

-- As before, and the owner of a personal area manages the projects in it.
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
  UNION ALL
  SELECT pe.id, pe.workspace_id, (SELECT app.manager_role()), NULL::uuid
    FROM app.personal pe WHERE pe.owner_id = account
  UNION ALL
  SELECT pl.id, pl.workspace_id, (SELECT app.manager_role()), NULL::uuid
    FROM app.personal pe JOIN app.place pl ON pl.area_id = pe.id WHERE pe.owner_id = account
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
  UNION ALL
  SELECT pe.owner_id, (SELECT app.manager_role())
    FROM app.personal pe WHERE pe.id = p AND pe.owner_id IS NOT NULL
  UNION ALL
  SELECT pe.owner_id, (SELECT app.manager_role())
    FROM app.place pl JOIN app.personal pe ON pe.id = pl.area_id
   WHERE pl.id = p AND pe.owner_id IS NOT NULL
$$;

-- As before, and the projects in these areas, for the owner and for whom they invited into one.
CREATE OR REPLACE FUNCTION app.read_only_personal(account uuid) RETURNS TABLE (place_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pe.place_id
    FROM (SELECT o.id AS place_id, o.workspace_id, o.owner_id FROM app.personal o WHERE o.owner_id = account
          UNION ALL
          SELECT pl.id, o.workspace_id, o.owner_id
            FROM app.personal o JOIN app.place pl ON pl.area_id = o.id WHERE o.owner_id = account
          UNION ALL
          SELECT g.id, g.workspace_id, g.owner_id
            FROM app.place_member pm JOIN app.personal g ON g.id = pm.place_id
           WHERE pm.user_id = account AND pm.kind = 'personal'
          UNION ALL
          SELECT pl.id, g.workspace_id, g.owner_id
            FROM app.place_member pm
            JOIN app.place pl ON pl.id = pm.place_id AND pl.area_id IS NOT NULL
            JOIN app.personal g ON g.id = pl.area_id
           WHERE pm.user_id = account AND pm.kind = 'project') pe
   WHERE NOT EXISTS (
     SELECT 1 FROM app.workspace_member wm
       JOIN app.role_permission rp ON rp.role_id = wm.role_id AND rp.permission = 'personal.use'
      WHERE wm.workspace_id = pe.workspace_id AND wm.user_id = pe.owner_id)
$$;

-- As before, without the projects in personal areas.
CREATE OR REPLACE FUNCTION app.owned_places(account uuid) RETURNS TABLE (place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pl.id, pl.workspace_id
    FROM app.workspace_member wm
    JOIN app.role_permission rp ON rp.role_id = wm.role_id AND rp.permission = 'places.manage'
    JOIN app.place pl ON pl.workspace_id = wm.workspace_id
   WHERE wm.user_id = account AND app.owner_reaches(pl.kind) AND pl.area_id IS NULL
$$;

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
            WHERE pl.workspace_id = m.workspace_id AND app.owner_reaches(pl.kind) AND pl.area_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM app.place_roles(m.user_id) r WHERE r.place_id = pl.id)
            ORDER BY pl.id) p;
  RETURN NULL;
END;
$$;

-- As before, and neither does a project in a personal area count.
CREATE OR REPLACE FUNCTION app.place_has_other_manager(p uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_private_place(p) OR EXISTS (
    SELECT 1 FROM app.place_people(p) pp JOIN app.auth_user u ON u.id = pp.user_id
     WHERE pp.user_id IS DISTINCT FROM account AND u.locked_at IS NULL
       AND app.role_has_permission(pp.role_id, 'project.manage')
  )
$$;

-- As before, and the projects in personal areas are left out with them.
CREATE OR REPLACE FUNCTION app.acting_token_covers(p uuid, ws uuid) RETURNS SETOF boolean
  LANGUAGE sql STABLE ROWS 1 AS $$
  SELECT true FROM app.api_token t
   WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
     AND t.revoked_at IS NULL
     AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR p = ANY (t.project_ids))
     AND NOT (t.excludes_personal AND EXISTS (
       SELECT 1 FROM app.place pl WHERE pl.id = p AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)))
$$;

CREATE OR REPLACE FUNCTION app.claim_holds(t uuid, account uuid, token uuid, expires timestamptz)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT expires > now()
     AND EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NULL)
     AND EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = account AND u.locked_at IS NULL)
     AND EXISTS (
       SELECT 1
         FROM app.task_project tp
        WHERE tp.task_id = t AND tp.grants
          AND app.account_has_place_permission(account, tp.project_id, 'project.edit')
          AND (token IS NULL OR EXISTS (
            SELECT 1 FROM app.api_token a
             WHERE a.id = token AND a.user_id = account AND a.revoked_at IS NULL AND NOT a.read_only
               AND (a.workspace_ids IS NULL
                 OR tp.workspace_id = ANY (a.workspace_ids)
                 OR tp.project_id = ANY (a.project_ids))
               AND NOT (a.excludes_personal AND app.is_private_place(tp.project_id))))
     )
$$;

-- As before, for the projects in a personal area as well: they take no groups.
CREATE OR REPLACE FUNCTION app.may_manage_place_groups(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND app.has_place_permission(p, 'project.manage') AND NOT app.is_private_place(p)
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
        AND (rp.permission = 'members.manage' OR EXISTS (
          SELECT 1 FROM app.account_places(app.acting_account(), 'project.manage') a
           WHERE a.workspace_id = wm.workspace_id
             AND NOT app.is_private_place(a.place_id))))
  UNION
  SELECT pg.group_id FROM app.place_group pg
   WHERE pg.place_id IN (SELECT app.places_with_permission('project.view'))
$$;

-- The area itself is kept out by the constraint on the kind.
CREATE FUNCTION app.check_place_group() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.place pl WHERE pl.id = NEW.place_id AND pl.area_id IS NOT NULL) THEN
    RAISE EXCEPTION 'a project in a personal area takes no groups'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'place_group_kind_check';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER place_group_personal BEFORE INSERT ON app.place_group
  FOR EACH ROW EXECUTE FUNCTION app.check_place_group();

-- The owner of a personal area, asked about the area or a project in it by whoever sees that. Null for
-- every other place. Somebody invited into a project does not see the area.
CREATE FUNCTION app.area_owner(p uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pe.owner_id FROM app.place pl JOIN app.personal pe ON pe.id = COALESCE(pl.area_id, pl.personal_id)
   WHERE pl.id = p AND app.has_place_permission(p, 'project.view')
$$;

-- As before, for the members of a project in a personal area as well.
CREATE OR REPLACE FUNCTION app.check_personal_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  area uuid := (SELECT COALESCE(pl.area_id, pl.personal_id) FROM app.place pl WHERE pl.id = NEW.place_id);
BEGIN
  IF area IS NOT NULL AND (
       app.acting_token() IS NOT NULL OR app.role_has_permission(NEW.role_id, 'project.manage')
       OR EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = area AND pe.owner_id = NEW.user_id)) THEN
    RAISE EXCEPTION 'nobody else manages a personal area'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'personal_member';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER place_member_personal ON app.place_member;
CREATE TRIGGER place_member_personal BEFORE INSERT OR UPDATE ON app.place_member
  FOR EACH ROW WHEN (NEW.kind IN ('personal', 'project')) EXECUTE FUNCTION app.check_personal_member();

-- Makes a project in the personal area of the acting account, and the area with it when there is none.
-- False for whoever may not have one. No first membership: the owner needs none.
CREATE FUNCTION app.create_own_project(ws uuid, project uuid, title text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  area uuid;
BEGIN
  IF app.acting_token_is_read_only() OR NOT app.has_workspace_permission(ws, 'personal.use') THEN
    RETURN false;
  END IF;
  area := app.open_personal(ws);
  IF area IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO app.project (id, workspace_id, name) VALUES (project, ws, title);
  UPDATE app.place SET area_id = area WHERE id = project;
  PERFORM app.append_change(ws, project, 'project', project, 'access_gained', NULL, app.acting_account());
  RETURN true;
END;
$$;

-- As before, by the projects that give rights to the task.
CREATE OR REPLACE FUNCTION app.release_place_tasks(account uuid, places uuid[]) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.release_tasks(account, ARRAY(
    SELECT t.id FROM app.task t
     WHERE t.assignee_id = account
       AND EXISTS (SELECT 1 FROM app.task_project tp
                    WHERE tp.task_id = t.id AND tp.grants AND tp.project_id = ANY (places))
       AND NOT EXISTS (SELECT 1 FROM app.task_project tp
                        WHERE tp.task_id = t.id AND tp.grants AND tp.project_id <> ALL (places)
                          AND app.account_has_place_permission(account, tp.project_id, 'project.edit'))))
$$;

-- When the owner may no longer have a personal area, nobody edits in its projects any more: tasks that
-- somebody could only edit there belong to nobody then. The lead leaves with the membership. BEFORE the
-- change, like app.release_owned_tasks. role_after: null when the membership ends.
CREATE FUNCTION app.release_area(owner uuid, ws uuid, role_after uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  projects uuid[];
  account uuid;
BEGIN
  IF app.role_has_permission(role_after, 'personal.use') THEN
    RETURN;
  END IF;
  projects := ARRAY(
    SELECT pl.id FROM app.personal pe JOIN app.place pl ON pl.area_id = pe.id
     WHERE pe.owner_id = owner AND pe.workspace_id = ws ORDER BY pl.id);
  IF cardinality(projects) = 0 THEN
    RETURN;
  END IF;
  IF role_after IS NULL THEN
    PERFORM 1 FROM app.project p WHERE p.id = ANY (projects) AND p.lead_id = owner ORDER BY p.id FOR NO KEY UPDATE;
    UPDATE app.project p SET lead_id = NULL WHERE p.id = ANY (projects) AND p.lead_id = owner;
  END IF;
  FOR account IN
    SELECT owner UNION SELECT pm.user_id FROM app.place_member pm WHERE pm.place_id = ANY (projects) ORDER BY 1
  LOOP
    PERFORM app.lock_assignee(account);
    PERFORM app.release_place_tasks(account, projects);
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.release_area(uuid, uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app.release_area_tasks() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id) THEN
    PERFORM app.release_area(OLD.user_id, OLD.workspace_id, CASE WHEN TG_OP = 'UPDATE' THEN NEW.role_id END);
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER workspace_member_area_tasks BEFORE UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW WHEN (app.role_has_permission(OLD.role_id, 'personal.use'))
  EXECUTE FUNCTION app.release_area_tasks();
CREATE TRIGGER workspace_member_area_released AFTER UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW WHEN (app.role_has_permission(OLD.role_id, 'personal.use'))
  EXECUTE FUNCTION app.record_released_tasks();
CREATE TRIGGER workspace_member_area_claims AFTER UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW WHEN (app.role_has_permission(OLD.role_id, 'personal.use'))
  EXECUTE FUNCTION app.end_claims_soon();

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
            WHERE tp.task_id = t.id AND tp.grants AND app.role_has_permission(r.role_id, 'project.edit')
              -- The role in an own project gives nothing without personal.use.
              AND (app.role_has_permission(NEW.role_id, 'personal.use') OR NOT EXISTS (
                SELECT 1 FROM app.place pl JOIN app.personal pe ON pe.id = pl.area_id
                 WHERE pl.id = tp.project_id AND pe.owner_id = OLD.user_id))))));
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- As before, and for the projects in the area.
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
  PERFORM app.append_change(pe.workspace_id, pe.id, 'personal', pe.id, 'upsert', NULL, NULL)
     FROM app.personal pe WHERE pe.workspace_id = m.workspace_id AND pe.owner_id = m.user_id;
  PERFORM app.append_change(p.workspace_id, p.id, 'project', p.id, 'upsert', p.version, NULL)
     FROM (SELECT pr.workspace_id, pr.id, pr.version
             FROM app.personal pe JOIN app.place pl ON pl.area_id = pe.id JOIN app.project pr ON pr.id = pl.id
            WHERE pe.workspace_id = m.workspace_id AND pe.owner_id = m.user_id ORDER BY pr.id) p;
  RETURN NULL;
END;
$$;

-- Rights at a task: as before, from the projects that give them.

CREATE OR REPLACE FUNCTION app.has_task_permission(t uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = t AND tp.grants AND app.has_place_permission(tp.project_id, perm))
     AND NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NOT NULL)
$$;

CREATE OR REPLACE FUNCTION app.has_task_project_permission(t uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.task_project tp
    WHERE tp.task_id = t AND tp.grants AND app.has_project_permission(tp.project_id, perm)
  )
$$;

CREATE OR REPLACE FUNCTION app.account_has_task_permission(account uuid, t uuid, perm text, without uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.task_project tp
     WHERE tp.task_id = t AND tp.grants AND tp.project_id IS DISTINCT FROM without
       AND app.account_has_place_permission(account, tp.project_id, perm)
  )
$$;

CREATE OR REPLACE FUNCTION app.may_share_task(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NULL)
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = t AND tp.grants AND app.may_share_tasks_of(tp.project_id))
$$;

CREATE OR REPLACE FUNCTION app.live_task_access(sessions uuid[], accounts uuid[], tasks uuid[])
  RETURNS TABLE (signed_in boolean, workspace_id uuid, may_view boolean, may_edit boolean, may_history boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_session s JOIN app.auth_user u ON u.id = s.user_id
                  WHERE s.id = c.session AND s.user_id = c.account AND s.expires_at > now()
                    AND u.locked_at IS NULL),
         t.workspace_id,
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.view') a
                   JOIN app.task_project tp ON tp.project_id = a.place_id WHERE tp.task_id = t.id AND tp.grants),
         t.deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.edit') a
                         JOIN app.task_project tp ON tp.project_id = a.place_id WHERE tp.task_id = t.id AND tp.grants),
         t.deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.history') a
                         JOIN app.task_project tp ON tp.project_id = a.place_id WHERE tp.task_id = t.id AND tp.grants)
    FROM unnest(sessions, accounts, tasks) WITH ORDINALITY AS c (session, account, task, n)
    LEFT JOIN app.task t ON t.id = c.task
   ORDER BY c.n
$$;

CREATE OR REPLACE FUNCTION app.mentionable_accounts(t uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id FROM app.auth_user u
   WHERE u.locked_at IS NULL
     AND EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NULL)
     AND u.id IN (
       SELECT a.id FROM app.task_project tp
        CROSS JOIN LATERAL app.accounts_with_permission(tp.project_id, 'project.view') AS a (id)
        WHERE tp.task_id = t AND tp.grants)
$$;

CREATE OR REPLACE FUNCTION app.task_links_from(tasks uuid[], dependencies boolean)
  RETURNS TABLE (task text, next text, hidden boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE given (id) AS MATERIALIZED (
    SELECT t.id FROM app.task t
     WHERE t.id = ANY (tasks) AND t.deleted_at IS NULL AND EXISTS (
       SELECT 1 FROM app.task_project tp
        WHERE tp.task_id = t.id AND tp.grants
          AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE)
  ), reached (id) AS (
    SELECT id FROM given
    UNION
    SELECT l.id FROM reached r CROSS JOIN LATERAL (
      SELECT d.blocker_id AS id FROM app.task_dependency d WHERE dependencies AND d.task_id = r.id
      UNION ALL
      SELECT h.parent_id FROM app.task_parent h WHERE NOT dependencies AND h.task_id = r.id) l
  ), node AS MATERIALIZED (
    SELECT r.id, COALESCE(g.id::text, (row_number() OVER (ORDER BY r.id))::text) AS name,
           NOT EXISTS (
             SELECT 1 FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id AND tp.grants
              WHERE t.id = r.id AND t.deleted_at IS NULL
                AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE
           ) AS hidden
      FROM reached r LEFT JOIN given g ON g.id = r.id
  ), link (task_id, next_id) AS (
    SELECT d.task_id, d.blocker_id FROM app.task_dependency d JOIN node n ON n.id = d.task_id
     WHERE dependencies
    UNION ALL
    SELECT h.task_id, h.parent_id FROM app.task_parent h JOIN node n ON n.id = h.task_id
     WHERE NOT dependencies
  )
  SELECT a.name, b.name, b.hidden
    FROM link l JOIN node a ON a.id = l.task_id JOIN node b ON b.id = l.next_id
$$;

-- A task that the actor does not reach through the team keeps its file in the project too. It has no id and
-- no title then.
CREATE OR REPLACE FUNCTION app.tasks_keeping_files(files uuid[], folders uuid[], to_place uuid)
  RETURNS TABLE (id uuid, title text, trashed boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN k.sees THEN k.id END, CASE WHEN k.sees THEN k.title END, k.trashed
    FROM (SELECT DISTINCT t.id, t.title, t.deleted_at IS NOT NULL AS trashed,
                 app.has_task_project_permission(t.id, 'project.view') AS sees
            FROM app.attachments_ending(ARRAY(SELECT app.files_going(files, folders)), to_place) x
            JOIN app.file f ON f.id = x.file_id
            JOIN app.task t ON t.id = x.task_id
           WHERE f.place_id IN (SELECT app.places_with_permission('project.edit'))
             AND (f.only_for IS NULL OR f.only_for = app.acting_account())) k
$$;

-- The tasks that a visible project in a personal area only shows and that the actor reaches, as a set for the
-- policy.
CREATE FUNCTION app.shown_tasks() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v (id))
  SELECT DISTINCT tp.task_id
    FROM app.task_project tp
    JOIN app.task_project o ON o.task_id = tp.task_id AND o.grants
   WHERE NOT tp.grants AND tp.project_id IN (SELECT p.id FROM places p)
     AND o.project_id IN (SELECT p.id FROM places p)
$$;
ALTER POLICY task_project_select ON app.task_project
  USING (project_id IN (SELECT app.places_with_permission('project.view'))
         AND (grants OR task_id IN (SELECT app.shown_tasks())));
ALTER POLICY task_trash_select ON app.task
  USING ((SELECT COALESCE(current_setting('buketz.task_trash', true), '') = 'on')
         AND CASE WHEN deleted_at IS NULL THEN app.has_task_trash_permission(id)
                  ELSE app.trash_until(workspace_id, deleted_at) > now() AND EXISTS (
                    SELECT 1 FROM app.task_project tp
                     WHERE tp.task_id = task.id AND tp.grants
                       AND (tp.project_id IN (SELECT app.places_with_permission('project.edit'))) IS TRUE
                     OFFSET 0) END);
ALTER POLICY task_version_select ON app.task_version
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_version.task_id AND tp.grants
              AND (tp.project_id IN (SELECT app.places_with_permission('project.history'))) IS TRUE));
ALTER POLICY task_version_actor_select ON app.task_version_actor
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_version_actor.task_id AND tp.grants
              AND (tp.project_id IN (SELECT app.places_with_permission('project.history'))) IS TRUE));
ALTER POLICY task_description_change_select ON app.task_description_change
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_description_change.task_id AND tp.grants
              AND (tp.project_id IN (SELECT app.places_with_permission('project.edit'))) IS TRUE));
ALTER POLICY task_description_state_select ON app.task_description_state
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_description_state.task_id AND tp.grants
              AND (tp.project_id IN (SELECT app.places_with_permission('project.edit'))) IS TRUE));
ALTER POLICY task_history_select ON app.task_history
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_history.task_id AND tp.grants
              AND (tp.project_id IN (SELECT app.places_with_permission('project.history'))) IS TRUE)
         AND (project_id IS NULL
           OR project_id IN (SELECT app.places_with_permission('project.history')))
         AND CASE WHEN field = 'attachments'
                  THEN NOT app.file_is_withheld((COALESCE(new_value, old_value) ->> 'file')::uuid)
                  ELSE true END);
-- Attaching changes the task, wherever the file lies.
ALTER POLICY task_attachment_insert ON app.task_attachment
  WITH CHECK (
    app.has_place_permission(project_id, 'project.edit')
    AND app.has_task_permission(task_id, 'project.edit')
    AND EXISTS (SELECT 1 FROM app.file f WHERE f.id = file_id)
    AND created_by IS NOT NULL
  );
ALTER POLICY task_attachment_delete ON app.task_attachment
  USING (app.has_place_permission(project_id, 'project.edit')
         AND app.has_task_permission(task_id, 'project.edit'));

CREATE OR REPLACE VIEW app.visible_task_label AS
  SELECT l.task_id, l.label_id
    FROM app.task_label l
   WHERE EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = l.task_id AND tp.grants
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE)
     AND NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = l.task_id AND x.deleted_at IS NOT NULL);

-- The search finds a task and its comments where the projects give rights.
CREATE OR REPLACE FUNCTION app.search_source_task(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id, t.workspace_id,
         ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = t.id AND tp.grants ORDER BY 1),
         NULL, NULL::uuid, t.title, t.description, t.created_by,
         (SELECT a.name FROM app.api_token a WHERE a.id = t.created_by_token),
         false, t.updated_at, t.status_id,
         ARRAY(SELECT l.label_id FROM app.task_label l WHERE l.task_id = t.id ORDER BY 1), false
    FROM app.task t
   WHERE t.deleted_at IS NULL AND (ids IS NULL OR t.id = ANY (ids))
$$;

CREATE OR REPLACE FUNCTION app.search_source_comment(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.id, c.workspace_id,
         ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = c.task_id AND tp.grants ORDER BY 1),
         -- Whoever imported it did not write it.
         'task', c.task_id, '', c.body, CASE WHEN c.imported_author IS NULL THEN c.created_by END,
         CASE WHEN c.imported_author IS NULL THEN c.token_name END,
         true, coalesce(c.edited_at, c.created_at), NULL::uuid, '{}'::uuid[], false
    FROM app.task_comment c JOIN app.task t ON t.id = c.task_id
   WHERE c.deleted_at IS NULL AND t.deleted_at IS NULL AND (ids IS NULL OR c.id = ANY (ids))
$$;

CREATE OR REPLACE FUNCTION app.search_trash_source_task(ids uuid[]) RETURNS SETOF app.search_trash_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id, t.workspace_id,
         ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = t.id AND tp.grants ORDER BY 1),
         t.title, t.description, t.status_id,
         ARRAY(SELECT l.label_id FROM app.task_label l WHERE l.task_id = t.id ORDER BY 1), NULL::uuid,
         t.deleted_at, t.deleted_by, t.deleted_token_name, t.deleted_with, t.version
    FROM app.task t
   WHERE t.deleted_at IS NOT NULL AND (ids IS NULL OR t.id = ANY (ids))
$$;

-- Notifications and webhooks: a project that gives no right to the task only tells who has one elsewhere.

CREATE OR REPLACE FUNCTION app.hears_of_task(account uuid, of_task uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.watch m
                      WHERE m.account_id = account AND m.task_id = of_task AND m.state = 'muted')
     AND EXISTS (
       SELECT 1 FROM app.task_project tp
        WHERE tp.task_id = of_task AND tp.grants AND app.account_has_place_permission(account, tp.project_id, 'project.view')
          AND NOT EXISTS (SELECT 1 FROM app.watch m
                           WHERE m.account_id = account AND m.project_id = tp.project_id AND m.state = 'muted'))
$$;

CREATE OR REPLACE FUNCTION app.add_notification(
  recipient uuid, what text, of_task uuid, of_page uuid, of_project uuid, actor uuid, token uuid,
  happened_at timestamptz
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF of_task IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM app.notification n
        WHERE n.account_id = recipient AND n.task_id = of_task AND n.read_at IS NULL AND n.event <> 'mention')
     AND (SELECT count(*) FROM app.notification n
           WHERE n.account_id = recipient AND n.task_id IS NOT NULL AND n.read_at IS NULL
             AND n.event <> 'mention' AND n.created_at > happened_at - interval '10 minutes') >= 20 THEN
    of_project := (
      SELECT tp.project_id FROM app.task_project tp
       WHERE tp.task_id = of_task AND tp.grants
         AND app.account_has_place_permission(recipient, tp.project_id, 'project.view')
       ORDER BY EXISTS (SELECT 1 FROM app.watch m
                         WHERE m.account_id = recipient AND m.project_id = tp.project_id AND m.state = 'muted'),
                tp.project_id
       LIMIT 1);
    of_task := CASE WHEN of_project IS NULL THEN of_task END;
  END IF;

  INSERT INTO app.notification AS n (account_id, event, events, task_id, page_id, project_id,
                                     actor_id, actor_token_id, token_name, created_at)
  SELECT recipient, what, ARRAY[what], of_task, of_page, of_project, actor, token,
         (SELECT a.name FROM app.api_token a WHERE a.id = token), happened_at
   WHERE NOT EXISTS (
     SELECT 1 FROM app.notification d
      WHERE d.account_id = recipient AND d.created_at = happened_at AND d.event = what
        AND COALESCE(d.task_id, d.page_id, d.project_id) = COALESCE(of_task, of_page, of_project))
  ON CONFLICT (account_id, COALESCE(task_id, page_id, project_id)) WHERE read_at IS NULL AND event <> 'mention'
  DO UPDATE SET
    count = n.count + 1,
    events = CASE WHEN excluded.event = ANY (n.events) THEN n.events ELSE n.events || excluded.event END,
    event = CASE WHEN excluded.created_at >= n.created_at THEN excluded.event ELSE n.event END,
    actor_id = CASE WHEN excluded.created_at >= n.created_at THEN excluded.actor_id ELSE n.actor_id END,
    actor_token_id = CASE WHEN excluded.created_at >= n.created_at THEN excluded.actor_token_id
                          ELSE n.actor_token_id END,
    token_name = CASE WHEN excluded.created_at >= n.created_at THEN excluded.token_name ELSE n.token_name END,
    created_at = GREATEST(n.created_at, excluded.created_at);
END;
$$;

CREATE OR REPLACE FUNCTION app.deliver_notification(happened jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  what        CONSTANT text := happened ->> 'event';
  of_task     CONSTANT uuid := (happened ->> 'taskId')::uuid;
  of_page     CONSTANT uuid := (happened ->> 'pageId')::uuid;
  of_project  CONSTANT uuid := (happened ->> 'projectId')::uuid;
  written     CONSTANT uuid := (happened ->> 'commentId')::uuid;
  actor       CONSTANT uuid := (happened ->> 'accountId')::uuid;
  token       CONSTANT uuid := (happened ->> 'tokenId')::uuid;
  happened_at CONSTANT timestamptz := (happened ->> 'at')::timestamptz;
  candidates  uuid[];
  recipient   uuid;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF of_page IS NOT NULL THEN
    PERFORM 1 FROM app.page p WHERE p.id = of_page AND p.deleted_at IS NULL FOR KEY SHARE;
  ELSE
    PERFORM 1 FROM app.task t WHERE t.id = of_task AND t.deleted_at IS NULL FOR KEY SHARE;
  END IF;
  IF NOT FOUND
     OR (what = 'comment' AND NOT EXISTS (
       SELECT 1 FROM app.task_comment c WHERE c.id = written AND c.deleted_at IS NULL))
     OR (what = 'new_task' AND NOT EXISTS (
       SELECT 1 FROM app.task_project tp WHERE tp.task_id = of_task AND tp.project_id = of_project)) THEN
    RETURN;
  END IF;

  candidates := CASE what
    WHEN 'assignment' THEN ARRAY[(happened ->> 'assigneeId')::uuid]
    WHEN 'new_task' THEN ARRAY(
      SELECT w.account_id FROM app.watch w
       WHERE w.project_id = of_project AND w.state = 'watching' AND w.since <= happened_at)
    WHEN 'page_change' THEN ARRAY(
      SELECT w.account_id FROM app.page_watchers(of_page) w WHERE w.since <= happened_at)
    ELSE ARRAY(
      SELECT t.assignee_id FROM app.task t WHERE t.id = of_task AND t.assignee_id IS NOT NULL
      UNION
      SELECT w.account_id FROM app.watch w
       WHERE w.task_id = of_task AND w.state = 'watching' AND w.since <= happened_at) END;
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (candidates || actor) ORDER BY u.id FOR KEY SHARE;
  PERFORM 1 FROM app.api_token a WHERE a.id = token FOR KEY SHARE;

  FOR recipient IN
    SELECT u.id FROM app.auth_user u
     WHERE u.id = ANY (candidates) AND u.locked_at IS NULL AND u.deleted_at IS NULL
       -- Nobody needs to hear what they did themselves, but what their agent did.
       AND (u.id <> actor OR token IS NOT NULL)
       AND EXISTS (SELECT 1 FROM app.auth_user a WHERE a.id = actor)
       AND CASE what
         WHEN 'page_change' THEN true
         WHEN 'new_task' THEN app.account_has_place_permission(u.id, of_project, 'project.view')
           AND app.account_has_task_permission(u.id, of_task, 'project.view', NULL)
         WHEN 'assignment' THEN app.account_has_task_permission(u.id, of_task, 'project.view', NULL)
           AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = of_task AND t.assignee_id = u.id)
         ELSE app.hears_of_task(u.id, of_task)
           -- Whoever is mentioned in the comment knows already.
           AND NOT EXISTS (SELECT 1 FROM app.notification n WHERE n.comment_id = written AND n.account_id = u.id)
         END
     ORDER BY u.id
  LOOP
    PERFORM app.add_notification(recipient, what, CASE WHEN what <> 'new_task' THEN of_task END, of_page, of_project,
                                 actor, token, happened_at);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION app.tell_deadlines(moment timestamptz) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  due   record;
  note  uuid;
  what  text;
  today CONSTANT date := (moment AT TIME ZONE 'UTC')::date;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;

  FOR due IN
    -- The bounds only narrow by the indexes. They are wider than any time zone needs.
    WITH candidate AS (
      SELECT t.id, t.workspace_id, t.status_id, t.assignee_id, t.deadline_date, t.deadline_at
        FROM app.task t
       WHERE t.deadline_date BETWEEN today - 5 AND today + 2 AND t.deleted_at IS NULL
      UNION ALL
      SELECT t.id, t.workspace_id, t.status_id, t.assignee_id, t.deadline_date, t.deadline_at
        FROM app.task t
       WHERE t.deadline_at BETWEEN moment - interval '5 days' AND moment + interval '3 days'
         AND t.deleted_at IS NULL
    ), pending AS (
      SELECT c.* FROM candidate c
        JOIN app.task_status s ON s.id = c.status_id AND s.category = 'open'
    ), person AS (
      SELECT o.*, o.assignee_id AS account_id FROM pending o WHERE o.assignee_id IS NOT NULL
      UNION
      SELECT o.*, w.account_id FROM pending o
        JOIN app.watch w ON w.task_id = o.id AND w.state = 'watching'
    ), zoned AS (
      SELECT p.*, app.zone_or_default(z.time_zone) AS zone
        FROM person p LEFT JOIN app.account_time_zone z ON z.account_id = p.account_id
    ), wall AS (
      SELECT z.*, moment AT TIME ZONE z.zone AS now_there, z.deadline_at AT TIME ZONE z.zone AS due_there
        FROM zoned z
    ), timed AS (
      SELECT w.*,
             COALESCE(w.deadline_date, w.due_there::date) AS due_day,
             (CASE WHEN w.deadline_at IS NOT NULL AND w.due_there::time < time '08:00' THEN w.due_there::date
                   ELSE COALESCE(w.deadline_date, w.due_there::date) + 1 END + time '08:00')
               AT TIME ZONE w.zone AS overdue_from
        FROM wall w
    )
    SELECT t.id AS task_id, t.workspace_id, t.account_id, k.kind, t.now_there::date AS day,
           COALESCE(to_char(t.deadline_date, 'YYYY-MM-DD'), extract(epoch FROM t.deadline_at)::text)
             AS deadline
      FROM timed t
     CROSS JOIN LATERAL (VALUES
       ('tomorrow', t.now_there::date = t.due_day - 1 AND t.now_there::time >= time '08:00'),
       ('hour', t.deadline_at - interval '1 hour' <= moment AND moment < t.deadline_at),
       ('overdue', t.overdue_from <= moment AND moment < t.overdue_from + interval '3 days')
     ) AS k (kind, holds)
     WHERE k.holds
       AND NOT EXISTS (
         SELECT 1 FROM app.deadline_told d
          WHERE d.task_id = t.id AND d.account_id = t.account_id AND d.kind = k.kind
            AND d.deadline = COALESCE(to_char(t.deadline_date, 'YYYY-MM-DD'),
                                      extract(epoch FROM t.deadline_at)::text))
       AND EXISTS (SELECT 1 FROM app.auth_user u
                    WHERE u.id = t.account_id AND u.locked_at IS NULL AND u.deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM app.watch m
                        WHERE m.account_id = t.account_id AND m.task_id = t.id AND m.state = 'muted')
       -- Seen in a project that is neither archived nor muted.
       AND EXISTS (
         SELECT 1 FROM app.task_project tp
           JOIN app.project g ON g.id = tp.project_id AND g.archived_at IS NULL
          WHERE tp.task_id = t.id AND tp.grants
            AND app.account_has_place_permission(t.account_id, tp.project_id, 'project.view')
            AND NOT EXISTS (SELECT 1 FROM app.watch m
                             WHERE m.account_id = t.account_id AND m.project_id = tp.project_id
                               AND m.state = 'muted'))
     -- The same order in every call, so that two of them cannot deadlock.
     ORDER BY t.account_id, t.id, k.kind
  LOOP
    INSERT INTO app.deadline_told (task_id, account_id, kind, deadline)
    VALUES (due.task_id, due.account_id, due.kind, due.deadline)
    ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;

    what := CASE WHEN due.kind = 'overdue' THEN 'deadline_overdue' ELSE 'deadline_near' END;
    -- A null day never conflicts, so the hour before stands for itself.
    INSERT INTO app.notification AS n
      (account_id, event, events, workspace_id, deadline_day, created_at)
    VALUES (due.account_id, what, ARRAY[what], due.workspace_id,
            CASE WHEN due.kind <> 'hour' THEN due.day END, moment)
    ON CONFLICT (account_id, workspace_id, deadline_day) WHERE read_at IS NULL AND deadline_day IS NOT NULL
    DO UPDATE SET
      count = n.count + 1,
      events = CASE WHEN excluded.event = ANY (n.events) THEN n.events ELSE n.events || excluded.event END,
      event = excluded.event,
      created_at = GREATEST(n.created_at, excluded.created_at)
    RETURNING n.id INTO note;
    INSERT INTO app.notification_task (notification_id, account_id, task_id, kind)
    VALUES (note, due.account_id, due.task_id, due.kind)
    ON CONFLICT DO NOTHING;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION app.raise_comment_events() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  hook record;
BEGIN
  IF current_setting('buketz.webhooks', true) = 'off' THEN
    RETURN NULL;
  END IF;
  FOR hook IN
    SELECT w.id, w.workspace_id, w.project_id, w.account_id FROM app.webhook w
     WHERE w.paused_at IS NULL AND 'comment.created' = ANY (w.events)
       AND w.project_id IN (SELECT tp.project_id FROM app.task_project tp
                             WHERE tp.task_id = NEW.task_id
                               AND (tp.grants OR app.account_has_task_permission(
                                      w.account_id, tp.task_id, 'project.view', NULL)))
     ORDER BY w.id FOR KEY SHARE OF w
  LOOP
    IF app.may_run_webhook(hook.account_id, hook.project_id) THEN
      INSERT INTO app.webhook_delivery (id, webhook_id, workspace_id, event, payload)
      SELECT e.id, hook.id, hook.workspace_id, 'comment.created',
             app.webhook_payload(e.id, 'comment.created', NEW.created_at, hook.project_id, NEW.task_id,
                                 NEW.created_by, NEW.token_name,
                                 jsonb_build_object('comment', jsonb_build_object('id', NEW.id, 'body', NEW.body)))
        FROM (SELECT gen_random_uuid() AS id OFFSET 0) e;
    END IF;
    PERFORM app.call_webhook(hook.id, now());
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app.raise_task_events() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  hook record;
BEGIN
  IF current_setting('buketz.webhooks', true) = 'off' THEN
    RETURN NULL;
  END IF;
  FOR hook IN
    SELECT w.id, w.workspace_id, w.project_id, w.account_id, w.events FROM app.webhook w
     WHERE w.paused_at IS NULL
       AND w.project_id IN (SELECT tp.project_id FROM added a JOIN app.task_project tp ON tp.task_id = a.task_id)
     ORDER BY w.id FOR KEY SHARE OF w
  LOOP
    IF NOT app.may_run_webhook(hook.account_id, hook.project_id) THEN
      PERFORM app.call_webhook(hook.id, now());
      CONTINUE;
    END IF;
    -- MATERIALIZED, so that no plan asks for the rights more than once per entry.
    WITH entry AS MATERIALIZED (
      SELECT k.event, a.seq, a.task_id, a.created_by, a.token_name, a.created_at, a.field, a.old_value, a.new_value
        FROM added a
       CROSS JOIN LATERAL (SELECT CASE
           WHEN a.field IN ('created', 'deleted', 'restored') THEN 'task.' || a.field
           WHEN a.field = 'status' THEN 'task.status_changed'
           WHEN a.field LIKE 'customFields.%' THEN 'task.field_changed'
           ELSE 'task.updated' END AS event) k
       WHERE k.event = ANY (hook.events)
         AND (a.field IN ('created', 'deleted', 'restored') OR a.old_value IS DISTINCT FROM a.new_value)
         AND app.webhook_shows(hook.account_id, hook.project_id, a.field, COALESCE(a.new_value, a.old_value),
                               a.project_id)
    ), happened AS MATERIALIZED (
      SELECT gen_random_uuid() AS id, e.event, e.task_id, e.created_by, e.token_name, e.created_at,
             min(e.seq) AS first,
             COALESCE(jsonb_agg(jsonb_build_object(
                        'field', e.field, 'oldValue', e.old_value, 'newValue', e.new_value) ORDER BY e.seq)
                      FILTER (WHERE e.field NOT IN ('created', 'deleted', 'restored')), '[]') AS changes
        FROM entry e
       WHERE EXISTS (SELECT 1 FROM app.task_project tp
                      WHERE tp.task_id = e.task_id AND tp.project_id = hook.project_id
                        AND (tp.grants OR app.account_has_task_permission(
                               hook.account_id, e.task_id, 'project.view', NULL)))
         AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = e.task_id AND t.deleted_at IS NULL)
       GROUP BY e.event, e.task_id, e.created_by, e.token_name, e.created_at
    )
    INSERT INTO app.webhook_delivery (id, webhook_id, workspace_id, event, payload)
    SELECT h.id, hook.id, hook.workspace_id, h.event,
           app.webhook_payload(h.id, h.event, h.created_at, hook.project_id, h.task_id, h.created_by, h.token_name,
                               jsonb_build_object('changes', h.changes))
      FROM happened h ORDER BY h.first;
    IF FOUND THEN
      PERFORM app.call_webhook(hook.id, now());
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

-- What a task shares with the team.

-- A field that only projects in personal areas use counts for a task as long as no project of the team has it.
-- Meanwhile its value is hidden from everybody and stays. private_in names the projects whose people know the
-- value: it shows while one of them gives rights to the task. NULL for one that the team knows.
ALTER TABLE app.field_value ADD COLUMN private_in uuid[];
CREATE INDEX field_value_private_idx ON app.field_value (definition_id) WHERE private_in IS NOT NULL;

CREATE FUNCTION app.is_hidden_value(v app.field_value) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT (v).private_in IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.task_project tp
     WHERE tp.task_id = (v).task_id AND tp.grants AND tp.project_id = ANY ((v).private_in))
$$;

-- The projects in personal areas that a new value of the field is for, NULL for one of the team. All that have
-- a task of personal areas alone, those that use the field where the team has the task and does not.
CREATE FUNCTION app.private_field_projects(t uuid, f uuid) RETURNS uuid[]
  LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN bool_and(x.own) THEN array_agg(x.id ORDER BY x.id)
              WHEN NOT bool_or(x.uses AND NOT x.own) THEN array_agg(x.id ORDER BY x.id) FILTER (WHERE x.uses) END
    FROM (SELECT tp.project_id AS id, pl.area_id IS NOT NULL AS own,
                 EXISTS (SELECT 1 FROM app.project_field b
                          WHERE b.project_id = tp.project_id AND b.definition_id = f AND b.target = 'task') AS uses
            FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
           WHERE tp.task_id = t) x
$$;
REVOKE EXECUTE ON FUNCTION app.is_hidden_value(app.field_value), app.private_field_projects(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app.mark_private_value() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Whoever writes the value did not see that there is one.
  DELETE FROM app.field_value v
   WHERE v.task_id = NEW.task_id AND v.definition_id = NEW.definition_id AND app.is_hidden_value(v);
  NEW.private_in := app.private_field_projects(NEW.task_id, NEW.definition_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER field_value_private BEFORE INSERT ON app.field_value
  FOR EACH ROW WHEN (NEW.task_id IS NOT NULL AND NEW.private_in IS NULL) EXECUTE FUNCTION app.mark_private_value();

-- A project of the team gets the task, or the field. What was left behind by a project that no longer has the
-- task stays hidden.
CREATE FUNCTION app.share_private_values() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.is_private_place(NEW.project_id) THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'task_project' THEN
    UPDATE app.field_value v SET private_in = NULL
     WHERE v.task_id = NEW.task_id AND v.private_in IS NOT NULL
       AND EXISTS (SELECT 1 FROM app.project_field b
                    WHERE b.project_id = NEW.project_id AND b.definition_id = v.definition_id AND b.target = 'task')
       AND EXISTS (SELECT 1 FROM app.task_project tp
                    WHERE tp.task_id = v.task_id AND tp.project_id = ANY (v.private_in));
  ELSE
    UPDATE app.field_value v SET private_in = NULL
     WHERE v.definition_id = NEW.definition_id AND v.private_in IS NOT NULL
       AND EXISTS (SELECT 1 FROM app.task_project tp
                    WHERE tp.task_id = v.task_id AND tp.project_id = NEW.project_id)
       AND EXISTS (SELECT 1 FROM app.task_project tp
                    WHERE tp.task_id = v.task_id AND tp.project_id = ANY (v.private_in));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_project_values AFTER INSERT ON app.task_project
  FOR EACH ROW EXECUTE FUNCTION app.share_private_values();
CREATE TRIGGER project_field_values AFTER INSERT ON app.project_field
  FOR EACH ROW WHEN (NEW.target = 'task') EXECUTE FUNCTION app.share_private_values();

ALTER POLICY field_value_select ON app.field_value
  USING (CASE WHEN task_id IS NOT NULL
              THEN EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
                   AND (private_in IS NULL OR EXISTS (
                     SELECT 1 FROM app.task_project tp
                      WHERE tp.task_id = field_value.task_id AND tp.grants
                        AND tp.project_id = ANY (field_value.private_in)))
              ELSE project_id IN (SELECT app.places_with_permission('project.view')) END);

-- Entries of the history that would tell the team of a project in a personal area belong to that project
-- alone, whichever operation writes them: about the project itself, about a field that only it uses, and
-- at a task of the team that a task of such projects alone names. BEFORE the policy and the webhooks,
-- which know such entries.
CREATE FUNCTION app.mark_private_history() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  value CONSTANT jsonb := COALESCE(NEW.new_value, NEW.old_value);
  named uuid;
BEGIN
  IF NEW.field LIKE 'customFields.%' THEN
    NEW.project_id := (
      SELECT x.id FROM unnest(app.private_field_projects(NEW.task_id, substr(NEW.field, 14)::uuid)) AS x (id)
       ORDER BY EXISTS (SELECT 1 FROM app.project_field b
                         WHERE b.project_id = x.id AND b.definition_id = substr(NEW.field, 14)::uuid) DESC,
                app.has_place_permission(x.id, 'project.edit') DESC, x.id LIMIT 1);
  ELSIF NEW.field IN ('projects', 'section', 'position') THEN
    named := (CASE NEW.field WHEN 'projects' THEN value #>> '{}' ELSE value ->> 'project' END)::uuid;
    IF app.is_private_place(named) THEN
      NEW.project_id := named;
    END IF;
  ELSIF NEW.field IN ('blocks', 'subtasks') THEN
    named := (value #>> '{}')::uuid;
    IF app.is_private_task(named) THEN
      NEW.project_id := (
        SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = named
         ORDER BY app.has_place_permission(tp.project_id, 'project.edit') DESC, tp.project_id LIMIT 1);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER task_history_private BEFORE INSERT ON app.task_history
  FOR EACH ROW WHEN (NEW.project_id IS NULL AND (NEW.field LIKE 'customFields.%'
    OR NEW.field IN ('projects', 'section', 'position', 'blocks', 'subtasks')))
  EXECUTE FUNCTION app.mark_private_history();

-- Whoever edits the task in one project and only reads the one that uses the field may set it, and whoever only
-- reads the task may order it in their own project and take it out.
ALTER POLICY task_history_insert ON app.task_history
  WITH CHECK (
    created_by IS NOT NULL
    AND (app.has_task_permission(task_id, 'project.edit')
      OR ((field = 'blocks' OR field IN ('projects', 'section', 'position') AND project_id IS NOT NULL)
          AND app.has_task_permission(task_id, 'project.view')))
    AND (project_id IS NULL OR app.has_place_permission(
           project_id, CASE WHEN field LIKE 'customFields.%' THEN 'project.view' ELSE 'project.edit' END))
  );

-- Counts, refusals and previews: as before, but what is concealed from the acting account counts as if it
-- were not there.

-- A single project is either visible or the only way to the task.
CREATE OR REPLACE FUNCTION app.count_hidden_projects(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN cardinality(p.ids) > 1 AND app.has_task_permission(t, 'project.view')
              THEN (SELECT count(*)::integer FROM unnest(p.ids) id
                     WHERE NOT app.has_place_permission(id, 'project.view') AND NOT app.is_private_place(id)) ELSE 0 END
    FROM (SELECT array_agg(tp.project_id) AS ids FROM app.task_project tp WHERE tp.task_id = t) p
$$;

-- Hidden projects count too. Two removals at the same time are kept apart by the lock on the task
-- that the operation takes.
CREATE OR REPLACE FUNCTION app.has_other_project(t uuid, p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.task_project WHERE task_id = t AND project_id <> p AND NOT app.is_concealed(project_id)) $$;

-- Deleting takes the task away from all of its projects, also from those the account does not see.
CREATE OR REPLACE FUNCTION app.may_delete_task(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.edit') AND NOT EXISTS (
    SELECT 1 FROM app.task_project tp
    WHERE tp.task_id = t AND tp.grants AND NOT app.has_project_permission(tp.project_id, 'project.edit')
       AND NOT app.is_concealed(tp.project_id)
  )
$$;

-- Whether the account has the right once the task has left the one project and come into the other, both
-- optional, for what the acting account is told or causes. Internal.
CREATE FUNCTION app.account_keeps_task(account uuid, t uuid, perm text, source uuid, target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH there AS (
    SELECT pl.id, pl.area_id IS NOT NULL AS own FROM app.place pl
     WHERE pl.id = target
        OR pl.id IN (SELECT tp.project_id FROM app.task_project tp
                      WHERE tp.task_id = t AND tp.project_id IS DISTINCT FROM source))
  SELECT EXISTS (
    SELECT 1 FROM there h
     WHERE (NOT h.own OR NOT EXISTS (SELECT 1 FROM there o WHERE NOT o.own))
       AND app.account_has_place_permission(account, h.id, perm)
       AND NOT app.is_concealed(h.id))
$$;
REVOKE EXECUTE ON FUNCTION app.account_keeps_task(uuid, uuid, text, uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.assignee_needs_project(t uuid, p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.view') AND EXISTS (
    SELECT 1 FROM app.task x
     WHERE x.id = t AND x.assignee_id IS NOT NULL
       AND NOT app.account_keeps_task(x.assignee_id, t, 'project.edit', p, NULL))
$$;

CREATE OR REPLACE FUNCTION app.lacks_after_move(account uuid, t uuid, source uuid, target uuid, perm text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.may_share_task(t) AND app.may_share_tasks_of(target)
     AND NOT app.account_keeps_task(account, t, perm, source, target)
$$;


-- Who sees one of the tasks for the first time then, each with a project that shows it: the target, or one
-- in a personal area that gives rights again because the task leaves the last one of the team.
DROP FUNCTION app.reads_task_already(uuid, uuid);
CREATE FUNCTION app.new_task_readers(tasks uuid[], source uuid, target uuid)
  RETURNS TABLE (account_id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT ON (m.id) m.id, p.id
    FROM app.place p
   CROSS JOIN LATERAL app.accounts_with_permission(p.id, 'project.view') AS m (id)
   WHERE (p.id = target
       OR p.area_id IS NOT NULL AND p.id IS DISTINCT FROM source
          AND p.id IN (SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = ANY (tasks)))
     AND EXISTS (SELECT 1 FROM unnest(tasks) AS t (id)
                  WHERE app.may_share_task(t.id)
                    AND NOT app.account_keeps_task(m.id, t.id, 'project.view', NULL, NULL)
                    AND app.account_keeps_task(m.id, t.id, 'project.view', source, target))
   ORDER BY m.id, p.id IS DISTINCT FROM target, p.id
$$;

CREATE OR REPLACE FUNCTION app.new_readers_of_trashed_tasks(ids uuid[], project uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.id FROM app.accounts_with_permission(project, 'project.view') AS m (id)
   WHERE EXISTS (SELECT 1 FROM unnest(ids) AS t (id)
                  WHERE app.has_task_trash_permission(t.id)
                    AND NOT app.account_keeps_task(m.id, t.id, 'project.view', NULL, NULL))
$$;

-- A concealed project keeps its tasks when they are restored elsewhere.
CREATE OR REPLACE FUNCTION app.trashed_task_projects(ids uuid[]) RETURNS TABLE (project_id uuid, allowed boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.has_place_permission(p.id, 'project.view') THEN p.id END, app.may_share_tasks_of(p.id)
    FROM (SELECT DISTINCT tp.project_id AS id FROM app.task_project tp
           WHERE tp.task_id = ANY (ids) AND app.has_task_trash_permission(tp.task_id)
             AND NOT app.is_concealed(tp.project_id)) p
$$;

-- A concealed task that blocks this one still counts, also in the trash: its deletion would show. One
-- that waits for this one does not.
CREATE OR REPLACE FUNCTION app.count_hidden_dependencies(t uuid, blockers boolean) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_generic_plan
AS $$
  SELECT CASE WHEN cardinality(d.ids) > 0 AND app.has_task_permission(t, 'project.view')
              THEN (SELECT count(*)::integer FROM app.task o
                     WHERE o.id = ANY (d.ids)
                       AND NOT app.has_task_permission(o.id, 'project.view')
                       AND CASE WHEN app.is_concealed_task(o.id) THEN blockers ELSE o.deleted_at IS NULL END) ELSE 0 END
    FROM (SELECT CASE WHEN blockers
                 THEN ARRAY(SELECT blocker_id FROM app.task_dependency WHERE task_id = t)
                 ELSE ARRAY(SELECT task_id FROM app.task_dependency WHERE blocker_id = t) END AS ids) d
$$;

-- It is the subtask that names its parent, so a concealed one does not count there.
CREATE OR REPLACE FUNCTION app.count_hidden_subtasks(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN cardinality(c.ids) > 0 AND app.has_task_permission(t, 'project.view')
              THEN (SELECT count(*)::integer FROM unnest(c.ids) id
                     WHERE NOT app.has_task_permission(id, 'project.view') AND NOT app.is_concealed_task(id)) ELSE 0 END
    FROM (SELECT ARRAY(SELECT x.id FROM app.task_parent h
                         JOIN app.task x ON x.id = h.task_id AND x.deleted_at IS NULL
                        WHERE h.parent_id = t) AS ids) c
$$;

CREATE OR REPLACE FUNCTION app.count_open_subtasks(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN o.n > 0 AND app.has_task_permission(t, 'project.view') THEN o.n ELSE 0 END
    FROM (SELECT count(*)::integer AS n
            FROM app.task_parent h
            JOIN app.task c ON c.id = h.task_id AND c.deleted_at IS NULL
            JOIN app.task_status s ON s.id = c.status_id AND s.category = 'open'
           WHERE h.parent_id = t AND NOT app.is_concealed_task(c.id)) o
$$;

-- A concealed task that blocks still does in the trash: its deletion would show.
CREATE OR REPLACE FUNCTION app.is_task_blocked(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM app.task_dependency d
      JOIN app.task b ON b.id = d.blocker_id
      JOIN app.task_status s ON s.id = b.status_id
     WHERE d.task_id = t AND s.category = 'open' AND (b.deleted_at IS NULL OR app.is_concealed_task(b.id))
  ) THEN app.has_task_permission(t, 'project.view') ELSE false END
$$;

-- The same for a parent.
CREATE OR REPLACE FUNCTION app.has_task_parent(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.view') AND EXISTS (
    SELECT 1 FROM app.task_parent h JOIN app.task p ON p.id = h.parent_id
     WHERE h.task_id = t AND (p.deleted_at IS NULL OR app.is_concealed_task(p.id))
  )
$$;

-- Neither a concealed task nor what is below it.
CREATE OR REPLACE FUNCTION app.task_subtree(root uuid, most integer) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE below (id) AS (
    SELECT root WHERE app.has_task_permission(root, 'project.view')
    UNION ALL
    SELECT c.id
      FROM below
      JOIN app.task_parent h ON h.parent_id = below.id
      JOIN app.task c ON c.id = h.task_id AND c.deleted_at IS NULL AND NOT app.is_concealed_task(c.id)
  )
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = below.id AND tp.grants
              AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE
         ) THEN id END
    FROM below WHERE id <> root LIMIT most
$$;

CREATE OR REPLACE FUNCTION app.tasks_deleted_with(root uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE below (id, deletion) AS (
    SELECT id, deleted_with FROM app.task WHERE id = root AND app.has_task_trash_permission(id)
    UNION ALL
    SELECT c.id, c.deleted_with
      FROM below
      JOIN app.task_parent h ON h.parent_id = below.id
      JOIN app.task c ON c.id = h.task_id AND c.deleted_with = below.deletion
       AND NOT app.is_concealed_task(c.id)
  )
  SELECT CASE WHEN app.has_task_trash_permission(id) THEN id END FROM below WHERE id <> root
$$;

CREATE OR REPLACE FUNCTION app.count_deleted_below(of_kind text, root uuid) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE of_kind
    WHEN 'task' THEN (
      WITH RECURSIVE below (id, deletion) AS (
        SELECT t.id, t.deleted_with FROM app.task t WHERE t.id = root
        UNION ALL
        SELECT c.id, c.deleted_with
          FROM below
          JOIN app.task_parent h ON h.parent_id = below.id
          JOIN app.task c ON c.id = h.task_id AND c.deleted_with = below.deletion
                         AND NOT app.is_concealed_task(c.id))
      SELECT count(*)::integer - 1 FROM below)
    WHEN 'page' THEN (
      WITH RECURSIVE below (id, deletion) AS (
        SELECT p.id, p.deleted_with FROM app.page p WHERE p.id = root
        UNION ALL
        SELECT c.id, c.deleted_with
          FROM below JOIN app.page c ON c.parent_id = below.id AND c.deleted_with = below.deletion)
      SELECT count(*)::integer - 1 FROM below)
    ELSE 0 END
$$;

-- As before, by the projects that give rights to the task: the others do not count for it.
CREATE OR REPLACE FUNCTION app.task_requirements() RETURNS TABLE (task_id uuid, project_id uuid, field_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT tp.task_id, tp.project_id, b.definition_id
    FROM app.task_project tp
    JOIN app.project_field b ON b.project_id = tp.project_id AND b.target = 'task' AND b.required
    JOIN app.field_definition d ON d.id = b.definition_id AND NOT d.archived
   WHERE tp.grants
$$;

CREATE OR REPLACE FUNCTION app.required_task_fields(tasks uuid[])
  RETURNS TABLE (task_id uuid, field_id uuid, project_id uuid, missing boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT r.task_id, r.field_id,
         CASE WHEN r.project_id IN (SELECT app.places_with_permission('project.view'))
              THEN r.project_id END,
         NOT EXISTS (SELECT 1 FROM app.field_value v
                      WHERE v.task_id = r.task_id AND v.definition_id = r.field_id
                         AND (v.private_in IS NULL OR r.project_id = ANY (v.private_in)))
    FROM app.task_requirements() r
   WHERE r.task_id = ANY (tasks) AND app.has_task_permission(r.task_id, 'project.view')
     AND r.project_id <> ALL (ARRAY(SELECT app.concealed_projects()))
$$;

CREATE OR REPLACE FUNCTION app.incomplete_tasks(p uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id
    FROM app.task_project tp
    JOIN app.task t ON t.id = tp.task_id AND t.deleted_at IS NULL
   WHERE tp.project_id = p AND app.has_place_permission(p, 'project.view')
     AND (tp.grants OR app.has_task_permission(t.id, 'project.view'))
     AND EXISTS (SELECT 1 FROM app.task_requirements() r
                  WHERE r.task_id = t.id AND r.project_id <> ALL (ARRAY(SELECT app.concealed_projects()))
                    AND NOT EXISTS (SELECT 1 FROM app.field_value v
                                     WHERE v.task_id = r.task_id AND v.definition_id = r.field_id
                         AND (v.private_in IS NULL OR r.project_id = ANY (v.private_in))))
$$;

CREATE OR REPLACE FUNCTION app.incomplete_workspace_tasks(ws uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT r.task_id
    FROM app.task_requirements() r
   WHERE r.project_id <> ALL (ARRAY(SELECT app.concealed_projects()))
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = r.task_id AND tp.workspace_id = ws AND tp.grants
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE)
     AND NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = r.task_id AND x.deleted_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM app.field_value v
                      WHERE v.task_id = r.task_id AND v.definition_id = r.field_id
                         AND (v.private_in IS NULL OR r.project_id = ANY (v.private_in)))
$$;

CREATE OR REPLACE VIEW app.visible_task AS
  SELECT t.id, t.workspace_id, t.status_id, t.type_id, t.priority, t.assignee_id,
         t.deadline_date, t.deadline_at, t.milestone, t.created_at, t.updated_at,
         blocked.task_id IS NOT NULL AS blocked,
         claim.task_id IS NOT NULL AS claimed,
         parent.task_id IS NOT NULL AS has_parent,
         label.task_id IS NOT NULL AS has_label
    FROM app.task t
    -- As app.is_task_blocked, hidden and deleted tasks counted in the same way.
    LEFT JOIN (SELECT DISTINCT d.task_id
                 FROM app.task_dependency d
                 JOIN app.task b ON b.id = d.blocker_id
                 JOIN app.task_status s ON s.id = b.status_id
                WHERE s.category = 'open'
                  AND (b.deleted_at IS NULL
                    OR EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = b.id)
                       AND NOT EXISTS (SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                                        WHERE tp.task_id = b.id
                                          AND (pl.area_id IS NULL
                                            OR pl.id IN (SELECT app.places_with_permission('project.view')))))
              ) blocked ON blocked.task_id = t.id
    LEFT JOIN app.task_claim claim
           ON claim.task_id = t.id
          AND app.claim_holds(claim.task_id, claim.created_by, claim.created_by_token, claim.expires_at)
    -- As app.has_task_parent.
    LEFT JOIN (SELECT DISTINCT h.task_id
                 FROM app.task_parent h
                 JOIN app.task p ON p.id = h.parent_id
                WHERE p.deleted_at IS NULL
                   OR EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = p.id)
                      AND NOT EXISTS (SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                                       WHERE tp.task_id = p.id
                                         AND (pl.area_id IS NULL
                                           OR pl.id IN (SELECT app.places_with_permission('project.view'))))
              ) parent ON parent.task_id = t.id
    LEFT JOIN (SELECT DISTINCT l.task_id FROM app.task_label l) label ON label.task_id = t.id
   WHERE t.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = t.id AND tp.grants
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE);

CREATE OR REPLACE VIEW app.visible_task_value AS
  SELECT v.task_id, v.definition_id, v.text_value, v.number_value, v.date_value, v.boolean_value,
         v.option_id, v.option_ids, v.account_id
    FROM app.field_value v
   WHERE (v.private_in IS NULL OR EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = v.task_id AND tp.grants AND tp.project_id = ANY (v.private_in)
              AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE))
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = v.task_id AND tp.grants
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE)
     AND NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = v.task_id AND x.deleted_at IS NOT NULL);

-- Changes: what a task of personal areas alone names is told of it only in the projects both are in. An
-- entry anywhere else would have no visible cause.



-- Only the projects that give rights to the task hear of it.
CREATE OR REPLACE FUNCTION app.append_task_change(t uuid, type text, object uuid, change_kind text, object_version integer)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.append_change(p.ws, p.id, type, object, change_kind, object_version, NULL)
     FROM (SELECT tp.workspace_id AS ws, tp.project_id AS id FROM app.task_project tp
            WHERE tp.task_id = t AND tp.grants ORDER BY tp.project_id) p;
END;
$$;

-- As before, in every project that gives rights to the task.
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

-- Who sees the project and reaches the task. Internal, like the next one.
CREATE FUNCTION app.task_readers_in(project uuid, t uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE AS $$
  SELECT p.user_id FROM (SELECT DISTINCT pp.user_id FROM app.place_people(project) pp) p
   WHERE app.account_has_place_permission(p.user_id, project, 'project.view')
     AND app.account_has_task_permission(p.user_id, t, 'project.view', NULL)
$$;

-- Something about the tasks that shows in these projects alone.
-- Where the project gives no right to the task, only who reaches it hears of that.
CREATE FUNCTION app.append_task_changes_in(tasks uuid[], projects uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  PERFORM app.append_change(o.workspace_id, o.project_id, 'task', o.id, 'upsert', o.version, o.account_id)
    FROM (SELECT t.workspace_id, tp.project_id, t.id, t.version, a.account_id
            FROM app.task t
            JOIN app.task_project tp ON tp.task_id = t.id
           CROSS JOIN LATERAL (
             SELECT NULL::uuid WHERE tp.grants
             UNION ALL
             SELECT r.id FROM app.task_readers_in(tp.project_id, t.id) AS r (id) WHERE NOT tp.grants) AS a (account_id)
           WHERE t.id = ANY (tasks) AND t.deleted_at IS NULL AND tp.project_id = ANY (projects)
           ORDER BY t.workspace_id, t.id, tp.project_id, a.account_id) o;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.task_readers_in(uuid, uuid), app.append_task_changes_in(uuid[], uuid[]) FROM PUBLIC;

-- For src/lib/tasks/record.ts: the task in one of its projects, such as its place there.
CREATE FUNCTION app.record_tasks_in(tasks uuid[], project uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.has_place_permission(project, 'project.view') THEN
    RAISE EXCEPTION 'no access to the project' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.append_task_changes_in(tasks, ARRAY[project]);
END;
$$;

-- What a task in personal areas alone names changes for others only where both are.
CREATE FUNCTION app.record_named_tasks(named_by uuid, tasks uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.is_private_task(named_by) THEN
    PERFORM app.record_task_changes(tasks);
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM app.task x WHERE x.id = ANY (tasks) AND NOT app.is_workspace_member(x.workspace_id)) THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.append_task_changes_in(tasks, ARRAY(
    SELECT own.project_id FROM app.task_project own WHERE own.task_id = named_by));
END;
$$;

-- The tasks have just come from personal areas into the team: whoever only had them there loses them.
CREATE FUNCTION app.record_team_entry(tasks uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(tasks) AS x (id) WHERE NOT app.has_task_permission(x.id, 'project.view')) THEN
    RAISE EXCEPTION 'no access to the tasks' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.append_change(o.workspace_id, o.project_id, 'task', o.task_id, 'delete', NULL, NULL)
     FROM (SELECT tp.workspace_id, tp.project_id, tp.task_id FROM app.task_project tp
            WHERE tp.task_id = ANY (tasks) AND NOT tp.grants ORDER BY tp.task_id, tp.project_id) o;
END;
$$;

-- An entry about a task may be for one account alone now.
ALTER TABLE app.change DROP CONSTRAINT change_check;
ALTER TABLE app.change ADD CONSTRAINT change_check CHECK (
  CASE WHEN kind IN ('access_lost', 'access_gained') THEN account_id IS NOT NULL
       WHEN object_type = 'workspace_view' THEN account_id IS NOT NULL
       ELSE account_id IS NULL
            OR object_type IN ('saved_view', 'project_list_view', 'base_view', 'file', 'task_attachment', 'task')
       END);

-- Tasks just left a project in a personal area. Whoever still sees one elsewhere is told so alone: nobody else
-- notices that anything happened. shared: those that a project of the team has, which the project did not
-- give to everybody in it. Nobody but their readers hears that they are gone.
CREATE FUNCTION app.record_private_leave(project uuid, tasks uuid[], shared uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.has_place_permission(project, 'project.view') THEN
    RAISE EXCEPTION 'no access to the project' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.append_change(o.workspace_id, record_private_leave.project, 'task', o.id, 'delete', NULL, o.account)
     FROM (SELECT t.workspace_id, t.id, a.id AS account
             FROM app.task t CROSS JOIN LATERAL app.task_readers_in(record_private_leave.project, t.id) a (id)
            WHERE t.id = ANY (shared) ORDER BY t.id, a.id) o;
  PERFORM app.append_change(o.workspace_id, o.project_id, 'task', o.id, 'upsert', o.version, o.account)
     FROM (SELECT t.workspace_id, tp.project_id, t.id, t.version, a.id AS account
             FROM app.task t
             JOIN app.task_project tp ON tp.task_id = t.id AND tp.grants
            CROSS JOIN LATERAL app.task_readers_in(record_private_leave.project, t.id) a (id)
            WHERE t.id = ANY (tasks) AND t.deleted_at IS NULL
              AND app.account_has_place_permission(a.id, tp.project_id, 'project.view')
            ORDER BY t.id, tp.project_id, a.id) o;
END;
$$;

-- For src/lib/tasks/record.ts: tells who lost tasks because app.set_task_grants ended the projects that showed
-- them, in this transaction so far.
CREATE FUNCTION app.record_lost_tasks() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  lost CONSTANT text := NULLIF(current_setting('buketz.lost_tasks', true), '');
BEGIN
  IF lost IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('buketz.lost_tasks', '', true);
  PERFORM app.append_change(o.ws, o.project, 'task', o.task, 'delete', NULL, o.account)
     FROM (SELECT * FROM jsonb_to_recordset(lost::jsonb) AS l (ws uuid, project uuid, task uuid, account uuid)
            ORDER BY l.ws, l.task, l.project, l.account) o;
END;
$$;

-- Whether the project of the attachment only shows the task, and the actor does not reach it.
CREATE FUNCTION app.is_unreached_attachment(attachment uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.task_attachment a
      JOIN app.task_project tp ON tp.task_id = a.task_id AND tp.project_id = a.project_id AND NOT tp.grants
     WHERE a.id = attachment AND NOT app.has_task_permission(a.task_id, 'project.view'))
$$;
-- An entry about a task for one account may still not be for each of its tokens. One that is gone tells no more
-- than its id.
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
        OR app.has_workspace_permission(workspace_id, 'members.manage')
      ELSE app.is_workspace_member(workspace_id)
    END);

-- As before, but what happens to a task in projects of personal areas alone its neighbours hear of only
-- there. were_known: the tasks just left a project of the team, so all of them hear of it although the
-- tasks may be private now. only_in: they came into this project or left it, and nobody else notices.
DROP FUNCTION app.record_neighbour_changes(uuid[]);
CREATE FUNCTION app.record_neighbour_changes(tasks uuid[], were_known boolean, only_in uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  silent CONSTANT uuid[] := ARRAY(
    SELECT s.id FROM unnest(tasks) s (id) WHERE NOT were_known AND app.is_private_task(s.id));
BEGIN
  IF only_in IS NOT NULL THEN
    IF NOT app.has_place_permission(only_in, 'project.view') THEN
      RAISE EXCEPTION 'no access to the project' USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM app.append_task_changes_in(ARRAY(
      SELECT n.id
        FROM (SELECT blocker_id FROM app.task_dependency WHERE task_id = ANY (tasks)
              UNION SELECT task_id FROM app.task_dependency WHERE blocker_id = ANY (tasks)
              UNION SELECT parent_id FROM app.task_parent WHERE task_id = ANY (tasks)
              UNION SELECT task_id FROM app.task_parent WHERE parent_id = ANY (tasks)) AS n (id)
       WHERE n.id <> ALL (tasks)), ARRAY[only_in]);
    RETURN;
  END IF;
  PERFORM app.record_task_changes(ARRAY(
    SELECT n.id
      FROM (SELECT blocker_id FROM app.task_dependency WHERE task_id = ANY (tasks) AND task_id <> ALL (silent)
            UNION
            SELECT task_id FROM app.task_dependency WHERE blocker_id = ANY (tasks) AND blocker_id <> ALL (silent)
            UNION
            SELECT parent_id FROM app.task_parent WHERE task_id = ANY (tasks) AND task_id <> ALL (silent)
            UNION
            SELECT task_id FROM app.task_parent WHERE parent_id = ANY (tasks) AND parent_id <> ALL (silent)
           ) AS n (id)
     WHERE n.id <> ALL (tasks)));
  PERFORM app.record_named_tasks(s.id, ARRAY(
            SELECT n.id
              FROM (SELECT blocker_id FROM app.task_dependency WHERE task_id = s.id
                    UNION SELECT task_id FROM app.task_dependency WHERE blocker_id = s.id
                    UNION SELECT parent_id FROM app.task_parent WHERE task_id = s.id
                    UNION SELECT task_id FROM app.task_parent WHERE parent_id = s.id) AS n (id)
             WHERE n.id <> ALL (tasks)))
     FROM unnest(silent) s (id);
END;
$$;

-- Links and files: whatever a personal area holds back holds for its projects, their pages and their
-- tasks too.

CREATE OR REPLACE FUNCTION app.sees_link_end(kind text, object uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE kind
    WHEN 'page' THEN (SELECT CASE WHEN p.deleted_at IS NULL THEN v.sees
                                  WHEN NOT v.sees AND app.is_private_place(p.place_id)
                                    THEN false END
                        FROM app.page p
                       CROSS JOIN LATERAL (SELECT app.has_place_permission(p.place_id, 'project.view') AS sees) v
                       WHERE p.id = object)
    WHEN 'task' THEN (SELECT CASE WHEN t.deleted_at IS NULL THEN app.has_task_permission(t.id, 'project.view')
                                  WHEN app.is_concealed_task(t.id) THEN false END
                        FROM app.task t WHERE t.id = object)
    WHEN 'project' THEN (SELECT app.has_place_permission(pr.id, 'project.view')
                           FROM app.project pr WHERE pr.id = object)
  END
$$;

CREATE OR REPLACE FUNCTION app.base_link_targets(ws uuid, kind text, ids uuid[])
  RETURNS TABLE (id uuid, name text, visible boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  -- Whatever the reader of the entries sets for its own statement.
  SET enable_nestloop = on
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v(id))
  SELECT t.id, t.title, EXISTS (SELECT 1 FROM app.task_project tp
                                 WHERE tp.task_id = t.id AND tp.grants
                                   AND tp.project_id IN (SELECT v.id FROM places v))
    FROM app.task t WHERE kind = 'task' AND t.id = ANY (ids) AND t.workspace_id = ws
     AND (t.deleted_at IS NULL OR app.is_concealed_task(t.id))
  UNION ALL
  SELECT p.id, p.name, p.id IN (SELECT v.id FROM places v)
    FROM app.project p WHERE kind = 'project' AND p.id = ANY (ids) AND p.workspace_id = ws
  UNION ALL
  SELECT p.id, p.title, p.place_id IN (SELECT v.id FROM places v)
    FROM app.page p WHERE kind = 'page' AND p.id = ANY (ids) AND p.workspace_id = ws
     AND (p.deleted_at IS NULL
       OR p.place_id NOT IN (SELECT v.id FROM places v)
          AND app.is_private_place(p.place_id))
$$;

CREATE OR REPLACE FUNCTION app.count_hidden_links(kind text, object uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_link_end(kind, object) THEN (
    SELECT count(*)::integer FROM (
      SELECT 'outgoing' AS direction, l.origin, l.target_kind AS other_kind, l.target_id AS other_id
        FROM app.link_end l WHERE l.source_kind = count_hidden_links.kind AND l.source_id = object
      UNION
      SELECT 'incoming', l.origin, l.source_kind, l.source_id
        FROM app.link_end l WHERE l.target_kind = count_hidden_links.kind AND l.target_id = object
    ) e WHERE app.sees_link_end(e.other_kind, e.other_id) IS FALSE
       AND NOT (e.direction = 'incoming' AND CASE e.other_kind
         WHEN 'page' THEN app.is_private_place((SELECT p.place_id FROM app.page p WHERE p.id = e.other_id))
         WHEN 'task' THEN app.is_concealed_task(e.other_id) ELSE false END)
  ) ELSE 0 END
$$;

CREATE OR REPLACE FUNCTION app.count_hidden_usages(files uuid[]) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH visible AS MATERIALIZED (
    SELECT app.places_with_permission('project.view') AS id
  ), seen AS MATERIALIZED (
    SELECT f.id FROM app.file f
     WHERE f.id = ANY (files) AND f.place_id IN (SELECT v.id FROM visible v)
       AND (f.only_for IS NULL OR f.only_for = app.acting_account())
       AND (f.deleted_at IS NULL OR app.may_restore_file(f))
  )
  SELECT (
    (SELECT count(DISTINCT u.page_id)
       FROM app.page_file_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
      WHERE u.file_id IN (SELECT s.id FROM seen s)
        AND p.place_id NOT IN (SELECT v.id FROM visible v)
        AND NOT app.is_private_place(p.place_id))
    + (SELECT count(DISTINCT a.task_id)
         FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.file_id IN (SELECT s.id FROM seen s)
          AND a.project_id NOT IN (SELECT v.id FROM visible v)
          AND NOT app.is_private_place(a.project_id))
  )::integer
$$;

CREATE OR REPLACE FUNCTION app.files_of_pages(pages uuid[], from_place uuid, read_now jsonb)
  RETURNS TABLE (file_id uuid, stays boolean)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  shown CONSTANT uuid[] := ARRAY(SELECT app.files_shown(pages, from_place, read_now));
  ws CONSTANT uuid := (SELECT p.workspace_id FROM app.place p WHERE p.id = from_place);
  hidden CONSTANT uuid[] := ARRAY(
    SELECT pl.id FROM app.place pl
     WHERE pl.workspace_id = ws AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)
       AND pl.id NOT IN (SELECT app.places_with_permission('project.view')));
  named uuid[];
BEGIN
  IF cardinality(shown) = 0 THEN
    RETURN;
  END IF;
  named := ARRAY(
    SELECT i.id
      FROM app.page p
      JOIN app.page_head h ON h.page_id = p.id
      LEFT JOIN app.page_content c ON c.page_id = p.id
     CROSS JOIN LATERAL (
       SELECT encode(g.yjs_update, 'escape') AS body FROM app.page_change g
        WHERE g.page_id = p.id AND g.revision > COALESCE(c.revision, -1)
       UNION ALL
       SELECT encode(s.state, 'escape') FROM app.page_state s
        WHERE s.page_id = p.id AND s.revision > COALESCE(c.revision, -1)
       UNION ALL
       SELECT v.content FROM app.page_version v
        WHERE v.page_id = p.id AND v.number = p.title_version AND h.state_revision IS NULL
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE p.workspace_id = ws AND p.id <> ALL (pages) AND p.place_id <> ALL (hidden) AND i.id = ANY (shown)
       AND (c.revision IS NULL OR c.revision < h.revision)
    UNION
    SELECT i.id
      FROM (SELECT COALESCE(d.text, t.description) AS body
              FROM app.task t LEFT JOIN app.task_description_head d ON d.task_id = t.id
             WHERE t.workspace_id = ws AND (cardinality(hidden) = 0 OR NOT app.is_concealed_task(t.id))
            UNION ALL
            SELECT c.body FROM app.task_comment c
             WHERE c.workspace_id = ws AND (cardinality(hidden) = 0 OR NOT app.is_concealed_task(c.task_id))) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE x.body LIKE '%file=%' AND i.id = ANY (shown));
  RETURN QUERY
    SELECT s.id,
           s.id = ANY (named)
           OR EXISTS (SELECT 1 FROM app.task_attachment a WHERE a.file_id = s.id)
           OR EXISTS (SELECT 1 FROM app.page_file_usage u JOIN app.page p ON p.id = u.page_id
                       WHERE u.file_id = s.id AND u.page_id <> ALL (pages) AND p.place_id <> ALL (hidden))
           OR EXISTS (SELECT 1 FROM app.page_import_origin o
                        JOIN app.page_import m ON m.place_id = o.place_id AND m.source = o.source
                        JOIN app.page_import_item t ON t.import_id = m.id AND t.step = 'content'
                       WHERE o.file_id = s.id)
           -- The usages of older pages are not complete until this is done.
           OR EXISTS (SELECT 1 FROM app.job j
                       WHERE j.type = 'files.usage_backfill' AND j.status IN ('queued', 'running'))
      FROM unnest(shown) AS s (id);
END;
$$;

DROP FUNCTION app.record_link_changes(text[], uuid[], uuid);
-- As before, for the links of a task in personal areas alone as well. source_id: the page or task whose links
-- changed, null for another kind of object.
CREATE FUNCTION app.record_link_changes(kinds text[], objects uuid[], source_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  o record;
  hidden CONSTANT boolean := app.is_private_task(source_id) OR EXISTS (
    SELECT 1 FROM app.page p WHERE p.id = source_id AND app.is_private_place(p.place_id));
BEGIN
  FOR o IN
    SELECT DISTINCT e.kind, e.id FROM unnest(kinds, objects) AS e (kind, id) ORDER BY e.id
  LOOP
    IF o.kind = 'page' THEN
      PERFORM app.append_change(p.workspace_id, p.place_id, 'page', p.id, 'upsert', p.version, NULL)
         FROM app.page p WHERE p.id = o.id AND p.deleted_at IS NULL
          AND (NOT hidden OR app.is_private_place(p.place_id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(p.workspace_id));
    ELSIF o.kind = 'task' THEN
      PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
         FROM app.task t WHERE t.id = o.id AND t.deleted_at IS NULL
          AND (NOT hidden OR app.is_private_task(t.id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(t.workspace_id));
    ELSIF o.kind = 'project' THEN
      PERFORM app.append_change(pr.workspace_id, pr.id, 'project', pr.id, 'upsert', pr.version, NULL)
         FROM app.project pr WHERE pr.id = o.id
          AND (NOT hidden OR app.is_private_place(pr.id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(pr.workspace_id));
    END IF;
  END LOOP;
END;
$$;

-- The places that an object lay in, when all of them were in personal areas: a task can be in several.
ALTER TABLE app.purged ADD COLUMN private_ids uuid[];
UPDATE app.purged SET private_ids = ARRAY[personal_id] WHERE personal_id IS NOT NULL;
ALTER POLICY purged_select ON app.purged
  USING (app.is_workspace_member(workspace_id)
         AND (private_ids IS NULL OR private_ids && ARRAY(SELECT app.places_with_permission('project.view'))));
ALTER TABLE app.purged DROP COLUMN personal_id;

CREATE OR REPLACE FUNCTION app.note_purged() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  places uuid[];
BEGIN
  -- Nothing to keep when the whole workspace goes.
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = OLD.workspace_id) THEN
    places := CASE TG_TABLE_NAME
      WHEN 'page' THEN ARRAY[to_jsonb(OLD) ->> 'place_id']::uuid[]
      WHEN 'file' THEN ARRAY[to_jsonb(OLD) ->> 'place_id']::uuid[]
      WHEN 'project' THEN ARRAY[OLD.id]
      ELSE ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = OLD.id) END;
    INSERT INTO app.purged (id, workspace_id, private_ids)
      VALUES (OLD.id, OLD.workspace_id,
              CASE WHEN (SELECT bool_and(app.is_private_place(p.id)) FROM unnest(places) p (id)) THEN places END)
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN OLD;
END;
$$;
-- BEFORE, while a task still has its projects and a project its place.
DROP TRIGGER task_note_purged ON app.task;
CREATE TRIGGER task_note_purged BEFORE DELETE ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.note_purged();
DROP TRIGGER project_note_purged ON app.project;
CREATE TRIGGER project_note_purged BEFORE DELETE ON app.project
  FOR EACH ROW EXECUTE FUNCTION app.note_purged();

-- As before, without the tasks, pages and files of projects in personal areas.
CREATE OR REPLACE FUNCTION app.unconfirmed_trash_loss(
  ws uuid, own integer, most jsonb, shorter boolean, confirmed integer
) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lost.entries
    FROM (SELECT count(*)::integer AS entries
            FROM (SELECT t.workspace_id, t.deleted_at FROM app.task t
                   WHERE t.deleted_at IS NOT NULL AND NOT app.is_private_task(t.id)
                  UNION ALL
                  SELECT p.workspace_id, p.deleted_at FROM app.page p
                   WHERE p.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(p.place_id)
                  UNION ALL
                  SELECT f.workspace_id, f.deleted_at FROM app.file f
                   WHERE f.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(f.place_id)) e
            JOIN app.workspace_setting s ON s.workspace_id = e.workspace_id
           WHERE (ws IS NULL OR e.workspace_id = ws)
             AND app.trash_end(e.deleted_at, app.effective_trash_days(
                   CASE WHEN ws IS NULL THEN s.trash_days ELSE own END, most)) <= now()
             AND app.trash_until(e.workspace_id, e.deleted_at) > now()) lost
   WHERE (shorter OR lost.entries > 0) AND confirmed IS DISTINCT FROM lost.entries
$$;

-- As before, but the number of hidden places leaves out projects in personal areas.
CREATE OR REPLACE FUNCTION app.search_trash(request jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Changed below. This keeps the change inside the function.
  SET enable_seqscan = on
AS $$
DECLARE
  max_count  CONSTANT integer := 1000;
  max_places CONSTANT integer := 50;
  title_only CONSTANT boolean := coalesce((request ->> 'titleOnly')::boolean, false);
  words_of   CONSTANT text := CASE WHEN title_only THEN 'e.title_words' ELSE 'e.words' END;
  plain_of   CONSTANT text := CASE WHEN title_only THEN 'split_part(e.plain, ''|'', 1)' ELSE 'e.plain' END;
  most       CONSTANT jsonb := (SELECT i.value FROM app.instance_setting i WHERE i.key = 'trash.max_days');

  editable   uuid[] := ARRAY(SELECT app.places_with_permission('project.edit'));
  visible    uuid[] := ARRAY(SELECT app.places_with_permission('project.view'));
  history    uuid[] := ARRAY(SELECT app.places_with_permission('project.history'));
  -- Whether the account may know who deleted e and at what time.
  sees       CONSTANT text := '((e.place_id = ANY ($11) OR e.more_place_ids && $11) IS TRUE)';
  active     uuid[]; -- the editable ones that are not archived
  places     uuid[]; -- the editable ones that the request asks for
  spaces     uuid[];
  entries    text; -- what the account may find there, as a table e

  -- One entry per term.
  groups     integer[] := '{}';
  types      text[]    := '{}';
  nots       boolean[] := '{}';
  cleans     text[]    := '{}';
  forms      tsquery[] := '{}'; -- NULL for a stop word and for a part of a word
  likes      text[]    := '{}'; -- what the words have to look like as well
  alone      boolean[] := '{}'; -- the only term of its group
  tests      text[]    := '{}'; -- NULL for a term that says nothing

  term       record;
  synonym    record;
  other      text;
  wanted     text[]  := '{}'; -- the keys of the words and of runs of them
  runs       jsonb   := '[]';
  joined     text;
  extra      tsquery;
  marks      tsquery; -- every word that makes a hit, each by itself
  telling    boolean := false; -- there is more to find than stop words
  ok         boolean;
  n          integer := 0;
  conds      text := '';
  below      uuid[]; -- the pages asked for with everything below them
  result     jsonb;
BEGIN
  active := ARRAY(SELECT v FROM unnest(editable) v WHERE NOT EXISTS (
    SELECT 1 FROM app.place p JOIN app.search_entry e ON e.kind = p.kind AND e.object_id = p.id
     WHERE p.id = v AND e.archived));
  places := ARRAY(
    SELECT p.id FROM app.place p
     WHERE p.id = ANY (editable)
       AND (NOT request ? 'workspaces' OR p.workspace_id = ANY (app.search_ids(request -> 'workspaces')))
       AND (NOT request ? 'places' OR p.id = ANY (app.search_ids(request -> 'places')))
       AND (request -> 'archived' IS DISTINCT FROM 'false' OR p.id = ANY (active)));
  IF cardinality(places) = 0 THEN
    RETURN '{"hits": [], "counts": {}, "marks": [], "byText": false}';
  END IF;
  -- The two ways to ask for the places are those of app.search. The end is that of app.trash_until,
  -- without asking for the settings of the workspace row by row.
  entries := '(SELECT x.* FROM app.search_trash_entry x
      LEFT JOIN app.workspace_setting s ON s.workspace_id = x.workspace_id
     WHERE app.trash_end(x.deleted_at, app.effective_trash_days(s.trash_days, $2)) > now() AND '
    || CASE WHEN cardinality(places) <= max_places
         THEN '(x.place_id = ANY ($1) OR x.more_place_ids && $1)'
         ELSE '(x.place_id = ANY ($1) OR x.more_place_ids[1] = ANY ($1) OR x.more_place_ids[2:] && $1) IS TRUE' END
    || ') e';

  IF request -> 'archived' = 'true' THEN
    conds := conds || ' AND e.place_id <> ALL ($3)
      AND NOT EXISTS (SELECT 1 FROM unnest(e.more_place_ids) p WHERE p = ANY ($3))';
  END IF;
  IF request ? 'people' THEN
    conds := conds || format(' AND %s AND e.deleted_by = ANY (%L::uuid[])', sees,
                             app.search_ids(request -> 'people'));
  END IF;
  IF request ? 'statuses' THEN
    conds := conds || format(' AND e.status_id = ANY (%L::uuid[])', app.search_ids(request -> 'statuses'));
  END IF;
  IF request ? 'labels' THEN
    conds := conds || format(' AND e.label_ids && %L::uuid[]', app.search_ids(request -> 'labels'));
  END IF;
  IF request ? 'types' THEN
    conds := conds || format(' AND e.type_id = ANY (%L::uuid[])', app.search_ids(request -> 'types'));
  END IF;
  IF request ? 'pages' THEN
    below := ARRAY(
      WITH RECURSIVE page (id) AS (
        SELECT p.id FROM app.page p
         WHERE p.id = ANY (app.search_ids(request -> 'pages')) AND p.place_id = ANY (places)
           AND (p.deleted_at IS NULL OR app.trash_until(p.workspace_id, p.deleted_at) > now())
        UNION
        SELECT c.id FROM page JOIN app.page c ON c.parent_id = page.id)
      SELECT page.id FROM page);
    conds := conds || ' AND e.kind = ''page'' AND e.object_id = ANY ($9)';
  END IF;
  IF request ? 'from' THEN
    conds := conds || format(' AND e.deleted_at >= %L::timestamp AT TIME ZONE ''UTC''', (request ->> 'from')::date);
  END IF;
  IF request ? 'until' THEN
    conds := conds || format(' AND e.deleted_at < %L::timestamp AT TIME ZONE ''UTC''',
                             (request ->> 'until')::date + 1);
  END IF;

  IF request ? 'groups' THEN
    spaces := ARRAY(SELECT DISTINCT p.workspace_id FROM app.place p WHERE p.id = ANY (places));
    FOR term IN
      SELECT x.g, x.type, x.negated, x.clean, count(*) OVER (PARTITION BY x.g) = 1 AS alone
        FROM (SELECT a.g::integer, b.term ->> 'type' AS type, (b.term ->> 'not')::boolean AS negated,
                     app.search_clean(b.term ->> 'text') AS clean, b.n
                FROM jsonb_array_elements(request -> 'groups') WITH ORDINALITY a (terms, g),
                     jsonb_array_elements(a.terms) WITH ORDINALITY b (term, n)) x
       WHERE x.clean <> '' ORDER BY x.g, x.n
    LOOP
      n := n + 1;
      groups[n] := term.g;
      types[n] := CASE WHEN term.type = 'word' AND term.clean LIKE '% %'
                            AND (term.negated OR term.clean ~ '[0-9]') THEN 'phrase' ELSE term.type END;
      nots[n] := term.negated;
      cleans[n] := term.clean;
      alone[n] := term.alone;
      tests[n] := NULL;
      forms[n] := CASE WHEN types[n] = 'contains' THEN NULL
                       WHEN types[n] <> 'word' THEN app.search_words(term.clean, true)
                       WHEN term.clean LIKE '% %' THEN app.search_words(term.clean, false)
                       ELSE app.search_forms(term.clean) END;
      likes[n] := CASE WHEN types[n] = 'contains' THEN '%' || term.clean || '%'
                       WHEN types[n] <> 'word' AND term.clean LIKE '% %' THEN '% ' || term.clean || ' %' END;
      IF NOT term.negated THEN
        telling := telling OR forms[n] IS NOT NULL OR likes[n] IS NOT NULL;
        -- The caller marks sequences and parts itself.
        IF types[n] <> 'word' AND (term.type = 'word' OR likes[n] IS NULL) THEN
          extra := app.search_marks(term.clean, true);
          marks := coalesce(marks || extra, extra);
        END IF;
      END IF;
    END LOOP;
    IF n = 0 THEN
      RETURN '{"hits": [], "counts": {}, "marks": [], "byText": false}';
    END IF;

    -- Words that have synonyms, also several of them one after the other.
    FOR i IN 1 .. n LOOP
      CONTINUE WHEN types[i] <> 'word' OR nots[i];
      joined := NULL;
      FOR j IN i .. least(i + 4, n) LOOP
        EXIT WHEN types[j] <> 'word' OR nots[j] OR (j > i AND NOT (alone[i] AND alone[j]));
        joined := concat_ws(' ', joined, app.search_key(cleans[j]));
        wanted := wanted || joined;
        runs := runs || jsonb_build_object('key', joined, 'first', i, 'last', j);
      END LOOP;
    END LOOP;
    FOR synonym IN
      SELECT DISTINCT s.workspace_id, r.first, r.last,
             ARRAY(SELECT app.search_clean(t.term) FROM unnest(s.terms, s.keys) t (term, key)
                    WHERE t.key <> r.key AND t.key <> '') AS others
        FROM app.search_synonym s, jsonb_to_recordset(runs) r (key text, first integer, last integer)
       WHERE s.workspace_id = ANY (spaces) AND s.keys && wanted AND r.key = ANY (s.keys)
    LOOP
      FOREACH other IN ARRAY synonym.others LOOP
        extra := app.search_marks(other, false);
        marks := coalesce(marks || extra, extra);
        FOR i IN synonym.first .. synonym.last LOOP
          -- Only in the workspace that has the synonym.
          tests[i] := concat_ws(' OR ', tests[i], format('(e.workspace_id = %L::uuid AND %s @@ %L::tsquery)',
            synonym.workspace_id, words_of, app.search_words(other, false)));
        END LOOP;
      END LOOP;
    END LOOP;

    -- The planner does not know what it costs to read the vectors of all rows.
    PERFORM set_config('enable_seqscan', 'off', true);
    FOR i IN 1 .. n LOOP
      IF types[i] = 'word' THEN
        CONTINUE WHEN forms[i] IS NULL AND tests[i] IS NULL AND telling AND NOT nots[i] AND alone[i];
        forms[i] := coalesce(forms[i], app.search_words(cleans[i], true));
        IF NOT nots[i] THEN
          extra := app.search_marks(cleans[i], false);
          marks := coalesce(marks || extra, extra);
        END IF;
      END IF;
      tests[i] := concat_ws(' OR ',
        concat_ws(' AND ',
          CASE WHEN forms[i] IS NOT NULL THEN format('%s @@ %L::tsquery', words_of, forms[i]) END,
          CASE WHEN likes[i] IS NOT NULL THEN format('%s LIKE %L', plain_of, likes[i]) END),
        tests[i]);
      IF types[i] = 'word' AND NOT nots[i] AND length(cleans[i]) BETWEEN 4 AND 60 AND cleans[i] !~ '[ 0-9]' THEN
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM ' || entries || ' WHERE ' || tests[i] || ')' INTO ok USING places, most;
        CONTINUE WHEN ok;
        -- As in app.search_similar, but only words that the account may find itself. Another form of a
        -- hidden one would tell that it exists.
        PERFORM app.similarity('', '');
        PERFORM set_config('pg_trgm.similarity_threshold', '0.18', true);
        EXECUTE 'SELECT string_agg(coalesce(app.search_forms(y.word), app.search_lexeme(''ꞌ'' || y.word))::text, ''|'')::tsquery
            FROM (SELECT w.word
                    FROM (SELECT DISTINCT s.word FROM app.search_word s
                           WHERE s.workspace_id = ANY ($4) AND s.word OPERATOR(app.%) $3) w
                   WHERE app.is_mistyped($3, w.word)
                     AND EXISTS (SELECT 1 FROM ' || entries || '
                                  WHERE e.words @@ app.search_lexeme(''ꞌ'' || w.word)'
          || CASE WHEN title_only THEN ' AND e.title_words @@ app.search_lexeme(''ꞌ'' || w.word)' ELSE '' END
          || ' OFFSET 0)
                   ORDER BY app.levenshtein($3, w.word), w.word LIMIT 200) y'
          INTO extra USING places, most, cleans[i], spaces;
        IF extra IS NOT NULL THEN
          marks := coalesce(marks || extra, extra);
          tests[i] := tests[i] || format(' OR %s @@ %L::tsquery', words_of, extra);
        END IF;
      END IF;
    END LOOP;
    SELECT conds || coalesce(string_agg(format(' AND (%s)', g.test), ''), '') INTO conds
      FROM (SELECT string_agg(CASE WHEN t.negated THEN 'NOT ' ELSE '' END || '(' || t.test || ')', ' OR ') AS test
              FROM unnest(groups, nots, tests) t (number, negated, test)
             WHERE t.test IS NOT NULL GROUP BY t.number) g;
  END IF;

  EXECUTE format($sql$
    WITH m AS MATERIALIZED (
      SELECT e.kind, e.object_id, %1$s AS sees,
             CASE WHEN %1$s THEN e.deleted_at ELSE date_trunc('day', e.deleted_at, 'UTC') END AS shown_at
        FROM %2$s WHERE true %3$s
    ), total AS (
      SELECT m.kind, count(*) AS n FROM m GROUP BY m.kind
    ), page AS (
      SELECT * FROM m
       WHERE (NOT $4 ? 'kinds' OR $4 -> 'kinds' ? m.kind)
         AND (NOT $4 ? 'after' OR (m.shown_at, m.kind, m.object_id)
           < (($4 -> 'after' ->> 'at')::timestamptz, $4 -> 'after' ->> 'kind', ($4 -> 'after' ->> 'id')::uuid))
       ORDER BY m.shown_at DESC, m.kind DESC, m.object_id DESC
       LIMIT ($4 ->> 'limit')::integer
    ), hits AS (
      SELECT p.*, e.words, e.place_id || e.more_place_ids AS place_ids, e.deleted_with
        FROM page p JOIN app.search_trash_entry e ON e.kind = p.kind AND e.object_id = p.object_id
    )
    SELECT jsonb_build_object(
      'hits', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'kind', h.kind, 'id', h.object_id, 'score', 0, 'sees', h.sees,
                 'at', to_char(h.shown_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                 'place', (SELECT x FROM unnest(h.place_ids) x WHERE x = ANY ($1) ORDER BY x <> ALL ($3), x LIMIT 1),
                 'places', to_jsonb(ARRAY(SELECT x FROM unnest(h.place_ids) x WHERE x = ANY ($6))),
                 'hiddenPlaces', (SELECT count(*) FROM unnest(h.place_ids) x WHERE x <> ALL ($6) AND NOT app.is_private_place(x)),
                 'below', app.count_deleted_below(h.kind, h.object_id),
                 'deletedWith', (SELECT w.object_id FROM app.search_trash_entry w
                                  WHERE w.kind = h.kind AND w.object_id = h.deleted_with
                                    AND w.object_id <> h.object_id
                                    AND (w.place_id || w.more_place_ids) && $5))
                 ORDER BY h.shown_at DESC, h.kind DESC, h.object_id DESC), '[]') FROM hits h),
      'counts', (SELECT coalesce(jsonb_object_agg(t.kind, least(t.n, $10 + 1)), '{}') FROM total t),
      'marks', (SELECT coalesce(jsonb_agg(DISTINCT w.word), '[]')
                  FROM (SELECT substr(l, 2) AS word FROM hits h, unnest(tsvector_to_array(h.words)) l
                         WHERE $7 IS NOT NULL AND l LIKE 'ꞌ%%' OFFSET 0) w
                 WHERE left(app.unaccent(w.word), 1) = ANY ($8) AND app.search_vector(w.word) @@ $7),
      'byText', false)
  $sql$, sees, entries, conds)
    INTO result
    USING places, most, active, request, editable, visible, marks,
          ARRAY(SELECT DISTINCT left(app.unaccent(m[1]), 1) FROM regexp_matches(marks::text, '''ꞌ?([^'']+)', 'g') m),
          below, max_count, history;
  RETURN result;
END;
$$;

-- Imports: the origin of a task that the project only shows is hidden from whoever does not reach it. Its row
-- in the project tells, also of one in the trash.
ALTER POLICY task_origin_select ON app.task_origin
  USING (project_id IN (SELECT app.places_with_permission('project.view'))
         AND (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
           OR project_id IN (SELECT app.places_with_permission('project.edit')) AND EXISTS (
             SELECT 1 FROM app.task_project tp
              WHERE tp.task_id = task_origin.task_id AND tp.project_id = task_origin.project_id)));
-- Which of these ids of a source such tasks came from: the project cannot get another task from them.
CREATE FUNCTION app.unreached_origins(project uuid, from_source text, ids text[]) RETURNS SETOF text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT o.origin_id
    FROM app.task_origin o
    JOIN app.task_project tp ON tp.task_id = o.task_id AND tp.project_id = o.project_id AND NOT tp.grants
   WHERE o.project_id = project AND o.source = from_source AND o.kind = 'task' AND o.origin_id = ANY (ids)
     AND app.has_place_permission(project, 'project.edit')
     AND NOT app.has_task_project_permission(o.task_id, 'project.view')
$$;

-- Converting a field also reaches the values that are concealed, and tells nothing of them: they do not
-- count, do not change the state of the preview, and refuse nothing.

-- Whether the acting account must not learn of the value. Internal.
CREATE FUNCTION app.is_concealed_value(v app.field_value) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN (v).task_id IS NULL THEN app.is_concealed((v).project_id)
              ELSE app.is_concealed_task((v).task_id) OR app.is_hidden_value(v) END
$$;
REVOKE EXECUTE ON FUNCTION app.is_concealed_value(app.field_value) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.count_field_contents(f uuid, keys text[])
  RETURNS TABLE (all_objects integer, all_defaults integer, objects integer, defaults integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.demand_field_conversion(f);
  RETURN QUERY
  SELECT count(*) FILTER (WHERE c.at_object)::integer,
         count(*) FILTER (WHERE NOT c.at_object)::integer,
         count(*) FILTER (WHERE c.at_object AND c.named)::integer,
         count(*) FILTER (WHERE NOT c.at_object AND c.named)::integer
    FROM (SELECT true AS at_object, app.field_value_key(app.field_value_json(v)) = ANY (keys) AS named
            FROM app.field_value v WHERE v.definition_id = f AND NOT app.is_concealed_value(v)
          UNION ALL
          SELECT false, app.field_value_key(b.default_value) = ANY (keys)
            FROM app.project_field b WHERE b.definition_id = f AND b.default_value IS NOT NULL
             AND NOT app.is_concealed(b.project_id)) c;
END;
$$;

-- As before. concealed: it only occurs where the acting account must not learn of it.
DROP FUNCTION app.field_contents(uuid);
CREATE FUNCTION app.field_contents(f uuid) RETURNS TABLE (key text, value jsonb, concealed boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.demand_field_conversion(f);
  RETURN QUERY
  SELECT app.field_value_key(c.content::jsonb), c.content::jsonb, bool_and(c.concealed)
    FROM (SELECT app.field_value_json(v)::text AS content, app.is_concealed_value(v) AS concealed
            FROM app.field_value v WHERE v.definition_id = f
          UNION
          SELECT b.default_value::text, app.is_concealed(b.project_id)
            FROM app.project_field b WHERE b.definition_id = f AND b.default_value IS NOT NULL) c
   GROUP BY c.content;
END;
$$;

CREATE OR REPLACE FUNCTION app.field_state(f uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
           d::text,
           (SELECT string_agg(md5(o::text), '' ORDER BY o.id) FROM app.field_option o WHERE o.definition_id = f),
           (SELECT string_agg(md5(b::text), '' ORDER BY b.id) FROM app.project_field b
             WHERE b.definition_id = f AND NOT app.is_concealed(b.project_id)),
           (SELECT string_agg(md5(v::text), '' ORDER BY v.id) FROM app.field_value v
             WHERE v.definition_id = f AND NOT app.is_concealed_value(v))
         ), 'UTF8')), 'hex')
    FROM app.field_definition d
   WHERE d.id = f AND app.can_convert_field(f)
$$;

CREATE OR REPLACE FUNCTION app.trashed_field_keys(f uuid) RETURNS SETOF text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.demand_field_conversion(f);
  RETURN QUERY
  SELECT DISTINCT app.field_value_key(app.field_value_json(v))
    FROM app.field_value v
    JOIN app.task t ON t.id = v.task_id AND t.deleted_at IS NOT NULL
   WHERE v.definition_id = f AND app.has_task_project_permission(t.id, 'project.edit') AND NOT app.is_hidden_value(v);
END;
$$;

CREATE OR REPLACE FUNCTION app.convert_field(f uuid, new_type text, conversions jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous app.field_value[];
  changed_projects jsonb;
  changed_bindings jsonb;
BEGIN
  IF NOT app.can_convert_field(f) OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to convert the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT c.key FROM app.field_contents(f) c
             EXCEPT SELECT m.key FROM jsonb_to_recordset(conversions) AS m (key text)) THEN
    RAISE EXCEPTION 'a value has no conversion' USING ERRCODE = 'check_violation';
  END IF;
  BEGIN
    -- The rows leave first, because the foreign key ties their type to that of the definition.
    previous := ARRAY(SELECT v FROM app.field_value v WHERE v.definition_id = f);
    DELETE FROM app.field_value v WHERE v.definition_id = f;
    UPDATE app.field_definition d SET type = new_type WHERE d.id = f;
    INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, project_id, text_value,
                                 number_value, date_value, boolean_value, option_id, option_ids, private_in)
    SELECT v.workspace_id, f, new_type, v.task_id, v.project_id,
           CASE WHEN new_type = 'text' THEN m.value #>> '{}' END,
           CASE WHEN new_type = 'number' THEN (m.value #>> '{}')::double precision END,
           CASE WHEN new_type = 'date' THEN (m.value #>> '{}')::date END,
           CASE WHEN new_type = 'checkbox' THEN (m.value #>> '{}')::boolean END,
           CASE WHEN new_type = 'single_select' THEN (m.value #>> '{}')::uuid END,
           CASE WHEN new_type = 'multi_select'
                THEN ARRAY(SELECT e.id::uuid FROM jsonb_array_elements_text(m.value) WITH ORDINALITY AS e (id, number)
                            ORDER BY e.number) END,
           v.private_in
      FROM unnest(previous) v
      JOIN jsonb_to_recordset(conversions) AS m (key text, value jsonb)
        ON m.key = app.field_value_key(app.field_value_json(v))
     WHERE NULLIF(m.value, 'null') IS NOT NULL;

    INSERT INTO app.task_history (task_id, workspace_id, field, old_value, new_value)
    SELECT v.task_id, v.workspace_id, 'customFields.' || f, app.field_value_json(v), NULLIF(m.value, 'null')
      FROM unnest(previous) v
      JOIN jsonb_to_recordset(conversions) AS m (key text, value jsonb)
        ON m.key = app.field_value_key(app.field_value_json(v))
     WHERE v.task_id IS NOT NULL AND NOT app.is_hidden_value(v)
     ORDER BY v.task_id;
    -- Values are part of the object: the new time makes the trigger count the version of the task.
    UPDATE app.task t SET updated_at = clock_timestamp()
     WHERE t.id IN (SELECT v.task_id FROM unnest(previous) v WHERE NOT app.is_hidden_value(v));
    WITH counted AS (
      UPDATE app.project p SET version = p.version + 1
       WHERE p.id IN (SELECT v.project_id FROM unnest(previous) v)
      RETURNING p.id, p.version
    )
    SELECT jsonb_agg(jsonb_build_object('id', c.id, 'version', c.version) ORDER BY c.id)
      INTO changed_projects FROM counted c;
    WITH bound AS (
      UPDATE app.project_field b SET default_value = NULLIF(m.value, 'null')
        FROM jsonb_to_recordset(conversions) AS m (key text, value jsonb)
       WHERE b.definition_id = f AND b.default_value IS NOT NULL
         AND m.key = app.field_value_key(b.default_value)
         AND NULLIF(m.value, 'null') IS DISTINCT FROM b.default_value
      RETURNING b.id, b.project_id, b.version
    )
    SELECT jsonb_agg(jsonb_build_object('id', c.id, 'projectId', c.project_id, 'version', c.version) ORDER BY c.id)
      INTO changed_bindings FROM bound c;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'the field could not be converted' USING ERRCODE = SQLSTATE;
  END;
  RETURN jsonb_build_object(
    'tasks', (SELECT COALESCE(jsonb_agg(v.task_id ORDER BY v.task_id), '[]')
                FROM unnest(previous) v
               WHERE v.task_id IS NOT NULL AND NOT app.is_hidden_value(v)),
    'projects', COALESCE(changed_projects, '[]'),
    'projectFields', COALESCE(changed_bindings, '[]'));
END;
$$;

-- As before, and what the end of the account releases in the projects of its personal areas comes before the
-- sequence of a workspace is locked. That a hidden value is gone, nobody is told.
CREATE OR REPLACE FUNCTION app.delete_account_outside_bases(target uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone_account CONSTANT text := 'Gelöschtes Konto';
  gone_token CONSTANT text := 'Gelöschtes Token';
  locked uuid[];
  person record;
  holder jsonb;
  tasks uuid[];
  projects uuid[];
  changed uuid[];
  released uuid[];
  workspaces uuid[];
  token_names text[];
  token_name_json text;
  stored record;
  answer text;
BEGIN
  PERFORM app.begin_account_action();
  SELECT u.name, u.email INTO person FROM app.auth_user u WHERE u.id = target AND u.deleted_at IS NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  locked := app.lock_account_roles(target);
  holder := app.last_holder_of(target);
  IF holder IS NOT NULL THEN
    RETURN holder;
  END IF;
  PERFORM 1 FROM app.workspace_member m WHERE m.user_id = target ORDER BY m.workspace_id FOR UPDATE;
  PERFORM 1 FROM app.place_member m WHERE m.user_id = target ORDER BY m.place_id FOR UPDATE;
  PERFORM app.lock_assignee(target);
  PERFORM app.release_area(target, pe.workspace_id, NULL)
     FROM (SELECT p.workspace_id FROM app.personal p WHERE p.owner_id = target ORDER BY p.workspace_id) pe;
  tasks := ARRAY(
    SELECT t.id FROM app.task t
     WHERE t.id IN (SELECT a.id FROM app.task a WHERE a.assignee_id = target
                    UNION SELECT v.task_id FROM app.field_value v WHERE v.account_id = target
                    UNION SELECT d.id FROM app.task d
                           WHERE d.deleted_by = target AND d.deleted_token_name IS NOT NULL)
     ORDER BY t.id FOR NO KEY UPDATE OF t);
  projects := ARRAY(
    SELECT p.id FROM app.project p
     WHERE p.id IN (SELECT v.project_id FROM app.field_value v WHERE v.account_id = target)
     ORDER BY p.id FOR NO KEY UPDATE OF p);
  -- The lock of acceptInvitation in src/lib/invitations, which takes the account afterwards.
  PERFORM pg_advisory_xact_lock(hashtextextended('invitation:' || person.email, 0));
  PERFORM 1 FROM app.auth_user u WHERE u.id = target FOR UPDATE;
  PERFORM app.check_account_roles(target, locked);
  IF EXISTS (SELECT 1 FROM app.task t
              WHERE (t.assignee_id = target OR (t.deleted_by = target AND t.deleted_token_name IS NOT NULL))
                AND t.id <> ALL (tasks))
     OR EXISTS (SELECT 1 FROM app.field_value v
                 WHERE v.account_id = target
                   AND (v.task_id <> ALL (tasks) OR v.project_id <> ALL (projects))) THEN
    RAISE EXCEPTION 'could not serialize the change of an account' USING ERRCODE = 'serialization_failure';
  END IF;

  -- The way in.
  PERFORM app.end_account_sessions(target);
  DELETE FROM app.auth_account WHERE user_id = target;
  DELETE FROM app.auth_two_factor WHERE user_id = target;
  DELETE FROM app.instance_admin WHERE user_id = target;
  DELETE FROM app.invitation WHERE email = person.email;

  -- Answers that are kept for a repeated request: its own go, others name it.
  DELETE FROM app.idempotency_key WHERE account_id = target;
  token_names := ARRAY(SELECT DISTINCT to_json(a.name)::text FROM app.api_token a WHERE a.user_id = target);
  FOR stored IN
    SELECT k.account_id, k.token_id, k.key, k.response_body FROM app.idempotency_key k
     WHERE k.response_body LIKE '%' || target || '%'
     ORDER BY k.account_id, k.token_id, k.key FOR UPDATE
  LOOP
    answer := replace(stored.response_body,
      '"name":' || to_json(person.name)::text, '"name":' || to_json(gone_account)::text);
    FOREACH token_name_json IN ARRAY token_names LOOP
      answer := replace(answer,
        '"tokenName":' || token_name_json, '"tokenName":' || to_json(gone_token)::text);
    END LOOP;
    UPDATE app.idempotency_key k SET response_body = answer
     WHERE k.account_id = stored.account_id AND k.token_id IS NOT DISTINCT FROM stored.token_id
       AND k.key = stored.key;
  END LOOP;

  -- The rows of the tokens stay without their secret and name, and so do the entries that carry a
  -- copy of the name: only a name there tells that an agent acted and not the person.
  UPDATE app.api_token
     SET name = gone_token, token_hash = 'deleted:' || id, prefix = '', last_used_at = NULL,
         revoked_at = COALESCE(revoked_at, now())
   WHERE user_id = target;
  UPDATE app.task_comment SET token_name = gone_token WHERE created_by = target AND token_name IS NOT NULL;
  UPDATE app.task_history SET token_name = gone_token WHERE created_by = target AND token_name IS NOT NULL;
  UPDATE app.task_version SET token_name = gone_token WHERE created_by = target AND token_name IS NOT NULL;
  UPDATE app.task SET deleted_token_name = gone_token WHERE deleted_by = target AND deleted_token_name IS NOT NULL;

  -- What the account is named in: assigned tasks and fields, in the trash and in archived projects
  -- too. A project has no history.
  WITH gone AS (DELETE FROM app.task_claim c WHERE c.created_by = target RETURNING c.task_id)
  SELECT COALESCE(array_agg(g.task_id), '{}') INTO released FROM gone g;
  changed := ARRAY(
    SELECT t.id FROM app.task t
     WHERE t.id = ANY (tasks)
       AND (t.assignee_id = target
         OR EXISTS (SELECT 1 FROM app.field_value v WHERE v.task_id = t.id AND v.account_id = target
                       AND NOT app.is_hidden_value(v))));
  INSERT INTO app.task_history (task_id, workspace_id, field, old_value)
  SELECT t.id, t.workspace_id, 'assignee', to_jsonb(target)
    FROM app.task t WHERE t.assignee_id = target ORDER BY t.id;
  INSERT INTO app.task_history (task_id, workspace_id, field, old_value)
  SELECT v.task_id, v.workspace_id, 'customFields.' || v.definition_id, to_jsonb(target)
    FROM app.field_value v WHERE v.account_id = target AND v.task_id IS NOT NULL
     AND NOT app.is_hidden_value(v)
   ORDER BY v.task_id, v.definition_id;
  DELETE FROM app.field_value WHERE account_id = target;
  -- The new time also counts the version of a task that only lost a value.
  UPDATE app.task
     SET assignee_id = CASE WHEN assignee_id = target THEN NULL ELSE assignee_id END,
         updated_at = clock_timestamp()
   WHERE id = ANY (changed);
  UPDATE app.project SET version = version + 1 WHERE id = ANY (projects);

  -- Nothing waits for a lock from here on.
  workspaces := ARRAY(
    SELECT m.workspace_id FROM app.workspace_member m WHERE m.user_id = target
    UNION SELECT t.workspace_id FROM app.task t WHERE t.id = ANY (changed || released)
    UNION SELECT p.workspace_id FROM app.project p WHERE p.id = ANY (projects));
  PERFORM 1 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id FOR KEY SHARE;
  INSERT INTO app.change_head AS h (workspace_id, last_seq)
  SELECT w.id, 0 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id
  ON CONFLICT (workspace_id) DO UPDATE SET last_seq = h.last_seq;

  PERFORM app.append_change(e.workspace_id, e.project_id, 'task', e.id, 'upsert', e.version, NULL)
     FROM (SELECT t.workspace_id, tp.project_id, t.id, t.version
             FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id AND tp.grants
            WHERE t.deleted_at IS NULL AND t.id = ANY (changed || released)
            ORDER BY t.workspace_id, t.id, tp.project_id) e;
  PERFORM app.append_change(e.workspace_id, e.id, 'project', e.id, 'upsert', e.version, NULL)
     FROM (SELECT p.workspace_id, p.id, p.version FROM app.project p
            WHERE p.id = ANY (projects) ORDER BY p.workspace_id, p.id) e;
  -- Takes the memberships in the places with it. Triggers record both.
  DELETE FROM app.workspace_member WHERE user_id = target;

  -- No address, so nobody can invite or look up this one, and the former one is free again.
  UPDATE app.auth_user
     SET name = gone_account, email = 'deleted:' || id, email_verified = false, image = NULL,
         two_factor_enabled = false, last_sign_in_at = NULL, updated_at = now(),
         locked_at = COALESCE(locked_at, now()), deleted_at = now()
   WHERE id = target;
  INSERT INTO app.account_event (actor_id, target_id, action) VALUES (app.acting_account(), target, 'deleted');
  RETURN jsonb_build_object('status', 'deleted');
END;
$$;

-- As before, without the projects in personal areas: their number would tell of them.
CREATE OR REPLACE FUNCTION app.places_left_out(ws uuid)
  RETURNS TABLE (projects integer, teamspaces integer, bases integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (count(*) FILTER (WHERE p.kind = 'project'))::integer,
         (count(*) FILTER (WHERE p.kind = 'teamspace'))::integer,
         (count(*) FILTER (WHERE p.kind = 'base'))::integer
    FROM app.place p
   WHERE p.workspace_id = ws AND p.area_id IS NULL
     AND (SELECT app.is_workspace_member(ws))
     AND (p.kind = 'base'
       OR p.id <> ALL (ARRAY(SELECT app.places_with_permission('project.view'))))
$$;

-- As before, but a token that leaves personal areas out includes no project in one.
CREATE OR REPLACE FUNCTION app.may_mention(writer uuid, token uuid, account uuid, of_task uuid, of_page uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT tp.project_id AS id, tp.workspace_id FROM app.task_project tp
             WHERE tp.task_id = of_task AND tp.grants
            UNION ALL
            SELECT p.place_id, p.workspace_id FROM app.page p WHERE p.id = of_page) o
     WHERE (token IS NULL OR EXISTS (
             SELECT 1 FROM app.api_token t
              WHERE t.id = token AND (t.workspace_ids IS NULL OR o.workspace_id = ANY (t.workspace_ids)
                OR o.id = ANY (t.project_ids))
                AND NOT (t.excludes_personal AND app.is_private_place(o.id))))
       AND app.account_has_place_permission(writer, o.id, 'project.view')
       AND app.account_has_place_permission(account, o.id, 'project.view'))
$$;
