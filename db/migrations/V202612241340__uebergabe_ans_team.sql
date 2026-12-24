-- Handing over a project of a personal area to the team: it leaves the area for good and keeps its id and
-- everything in it. From then on it has the managers and the group that its owner chose, and whoever was
-- invited keeps their role.
--
-- What is stored about a project being private goes with the area: the mark of the place, app.task_project.grants
-- and app.field_value.private_in. Everything else is derived from them.

-- As before, and app.hand_over_projects can take a place out of its area. No policy lets the runtime role
-- update a place.
CREATE OR REPLACE FUNCTION app.place_keep() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (OLD.id, OLD.workspace_id, OLD.kind) = (NEW.id, NEW.workspace_id, NEW.kind)
     AND (OLD.area_id IS NULL AND NEW.area_id IS NOT NULL AND app.place_is_new(OLD.id)
       OR OLD.area_id IS NOT NULL AND NEW.area_id IS NULL
         AND current_setting('buketz.hands_over', true) = 'on') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'a place cannot change' USING ERRCODE = 'check_violation';
END;
$$;

-- Only the owner of the area in person, while they may use it.
CREATE FUNCTION app.may_hand_over(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND app.has_place_permission(p, 'project.manage') AND EXISTS (
    SELECT 1 FROM app.place pl JOIN app.personal pe ON pe.id = pl.area_id
     WHERE pl.id = p AND pe.owner_id = app.acting_account())
$$;

-- The tasks in the projects that belong to the team already. The project gives rights to them once it is one of
-- the team, so only those stay that the acting account may share. The others leave it, also those that the
-- account does not see any more. A deleted project of the team counts: when it ends, the task lives on here.
CREATE FUNCTION app.handover_tasks(projects uuid[]) RETURNS TABLE (project_id uuid, task_id uuid, stays boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT tp.project_id, tp.task_id, EXISTS (
           SELECT 1 FROM app.task_project o JOIN app.project x ON x.id = o.project_id
            WHERE o.task_id = tp.task_id AND o.grants
              AND app.has_place_permission_with_trash(o.project_id, 'project.edit')
              AND (x.sharing = 'editors' OR app.has_place_permission_with_trash(o.project_id, 'project.manage')))
    FROM app.task_project tp
   WHERE tp.project_id = ANY (projects) AND NOT tp.grants AND app.may_hand_over(tp.project_id)
$$;

-- Everybody who sees the project now or once it is handed over, with what they may do then. role_id: the
-- strongest role there, null for an owner of the workspace without one and for whoever loses it.
CREATE FUNCTION app.handover_people(project uuid, managers uuid[], new_group uuid, group_role uuid)
  RETURNS TABLE (account_id uuid, role_id uuid, sees boolean, edits boolean, reads_history boolean,
                 saw boolean, read_history boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH own AS (
    SELECT p.id, p.workspace_id, p.history_access FROM app.project p
     WHERE p.id = project AND app.may_hand_over(p.id)
  ), held (account_id, role_id, is_named) AS (
    SELECT pm.user_id, pm.role_id, true FROM own JOIN app.place_member pm ON pm.place_id = own.id
     WHERE pm.user_id <> ALL (managers)
    UNION ALL
    SELECT wm.user_id, app.manager_role(), true FROM own
      JOIN app.workspace_member wm ON wm.workspace_id = own.workspace_id AND wm.user_id = ANY (managers)
    UNION ALL
    SELECT gm.user_id, r.id, true FROM own
      JOIN app.own_groups(own.workspace_id) g ON g.id = new_group
      JOIN app.account_group_member gm ON gm.group_id = g.id
     CROSS JOIN LATERAL (SELECT group_role UNION ALL SELECT app.manager_role() WHERE gm.lead) AS r (id)
    UNION ALL
    SELECT wm.user_id, app.manager_role(), false FROM own
      JOIN app.workspace_member wm ON wm.workspace_id = own.workspace_id
     WHERE app.role_has_permission(wm.role_id, 'places.manage')
  ), allowed AS (
    SELECT h.account_id, bool_or(rp.permission = 'project.view') AS sees,
           bool_or(rp.permission = 'project.edit') AS edits,
           bool_or(rp.permission = 'project.history' AND (
             own.history_access = 'editors' OR app.role_has_permission(h.role_id, 'project.manage'))) AS history
      FROM own CROSS JOIN held h JOIN app.role_permission rp ON rp.role_id = h.role_id
     GROUP BY h.account_id
  )
  SELECT x.id,
         (SELECT h.role_id FROM held h WHERE h.account_id = x.id AND h.is_named
           ORDER BY (SELECT count(*) FROM app.role_permission rp WHERE rp.role_id = h.role_id) DESC, h.role_id LIMIT 1),
         COALESCE(a.sees, false), COALESCE(a.edits, false), COALESCE(a.history, false),
         app.account_has_place_permission(x.id, own.id, 'project.view'),
         app.account_has_place_permission(x.id, own.id, 'project.history')
    FROM own CROSS JOIN LATERAL (
           SELECT l.account_id AS id FROM allowed l UNION SELECT pp.user_id FROM app.place_people(own.id) pp) x
    LEFT JOIN allowed a ON a.account_id = x.id
$$;

-- What handing over means for tasks that are in other projects too, for people who see one of the projects all
-- along. gains: they see a task of the team there that no other project shows them. Otherwise they lose one that
-- they only have in another personal area, because it belongs to the team then. Areas that the acting account
-- does not see are left out: it must not learn of them.
CREATE FUNCTION app.handover_task_people(projects uuid[], managers uuid[], new_group uuid, group_role uuid)
  RETURNS TABLE (account_id uuid, project_id uuid, gains boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH people AS MATERIALIZED (
    SELECT p.id AS project, x.account_id, x.saw FROM unnest(projects) AS p (id)
     CROSS JOIN LATERAL app.handover_people(p.id, managers, new_group, group_role) x WHERE x.sees
  )
  SELECT DISTINCT pe.account_id, pe.project, true
    FROM people pe JOIN app.handover_tasks(projects) h ON h.project_id = pe.project AND h.stays
   WHERE pe.saw AND NOT app.account_has_task_permission(pe.account_id, h.task_id, 'project.view', NULL)
  UNION ALL
  SELECT DISTINCT r.id, o.project_id, false
    FROM app.task_project tp
    JOIN app.task_project o ON o.task_id = tp.task_id AND o.grants AND o.project_id <> ALL (projects)
   CROSS JOIN LATERAL app.accounts_with_permission(o.project_id, 'project.view') AS r (id)
   WHERE tp.project_id = ANY (projects) AND tp.grants AND app.may_hand_over(tp.project_id)
     AND NOT EXISTS (SELECT 1 FROM people pe JOIN app.task_project i ON i.project_id = pe.project
                      WHERE pe.account_id = r.id AND i.task_id = tp.task_id)
$$;

-- Whether somebody is assigned to a task who may not edit it any more then.
CREATE FUNCTION app.handover_releases(projects uuid[], managers uuid[], new_group uuid, group_role uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH people AS MATERIALIZED (
    SELECT p.id AS project, x.account_id FROM unnest(projects) AS p (id)
     CROSS JOIN LATERAL app.handover_people(p.id, managers, new_group, group_role) x WHERE x.edits
  )
  SELECT EXISTS (
    SELECT 1 FROM app.task_project tp JOIN app.task t ON t.id = tp.task_id AND t.assignee_id IS NOT NULL
     WHERE tp.project_id = ANY (projects) AND tp.grants AND app.may_hand_over(tp.project_id)
       AND NOT EXISTS (SELECT 1 FROM people pe JOIN app.task_project i ON i.project_id = pe.project
                        WHERE pe.account_id = t.assignee_id AND i.task_id = t.id))
$$;

-- Everything that app.hand_over_projects waits for, in the order of all who change memberships and tasks. It is
-- all here because that one comes to the sequence of changes, and whoever holds that must not wait for another
-- lock. The rows of the projects come behind the tasks, as whoever writes to a task may refer to its project
-- then. A task made in the meantime is there after them.
CREATE FUNCTION app.lock_handover(projects uuid[], managers uuid[], new_group uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  own CONSTANT uuid[] := ARRAY(SELECT p.id FROM unnest(projects) AS p (id) WHERE app.may_hand_over(p.id) ORDER BY p.id);
  ws CONSTANT uuid := (SELECT pl.workspace_id FROM app.place pl WHERE pl.id = own[1]);
BEGIN
  IF ws IS NULL THEN
    RETURN;
  END IF;
  IF new_group IS NOT NULL THEN
    PERFORM app.lock_group(new_group);
  END IF;
  PERFORM app.lock_place_members(p.id) FROM (SELECT unnest(own) AS id) p;
  -- FOR SHARE: the role in the workspace decides who may take a project over.
  PERFORM 1 FROM app.workspace_member wm
    WHERE wm.workspace_id = ws AND (wm.user_id = ANY (managers)
       OR wm.user_id IN (SELECT s.user_id FROM app.page_share s WHERE s.place_id = ANY (own)))
    ORDER BY wm.user_id FOR SHARE;
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (managers) ORDER BY u.id FOR SHARE;
  PERFORM app.lock_task_hierarchy(ws);
  PERFORM app.lock_assignee(a.id)
     FROM (SELECT unnest(managers) AS id UNION
           SELECT gm.user_id FROM app.account_group_member gm WHERE gm.group_id = new_group ORDER BY 1) a;
  PERFORM 1 FROM app.task t WHERE t.id IN (SELECT tp.task_id FROM app.task_project tp WHERE tp.project_id = ANY (own))
    ORDER BY t.id FOR UPDATE;
  PERFORM 1 FROM app.project p WHERE p.id = ANY (own) ORDER BY p.id FOR UPDATE;
  PERFORM 1 FROM app.task t WHERE t.id IN (SELECT tp.task_id FROM app.task_project tp WHERE tp.project_id = ANY (own))
    ORDER BY t.id FOR UPDATE;
END;
$$;

-- Hands the projects of one workspace over, all or none, under app.lock_handover. The operation tells why it may
-- not be, here it only fails.
CREATE FUNCTION app.hand_over_projects(projects uuid[], managers uuid[], new_group uuid, group_role uuid)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws CONSTANT uuid := (SELECT pl.workspace_id FROM app.place pl WHERE pl.id = projects[1]);
  may_create CONSTANT boolean := app.has_workspace_permission(ws, 'projects.create');
  -- Who saw which project, who loses which task with it, and where else a private task was.
  readers jsonb;
  taken jsonb;
  hiding jsonb;
  -- The tasks that the team has already, and those that come into it now.
  joining uuid[];
  entering uuid[];
  moved uuid[];
  released uuid[] := '{}';
  assignee record;
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(projects) AS p (id)
              WHERE NOT app.may_hand_over(p.id)
                 OR NOT EXISTS (SELECT 1 FROM app.place pl WHERE pl.id = p.id AND pl.workspace_id = ws))
     OR cardinality(managers) = 0
     OR EXISTS (SELECT 1 FROM unnest(managers) AS m (id)
                 WHERE m.id = app.acting_account() AND NOT may_create
                    OR NOT EXISTS (SELECT 1 FROM app.workspace_member wm JOIN app.auth_user u ON u.id = wm.user_id
                                    WHERE wm.workspace_id = ws AND wm.user_id = m.id
                                      AND u.locked_at IS NULL AND u.deleted_at IS NULL))
     OR NOT (may_create OR EXISTS (
       SELECT 1 FROM app.workspace_member wm
        WHERE wm.workspace_id = ws AND wm.user_id = ANY (managers)
          AND app.role_has_permission(wm.role_id, 'projects.create')))
     OR new_group IS NOT NULL AND (
       NOT EXISTS (SELECT 1 FROM app.own_groups(ws) g WHERE g.id = new_group)
       OR group_role IS NULL
       OR EXISTS (SELECT 1 FROM app.role_permission rp
                   WHERE rp.role_id = group_role AND NOT app.role_has_permission(app.manager_role(), rp.permission)))
  THEN
    RAISE EXCEPTION 'may not hand over the projects' USING ERRCODE = 'insufficient_privilege';
  END IF;

  readers := (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('project', p.id, 'account', a.id)), '[]')
      FROM unnest(projects) AS p (id)
     CROSS JOIN LATERAL (SELECT DISTINCT pp.user_id FROM app.place_people(p.id) pp) AS a (id)
     WHERE app.account_has_place_permission(a.id, p.id, 'project.view'));
  taken := (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('project', h.project_id, 'task', h.task_id, 'account', r.id)), '[]')
      FROM app.handover_tasks(projects) h CROSS JOIN LATERAL app.task_readers_in(h.project_id, h.task_id) AS r (id)
     WHERE NOT h.stays);

  -- While the project is private, so that the team notices nothing.
  INSERT INTO app.task_history (task_id, workspace_id, project_id, field, old_value)
    SELECT h.task_id, ws, h.project_id, 'projects', to_jsonb(h.project_id)
      FROM app.handover_tasks(projects) h WHERE NOT h.stays ORDER BY h.task_id, h.project_id;
  DELETE FROM app.task_project tp USING app.handover_tasks(projects) h
   WHERE NOT h.stays AND tp.task_id = h.task_id AND tp.project_id = h.project_id;

  joining := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp
                    WHERE tp.project_id = ANY (projects) AND NOT tp.grants);
  entering := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp
                     WHERE tp.project_id = ANY (projects) AND tp.grants);
  hiding := (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('project', tp.project_id, 'task', tp.task_id)), '[]')
      FROM app.task_project tp
     WHERE tp.task_id = ANY (entering) AND tp.grants AND tp.project_id <> ALL (projects));

  PERFORM set_config('buketz.hands_over', 'on', true);
  UPDATE app.place SET area_id = NULL WHERE id = ANY (projects);
  PERFORM set_config('buketz.hands_over', '', true);
  -- All of these tasks have a project of the team now, see app.set_task_grants.
  UPDATE app.task_project tp SET grants = NOT tp.grants
    FROM app.place pl
   WHERE tp.task_id = ANY (joining || entering) AND pl.id = tp.project_id AND tp.grants <> (pl.area_id IS NULL);
  -- What the people of the project knew the team knows, and what its fields are for, see
  -- app.share_private_values.
  UPDATE app.field_value v SET private_in = NULL
   WHERE v.task_id = ANY (joining || entering) AND v.private_in IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM app.task_project tp
        WHERE tp.task_id = v.task_id AND tp.project_id = ANY (v.private_in)
          AND (tp.project_id = ANY (projects) OR EXISTS (
            SELECT 1 FROM app.task_project o
              JOIN app.project_field b ON b.project_id = o.project_id AND b.target = 'task'
             WHERE o.task_id = v.task_id AND o.project_id = ANY (projects) AND b.definition_id = v.definition_id)));

  -- The search holds the projects that give rights to a task, no trigger tells it of a change of these.
  moved := ARRAY(SELECT unnest(joining) UNION
                 SELECT h.task FROM jsonb_to_recordset(hiding) AS h (task uuid));
  IF cardinality(moved) > 0 THEN
    PERFORM app.search_index('task', moved);
    PERFORM app.search_index('comment', ARRAY(SELECT c.id FROM app.task_comment c WHERE c.task_id = ANY (moved)));
  END IF;

  -- For the team these tasks are in a further project from now on.
  INSERT INTO app.task_history (task_id, workspace_id, field, new_value)
    SELECT t.id, ws, 'projects', to_jsonb(tp.project_id)
      FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id AND tp.project_id = ANY (projects)
     WHERE t.id = ANY (joining) AND t.deleted_at IS NULL ORDER BY t.id, tp.project_id;
  UPDATE app.task SET updated_at = clock_timestamp() WHERE id = ANY (joining) AND deleted_at IS NULL;

  -- As when a page goes to another place: others decide about them now.
  DELETE FROM app.page_share WHERE place_id = ANY (projects);

  INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id, kind)
    SELECT p.id, ws, m.id, app.manager_role(), 'project'
      FROM unnest(projects) AS p (id) CROSS JOIN unnest(managers) AS m (id) ORDER BY p.id, m.id
    ON CONFLICT (place_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id;
  IF new_group IS NOT NULL THEN
    INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id, responsible)
      SELECT p.id, ws, 'project', new_group, group_role, true FROM unnest(projects) AS p (id) ORDER BY p.id;
  END IF;
  -- The lead is a member. The version counts in any case, as the area and the group are part of the project.
  UPDATE app.project p
     SET version = p.version + 1,
         lead_id = CASE WHEN EXISTS (SELECT 1 FROM app.place_people(p.id) pp WHERE pp.user_id = p.lead_id)
                        THEN p.lead_id END
   WHERE p.id = ANY (projects);

  FOR assignee IN
    SELECT t.assignee_id AS id, array_agg(t.id ORDER BY t.id) AS tasks FROM app.task t
     WHERE t.id = ANY (entering) AND t.assignee_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM app.task_project tp
        WHERE tp.task_id = t.id AND tp.grants
          AND app.account_has_place_permission(t.assignee_id, tp.project_id, 'project.edit'))
     GROUP BY t.assignee_id ORDER BY t.assignee_id
  LOOP
    PERFORM app.release_tasks(assignee.id, assignee.tasks);
    released := released || assignee.tasks;
  END LOOP;
  -- They are told of below.
  PERFORM set_config('buketz.released_tasks', '', true);
  INSERT INTO app.job (type)
    SELECT 'claims.end' WHERE EXISTS (
      SELECT 1 FROM app.task_claim c
       WHERE c.task_id = ANY (joining || entering)
         AND NOT app.claim_holds(c.task_id, c.created_by, c.created_by_token, c.expires_at));

  -- Whoever saw the project keeps it, but a token that leaves personal areas out sees it for the first time.
  PERFORM app.append_change(ws, g.project, 'project', g.project, 'access_gained', NULL, g.account)
     FROM (SELECT p.id AS project, a.id AS account
             FROM unnest(projects) AS p (id)
            CROSS JOIN LATERAL (
              SELECT pp.user_id AS id FROM app.place_people(p.id) pp
              UNION
              SELECT wm.user_id FROM app.workspace_member wm
               WHERE wm.workspace_id = ws AND app.role_has_permission(wm.role_id, 'places.manage')) a
            WHERE app.account_has_place_permission(a.id, p.id, 'project.view')
              AND (NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(readers) AS s (project uuid, account uuid)
                                WHERE s.project = p.id AND s.account = a.id)
                OR EXISTS (SELECT 1 FROM app.api_token k
                            WHERE k.user_id = a.id AND k.excludes_personal AND k.revoked_at IS NULL))
              -- The triggers of the memberships have told the others.
              AND NOT EXISTS (SELECT 1 FROM app.change c
                               WHERE c.account_id = a.id AND c.project_id = p.id AND c.kind = 'access_gained'
                                 AND c.created_at >= now())
            ORDER BY p.id, a.id) g;
  PERFORM app.append_change(ws, l.project, 'project', l.project, 'access_lost', NULL, l.account),
          pg_notify('buketz_access', l.account::text)
     FROM (SELECT s.project, s.account FROM jsonb_to_recordset(readers) AS s (project uuid, account uuid)
            WHERE NOT app.account_has_place_permission(s.account, s.project, 'project.view')
            ORDER BY s.project, s.account) l;
  PERFORM app.append_change(p.workspace_id, p.id, 'project', p.id, 'upsert', p.version, NULL)
     FROM (SELECT x.workspace_id, x.id, x.version FROM app.project x WHERE x.id = ANY (projects) ORDER BY x.id) p;
  -- As app.record_private_leave does.
  PERFORM app.append_change(ws, o.project, 'task', o.task, o.kind, o.version, o.account)
     FROM (SELECT l.project, l.task, 'delete' AS kind, NULL::integer AS version, l.account
             FROM jsonb_to_recordset(taken) AS l (project uuid, task uuid, account uuid)
           UNION
           SELECT tp.project_id, t.id, 'upsert', t.version, l.account
             FROM jsonb_to_recordset(taken) AS l (task uuid, account uuid)
             JOIN app.task t ON t.id = l.task AND t.deleted_at IS NULL
             JOIN app.task_project tp ON tp.task_id = t.id AND tp.grants
            WHERE app.account_has_place_permission(l.account, tp.project_id, 'project.view')
            ORDER BY 2, 1, 5) o;
  -- As app.record_team_entry does.
  PERFORM app.append_change(ws, h.project, 'task', h.task, 'delete', NULL, NULL)
     FROM (SELECT x.project, x.task FROM jsonb_to_recordset(hiding) AS x (project uuid, task uuid)
            ORDER BY x.task, x.project) h;
  PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
     FROM (SELECT x.id, x.version FROM app.task x
            WHERE x.id = ANY (moved || released) AND x.deleted_at IS NULL ORDER BY x.id) t;
  IF cardinality(entering) > 0 THEN
    PERFORM app.record_neighbour_changes(entering, true, NULL);
  END IF;
END;
$$;
