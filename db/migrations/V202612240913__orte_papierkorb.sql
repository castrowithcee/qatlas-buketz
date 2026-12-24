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
-- Whether every project of the task is deleted, so that the task has gone with them.
CREATE FUNCTION app.is_task_away(t uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM app.task_project tp WHERE tp.task_id = t AND NOT EXISTS (
      SELECT 1 FROM app.trashed_place x WHERE x.place_id = tp.project_id))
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
  FOR elsewhere IN
    WITH inside AS MATERIALIZED (
      SELECT t.id, EXISTS (SELECT 1 FROM app.task_project o
                            WHERE o.task_id = t.id AND o.project_id <> p AND o.project_id <> ALL (trashed)) AS stays
        FROM app.task_project tp JOIN app.task t ON t.id = tp.task_id AND t.deleted_at IS NULL
       WHERE tp.project_id = p
    ), touched AS (
      SELECT i.id FROM inside i WHERE i.stays
      UNION
      SELECT d.blocker_id FROM inside i JOIN app.task_dependency d ON d.task_id = i.id WHERE NOT i.stays
      UNION
      SELECT d.task_id FROM inside i JOIN app.task_dependency d ON d.blocker_id = i.id WHERE NOT i.stays
      UNION
      SELECT h.parent_id FROM inside i JOIN app.task_parent h ON h.task_id = i.id WHERE NOT i.stays
      UNION
      SELECT h.task_id FROM inside i JOIN app.task_parent h ON h.parent_id = i.id WHERE NOT i.stays
    )
    SELECT o.project_id, array_agg(t.id ORDER BY t.id) AS ids, array_agg(t.version ORDER BY t.id) AS versions
      FROM touched c
      JOIN app.task t ON t.id = c.id AND t.deleted_at IS NULL
      JOIN app.task_project o ON o.task_id = t.id AND o.project_id <> p AND o.project_id <> ALL (trashed)
     GROUP BY o.project_id ORDER BY o.project_id
  LOOP
    PERFORM app.append_changes(target.workspace_id, elsewhere.project_id, 'task', 'upsert',
                               elsewhere.ids, elsewhere.versions);
  END LOOP;
END;
$$;

-- As before, but a deleted place does not keep its last manager: they could neither see nor hand it over.
-- When it comes back without one, the owners of the workspace manage it.
CREATE OR REPLACE FUNCTION app.place_has_other_manager(p uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_place_trashed(p) OR EXISTS (SELECT 1 FROM app.personal WHERE id = p) OR EXISTS (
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
                     WHERE NOT app.has_place_permission(id, 'project.view') AND NOT app.is_place_trashed(id)) ELSE 0 END
    FROM (SELECT array_agg(tp.project_id) AS ids FROM app.task_project tp WHERE tp.task_id = t) p
$$;

CREATE OR REPLACE FUNCTION app.has_other_project(t uuid, p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.task_project
                  WHERE task_id = t AND project_id <> p AND NOT app.is_place_trashed(project_id))
$$;

CREATE OR REPLACE FUNCTION app.may_delete_task(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.edit') AND NOT EXISTS (
    SELECT 1 FROM app.task_project tp
    WHERE tp.task_id = t AND NOT app.has_project_permission(tp.project_id, 'project.edit')
       AND NOT app.is_place_trashed(tp.project_id)
  )
$$;

CREATE OR REPLACE FUNCTION app.trashed_task_projects(ids uuid[]) RETURNS TABLE (project_id uuid, allowed boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.has_place_permission(p.id, 'project.view') THEN p.id END, app.may_share_tasks_of(p.id)
    FROM (SELECT DISTINCT tp.project_id AS id FROM app.task_project tp
           WHERE tp.task_id = ANY (ids) AND app.has_task_trash_permission(tp.task_id)
             AND NOT app.is_place_trashed(tp.project_id)) p
$$;

CREATE OR REPLACE FUNCTION app.task_requirements() RETURNS TABLE (task_id uuid, project_id uuid, field_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT tp.task_id, tp.project_id, b.definition_id
    FROM app.task_project tp
    JOIN app.project_field b ON b.project_id = tp.project_id AND b.target = 'task' AND b.required
    JOIN app.field_definition d ON d.id = b.definition_id AND NOT d.archived
   WHERE tp.project_id <> ALL (ARRAY(SELECT x.place_id FROM app.trashed_place x))
$$;

-- As before, but a task that is away counts as little as a deleted one.
CREATE OR REPLACE FUNCTION app.count_hidden_dependencies(t uuid, blockers boolean) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_generic_plan
AS $$
  SELECT CASE WHEN cardinality(d.ids) > 0 AND app.has_task_permission(t, 'project.view')
              THEN (SELECT count(*)::integer FROM app.task o
                     WHERE o.id = ANY (d.ids) AND o.deleted_at IS NULL AND NOT app.is_task_away(o.id)
                       AND NOT app.has_task_permission(o.id, 'project.view')) ELSE 0 END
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
                     WHERE NOT app.has_task_permission(id, 'project.view') AND NOT app.is_task_away(id)) ELSE 0 END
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
           WHERE h.parent_id = t AND NOT app.is_task_away(c.id)) o
$$;

CREATE OR REPLACE FUNCTION app.is_task_blocked(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM app.task_dependency d
      JOIN app.task b ON b.id = d.blocker_id
      JOIN app.task_status s ON s.id = b.status_id
     WHERE d.task_id = t AND s.category = 'open' AND b.deleted_at IS NULL AND NOT app.is_task_away(b.id)
  ) THEN app.has_task_permission(t, 'project.view') ELSE false END
$$;

CREATE OR REPLACE FUNCTION app.has_task_parent(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.view') AND EXISTS (
    SELECT 1 FROM app.task_parent h JOIN app.task p ON p.id = h.parent_id
     WHERE h.task_id = t AND p.deleted_at IS NULL AND NOT app.is_task_away(p.id)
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
      JOIN app.task c ON c.id = h.task_id AND c.deleted_at IS NULL AND NOT app.is_task_away(c.id)
  )
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = below.id
              AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE
         ) THEN id END
    FROM below WHERE id <> root LIMIT most
$$;

CREATE OR REPLACE VIEW app.visible_task AS
  SELECT t.id, t.workspace_id, t.status_id, t.type_id, t.priority, t.assignee_id,
         t.deadline_date, t.deadline_at, t.milestone, t.created_at, t.updated_at,
         blocked.task_id IS NOT NULL AS blocked,
         claim.task_id IS NOT NULL AS claimed,
         parent.task_id IS NOT NULL AS has_parent,
         label.task_id IS NOT NULL AS has_label
    FROM app.task t
    -- As app.is_task_blocked, tasks that are hidden, deleted or away counted in the same way.
    LEFT JOIN (SELECT DISTINCT d.task_id
                 FROM app.task_dependency d
                 JOIN app.task b ON b.id = d.blocker_id
                 JOIN app.task_status s ON s.id = b.status_id
                WHERE s.category = 'open' AND b.deleted_at IS NULL
                  AND EXISTS (SELECT 1 FROM app.task_project tp
                               WHERE tp.task_id = b.id
                                 AND tp.project_id <> ALL (ARRAY(SELECT x.place_id FROM app.trashed_place x)))
              ) blocked ON blocked.task_id = t.id
    LEFT JOIN app.task_claim claim
           ON claim.task_id = t.id
          AND app.claim_holds(claim.task_id, claim.created_by, claim.created_by_token, claim.expires_at)
    -- As app.has_task_parent.
    LEFT JOIN (SELECT DISTINCT h.task_id
                 FROM app.task_parent h
                 JOIN app.task p ON p.id = h.parent_id
                WHERE p.deleted_at IS NULL
                  AND EXISTS (SELECT 1 FROM app.task_project tp
                               WHERE tp.task_id = p.id
                                 AND tp.project_id <> ALL (ARRAY(SELECT x.place_id FROM app.trashed_place x)))
              ) parent ON parent.task_id = t.id
    LEFT JOIN (SELECT DISTINCT l.task_id FROM app.task_label l) label ON label.task_id = t.id
   WHERE t.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = t.id
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE);

-- As before, but what is in a deleted place is not even hidden.
CREATE OR REPLACE FUNCTION app.sees_link_end(kind text, object uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE kind
    WHEN 'page' THEN (SELECT CASE WHEN p.deleted_at IS NULL THEN v.sees
                                  WHEN NOT v.sees AND EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = p.place_id)
                                    THEN false END
                        FROM app.page p
                       CROSS JOIN LATERAL (SELECT app.has_place_permission(p.place_id, 'project.view') AS sees) v
                       WHERE p.id = object AND NOT app.is_place_trashed(p.place_id))
    WHEN 'task' THEN (SELECT app.has_task_permission(t.id, 'project.view')
                        FROM app.task t
                       WHERE t.id = object AND t.deleted_at IS NULL AND NOT app.is_task_away(t.id))
    WHEN 'project' THEN (SELECT app.has_place_permission(pr.id, 'project.view')
                           FROM app.project pr WHERE pr.id = object AND NOT app.is_place_trashed(pr.id))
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
        AND p.place_id NOT IN (SELECT v.id FROM visible v) AND NOT app.is_place_trashed(p.place_id)
        AND NOT EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = p.place_id))
    + (SELECT count(DISTINCT a.task_id)
         FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.file_id IN (SELECT s.id FROM seen s)
          AND a.project_id NOT IN (SELECT v.id FROM visible v) AND NOT app.is_place_trashed(a.project_id))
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
                                 WHERE tp.task_id = t.id AND tp.project_id IN (SELECT v.id FROM places v))
    FROM app.task t WHERE kind = 'task' AND t.id = ANY (ids) AND t.workspace_id = ws AND t.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = t.id
                    AND tp.project_id <> ALL (ARRAY(SELECT x.place_id FROM app.trashed_place x)))
  UNION ALL
  SELECT p.id, p.name, p.id IN (SELECT v.id FROM places v)
    FROM app.project p WHERE kind = 'project' AND p.id = ANY (ids) AND p.workspace_id = ws
     AND NOT app.is_place_trashed(p.id)
  UNION ALL
  SELECT p.id, p.title, p.place_id IN (SELECT v.id FROM places v)
    FROM app.page p WHERE kind = 'page' AND p.id = ANY (ids) AND p.workspace_id = ws
     AND (p.deleted_at IS NULL
       OR p.place_id NOT IN (SELECT v.id FROM places v)
          AND EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = p.place_id))
     AND p.place_id <> ALL (ARRAY(SELECT x.place_id FROM app.trashed_place x))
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
   WHERE p.workspace_id = ws AND NOT app.is_place_trashed(p.id)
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
