-- Statuses and types across lists: what stands for one of them in another list, for rules, which name entries of the
-- lists of their project while a task may have others. The same rule as in app.fit_tasks_to_lists, which has it written
-- out because it is fast for thousands of tasks.

-- The status that stands for this one in the list target: itself if it is in there, otherwise the one of the same name
-- and category, otherwise the first of the category. A list without a discarded status takes such a one as done. NULL
-- when there is none, or the actor sees neither.
CREATE FUNCTION app.status_in_list(status uuid, target uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN s.list_id = target THEN s.id ELSE COALESCE(
           (SELECT x.id FROM app.task_status x
             WHERE x.list_id = target AND x.active AND x.category = s.category
             ORDER BY x.name <> s.name, x.position, x.id LIMIT 1),
           (SELECT x.id FROM app.task_status x
             WHERE x.list_id = target AND x.is_default_done AND s.category = 'discarded'))
         END
    FROM app.task_status s WHERE s.id = status
$$;

-- The same for a type: only one of the same name stands for it.
CREATE FUNCTION app.type_in_list(type uuid, target uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN y.list_id = target THEN y.id ELSE
           (SELECT x.id FROM app.task_type x
             WHERE x.list_id = target AND x.active AND x.name = y.name
             ORDER BY x.position, x.id LIMIT 1)
         END
    FROM app.task_type y WHERE y.id = type
$$;

-- The new value of a changed field as a rule that waits for wanted sees it: a status or type in the terms of the list
-- that wanted is from. As it is for any other field and where nothing stands for it.
CREATE FUNCTION app.as_listed_with(field text, wanted jsonb, value jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN field NOT IN ('status', 'type') OR jsonb_typeof(wanted) IS DISTINCT FROM 'string'
      OR jsonb_typeof(value) IS DISTINCT FROM 'string' THEN value
    WHEN field = 'status' THEN COALESCE(to_jsonb(app.status_in_list(
      (value #>> '{}')::uuid, (SELECT s.list_id FROM app.task_status s WHERE s.id = (wanted #>> '{}')::uuid))), value)
    ELSE COALESCE(to_jsonb(app.type_in_list(
      (value #>> '{}')::uuid, (SELECT y.list_id FROM app.task_type y WHERE y.id = (wanted #>> '{}')::uuid))), value)
  END
$$;

-- As before (V202612291850), a status or type of another list counts as what stands for it in the list of the rule.
CREATE OR REPLACE FUNCTION app.raise_automations() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  silent CONSTANT text := CASE WHEN current_setting('buketz.webhooks', true) = 'off' THEN 'import'
                               WHEN current_setting('buketz.automation', true) <> '' THEN 'automation' END;
  dated  uuid[];
BEGIN
  IF silent IS NOT NULL THEN
    -- Dates that are over when an import brings them or a rule opens their task again count as done, or they
    -- would be due with the next minute.
    dated := ARRAY(
      SELECT DISTINCT a.task_id FROM added a
       WHERE a.field IN ('created', 'planned', 'deadline')
          OR (a.field = 'status' AND EXISTS (
            SELECT 1 FROM app.task_status s WHERE s.id = (a.old_value #>> '{}')::uuid AND s.category <> 'open')));
    IF EXISTS (SELECT 1 FROM app.task_project tp
                 JOIN app.automation r ON r.place_id = tp.project_id AND r.paused_at IS NULL
                  AND r.trigger_type IN ('task.planned_reached', 'task.deadline_reached')
                WHERE tp.task_id = ANY (dated)) THEN
      INSERT INTO app.automation_run
        (automation_id, workspace_id, object_type, object_id, occasion, happened_at, status, reason, finished_at)
      SELECT d.automation_id, d.workspace_id, 'task', d.task_id, d.occasion, d.reached, 'canceled', silent, now()
        FROM app.due_automations(now(), dated) d
      ON CONFLICT (automation_id, object_id, occasion) DO NOTHING;
    END IF;
  ELSE
    INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at)
    SELECT r.id, r.workspace_id, 'task', a.task_id, 'event:' || a.id, a.created_at
      FROM added a
      JOIN app.task_project tp ON tp.task_id = a.task_id
      JOIN app.automation r ON r.place_id = tp.project_id AND r.watches = a.field AND r.paused_at IS NULL
      JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
     WHERE (a.field = 'created' OR a.old_value IS DISTINCT FROM a.new_value)
       AND (a.project_id IS NULL OR a.project_id = r.place_id)
       AND app.is_automation_value(r.trigger_value, a.old_value,
                                   app.as_listed_with(a.field, r.trigger_value, a.new_value))
       AND NOT app.is_automation_at_rest(r.place_id)
       -- A project in a personal area shows tasks to which it gives no right.
       AND (tp.grants OR app.unattended_sees_task(r.account_id, r.token_id, a.task_id))
     ORDER BY a.seq, r.id;
  END IF;
  RETURN NULL;
END;
$$;
