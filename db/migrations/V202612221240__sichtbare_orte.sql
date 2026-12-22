-- Reading asks for the places of the acting account as a set, once per query, instead of calling a
-- function per row. Writing and the question about a single place keep the call per row.

-- One row when the acting token includes the place p in the workspace ws, none otherwise and without
-- a token. No definer and no search_path, here and in app.account_places, which lets the planner
-- put the bodies into the functions below. Hence internal and not callable by the runtime role.
CREATE FUNCTION app.acting_token_covers(p uuid, ws uuid) RETURNS SETOF boolean
  LANGUAGE sql STABLE ROWS 1 AS $$
  SELECT true FROM app.api_token t
   WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
     AND t.revoked_at IS NULL
     AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR p = ANY (t.project_ids))
$$;

-- The one rule for rights in a place, as before: a role there that holds the permission, and a
-- membership in the owning workspace. IS TRUE keeps the conditions lookups in small sets instead of
-- joins, which is what an account in thousands of places needs.
CREATE FUNCTION app.account_places(account uuid, perm text)
  RETURNS TABLE (place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pm.place_id, pm.workspace_id FROM app.place_member pm
   WHERE pm.user_id = account
     AND (pm.workspace_id IN (
           SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account)) IS TRUE
     AND (pm.role_id IN (
           SELECT r.id FROM app.role r JOIN app.role_permission rp ON rp.role_id = r.id
            WHERE r.level = 'project' AND rp.permission = perm)) IS TRUE
$$;
CREATE INDEX place_member_account_idx ON app.place_member (user_id)
  INCLUDE (place_id, workspace_id, role_id);
DROP INDEX app.place_member_user_id_idx;
REVOKE EXECUTE ON FUNCTION app.acting_token_covers(uuid, uuid), app.account_places(uuid, text)
  FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.token_covers_place(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM (SELECT p AS id) x LEFT JOIN app.place pl ON pl.id = x.id,
                  app.acting_token_covers(x.id, pl.workspace_id))
$$;

CREATE OR REPLACE FUNCTION app.account_has_place_permission(account uuid, p uuid, perm text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.account_places(account, perm) a WHERE a.place_id = p)
$$;

-- The next two answer the same question, for one place and for all.
CREATE OR REPLACE FUNCTION app.has_place_permission(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places(app.acting_account(), perm) a
     WHERE a.place_id = p
       AND ((SELECT app.acting_token()) IS NULL
         OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id))))
$$;

-- The estimates are low on purpose: the planner charges them to every row of a subselect that asks
-- for the set, although it is built once.
CREATE FUNCTION app.places_with_permission(perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.place_id FROM app.account_places(app.acting_account(), perm) a
   WHERE (SELECT app.acting_token()) IS NULL
      OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id))
$$;

-- As before, without the detour over app.has_task_project_permission: every definer function that
-- calls another one costs, and lists ask this one several times per task.
CREATE OR REPLACE FUNCTION app.has_task_permission(t uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = t AND app.has_place_permission(tp.project_id, perm))
     AND NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NOT NULL)
$$;

-- With the answers they had. A list asks them for every task, so they look at the permission only
-- when there is something to hide, and the second one does not plan anew at every call.
CREATE OR REPLACE FUNCTION app.is_task_blocked(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM app.task_dependency d
      JOIN app.task b ON b.id = d.blocker_id
      JOIN app.task_status s ON s.id = b.status_id
     WHERE d.task_id = t AND s.category = 'open' AND b.deleted_at IS NULL
  ) THEN app.has_task_permission(t, 'project.view') ELSE false END
$$;
CREATE OR REPLACE FUNCTION app.count_hidden_dependencies(t uuid, blockers boolean) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_generic_plan
AS $$
  SELECT CASE WHEN cardinality(d.ids) > 0 AND app.has_task_permission(t, 'project.view')
              THEN (SELECT count(*)::integer FROM app.task o
                     WHERE o.id = ANY (d.ids) AND o.deleted_at IS NULL
                       AND NOT app.has_task_permission(o.id, 'project.view')) ELSE 0 END
    FROM (SELECT CASE WHEN blockers
                 THEN ARRAY(SELECT blocker_id FROM app.task_dependency WHERE task_id = t)
                 ELSE ARRAY(SELECT task_id FROM app.task_dependency WHERE blocker_id = t) END AS ids) d
$$;
-- A single project is either visible or the only way to the task.
CREATE OR REPLACE FUNCTION app.count_hidden_projects(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN cardinality(p.ids) > 1 AND app.has_task_permission(t, 'project.view')
              THEN (SELECT count(*)::integer FROM unnest(p.ids) id
                     WHERE NOT app.has_place_permission(id, 'project.view')) ELSE 0 END
    FROM (SELECT array_agg(tp.project_id) AS ids FROM app.task_project tp WHERE tp.task_id = t) p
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
           WHERE h.parent_id = t) o
$$;
CREATE OR REPLACE FUNCTION app.count_hidden_subtasks(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN cardinality(c.ids) > 0 AND app.has_task_permission(t, 'project.view')
              THEN (SELECT count(*)::integer FROM unnest(c.ids) id
                     WHERE NOT app.has_task_permission(id, 'project.view')) ELSE 0 END
    FROM (SELECT ARRAY(SELECT x.id FROM app.task_parent h
                         JOIN app.task x ON x.id = h.task_id AND x.deleted_at IS NULL
                        WHERE h.parent_id = t) AS ids) c
$$;

-- As before, with the set for the tasks below root, which can be many.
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
      JOIN app.task c ON c.id = h.task_id AND c.deleted_at IS NULL
  )
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = below.id
              AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE
         ) THEN id END
    FROM below WHERE id <> root LIMIT most
$$;

-- For the policy of app.task_project, which app.task asks in turn. Tells nothing to an account.
CREATE FUNCTION app.is_expired_for_worker(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_account() IS NULL AND EXISTS (
    SELECT 1 FROM app.task x WHERE x.id = t AND app.trash_until(x.deleted_at) <= now())
$$;

-- What belongs to a place. A scalar subselect is evaluated once per query, a bare call per row.

ALTER POLICY place_select ON app.place
  USING (id IN (SELECT app.places_with_permission('project.view')));
ALTER POLICY place_member_select ON app.place_member
  USING (place_id IN (SELECT app.places_with_permission('project.view')));
ALTER POLICY project_select ON app.project
  USING (id IN (SELECT app.places_with_permission('project.view')));
ALTER POLICY project_field_select ON app.project_field
  USING (project_id IN (SELECT app.places_with_permission('project.view')));
ALTER POLICY project_section_select ON app.project_section
  USING (project_id IN (SELECT app.places_with_permission('project.view')));
ALTER POLICY field_definition_select ON app.field_definition
  USING (CASE WHEN project_id IS NULL THEN app.is_workspace_member(workspace_id)
              ELSE project_id IN (SELECT app.places_with_permission('project.view')) END);
DROP FUNCTION app.can_see_field(uuid, uuid);

ALTER POLICY document_select ON app.document
  USING (project_id IN (SELECT app.places_with_permission('project.view')));
ALTER POLICY document_version_select ON app.document_version
  USING (EXISTS (
    SELECT 1 FROM app.document d
     WHERE d.id = document_id
       AND (d.version = number
         OR d.project_id IN (SELECT app.places_with_permission('project.edit')))));

ALTER POLICY change_select ON app.change
  USING (
    CASE
      WHEN kind = 'access_lost' THEN
        account_id = (SELECT app.acting_account())
        AND CASE WHEN project_id IS NULL THEN app.token_reaches_workspace(workspace_id)
                 ELSE app.token_covers_project(project_id) END
      WHEN account_id <> (SELECT app.acting_account()) THEN false
      WHEN project_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
      WHEN object_type = 'workspace_member' AND object_id <> (SELECT app.acting_account()) THEN
        app.has_workspace_permission(workspace_id, 'members.manage')
      ELSE app.is_workspace_member(workspace_id)
    END);

-- What belongs to a task. The subselects are subject to the policies of their tables: an assignment
-- is visible with project.view in its place, a task with a visible assignment, and a part of a task
-- together with it, but not while the task is in the trash. Every role that holds another
-- permission in a place holds project.view as well.

ALTER POLICY task_project_select ON app.task_project
  USING (project_id IN (SELECT app.places_with_permission('project.view')));
ALTER POLICY task_project_expired_select ON app.task_project
  USING ((SELECT app.acting_account()) IS NULL AND app.is_expired_for_worker(task_id));

-- When a statement deletes or restores the task, its new row has to pass one of these policies too.
-- The functions judge the row as it was before, so that an editor may write what is hidden after.
-- OFFSET 0 keeps the lookup per task. Otherwise the planner prefers to collect all visible tasks
-- of the instance first, even for a query that ends after a few.
ALTER POLICY task_select ON app.task
  USING (CASE WHEN deleted_at IS NULL
              THEN EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = task.id OFFSET 0)
              ELSE app.has_task_permission(id, 'project.view') END);
ALTER POLICY task_trash_select ON app.task
  USING ((SELECT COALESCE(current_setting('buketz.task_trash', true), '') = 'on')
         AND CASE WHEN deleted_at IS NULL THEN app.has_task_trash_permission(id)
                  ELSE app.trash_until(deleted_at) > now() AND EXISTS (
                    SELECT 1 FROM app.task_project tp
                     WHERE tp.task_id = task.id
                       AND (tp.project_id IN (SELECT app.places_with_permission('project.edit'))) IS TRUE
                     OFFSET 0) END);
ALTER POLICY task_expired_select ON app.task
  USING ((SELECT app.acting_account()) IS NULL AND app.trash_until(deleted_at) <= now());

ALTER POLICY task_label_select ON app.task_label
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL));
ALTER POLICY task_claim_select ON app.task_claim
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL));
ALTER POLICY task_comment_select ON app.task_comment
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL));
ALTER POLICY task_dependency_select ON app.task_dependency
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = blocker_id AND t.deleted_at IS NULL));
ALTER POLICY task_parent_select ON app.task_parent
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = parent_id AND t.deleted_at IS NULL));
ALTER POLICY field_value_select ON app.field_value
  USING (CASE WHEN task_id IS NOT NULL
              THEN EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
              ELSE project_id IN (SELECT app.places_with_permission('project.view')) END);

ALTER POLICY task_history_select ON app.task_history
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_history.task_id
              AND (tp.project_id IN (SELECT app.places_with_permission('project.history'))) IS TRUE));
ALTER POLICY task_version_select ON app.task_version
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_version.task_id
              AND (tp.project_id IN (SELECT app.places_with_permission('project.history'))) IS TRUE));

-- The order in which the next task to work on is chosen (src/lib/agent-work/next.ts). The status at
-- the end skips done tasks within the index.
CREATE INDEX task_next_idx ON app.task (
  priority DESC, (COALESCE(deadline_at, (deadline_date + 1)::timestamp AT TIME ZONE 'UTC')),
  created_at, id, status_id
) WHERE deleted_at IS NULL;
