-- A value that only personal areas know: none escapes while a field is taken from the tasks of a project, and the tasks
-- are told when it shows again because a project of the team binds the field.

-- For who takes the field from the tasks of the project: until the end of the transaction nobody writes a value of it, and
-- no binding of the project changes. Returns the tasks with a value that not only personal areas know, also those that the
-- acting account does not see: that is only for the sequence of changes.
--
-- Call it before any other lock. It never waits for a lock while it holds another, as others take them in different
-- orders: writers of values hold a task and then wait for the definition.
CREATE FUNCTION app.hold_field_tasks(p uuid, f uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held uuid[];
BEGIN
  IF NOT app.has_place_permission(p, 'project.manage') OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to manage the fields of the project' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Nothing is held of a field that the project could not use.
  IF NOT EXISTS (
    SELECT 1 FROM app.field_definition d JOIN app.project j ON j.workspace_id = d.workspace_id
     WHERE d.id = f AND j.id = p AND (d.project_id IS NULL OR d.project_id = p)) THEN
    RETURN '[]';
  END IF;
  LOOP
    -- Leaving the block with an error gives back the locks taken in it.
    BEGIN
      held := ARRAY(
        SELECT t.id FROM app.task t
         WHERE t.id IN (
           SELECT v.task_id FROM app.field_value v
             JOIN app.task_project tp ON tp.task_id = v.task_id AND tp.project_id = p
            WHERE v.definition_id = f AND v.private_in IS NULL)
           FOR NO KEY UPDATE OF t NOWAIT);
      PERFORM 1 FROM app.field_definition d WHERE d.id = f FOR UPDATE NOWAIT;
      PERFORM 1 FROM app.project_field b WHERE b.project_id = p AND b.definition_id = f FOR UPDATE NOWAIT;
      -- The lock of the list of bindings, as in src/lib/fields. And no task may have got a value before the definition
      -- was locked.
      IF NOT pg_try_advisory_xact_lock(hashtextextended('project_field:' || p, 0)) OR EXISTS (
        SELECT v.task_id FROM app.field_value v
          JOIN app.task_project tp ON tp.task_id = v.task_id AND tp.project_id = p
         WHERE v.definition_id = f AND v.private_in IS NULL
        EXCEPT SELECT unnest(held)) THEN
        RAISE lock_not_available;
      END IF;
      RETURN to_jsonb(held);
    EXCEPTION WHEN lock_not_available THEN
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END;
$$;

-- As before. The tasks are held already by app.hold_field_tasks, which the caller has called first.
CREATE OR REPLACE FUNCTION app.unbind_field(p uuid, binding uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f       uuid;
  held    uuid[];
  changed jsonb;
BEGIN
  IF NOT app.has_place_permission(p, 'project.manage') OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to remove the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT b.definition_id INTO f FROM app.project_field b
   WHERE b.id = binding AND b.project_id = p AND b.target = 'task';
  IF NOT FOUND THEN
    RETURN '[]';
  END IF;
  held := ARRAY(SELECT jsonb_array_elements_text(app.hold_field_tasks(p, f))::uuid);
  DELETE FROM app.project_field b WHERE b.id = binding;
  WITH hidden AS (
    UPDATE app.field_value v SET private_in = app.private_field_projects(v.task_id, f)
     WHERE v.definition_id = f AND v.task_id = ANY (held) AND v.private_in IS NULL
       AND app.private_field_projects(v.task_id, f) IS NOT NULL
    RETURNING v.task_id
  ), counted AS (
    UPDATE app.task t SET updated_at = clock_timestamp()
     WHERE t.id IN (SELECT h.task_id FROM hidden h)
    RETURNING t.id
  )
  SELECT COALESCE(jsonb_agg(c.id ORDER BY c.id), '[]') INTO changed FROM counted c;
  RETURN changed;
END;
$$;

-- Holds the tasks of the project with a value of the field that only personal areas know, before the project binds it, and
-- returns them, also those that the acting account does not see. Writers of values hold the task first.
CREATE FUNCTION app.hold_hidden_values(p uuid, f uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.has_place_permission(p, 'project.manage') OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to manage the fields of the project' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN to_jsonb(ARRAY(
    SELECT t.id FROM app.task t
     WHERE t.id IN (
       SELECT v.task_id FROM app.field_value v
         JOIN app.task_project tp ON tp.task_id = v.task_id AND tp.project_id = p
        WHERE v.definition_id = f AND v.private_in IS NOT NULL)
     ORDER BY t.id FOR NO KEY UPDATE OF t));
END;
$$;

-- Counts the version of those of the tasks whose value of the field the team sees now, after the project has bound it,
-- see app.share_private_values. tasks: what app.hold_hidden_values has returned. Returns them.
CREATE FUNCTION app.count_shown_values(p uuid, f uuid, tasks uuid[]) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  changed jsonb;
BEGIN
  IF NOT app.has_place_permission(p, 'project.manage') OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to manage the fields of the project' USING ERRCODE = 'insufficient_privilege';
  END IF;
  WITH counted AS (
    UPDATE app.task t SET updated_at = clock_timestamp()
     WHERE t.id = ANY (tasks)
       AND EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = t.id AND tp.project_id = p)
       AND EXISTS (SELECT 1 FROM app.field_value v
                    WHERE v.task_id = t.id AND v.definition_id = f AND v.private_in IS NULL)
    RETURNING t.id
  )
  SELECT COALESCE(jsonb_agg(c.id ORDER BY c.id), '[]') INTO changed FROM counted c;
  RETURN changed;
END;
$$;
