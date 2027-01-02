-- Which lists apply to a task. In a migration of its own, so that the tables are never locked all at once.

-- The project whose lists apply to a task: where it was created as long as it is there, otherwise the one it has been
-- in for longest. One in the trash still counts. Without a word on who asks, so only for functions that judge that.
CREATE FUNCTION app.task_homes(tasks uuid[]) RETURNS TABLE (task_id uuid, project_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT ON (tp.task_id) tp.task_id, tp.project_id
    FROM app.task_project tp
    LEFT JOIN app.task_number n ON n.task_id = tp.task_id AND n.project_id = tp.project_id AND n.is_origin
   WHERE tp.task_id = ANY (tasks)
   ORDER BY tp.task_id, n.task_id IS NULL, tp.created_at, tp.project_id
$$;

-- The lists that apply to these tasks, also where the acting account does not see their project, which stays untold.
-- No row for a task it does not see. Answers for a new task as soon as its projects are stored, before the task is.
CREATE FUNCTION app.task_lists(tasks uuid[]) RETURNS TABLE (task_id uuid, status_list_id uuid, type_list_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT h.task_id, p.status_list_id, p.type_list_id
    FROM app.task_homes(tasks) h
    JOIN app.project p ON p.id = h.project_id
    LEFT JOIN app.task t ON t.id = h.task_id
   WHERE CASE WHEN t.deleted_at IS NULL
              THEN h.task_id IN (
                SELECT tp.task_id FROM app.task_project tp
                 WHERE tp.task_id = ANY (tasks) AND tp.grants
                   AND tp.project_id IN (SELECT app.places_with_permission('project.view')))
              ELSE app.has_task_trash_permission(h.task_id) END
$$;

-- Whether the acting account may know what is in an own list of the project: it sees the project, or a task that the
-- list applies to.
CREATE FUNCTION app.sees_lists_of(project uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_place_permission(project, 'project.view') OR EXISTS (
    SELECT 1 FROM app.task_project home
      JOIN app.task_project seen ON seen.task_id = home.task_id AND seen.grants
     WHERE home.project_id = project
       AND seen.project_id IN (SELECT app.places_with_permission('project.view'))
       AND EXISTS (SELECT 1 FROM app.task_homes(ARRAY[home.task_id]) h WHERE h.project_id = project))
$$;
CREATE FUNCTION app.sees_status_list(list uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT l.project_id IS NULL OR app.sees_lists_of(l.project_id) FROM app.status_list l WHERE l.id = list $$;
CREATE FUNCTION app.sees_type_list(list uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT l.project_id IS NULL OR app.sees_lists_of(l.project_id) FROM app.type_list l WHERE l.id = list $$;

ALTER POLICY task_status_select ON app.task_status
  USING (app.is_workspace_member(workspace_id) AND app.sees_status_list(list_id));
ALTER POLICY task_status_insert ON app.task_status
  WITH CHECK (EXISTS (SELECT 1 FROM app.status_list l
                       WHERE l.id = task_status.list_id AND app.can_manage_field(l.workspace_id, l.project_id)));
ALTER POLICY task_status_update ON app.task_status
  USING (EXISTS (SELECT 1 FROM app.status_list l
                  WHERE l.id = task_status.list_id AND app.can_manage_field(l.workspace_id, l.project_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM app.status_list l
                       WHERE l.id = task_status.list_id AND app.can_manage_field(l.workspace_id, l.project_id)));
ALTER POLICY task_type_select ON app.task_type
  USING (app.is_workspace_member(workspace_id) AND app.sees_type_list(list_id));
ALTER POLICY task_type_insert ON app.task_type
  WITH CHECK (EXISTS (SELECT 1 FROM app.type_list l
                       WHERE l.id = task_type.list_id AND app.can_manage_field(l.workspace_id, l.project_id)));
ALTER POLICY task_type_update ON app.task_type
  USING (EXISTS (SELECT 1 FROM app.type_list l
                  WHERE l.id = task_type.list_id AND app.can_manage_field(l.workspace_id, l.project_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM app.type_list l
                       WHERE l.id = task_type.list_id AND app.can_manage_field(l.workspace_id, l.project_id)));

-- ------------------------------------------------------------------------------------- deletion for good

-- Gives tasks that have another project now a status and a type of the lists there, and returns those that changed: the
-- status of the same name and category, otherwise the first of the category, and the type of the same name or none.
-- What fits stays. A list without a discarded status takes such a task as done. The caller holds the tasks.
CREATE FUNCTION app.fit_tasks_to_lists(tasks uuid[]) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH fitting AS (
    SELECT t.id, t.status_id AS old_status, t.type_id AS old_type,
           CASE WHEN s.list_id = p.status_list_id THEN s.id ELSE COALESCE(
             (SELECT x.id FROM app.task_status x
               WHERE x.list_id = p.status_list_id AND x.active AND x.category = s.category
               ORDER BY x.name <> s.name, x.position, x.id LIMIT 1),
             (SELECT x.id FROM app.task_status x
               WHERE x.list_id = p.status_list_id AND x.is_default_done AND s.category = 'discarded'))
           END AS new_status,
           CASE WHEN y.list_id = p.type_list_id THEN y.id ELSE
             (SELECT x.id FROM app.task_type x
               WHERE x.list_id = p.type_list_id AND x.active AND x.name = y.name
               ORDER BY x.position, x.id LIMIT 1) END AS new_type
      FROM app.task_homes(tasks) h
      JOIN app.project p ON p.id = h.project_id
      JOIN app.task t ON t.id = h.task_id
      JOIN app.task_status s ON s.id = t.status_id
      LEFT JOIN app.task_type y ON y.id = t.type_id
  ), changed AS (
    UPDATE app.task t SET status_id = f.new_status, type_id = f.new_type
      FROM fitting f
     WHERE t.id = f.id AND (f.old_status, f.old_type) IS DISTINCT FROM (f.new_status, f.new_type)
    RETURNING t.id, t.workspace_id, f.old_status, f.new_status, f.old_type, f.new_type
  ), told AS (
    INSERT INTO app.task_history (task_id, workspace_id, field, old_value, new_value)
    SELECT c.id, c.workspace_id, e.field, to_jsonb(e.old), to_jsonb(e.new)
      FROM changed c
     CROSS JOIN LATERAL (VALUES (1, 'status', c.old_status, c.new_status),
                                (2, 'type', c.old_type, c.new_type)) AS e (number, field, old, new)
     WHERE e.old IS DISTINCT FROM e.new
     ORDER BY c.id, e.number
  )
  SELECT c.id FROM changed c
$$;

REVOKE EXECUTE ON FUNCTION app.task_homes(uuid[]), app.sees_lists_of(uuid), app.fit_tasks_to_lists(uuid[]) FROM PUBLIC;

-- As before, and a task that goes on in another project takes over the lists there.
CREATE OR REPLACE FUNCTION app.purge_place_content(p uuid, ws uuid, deleted_by uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  batch uuid[];
  shown uuid[];
  assignee record;
  released uuid[] := '{}';
BEGIN
  batch := ARRAY(SELECT tp.task_id FROM app.task_project tp WHERE tp.project_id = p LIMIT most);
  IF cardinality(batch) > 0 THEN
    -- Another project of a task may be deleted for good, or lose the task, at the same time: the last
    -- one takes the task along.
    PERFORM 1 FROM app.task t WHERE t.id = ANY (batch) ORDER BY t.id FOR UPDATE;
    DELETE FROM app.task t
     WHERE t.id = ANY (batch) AND NOT EXISTS (
       SELECT 1 FROM app.task_project o WHERE o.task_id = t.id AND o.project_id <> p);
    shown := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp
                    WHERE tp.task_id = ANY (batch) AND NOT tp.grants);
    -- As if whoever deleted the project took the tasks out of it: where it was the last one of the team, those in
    -- personal areas that this person does not see end with it, see app.set_task_grants.
    PERFORM set_config('buketz.acting_account', COALESCE(deleted_by::text, ''), true);
    DELETE FROM app.task_project tp WHERE tp.project_id = p AND tp.task_id = ANY (batch);
    PERFORM set_config('buketz.acting_account', '', true);
    DELETE FROM app.task t
     WHERE t.id = ANY (batch) AND NOT EXISTS (SELECT 1 FROM app.task_project o WHERE o.task_id = t.id);
    released := ARRAY(SELECT app.fit_tasks_to_lists(batch));

    -- Nobody holds a task that they can edit nowhere any more.
    FOR assignee IN
      SELECT t.assignee_id AS id, array_agg(t.id ORDER BY t.id) AS tasks FROM app.task t
       WHERE t.id = ANY (batch) AND t.assignee_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM app.account_places_with_trash(t.assignee_id, 'project.edit') a
           JOIN app.task_project tp ON tp.project_id = a.place_id WHERE tp.task_id = t.id AND tp.grants)
       GROUP BY t.assignee_id ORDER BY t.assignee_id
    LOOP
      PERFORM app.release_tasks(assignee.id, assignee.tasks);
      released := released || assignee.tasks;
    END LOOP;
    released := released || ARRAY(SELECT app.release_task_agents(batch));
    PERFORM set_config('buketz.released_tasks', '', true);
    -- In a personal area alone now, so they are back there, and what they block or are part of notices it.
    shown := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp
                    WHERE tp.task_id = ANY (shown) AND tp.grants AND app.is_private_place(tp.project_id));
    PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
       FROM (SELECT x.id, x.version FROM app.task x
              WHERE x.deleted_at IS NULL AND x.id IN (
                SELECT unnest(released || shown)
                UNION SELECT blocker_id FROM app.task_dependency WHERE task_id = ANY (shown)
                UNION SELECT task_id FROM app.task_dependency WHERE blocker_id = ANY (shown)
                UNION SELECT parent_id FROM app.task_parent WHERE task_id = ANY (shown)
                UNION SELECT task_id FROM app.task_parent WHERE parent_id = ANY (shown))
              ORDER BY x.id) t;
    RETURN true;
  END IF;

  IF EXISTS (SELECT 1 FROM app.page g WHERE g.place_id = p) THEN
    PERFORM app.lock_page_tree(ws);
    -- Those without a page below, so that every call finds some.
    batch := ARRAY(
      SELECT l.id FROM app.page l
       WHERE l.place_id = p AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = l.id)
         AND NOT EXISTS (SELECT 1 FROM app.page_editor e WHERE e.page_id = l.id)
         AND NOT EXISTS (SELECT 1 FROM app.page_share s WHERE s.page_id = l.id)
       LIMIT most);
    IF cardinality(batch) = 0 THEN
      batch := ARRAY(
        SELECT l.id FROM app.page l
         WHERE l.place_id = p AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = l.id)
         LIMIT 1);
    END IF;
    DELETE FROM app.page g WHERE g.id = ANY (batch);
    RETURN true;
  END IF;

  batch := ARRAY(SELECT c.id FROM app.chat_channel c WHERE c.place_id = p);
  IF cardinality(batch) > 0 THEN
    -- Messages are many and small.
    IF NOT app.purge_rows(ARRAY[['chat_message', 'x.channel_id = ANY ($1)']], batch, most * 20) THEN
      DELETE FROM app.chat_channel c WHERE c.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  DELETE FROM app.board b WHERE b.id IN (SELECT x.id FROM app.board x WHERE x.place_id = p LIMIT most);
  IF FOUND THEN
    RETURN true;
  END IF;

  batch := ARRAY(SELECT f.id FROM app.file f WHERE f.place_id = p LIMIT most);
  IF cardinality(batch) > 0 THEN
    PERFORM 1 FROM app.file f WHERE f.id = ANY (batch) ORDER BY f.id FOR UPDATE;
    DELETE FROM app.file f WHERE f.id = ANY (batch);
    RETURN true;
  END IF;

  DELETE FROM app.base_entry_with_trash b
   WHERE b.id IN (SELECT e.id FROM app.base_entry_with_trash e WHERE e.base_id = p LIMIT most);
  IF FOUND THEN
    RETURN true;
  END IF;

  -- Pages that have left the project still have values of its own fields, which end with it.
  batch := ARRAY(
    SELECT DISTINCT v.page_id FROM app.field_value v JOIN app.field_definition d ON d.id = v.definition_id
     WHERE d.project_id = p AND v.page_id IS NOT NULL LIMIT most);
  IF cardinality(batch) > 0 THEN
    PERFORM app.lock_page_tree(ws);
    PERFORM 1 FROM app.page g WHERE g.id = ANY (batch) ORDER BY g.id FOR UPDATE;
    DELETE FROM app.field_value v USING app.field_definition d
     WHERE v.page_id = ANY (batch) AND d.id = v.definition_id AND d.project_id = p;
    PERFORM app.record_page_entries(batch);
    RETURN true;
  END IF;

  -- What only a project in a personal area knew of a task of the team, see app.is_hidden_value.
  DELETE FROM app.field_value v WHERE v.private_in IS NOT NULL AND v.private_in = ARRAY[p];
  UPDATE app.field_value v SET private_in = array_remove(v.private_in, p)
   WHERE v.private_in IS NOT NULL AND p = ANY (v.private_in);
  RETURN false;
END;
$$;
