-- Whoever gives a project other lists can say what each status and type of its tasks becomes, and see it beforehand.

-- As before, and mapping names a new one by the old one, both as text, or null for no type. It only counts where it is
-- an entry of the new list, and for a status one of the same category, or that of the checkbox for a discarded one.
-- Whatever it does not name follows the rule. The former version of the app calls these functions without it.
DROP FUNCTION app.fit_tasks_to_lists(uuid[]);
CREATE FUNCTION app.fit_tasks_to_lists(tasks uuid[], mapping jsonb DEFAULT '{}') RETURNS SETOF uuid
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = 'force_custom_plan'
AS $$
  WITH fitting AS (
    SELECT t.id, t.status_id AS old_status, t.type_id AS old_type,
           COALESCE(
             (SELECT x.id FROM app.task_status x
               WHERE x.id = (mapping ->> s.id::text)::uuid AND x.list_id = p.status_list_id
                 AND (x.category = s.category OR x.is_default_done AND s.category = 'discarded')),
             CASE WHEN s.list_id = p.status_list_id THEN s.id END,
             (SELECT x.id FROM app.task_status x
               WHERE x.list_id = p.status_list_id AND x.active AND x.category = s.category
               ORDER BY x.name <> s.name, x.position, x.id LIMIT 1),
             (SELECT x.id FROM app.task_status x
               WHERE x.list_id = p.status_list_id AND x.is_default_done AND s.category = 'discarded')) AS new_status,
           CASE WHEN mapping ? y.id::text THEN
             (SELECT x.id FROM app.task_type x
               WHERE x.id = (mapping ->> y.id::text)::uuid AND x.list_id = p.type_list_id)
                WHEN y.list_id = p.type_list_id THEN y.id
           ELSE
             (SELECT x.id FROM app.task_type x
               WHERE x.list_id = p.type_list_id AND x.active AND x.name = y.name
               ORDER BY x.position, x.id LIMIT 1) END AS new_type
      FROM app.task_homes(tasks) h
      JOIN app.project p ON p.id = h.project_id
     -- OFFSET 0: each by its id. Joined, every task could be compared with every other one, as few are expected here.
     CROSS JOIN LATERAL (
       SELECT x.id, x.status_id, x.type_id FROM app.task x WHERE x.id = h.task_id OFFSET 0) t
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

-- As before, with the mapping.
DROP FUNCTION app.switch_entry_lists(uuid, uuid, uuid);
CREATE FUNCTION app.switch_entry_lists(p uuid, statuses uuid, types uuid, mapping jsonb DEFAULT '{}') RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  webhooks CONSTANT text := COALESCE(current_setting('buketz.webhooks', true), '');
  changed  uuid[];
BEGIN
  PERFORM app.hold_tasks_in(ARRAY[p]);
  UPDATE app.project j
     SET status_list_id = COALESCE(statuses, j.status_list_id), type_list_id = COALESCE(types, j.type_list_id)
   WHERE j.id = p;
  PERFORM set_config('buketz.webhooks', 'off', true);
  changed := ARRAY(SELECT app.fit_tasks_to_lists(app.tasks_at_home(p), mapping));
  PERFORM set_config('buketz.webhooks', webhooks, true);
  RETURN changed;
END;
$$;

DROP FUNCTION app.use_entry_lists(uuid, uuid, uuid);
CREATE FUNCTION app.use_entry_lists(p uuid, statuses uuid, types uuid, mapping jsonb DEFAULT '{}') RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.has_project_permission(p, 'project.manage') OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to manage the project' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_project_lists(ARRAY[p]);
  -- The keys of app.project keep out the lists of another project or workspace.
  RETURN app.switch_entry_lists(p, statuses, types, mapping);
END;
$$;

-- How many of the tasks that the lists of the project apply to have each status and type, also those in the trash and
-- those that the acting account does not see: another list changes all of them. Nothing for who does not manage it.
CREATE FUNCTION app.count_listed_tasks(p uuid) RETURNS TABLE (entry_id uuid, tasks integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = 'force_custom_plan'
AS $$
  SELECT e.id, count(*)::integer
    FROM unnest(CASE WHEN app.has_project_permission(p, 'project.manage') THEN app.tasks_at_home(p) END) h (id)
   -- OFFSET 0: each by its id, as in app.fit_tasks_to_lists.
   CROSS JOIN LATERAL (
     SELECT x.status_id, x.type_id FROM app.task x WHERE x.id = h.id OFFSET 0) t
   CROSS JOIN LATERAL (VALUES (t.status_id), (t.type_id)) e (id)
   WHERE e.id IS NOT NULL
   GROUP BY e.id
$$;

REVOKE EXECUTE ON FUNCTION
  app.fit_tasks_to_lists(uuid[], jsonb), app.switch_entry_lists(uuid, uuid, uuid, jsonb),
  app.use_entry_lists(uuid, uuid, uuid, jsonb), app.count_listed_tasks(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.use_entry_lists(uuid, uuid, uuid, jsonb), app.count_listed_tasks(uuid) TO buketz_app;
