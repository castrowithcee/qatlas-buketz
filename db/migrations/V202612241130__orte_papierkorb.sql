-- The trash for places: projects, teamspaces and bases. A deleted place keeps everything in it for as long
-- as its workspace keeps the trash (app.trash_until). Only the mark below tells of it, nothing in the place
-- is touched. So the largest project goes at once, and what comes back is exactly what went.
--
-- The lock is app.account_places, on which every question for a right in a place rests: nobody holds one
-- in a deleted place, no owner, agent, webhook or open editor either. What asks for the roles themselves
-- (app.place_roles, app.place_people, app.owned_places) still finds them, because leaving a workspace or a
-- group ends them there as well.
--
-- What is in a deleted place alone counts neither as visible nor as hidden, like everything in the trash.

-- A table of its own instead of columns of app.place: a changed row there would count as a new place
-- (app.place_is_new). A personal area is never deleted, hence the kinds.
CREATE TABLE app.trashed_place (
  place_id     uuid NOT NULL PRIMARY KEY,
  workspace_id uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('project', 'teamspace', 'base')),
  deleted_at   timestamptz NOT NULL DEFAULT now(),
  -- Always a person, a token may not delete a place.
  deleted_by   uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  -- From then on the worker is deleting it for good, and nothing brings it back, see app.purge_place.
  purge_started_at timestamptz,
  FOREIGN KEY (place_id, workspace_id, kind) REFERENCES app.place (id, workspace_id, kind) ON DELETE CASCADE
);
CREATE INDEX trashed_place_workspace_id_idx ON app.trashed_place (workspace_id, deleted_at);
CREATE INDEX trashed_place_deleted_by_idx ON app.trashed_place (deleted_by);

-- The rights as they would be without the trash, and as they are.
ALTER FUNCTION app.account_places(uuid, text) RENAME TO account_places_with_trash;
CREATE FUNCTION app.account_places(account uuid, perm text)
  RETURNS TABLE (place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT a.place_id, a.workspace_id FROM app.account_places_with_trash(account, perm) a
   WHERE a.place_id <> ALL (ARRAY(SELECT x.place_id FROM app.trashed_place x))
$$;

-- As app.has_place_permission, also in a deleted place.
CREATE FUNCTION app.has_place_permission_with_trash(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places_with_trash(app.acting_account(), perm) a
     WHERE a.place_id = p
       AND ((SELECT app.acting_token()) IS NULL
         OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id))))
$$;

-- Internal, like the helpers above.
CREATE FUNCTION app.is_place_trashed(p uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM app.trashed_place x WHERE x.place_id = p) $$;
-- Concealed is as before, whether the project is deleted or not: whoever must not know of it does not learn that
-- it goes, comes back or ends. For the others it counts like any deleted project then.
CREATE OR REPLACE FUNCTION app.is_concealed(p uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT app.is_private_place(p) AND NOT app.has_place_permission_with_trash(p, 'project.view')
$$;
-- The deleted places that the acting account sees otherwise.
CREATE FUNCTION app.deleted_places_in_view() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.place_id FROM app.account_places_with_trash(app.acting_account(), 'project.view') a
   WHERE a.place_id IN (SELECT x.place_id FROM app.trashed_place x)
     AND ((SELECT app.acting_token()) IS NULL
       OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id)))
$$;
CREATE OR REPLACE FUNCTION app.concealed_projects() RETURNS SETOF uuid
  LANGUAGE sql STABLE AS $$
  SELECT pl.id FROM app.place pl
   WHERE pl.area_id IS NOT NULL
     AND pl.workspace_id IN (
       SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = app.acting_account())
     AND pl.id NOT IN (SELECT app.places_with_permission('project.view'))
     AND pl.id NOT IN (SELECT app.deleted_places_in_view())
$$;
CREATE OR REPLACE FUNCTION app.is_concealed_task(t uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT app.is_private_task(t) AND NOT EXISTS (
    SELECT 1 FROM app.task_project tp
     WHERE tp.task_id = t AND app.has_place_permission_with_trash(tp.project_id, 'project.view'))
$$;

-- Whether every project that gives rights to the task is deleted, so that the task has gone with them, also
-- from one in a personal area that shows it. One that is concealed would not be told of, so it does not count.
CREATE FUNCTION app.is_task_away(t uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM app.task_project tp
     WHERE tp.task_id = t AND tp.grants AND NOT app.is_place_trashed(tp.project_id)
       AND NOT app.is_concealed(tp.project_id))
$$;
REVOKE EXECUTE ON FUNCTION app.account_places(uuid, text), app.has_place_permission_with_trash(uuid, text),
  app.is_place_trashed(uuid), app.is_task_away(uuid) FROM PUBLIC;

-- What the acting account may bring back: a person who would manage it.
CREATE FUNCTION app.restorable_places() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT x.place_id FROM app.trashed_place x
   WHERE app.acting_token() IS NULL AND x.purge_started_at IS NULL
     AND app.trash_until(x.workspace_id, x.deleted_at) > now()
     AND x.place_id IN (
       SELECT a.place_id FROM app.account_places_with_trash(app.acting_account(), 'project.manage') a)
$$;

-- Only inside withTrash of src/lib/places/trash.ts, which sets buketz.place_trash. Otherwise deleted
-- places would show up in every query of whoever may bring them back.
ALTER TABLE app.trashed_place ENABLE ROW LEVEL SECURITY;
CREATE POLICY trashed_place_select ON app.trashed_place FOR SELECT
  USING ((SELECT current_setting('buketz.place_trash', true)) = 'on'
         AND place_id IN (SELECT app.restorable_places()));
CREATE POLICY project_trash_select ON app.project FOR SELECT
  USING ((SELECT current_setting('buketz.place_trash', true)) = 'on'
         AND id IN (SELECT app.restorable_places()));
CREATE POLICY teamspace_trash_select ON app.teamspace FOR SELECT
  USING ((SELECT current_setting('buketz.place_trash', true)) = 'on'
         AND id IN (SELECT app.restorable_places()));
CREATE POLICY base_trash_select ON app.base FOR SELECT
  USING ((SELECT current_setting('buketz.place_trash', true)) = 'on'
         AND id IN (SELECT app.restorable_places()));

-- The two ways to change the mark. The caller holds the lock of the memberships of the place
-- (app.lock_place_members), and whoever deletes the place for good has to take it as well.
CREATE FUNCTION app.trash_place(p uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL OR NOT app.has_place_permission(p, 'project.manage') THEN
    RAISE EXCEPTION 'may not delete the place' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by)
    SELECT pl.id, pl.workspace_id, pl.kind, app.acting_account() FROM app.place pl WHERE pl.id = p;
  -- Ends the connections to open pages and descriptions, see app.notify_access.
  PERFORM pg_notify('buketz_access', pl.workspace_id::text) FROM app.place pl WHERE pl.id = p;
END;
$$;

CREATE FUNCTION app.restore_place(p uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (p IN (SELECT app.restorable_places())) IS NOT TRUE THEN
    RAISE EXCEPTION 'may not restore the place' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM app.trashed_place x WHERE x.place_id = p;
  PERFORM pg_notify('buketz_access', pl.workspace_id::text) FROM app.place pl WHERE pl.id = p;
END;
$$;

-- A claim by a right in the place no longer holds (app.claim_holds). The worker ends it.
CREATE TRIGGER trashed_place_claims AFTER INSERT ON app.trashed_place
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_claims_soon();

-- Tells everybody with access to the place that they have lost it or have it back, whichever holds by now,
-- and the other projects of the tasks that look different there: those that are in the place as well, and the
-- blockers, dependents, parents and subtasks of those that went or came with it. Call it last.
CREATE FUNCTION app.record_place_trash(p uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.place;
  -- Read after the mark was changed.
  trashed CONSTANT uuid[] := ARRAY(SELECT x.place_id FROM app.trashed_place x);
  -- The tasks in the place that no other project gives rights to, or that have one.
  gone uuid[];
  stay uuid[];
  touched uuid[];
  elsewhere record;
BEGIN
  IF app.acting_token() IS NOT NULL OR NOT app.has_place_permission_with_trash(p, 'project.manage') THEN
    RAISE EXCEPTION 'no access to the place' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT pl.* INTO target FROM app.place pl WHERE pl.id = p;
  PERFORM app.append_change(target.workspace_id, p, target.kind, p,
            CASE WHEN p = ANY (trashed) THEN 'access_lost' ELSE 'access_gained' END, NULL, a.id)
     FROM (SELECT c.id
             FROM (SELECT pp.user_id AS id FROM app.place_people(p) pp
                   UNION
                   SELECT wm.user_id FROM app.workspace_member wm
                    WHERE wm.workspace_id = target.workspace_id
                      AND app.role_has_permission(wm.role_id, 'places.manage')) c
            WHERE EXISTS (SELECT 1 FROM app.account_places_with_trash(c.id, 'project.view') v
                           WHERE v.place_id = p)
            ORDER BY c.id) a;

  SELECT COALESCE(array_agg(i.id) FILTER (WHERE NOT i.stays), '{}'),
         COALESCE(array_agg(i.id) FILTER (WHERE i.stays), '{}')
    INTO gone, stay
    FROM (SELECT t.id, EXISTS (
                   SELECT 1 FROM app.task_project o
                    WHERE o.task_id = t.id AND o.grants AND o.project_id <> p
                      AND o.project_id <> ALL (trashed)) AS stays
            FROM app.task_project tp JOIN app.task t ON t.id = tp.task_id AND t.deleted_at IS NULL
           WHERE tp.project_id = p) i;
  IF cardinality(gone) + cardinality(stay) = 0 THEN
    RETURN;
  END IF;
  touched := ARRAY(
    SELECT unnest(stay)
    UNION
    SELECT d.blocker_id FROM unnest(gone) i (id) JOIN app.task_dependency d ON d.task_id = i.id
    UNION
    SELECT d.task_id FROM unnest(gone) i (id) JOIN app.task_dependency d ON d.blocker_id = i.id
    UNION
    SELECT h.parent_id FROM unnest(gone) i (id) JOIN app.task_parent h ON h.task_id = i.id
    UNION
    SELECT h.task_id FROM unnest(gone) i (id) JOIN app.task_parent h ON h.parent_id = i.id);

  -- Nobody but its own people may notice anything of a project in a personal area, so each of them is told
  -- alone, where they see the task.
  IF target.area_id IS NOT NULL THEN
    PERFORM app.append_change(target.workspace_id, o.project_id, 'task', o.id, 'upsert', o.version, o.account)
       FROM (SELECT r.id AS account, t.id, t.version, tp.project_id
               FROM (SELECT DISTINCT pp.user_id AS id FROM app.place_people(p) pp) r
              CROSS JOIN LATERAL app.account_places(r.id, 'project.view') v
               JOIN app.task_project tp ON tp.project_id = v.place_id AND tp.project_id <> p
                AND tp.task_id = ANY (touched)
               JOIN app.task t ON t.id = tp.task_id AND t.deleted_at IS NULL
              WHERE EXISTS (SELECT 1 FROM app.account_places_with_trash(r.id, 'project.view') w WHERE w.place_id = p)
                AND (tp.grants OR app.account_has_task_permission(r.id, t.id, 'project.view', NULL))
              ORDER BY r.id, t.id, tp.project_id) o;
    RETURN;
  END IF;

  FOR elsewhere IN
    SELECT o.project_id, array_agg(t.id ORDER BY t.id) AS ids, array_agg(t.version ORDER BY t.id) AS versions
      FROM unnest(touched) c (id)
      JOIN app.task t ON t.id = c.id AND t.deleted_at IS NULL
      JOIN app.task_project o ON o.task_id = t.id AND o.grants AND o.project_id <> p AND o.project_id <> ALL (trashed)
     GROUP BY o.project_id ORDER BY o.project_id
  LOOP
    PERFORM app.append_changes(target.workspace_id, elsewhere.project_id, 'task', 'upsert',
                               elsewhere.ids, elsewhere.versions);
  END LOOP;
  -- A project in a personal area only shows the task to whoever reaches it through the team.
  PERFORM app.append_change(target.workspace_id, o.project_id, 'task', o.id,
                            CASE WHEN o.sees THEN 'upsert' ELSE 'delete' END,
                            CASE WHEN o.sees THEN o.version END, o.account)
     FROM (SELECT tp.project_id, t.id, t.version, r.id AS account,
                  EXISTS (SELECT 1 FROM app.task_project g
                           WHERE g.task_id = t.id AND g.grants AND g.project_id = ANY (r.places)) AS sees
             FROM app.task t
             JOIN app.task_project tp ON tp.task_id = t.id AND NOT tp.grants AND tp.project_id <> ALL (trashed)
             JOIN (SELECT a.id, a.project, a.places, EXISTS (
                            SELECT 1 FROM app.account_places_with_trash(a.id, 'project.view') w
                             WHERE w.place_id = p) AS knew
                     FROM (SELECT DISTINCT pl.id AS project, pp.user_id AS id,
                                  ARRAY(SELECT v.place_id
                                          FROM app.account_places(pp.user_id, 'project.view') v) AS places
                             FROM app.place pl CROSS JOIN LATERAL app.place_people(pl.id) pp
                            WHERE pl.id IN (SELECT s.project_id FROM app.task_project s
                                             WHERE s.task_id = ANY (touched || gone) AND NOT s.grants)) a) r
               ON r.project = tp.project_id AND r.project = ANY (r.places)
            WHERE t.id = ANY (touched || gone) AND t.deleted_at IS NULL
              AND (r.knew AND EXISTS (SELECT 1 FROM app.task_project i WHERE i.task_id = t.id AND i.project_id = p)
                OR EXISTS (SELECT 1 FROM app.task_project g
                            WHERE g.task_id = t.id AND g.grants AND g.project_id = ANY (r.places)))
            ORDER BY t.id, tp.project_id, r.id) o;
END;
$$;

-- As before, but a deleted place does not keep its last manager: they could neither see nor hand it over.
-- When it comes back without one, the owners of the workspace manage it.
CREATE OR REPLACE FUNCTION app.place_has_other_manager(p uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_place_trashed(p) OR app.is_private_place(p) OR EXISTS (
    SELECT 1 FROM app.place_people(p) pp JOIN app.auth_user u ON u.id = pp.user_id
     WHERE pp.user_id IS DISTINCT FROM account AND u.locked_at IS NULL
       AND app.role_has_permission(pp.role_id, 'project.manage')
  )
$$;

-- As before, but whoever fills a group with a role in a deleted place needs the rights there as well: the
-- place may come back.
CREATE OR REPLACE FUNCTION app.may_give_place_role(p uuid, role_uuid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM app.role_permission rp
     WHERE rp.role_id = role_uuid AND NOT app.has_place_permission_with_trash(p, rp.permission)
       AND NOT (rp.permission = 'project.history' AND EXISTS (
         SELECT 1 FROM app.place_roles(app.acting_account()) r
          WHERE r.place_id = p AND app.role_has_permission(r.role_id, 'project.history'))))
$$;

-- As before, but a deleted project neither counts nor refuses anything for a task that is elsewhere too.
CREATE OR REPLACE FUNCTION app.count_hidden_projects(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN cardinality(p.ids) > 1 AND app.has_task_permission(t, 'project.view')
              THEN (SELECT count(*)::integer FROM unnest(p.ids) id
                     WHERE NOT app.has_place_permission(id, 'project.view') AND NOT app.is_private_place(id)
                       AND NOT app.is_place_trashed(id)) ELSE 0 END
    FROM (SELECT array_agg(tp.project_id) AS ids FROM app.task_project tp WHERE tp.task_id = t) p
$$;

CREATE OR REPLACE FUNCTION app.has_other_project(t uuid, p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.task_project
                  WHERE task_id = t AND project_id <> p AND NOT app.is_concealed(project_id)
                    AND NOT app.is_place_trashed(project_id))
$$;

CREATE OR REPLACE FUNCTION app.may_delete_task(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.edit') AND NOT EXISTS (
    SELECT 1 FROM app.task_project tp
    WHERE tp.task_id = t AND tp.grants AND NOT app.has_project_permission(tp.project_id, 'project.edit')
       AND NOT app.is_concealed(tp.project_id) AND NOT app.is_place_trashed(tp.project_id)
  )
$$;

CREATE OR REPLACE FUNCTION app.trashed_task_projects(ids uuid[]) RETURNS TABLE (project_id uuid, allowed boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.has_place_permission(p.id, 'project.view') THEN p.id END, app.may_share_tasks_of(p.id)
    FROM (SELECT DISTINCT tp.project_id AS id FROM app.task_project tp
           WHERE tp.task_id = ANY (ids) AND app.has_task_trash_permission(tp.task_id)
             AND NOT app.is_concealed(tp.project_id) AND NOT app.is_place_trashed(tp.project_id)) p
$$;

CREATE OR REPLACE FUNCTION app.task_requirements() RETURNS TABLE (task_id uuid, project_id uuid, field_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT tp.task_id, tp.project_id, b.definition_id
    FROM app.task_project tp
    JOIN app.project_field b ON b.project_id = tp.project_id AND b.target = 'task' AND b.required
    JOIN app.field_definition d ON d.id = b.definition_id AND NOT d.archived
   WHERE tp.grants AND tp.project_id <> ALL (ARRAY(SELECT x.place_id FROM app.trashed_place x))
$$;

-- As before, but a task that is away counts as little as a deleted one.
CREATE OR REPLACE FUNCTION app.count_hidden_dependencies(t uuid, blockers boolean) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_generic_plan
AS $$
  SELECT CASE WHEN cardinality(d.ids) > 0 AND app.has_task_permission(t, 'project.view')
              THEN (SELECT count(*)::integer FROM app.task o
                     WHERE o.id = ANY (d.ids)
                       AND NOT app.has_task_permission(o.id, 'project.view')
                       AND CASE WHEN app.is_concealed_task(o.id) THEN blockers
                                ELSE o.deleted_at IS NULL AND NOT app.is_task_away(o.id) END) ELSE 0 END
    FROM (SELECT CASE WHEN blockers
                 THEN ARRAY(SELECT blocker_id FROM app.task_dependency WHERE task_id = t)
                 ELSE ARRAY(SELECT task_id FROM app.task_dependency WHERE blocker_id = t) END AS ids) d
$$;

CREATE OR REPLACE FUNCTION app.count_hidden_subtasks(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN cardinality(c.ids) > 0 AND app.has_task_permission(t, 'project.view')
              THEN (SELECT count(*)::integer FROM unnest(c.ids) id
                     WHERE NOT app.has_task_permission(id, 'project.view') AND NOT app.is_concealed_task(id)
                       AND NOT app.is_task_away(id)) ELSE 0 END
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
           WHERE h.parent_id = t AND NOT app.is_concealed_task(c.id) AND NOT app.is_task_away(c.id)) o
$$;

CREATE OR REPLACE FUNCTION app.is_task_blocked(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM app.task_dependency d
      JOIN app.task b ON b.id = d.blocker_id
      JOIN app.task_status s ON s.id = b.status_id
     WHERE d.task_id = t AND s.category = 'open'
       AND (b.deleted_at IS NULL AND NOT app.is_task_away(b.id) OR app.is_concealed_task(b.id))
  ) THEN app.has_task_permission(t, 'project.view') ELSE false END
$$;

CREATE OR REPLACE FUNCTION app.has_task_parent(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.view') AND EXISTS (
    SELECT 1 FROM app.task_parent h JOIN app.task p ON p.id = h.parent_id
     WHERE h.task_id = t AND (p.deleted_at IS NULL AND NOT app.is_task_away(p.id) OR app.is_concealed_task(p.id))
  )
$$;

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
                                      AND NOT app.is_task_away(c.id)
  )
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = below.id AND tp.grants
              AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE
         ) THEN id END
    FROM below WHERE id <> root LIMIT most
$$;

-- What was deleted along with a task but lies in a deleted project stays in its trash.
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
       AND NOT app.is_concealed_task(c.id) AND NOT app.is_task_away(c.id)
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
                         AND NOT app.is_concealed_task(c.id)
                         AND NOT app.is_task_away(c.id))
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

CREATE OR REPLACE VIEW app.visible_task AS
  SELECT t.id, t.workspace_id, t.status_id, t.type_id, t.priority, t.assignee_id,
         t.deadline_date, t.deadline_at, t.milestone, t.created_at, t.updated_at,
         blocked.task_id IS NOT NULL AS blocked,
         claim.task_id IS NOT NULL AS claimed,
         parent.task_id IS NOT NULL AS has_parent,
         label.task_id IS NOT NULL AS has_label
    FROM app.task t
    -- As app.is_task_blocked: tasks that are concealed, deleted or away counted in the same way.
    LEFT JOIN (SELECT DISTINCT d.task_id
                 FROM app.task_dependency d
                 JOIN app.task b ON b.id = d.blocker_id
                 JOIN app.task_status s ON s.id = b.status_id
                WHERE s.category = 'open'
                  AND (b.deleted_at IS NULL AND EXISTS (
                      SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                       WHERE tp.task_id = b.id AND tp.grants
                         AND tp.project_id <> ALL (ARRAY(SELECT z.place_id FROM app.trashed_place z))
                         AND (pl.area_id IS NULL OR pl.id IN (SELECT app.places_with_permission('project.view'))))
                    OR EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = b.id)
                       AND NOT EXISTS (SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                                        WHERE tp.task_id = b.id
                                          AND (pl.area_id IS NULL
                                            OR pl.id IN (SELECT app.places_with_permission('project.view'))
                                            OR pl.id IN (SELECT app.deleted_places_in_view()))))
              ) blocked ON blocked.task_id = t.id
    LEFT JOIN app.task_claim claim
           ON claim.task_id = t.id
          AND app.claim_holds(claim.task_id, claim.created_by, claim.created_by_token, claim.expires_at)
    -- As app.has_task_parent.
    LEFT JOIN (SELECT DISTINCT h.task_id
                 FROM app.task_parent h
                 JOIN app.task p ON p.id = h.parent_id
                WHERE (p.deleted_at IS NULL AND EXISTS (
                    SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                     WHERE tp.task_id = p.id AND tp.grants
                       AND tp.project_id <> ALL (ARRAY(SELECT z.place_id FROM app.trashed_place z))
                       AND (pl.area_id IS NULL OR pl.id IN (SELECT app.places_with_permission('project.view'))))
                  OR EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = p.id)
                     AND NOT EXISTS (SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                                      WHERE tp.task_id = p.id
                                        AND (pl.area_id IS NULL
                                          OR pl.id IN (SELECT app.places_with_permission('project.view'))
                                          OR pl.id IN (SELECT app.deleted_places_in_view()))))
              ) parent ON parent.task_id = t.id
    LEFT JOIN (SELECT DISTINCT l.task_id FROM app.task_label l) label ON label.task_id = t.id
   WHERE t.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = t.id AND tp.grants
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE);

-- As before, but what is in a deleted place is not even hidden.
CREATE OR REPLACE FUNCTION app.sees_link_end(kind text, object uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE kind
    WHEN 'page' THEN (SELECT CASE WHEN p.deleted_at IS NULL AND NOT app.is_place_trashed(p.place_id)
                                    THEN app.has_place_permission(p.place_id, 'project.view')
                                  WHEN app.is_concealed(p.place_id) THEN false END
                        FROM app.page p WHERE p.id = object)
    WHEN 'task' THEN (SELECT CASE WHEN t.deleted_at IS NULL AND NOT app.is_task_away(t.id)
                                    THEN app.has_task_permission(t.id, 'project.view')
                                  WHEN app.is_concealed_task(t.id) THEN false END
                        FROM app.task t WHERE t.id = object)
    WHEN 'project' THEN (SELECT CASE WHEN NOT app.is_place_trashed(pr.id)
                                       THEN app.has_place_permission(pr.id, 'project.view')
                                     WHEN app.is_concealed(pr.id) THEN false END
                           FROM app.project pr WHERE pr.id = object)
  END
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
        AND NOT app.is_private_place(p.place_id) AND NOT app.is_place_trashed(p.place_id))
    + (SELECT count(DISTINCT a.task_id)
         FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.file_id IN (SELECT s.id FROM seen s)
          AND a.project_id NOT IN (SELECT v.id FROM visible v)
          AND NOT app.is_private_place(a.project_id) AND NOT app.is_place_trashed(a.project_id))
  )::integer
$$;

CREATE OR REPLACE FUNCTION app.count_hidden_base_links(kind text, object uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_link_end(kind, object) THEN (
    SELECT count(*)::integer FROM app.base_entry_link l
     WHERE (l.target_task_id = object OR l.target_project_id = object OR l.target_page_id = object)
       AND l.base_id NOT IN (SELECT app.places_with_permission('project.view'))
       AND NOT app.is_place_trashed(l.base_id)
  ) ELSE 0 END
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
     AND (t.deleted_at IS NULL AND NOT app.is_task_away(t.id) OR app.is_concealed_task(t.id))
  UNION ALL
  SELECT p.id, p.name, p.id IN (SELECT v.id FROM places v)
    FROM app.project p WHERE kind = 'project' AND p.id = ANY (ids) AND p.workspace_id = ws
     AND (NOT app.is_place_trashed(p.id) OR app.is_concealed(p.id))
  UNION ALL
  SELECT p.id, p.title, p.place_id IN (SELECT v.id FROM places v)
    FROM app.page p WHERE kind = 'page' AND p.id = ANY (ids) AND p.workspace_id = ws
     AND (p.deleted_at IS NULL AND p.place_id <> ALL (ARRAY(SELECT x.place_id FROM app.trashed_place x))
       OR app.is_concealed(p.place_id))
$$;

-- As before, but what uses a file in the own deleted project keeps it, like in every deleted place.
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
       AND app.is_concealed(pl.id));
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

-- As before, but an end in a deleted base has no link_id: nothing is found by it, so nothing is counted.
CREATE OR REPLACE FUNCTION app.base_link_ends(t uuid) RETURNS SETOF app.base_link_end
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.multiple, CASE WHEN NOT app.is_place_trashed(e.other_base_id) THEN e.link_id END,
         e.outgoing, e.other_kind, e.other_base_id, e.other_table_id, o.id, o.multiple,
         e.other_kind <> 'entry' OR app.has_place_permission(e.other_base_id, 'project.view'), b.archived_at IS NULL
    FROM (SELECT l.field_id, l.field_id AS link_id, true AS outgoing, l.target_kind AS other_kind,
                 l.target_base_id AS other_base_id, l.target_table_id AS other_table_id,
                 l.target_field_id AS other_field_id
            FROM app.base_link l WHERE l.table_id = t
          UNION ALL
          SELECT l.target_field_id, l.field_id, false, 'entry', l.base_id, l.table_id, l.field_id
            FROM app.base_link l WHERE l.target_table_id = t AND l.target_field_id IS NOT NULL) e
    JOIN app.base_field f ON f.id = e.field_id
    LEFT JOIN app.base b ON b.id = e.other_base_id
    LEFT JOIN app.base_field o ON o.id = e.other_field_id
   ORDER BY f.position, f.id
$$;

-- As before, but also for a link to a deleted base, whose entries come back with it.
CREATE OR REPLACE FUNCTION app.base_entries_with_several_links(field uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (SELECT count(*)::integer
            FROM (SELECT l.field_id AS link_id, true AS outgoing FROM app.base_link l WHERE l.field_id = f.id
                  UNION ALL
                  SELECT l.field_id, false FROM app.base_link l WHERE l.target_field_id = f.id) e
            JOIN app.base_entry b ON b.table_id = f.table_id
           WHERE (SELECT count(*) FROM (SELECT 1 FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) LIMIT 2) l) > 1)
    FROM app.base_field f
   WHERE f.id = field AND app.has_place_permission(f.base_id, 'project.manage')
$$;

-- As before, without the deleted ones.
CREATE OR REPLACE FUNCTION app.places_left_out(ws uuid)
  RETURNS TABLE (projects integer, teamspaces integer, bases integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (count(*) FILTER (WHERE p.kind = 'project'))::integer,
         (count(*) FILTER (WHERE p.kind = 'teamspace'))::integer,
         (count(*) FILTER (WHERE p.kind = 'base'))::integer
    FROM app.place p
   WHERE p.workspace_id = ws AND p.area_id IS NULL AND NOT app.is_place_trashed(p.id)
     AND (SELECT app.is_workspace_member(ws))
     AND (p.kind = 'base'
       OR p.id <> ALL (ARRAY(SELECT app.places_with_permission('project.view'))))
$$;

-- As before, but the webhooks of a deleted project rest instead of being paused, which only a person could
-- take back. What was not delivered yet goes out when the project comes back.
CREATE OR REPLACE FUNCTION app.next_webhook_delivery(w uuid, run uuid) RETURNS TABLE (delivery uuid, account uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  hook app.webhook;
BEGIN
  UPDATE app.webhook h SET busy_by = run, busy_until = now() + interval '30 seconds'
   WHERE h.id = w AND (h.busy_by = run OR h.busy_until IS NULL OR h.busy_until < now())
  RETURNING h.* INTO hook;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT app.may_run_webhook(hook.account_id, hook.project_id) THEN
    IF NOT app.is_place_trashed(hook.project_id) THEN
      PERFORM app.pause_webhook(w, 'access_lost');
    END IF;
    RETURN;
  END IF;
  RETURN QUERY
  SELECT d.id, hook.account_id FROM app.webhook_delivery d
   WHERE d.webhook_id = w AND d.status = 'pending' AND d.next_attempt_at <= now()
     AND (d.event = 'webhook.test'
       OR (hook.paused_at IS NULL AND (hook.retry_at IS NULL OR hook.retry_at <= now())))
   -- One that keeps failing must not hold up the others.
   ORDER BY d.attempts, d.seq LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION app.webhook_due_at(w uuid) RETURNS timestamptz
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT min(CASE WHEN d.event = 'webhook.test' THEN d.next_attempt_at
                  WHEN h.paused_at IS NULL THEN GREATEST(d.next_attempt_at, h.retry_at) END)
    FROM app.webhook h JOIN app.webhook_delivery d ON d.webhook_id = h.id AND d.status = 'pending'
   WHERE h.id = w AND NOT app.is_place_trashed(h.project_id)
$$;

CREATE OR REPLACE FUNCTION app.tend_webhooks() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.pause_webhook(l.id, 'access_lost')
     FROM (SELECT w.id FROM app.webhook w
            WHERE w.paused_at IS NULL AND NOT app.is_place_trashed(w.project_id)
              AND NOT app.may_run_webhook(w.account_id, w.project_id) ORDER BY w.id) l;
  UPDATE app.webhook_delivery d SET status = 'canceled', payload = NULL
    FROM app.webhook w
   WHERE w.id = d.webhook_id AND w.paused_at IS NOT NULL AND d.status = 'pending' AND d.event <> 'webhook.test';
  PERFORM app.schedule_webhook(p.webhook_id)
     FROM (SELECT DISTINCT d.webhook_id FROM app.webhook_delivery d WHERE d.status = 'pending') p;
END;
$$;

-- As before, but a share reaches nothing in a deleted place.
CREATE OR REPLACE FUNCTION app.account_shared_pages(account uuid, perm text)
  RETURNS TABLE (page_id uuid, place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  WITH RECURSIVE reached (id, place_id, workspace_id, subpages) AS (
    SELECT p.id, p.place_id, p.workspace_id, s.subpages
      FROM app.account_shares(account) s
      JOIN app.role_permission rp ON rp.role_id = s.role_id AND rp.permission = perm
      JOIN app.page p ON p.id = s.page_id
     WHERE perm IN ('project.view', 'project.comment', 'project.edit') AND p.deleted_at IS NULL
    UNION
    SELECT c.id, c.place_id, c.workspace_id, true
      FROM reached r JOIN app.page c ON c.parent_id = r.id
     WHERE r.subpages AND c.deleted_at IS NULL
  )
  SELECT DISTINCT r.id, r.place_id, r.workspace_id FROM reached r
   WHERE NOT app.is_place_trashed(r.place_id) AND (perm = 'project.view'
      OR (NOT EXISTS (SELECT 1 FROM app.project pr WHERE pr.id = r.place_id AND pr.archived_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM app.teamspace ts WHERE ts.id = r.place_id AND ts.archived_at IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM app.personal pe
           WHERE pe.id = app.private_area(r.place_id) AND NOT EXISTS (
             SELECT 1 FROM app.workspace_member wm
               JOIN app.role_permission u ON u.role_id = wm.role_id AND u.permission = 'personal.use'
              WHERE wm.workspace_id = pe.workspace_id AND wm.user_id = pe.owner_id))))
$$;
