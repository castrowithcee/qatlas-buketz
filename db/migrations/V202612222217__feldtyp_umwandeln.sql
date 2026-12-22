-- Changing the type of a custom field together with all of its values, also those of tasks in the
-- trash and of tasks and projects that the acting account does not see. The rule from value to
-- value is in src/lib/fields/conversion-rules.ts and nowhere else: it gets the distinct values
-- without what they belong to, and hands back what becomes of each.

-- The value in the form the API carries it, and a short name for it. No definer and no search_path,
-- which lets the planner put the bodies into the queries.
CREATE FUNCTION app.field_value_json(v app.field_value) RETURNS jsonb
  LANGUAGE sql STABLE AS $$
  SELECT COALESCE(to_jsonb((v).text_value), to_jsonb((v).number_value), to_jsonb((v).date_value),
                  to_jsonb((v).boolean_value), to_jsonb((v).option_id), to_jsonb((v).option_ids),
                  to_jsonb((v).account_id))
$$;
CREATE FUNCTION app.field_value_key(value jsonb) RETURNS text
  LANGUAGE sql STABLE AS $$ SELECT encode(sha256(convert_to(value::text, 'UTF8')), 'hex') $$;

-- Keeps the types of fields as they are until the end of the transaction. Whoever judges something
-- by the type of a field calls it before reading the type. Definer: not everybody who writes a value
-- may lock the definition, and a hidden project can require a field. Tells nothing.
CREATE FUNCTION app.hold_field_types(fields uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.field_definition d WHERE d.id = ANY (fields) ORDER BY d.id FOR KEY SHARE;
END;
$$;

CREATE FUNCTION app.can_convert_field(f uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.field_definition d
                  WHERE d.id = f AND app.can_manage_field(d.workspace_id, d.project_id))
$$;

CREATE FUNCTION app.demand_field_conversion(f uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.can_convert_field(f) THEN
    RAISE EXCEPTION 'no permission to convert the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

-- Changes with everything a conversion depends on: the definition, its options, its use in projects
-- and every value. The rows carry random ids, so nobody can guess hidden content from it.
CREATE FUNCTION app.field_state(f uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
           d::text,
           (SELECT string_agg(md5(o::text), '' ORDER BY o.id) FROM app.field_option o WHERE o.definition_id = f),
           (SELECT string_agg(md5(b::text), '' ORDER BY b.id) FROM app.project_field b WHERE b.definition_id = f),
           (SELECT string_agg(md5(v::text), '' ORDER BY v.id) FROM app.field_value v WHERE v.definition_id = f)
         ), 'UTF8')), 'hex')
    FROM app.field_definition d
   WHERE d.id = f AND app.can_convert_field(f)
$$;

-- Every distinct value of the field, defaults included. The one function that returns content of
-- hidden objects, because the rule needs it: neither whose it is nor how often it occurs. Only
-- src/lib/fields/conversion.ts calls it, and passes on only what the account sees at an object.
CREATE FUNCTION app.field_contents(f uuid) RETURNS TABLE (key text, value jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.demand_field_conversion(f);
  RETURN QUERY
  SELECT app.field_value_key(c.content::jsonb), c.content::jsonb
    FROM (SELECT app.field_value_json(v)::text AS content
            FROM app.field_value v WHERE v.definition_id = f
          UNION
          SELECT b.default_value::text
            FROM app.project_field b WHERE b.definition_id = f AND b.default_value IS NOT NULL) c;
END;
$$;

-- How many objects have a value of the field and how many bindings a default, and how many of them
-- one of the values with these keys.
CREATE FUNCTION app.count_field_contents(f uuid, keys text[])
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
            FROM app.field_value v WHERE v.definition_id = f
          UNION ALL
          SELECT false, app.field_value_key(b.default_value) = ANY (keys)
            FROM app.project_field b WHERE b.definition_id = f AND b.default_value IS NOT NULL) c;
END;
$$;

-- The keys of the values at tasks in the trash that the acting account could restore, also of those
-- whose time there is over but that the worker has not deleted yet.
CREATE FUNCTION app.trashed_field_keys(f uuid) RETURNS SETOF text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.demand_field_conversion(f);
  RETURN QUERY
  SELECT DISTINCT app.field_value_key(app.field_value_json(v))
    FROM app.field_value v
    JOIN app.task t ON t.id = v.task_id AND t.deleted_at IS NOT NULL
   WHERE v.definition_id = f AND app.has_task_project_permission(t.id, 'project.edit');
END;
$$;

-- Locks whatever carries a value of the field, and the definition. Never waits for one while it holds
-- another, like lockTasks in src/lib/tasks/subtree.ts: writers of values hold a task and then wait
-- for the definition. A value that got in before the definition was locked shows in app.field_state.
CREATE FUNCTION app.lock_field_conversion(f uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held uuid[];
  busy_task uuid;
  busy_project uuid;
  free boolean;
BEGIN
  IF NOT app.can_convert_field(f) OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to convert the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    -- Leaving a block with an error gives back the locks taken in it.
    BEGIN
      held := ARRAY(
        SELECT t.id FROM app.task t
         WHERE t.id IN (SELECT v.task_id FROM app.field_value v WHERE v.definition_id = f)
           FOR NO KEY UPDATE OF t SKIP LOCKED);
      busy_task := (
        SELECT v.task_id FROM app.field_value v WHERE v.definition_id = f AND v.task_id IS NOT NULL
        EXCEPT SELECT unnest(held) LIMIT 1);
      held := ARRAY(
        SELECT p.id FROM app.project p
         WHERE p.id IN (SELECT v.project_id FROM app.field_value v WHERE v.definition_id = f)
           FOR NO KEY UPDATE OF p SKIP LOCKED);
      busy_project := (
        SELECT v.project_id FROM app.field_value v WHERE v.definition_id = f AND v.project_id IS NOT NULL
        EXCEPT SELECT unnest(held) LIMIT 1);
      PERFORM 1 FROM app.field_definition d WHERE d.id = f FOR UPDATE SKIP LOCKED;
      free := FOUND;
      IF busy_task IS NULL AND busy_project IS NULL AND free THEN
        RETURN;
      END IF;
      RAISE EXCEPTION 'release' USING ERRCODE = 'BZ001';
    EXCEPTION WHEN SQLSTATE 'BZ001' THEN
      NULL;
    END;
    BEGIN
      IF busy_task IS NOT NULL THEN
        PERFORM 1 FROM app.task t WHERE t.id = busy_task FOR NO KEY UPDATE;
      ELSIF busy_project IS NOT NULL THEN
        PERFORM 1 FROM app.project p WHERE p.id = busy_project FOR NO KEY UPDATE;
      ELSE
        PERFORM 1 FROM app.field_definition d WHERE d.id = f FOR UPDATE;
      END IF;
      RAISE EXCEPTION 'release' USING ERRCODE = 'BZ001';
    EXCEPTION WHEN SQLSTATE 'BZ001' THEN
      NULL;
    END;
  END LOOP;
END;
$$;

-- Gives the field its new type and every value and default what conversions says about its key, null
-- for empty. The caller holds app.lock_field_conversion and has compared app.field_state. Writes the
-- history of the tasks, with the acting account and token like every entry. Returns what changed,
-- also hidden from the acting account: the result is only for the sequence of changes. An error loses
-- its text and detail on the way out, which could quote a value in a log.
CREATE FUNCTION app.convert_field(f uuid, new_type text, conversions jsonb) RETURNS jsonb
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
                                 number_value, date_value, boolean_value, option_id, option_ids)
    SELECT v.workspace_id, f, new_type, v.task_id, v.project_id,
           CASE WHEN new_type = 'text' THEN m.value #>> '{}' END,
           CASE WHEN new_type = 'number' THEN (m.value #>> '{}')::double precision END,
           CASE WHEN new_type = 'date' THEN (m.value #>> '{}')::date END,
           CASE WHEN new_type = 'checkbox' THEN (m.value #>> '{}')::boolean END,
           CASE WHEN new_type = 'single_select' THEN (m.value #>> '{}')::uuid END,
           CASE WHEN new_type = 'multi_select'
                THEN ARRAY(SELECT e.id::uuid FROM jsonb_array_elements_text(m.value) WITH ORDINALITY AS e (id, number)
                            ORDER BY e.number) END
      FROM unnest(previous) v
      JOIN jsonb_to_recordset(conversions) AS m (key text, value jsonb)
        ON m.key = app.field_value_key(app.field_value_json(v))
     WHERE NULLIF(m.value, 'null') IS NOT NULL;

    INSERT INTO app.task_history (task_id, workspace_id, field, old_value, new_value)
    SELECT v.task_id, v.workspace_id, 'customFields.' || f, app.field_value_json(v), NULLIF(m.value, 'null')
      FROM unnest(previous) v
      JOIN jsonb_to_recordset(conversions) AS m (key text, value jsonb)
        ON m.key = app.field_value_key(app.field_value_json(v))
     WHERE v.task_id IS NOT NULL
     ORDER BY v.task_id;
    -- Values are part of the object: the new time makes the trigger count the version of the task.
    UPDATE app.task t SET updated_at = clock_timestamp()
     WHERE t.id IN (SELECT v.task_id FROM unnest(previous) v);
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
                FROM unnest(previous) v WHERE v.task_id IS NOT NULL),
    'projects', COALESCE(changed_projects, '[]'),
    'projectFields', COALESCE(changed_bindings, '[]'));
END;
$$;
