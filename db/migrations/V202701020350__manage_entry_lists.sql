-- Making, assigning and deleting the lists of statuses and of task types. Of the two, kind is 'status' or 'type'.
--
-- The order of the locks: that of the catalog (src/lib/catalogs), the list, then app.lock_project_lists, then the tasks.
-- Whoever puts a task into a project holds the lists of that project shared before it locks any task.
--
-- While app.is_consequence is 'on', the audit log hears nothing of lists, their entries and rules, see the next migration.

-- ------------------------------------------------------------------------------------- what a new list begins with

CREATE FUNCTION app.fill_status_list(of_list uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.task_status (workspace_id, list_id, name, position, category, is_default_done, color)
  SELECT l.workspace_id, l.id, e.name, e.position, e.category, e.is_default_done, e.color
    FROM app.status_list l
   CROSS JOIN (VALUES ('Offen', 1, 'open', false, 'gray'),
                      ('In Arbeit', 2, 'open', false, 'blue'),
                      ('In Prüfung', 3, 'open', false, 'orange'),
                      ('Erledigt', 4, 'done', true, 'green'),
                      ('Verworfen', 5, 'discarded', false, 'gray')) AS e (name, position, category, is_default_done, color)
   WHERE l.id = of_list
$$;
CREATE FUNCTION app.fill_type_list(of_list uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.task_type (workspace_id, list_id, name, position)
  SELECT l.workspace_id, l.id, e.name, e.position
    FROM app.type_list l CROSS JOIN (VALUES ('Aufgabe', 1), ('Fehler', 2)) AS e (name, position)
   WHERE l.id = of_list
$$;

-- As before, with the entries from above.
CREATE OR REPLACE FUNCTION app.fill_catalogs() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  statuses uuid;
  types    uuid;
BEGIN
  INSERT INTO app.status_list (workspace_id, name) VALUES (NEW.id, 'Standard') RETURNING id INTO statuses;
  INSERT INTO app.type_list (workspace_id, name) VALUES (NEW.id, 'Standard') RETURNING id INTO types;
  PERFORM app.fill_status_list(statuses);
  PERFORM app.fill_type_list(types);
  INSERT INTO app.project_status (workspace_id, name, position, color) VALUES
    (NEW.id, 'Neu', 1, 'gray'),
    (NEW.id, 'Im Plan', 2, 'green'),
    (NEW.id, 'Gefährdet', 3, 'orange'),
    (NEW.id, 'Abgeschlossen', 4, 'blue');
  RETURN NULL;
END;
$$;

-- As before, but the first list may just be on its way out: the new project waits for that and takes the next one.
CREATE OR REPLACE FUNCTION app.set_project_lists() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  WHILE NEW.status_list_id IS NULL LOOP
    NEW.status_list_id := app.first_status_list(NEW.workspace_id);
    EXIT WHEN NEW.status_list_id IS NULL;
    PERFORM 1 FROM app.status_list l WHERE l.id = NEW.status_list_id AND l.project_id IS NULL FOR KEY SHARE;
    IF NOT FOUND THEN
      NEW.status_list_id := NULL;
    END IF;
  END LOOP;
  NEW.status_list_owner_id := (SELECT l.owner_id FROM app.status_list l WHERE l.id = NEW.status_list_id);
  WHILE NEW.type_list_id IS NULL LOOP
    NEW.type_list_id := app.first_type_list(NEW.workspace_id);
    EXIT WHEN NEW.type_list_id IS NULL;
    PERFORM 1 FROM app.type_list l WHERE l.id = NEW.type_list_id AND l.project_id IS NULL FOR KEY SHARE;
    IF NOT FOUND THEN
      NEW.type_list_id := NULL;
    END IF;
  END LOOP;
  NEW.type_list_owner_id := (SELECT l.owner_id FROM app.type_list l WHERE l.id = NEW.type_list_id);
  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------------------------------- locks

-- Against tasks coming into the projects, which hold it shared, see holdLists in src/lib/tasks/lists.ts.
CREATE FUNCTION app.lock_project_lists(projects uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('project_lists:' || p.id, 0))
     FROM (SELECT DISTINCT u.id FROM unnest(projects) u (id) ORDER BY u.id) p;
END;
$$;

-- Locks all tasks of the projects, also those in the trash, so that no other change of one is under way. Never waits
-- for one while it holds another, as lockTasks in src/lib/tasks/subtree.ts.
CREATE FUNCTION app.hold_tasks_in(projects uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  wanted uuid[];
  held   uuid[];
  busy   uuid;
BEGIN
  LOOP
    BEGIN
      wanted := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp WHERE tp.project_id = ANY (projects));
      held := ARRAY(SELECT t.id FROM app.task t WHERE t.id = ANY (wanted) FOR NO KEY UPDATE SKIP LOCKED);
      busy := (SELECT unnest(wanted) EXCEPT SELECT unnest(held) LIMIT 1);
      IF busy IS NULL THEN
        RETURN;
      END IF;
      RAISE EXCEPTION 'release' USING ERRCODE = 'BZ001';
    EXCEPTION WHEN SQLSTATE 'BZ001' THEN
      NULL;
    END;
    BEGIN
      PERFORM 1 FROM app.task t WHERE t.id = busy FOR NO KEY UPDATE;
      RAISE EXCEPTION 'release' USING ERRCODE = 'BZ001';
    EXCEPTION WHEN SQLSTATE 'BZ001' THEN
      NULL;
    END;
  END LOOP;
END;
$$;

-- The tasks that the lists of the project apply to.
CREATE FUNCTION app.tasks_at_home(project uuid) RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ARRAY(SELECT h.task_id
                 FROM app.task_homes(ARRAY(SELECT tp.task_id FROM app.task_project tp WHERE tp.project_id = project)) h
                WHERE h.project_id = project)
$$;

-- ------------------------------------------------------------------------------------- a copy takes the place of a list

-- The value with other ids wherever these stand in it. ids: the new one by the old one, both as text.
CREATE FUNCTION app.with_other_ids(value jsonb, ids jsonb) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  now text := value::text;
  one record;
BEGIN
  FOR one IN SELECT e.key, e.value FROM jsonb_each_text(ids) e LOOP
    now := regexp_replace(now, one.key, one.value, 'gi');
  END LOOP;
  RETURN now::jsonb;
END;
$$;

-- A new list with the entries of source, or without one those of the template. ids: the copies by their originals.
CREATE FUNCTION app.copy_entry_list(
  kind text, ws uuid, for_project uuid, list_name text, source uuid, with_inactive boolean,
  OUT new_list uuid, OUT ids jsonb
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  silent CONSTANT text := COALESCE(current_setting('app.is_consequence', true), '');
BEGIN
  new_list := gen_random_uuid();
  ids := '{}';
  IF kind = 'status' THEN
    INSERT INTO app.status_list (id, workspace_id, project_id, name) VALUES (new_list, ws, for_project, list_name);
  ELSE
    INSERT INTO app.type_list (id, workspace_id, project_id, name) VALUES (new_list, ws, for_project, list_name);
  END IF;

  PERFORM set_config('app.is_consequence', 'on', true);
  IF kind = 'status' AND source IS NULL THEN
    PERFORM app.fill_status_list(new_list);
  ELSIF kind = 'status' THEN
    ids := (SELECT COALESCE(jsonb_object_agg(s.id, gen_random_uuid()), '{}') FROM app.task_status s
             WHERE s.list_id = source AND (with_inactive OR s.active));
    INSERT INTO app.task_status (id, workspace_id, list_id, name, position, category, is_default_done, active, color)
    SELECT (ids ->> s.id::text)::uuid, s.workspace_id, new_list, s.name, s.position, s.category, s.is_default_done,
           s.active, s.color
      FROM app.task_status s WHERE s.list_id = source AND ids ? s.id::text;
  ELSIF source IS NULL THEN
    PERFORM app.fill_type_list(new_list);
  ELSE
    ids := (SELECT COALESCE(jsonb_object_agg(y.id, gen_random_uuid()), '{}') FROM app.task_type y
             WHERE y.list_id = source AND (with_inactive OR y.active));
    INSERT INTO app.task_type (id, workspace_id, list_id, name, position, active)
    SELECT (ids ->> y.id::text)::uuid, y.workspace_id, new_list, y.name, y.position, y.active
      FROM app.task_type y WHERE y.list_id = source AND ids ? y.id::text;
  END IF;
  PERFORM set_config('app.is_consequence', silent, true);
END;
$$;

-- The project goes on with new_list instead of the list that it was copied from. Whatever names an entry by its id
-- there names the copy afterwards: its tasks with their history, its rules, saved views and imports. Nobody sees another
-- name or category, so nothing is added to the history, and no webhook, rule or notification is set off. The caller
-- holds the lists of the project and its tasks. Whoever saves the id of an entry in a further place adds that here.
CREATE FUNCTION app.follow_copied_list(
  kind text, p uuid, new_list uuid, ids jsonb, OUT tasks uuid[], OUT views uuid[]
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  silent   CONSTANT text := COALESCE(current_setting('app.is_consequence', true), '');
  webhooks CONSTANT text := COALESCE(current_setting('buketz.webhooks', true), '');
  named    CONSTANT text := (SELECT string_agg(k.id, '|') FROM jsonb_object_keys(ids) k (id));
  homes    CONSTANT uuid[] := app.tasks_at_home(p);
BEGIN
  PERFORM set_config('app.is_consequence', 'on', true), set_config('buketz.webhooks', 'off', true);
  IF kind = 'status' THEN
    UPDATE app.project j SET status_list_id = new_list WHERE j.id = p;
    WITH changed AS (
      UPDATE app.task t SET status_id = (ids ->> t.status_id::text)::uuid
       WHERE t.id = ANY (homes) AND ids ? t.status_id::text RETURNING t.id)
    SELECT COALESCE(array_agg(c.id), '{}') INTO tasks FROM changed c;
  ELSE
    UPDATE app.project j SET type_list_id = new_list WHERE j.id = p;
    WITH changed AS (
      UPDATE app.task t SET type_id = (ids ->> t.type_id::text)::uuid
       WHERE t.id = ANY (homes) AND ids ? t.type_id::text RETURNING t.id)
    SELECT COALESCE(array_agg(c.id), '{}') INTO tasks FROM changed c;
  END IF;
  UPDATE app.task_history h
     SET old_value = COALESCE(ids -> (h.old_value #>> '{}'), h.old_value),
         new_value = COALESCE(ids -> (h.new_value #>> '{}'), h.new_value)
   WHERE h.task_id = ANY (homes) AND h.field = kind
     AND (ids ? (h.old_value #>> '{}') OR ids ? (h.new_value #>> '{}'));

  UPDATE app.automation a
     SET trigger_value = COALESCE(ids -> (a.trigger_value #>> '{}'), a.trigger_value),
         action = app.with_other_ids(a.action, ids)
   WHERE a.place_id = p AND (a.action::text ~ named OR a.trigger_value::text ~ named);
  WITH changed AS (
    UPDATE app.saved_view v SET options = app.with_other_ids(v.options, ids)
     WHERE v.project_id = p AND v.options::text ~* named RETURNING v.id)
  SELECT COALESCE(array_agg(c.id), '{}') INTO views FROM changed c;

  UPDATE app.task_import_item x SET result = app.with_other_ids(x.result, ids)
    FROM app.task_import i
   WHERE i.project_id = p AND i.status IN ('previewing', 'previewed', 'executing') AND x.import_id = i.id
     AND x.result::text ~ named;
  -- A new version ends what the worker does with the import: a preview begins again, the execution goes on by the items.
  UPDATE app.task_import i
     SET mapping = app.with_other_ids(i.mapping, ids),
         status = CASE i.status WHEN 'previewing' THEN 'uploaded' ELSE i.status END
   WHERE i.project_id = p AND i.status <> 'executing' AND i.mapping::text ~ named;
  PERFORM set_config('app.is_consequence', silent, true), set_config('buketz.webhooks', webhooks, true);
END;
$$;

-- The views of tasks that belong to no project. copies: {project, ids} for each that went on with a copy. Whoever a view
-- belongs to gets the copies of those projects that they see, beside the original as long as they see heir, the project
-- that keeps it, or the workspace does (null). Returns the views that changed.
-- shortcut: a view that would name more statuses than the list of tasks takes stays as it is, raise that limit first.
CREATE FUNCTION app.follow_copies_in_views(ws uuid, copies jsonb, heir uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  named   CONSTANT text := (SELECT string_agg(k.id, '|') FROM jsonb_object_keys(copies #> '{0,ids}') k (id));
  changed uuid[] := '{}';
  saved   record;
  seen    jsonb[];
  keeps   boolean;
  sep     text;
  after   jsonb;
BEGIN
  FOR saved IN
    SELECT v.id, v.kind, v.created_by, v.options FROM app.workspace_view v
     WHERE v.workspace_id = ws AND v.options::text ~* named ORDER BY v.id FOR UPDATE
  LOOP
    seen := ARRAY(SELECT c.copy -> 'ids' FROM jsonb_array_elements(copies) c (copy)
                   WHERE app.account_has_place_permission(saved.created_by, (c.copy ->> 'project')::uuid, 'project.view'));
    CONTINUE WHEN cardinality(seen) = 0;
    keeps := heir IS NULL OR app.account_has_place_permission(saved.created_by, heir, 'project.view');
    -- Within one text, or as further texts of a list.
    sep := CASE saved.kind WHEN 'tasks' THEN ',' ELSE '", "' END;
    after := app.with_other_ids(saved.options, (
      SELECT jsonb_object_agg(k.id, concat_ws(sep, CASE WHEN keeps THEN k.id END,
                                              (SELECT string_agg(s.ids ->> k.id, sep) FROM unnest(seen) s (ids))))
        FROM jsonb_object_keys(copies #> '{0,ids}') k (id)));
    CONTINUE WHEN char_length(after::text) > 16000 OR EXISTS (
      SELECT 1 FROM jsonb_each_text(after) e
       WHERE saved.kind = 'tasks' AND e.key IN ('status', 'type') AND cardinality(string_to_array(e.value, ',')) > 50);
    UPDATE app.workspace_view v SET options = after WHERE v.id = saved.id;
    changed := changed || saved.id;
  END LOOP;
  RETURN changed;
END;
$$;

-- ------------------------------------------------------------------------------------- a project uses other lists

-- Gives the project these lists, null for the one it has, and its tasks a status and type of them with their history.
-- Returns the tasks that changed. As with an import, no webhook, rule or notification is set off by thousands of tasks.
-- The caller holds the lists of the project.
CREATE FUNCTION app.switch_entry_lists(p uuid, statuses uuid, types uuid) RETURNS uuid[]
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
  changed := ARRAY(SELECT app.fit_tasks_to_lists(app.tasks_at_home(p)));
  PERFORM set_config('buketz.webhooks', webhooks, true);
  RETURN changed;
END;
$$;

-- For the operations in src/lib/catalogs/lists.ts, like the next ones, which have checked all of it before with an answer.
CREATE FUNCTION app.use_entry_lists(p uuid, statuses uuid, types uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.has_project_permission(p, 'project.manage') OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to manage the project' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_project_lists(ARRAY[p]);
  -- The keys of app.project keep out the lists of another project or workspace.
  RETURN app.switch_entry_lists(p, statuses, types);
END;
$$;

-- A new list of the workspace with the active entries of source or those of the template, or one of the project p alone,
-- which uses it from then on. Without a source that one begins as what the project has, and nothing changes for its tasks.
CREATE FUNCTION app.add_entry_list(
  kind text, ws uuid, p uuid, list_name text, source uuid, OUT new_list uuid, OUT tasks uuid[], OUT views uuid[]
)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  silent  CONSTANT text := COALESCE(current_setting('app.is_consequence', true), '');
  used    uuid;
  visible boolean;
  ids     jsonb;
BEGIN
  IF kind NOT IN ('status', 'type') THEN
    RAISE EXCEPTION 'unknown kind of list' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT app.can_manage_field(ws, p) OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to manage the lists' USING ERRCODE = 'insufficient_privilege';
  END IF;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM app.%I l WHERE l.id = $1 AND l.workspace_id = $2
                    AND (l.project_id IS NULL OR app.has_place_permission(l.project_id, ''project.view'')))', kind || '_list')
     INTO visible USING source, ws;
  IF source IS NOT NULL AND NOT visible THEN
    RAISE EXCEPTION 'no such list' USING ERRCODE = 'insufficient_privilege';
  END IF;
  tasks := '{}';
  views := '{}';
  IF p IS NULL THEN
    new_list := (app.copy_entry_list(kind, ws, NULL, list_name, source, false)).new_list;
    RETURN;
  END IF;

  PERFORM app.lock_project_lists(ARRAY[p]);
  used := (SELECT CASE kind WHEN 'status' THEN j.status_list_id ELSE j.type_list_id END
             FROM app.project j WHERE j.id = p AND j.workspace_id = ws);
  IF used IS NULL THEN
    RAISE EXCEPTION 'no such project' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF source IS NULL OR source = used THEN
    PERFORM app.hold_tasks_in(ARRAY[p]);
    SELECT c.new_list, c.ids INTO new_list, ids FROM app.copy_entry_list(kind, ws, p, list_name, used, true) c;
    SELECT f.tasks, f.views INTO tasks, views FROM app.follow_copied_list(kind, p, new_list, ids) f;
    views := views || app.follow_copies_in_views(ws, jsonb_build_array(jsonb_build_object('project', p, 'ids', ids)), NULL);
  ELSE
    new_list := (app.copy_entry_list(kind, ws, p, list_name, source, false)).new_list;
    PERFORM set_config('app.is_consequence', 'on', true);
    tasks := app.switch_entry_lists(p, CASE kind WHEN 'status' THEN new_list END, CASE kind WHEN 'type' THEN new_list END);
    PERFORM set_config('app.is_consequence', silent, true);
  END IF;
END;
$$;

-- ------------------------------------------------------------------------------------- deletion

-- Projects that use the list keep it: the one with most of the tasks that it applies to takes it over with all ids, of
-- several the oldest, and each other one goes on with a copy. lists: these and the one that was taken over. What is
-- returned also names what the acting account does not see, so it is only for app.record_entry_lists.
CREATE FUNCTION app.delete_entry_list(
  kind text, l uuid, OUT lists uuid[], OUT tasks uuid[], OUT views uuid[]
)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  its    record;
  users  uuid[];
  heir   uuid;
  others uuid[];
  p      uuid;
  copied record;
  ended  record;
  copies jsonb := '[]';
  is_last boolean;
BEGIN
  IF kind NOT IN ('status', 'type') THEN
    RAISE EXCEPTION 'unknown kind of list' USING ERRCODE = 'check_violation';
  END IF;
  EXECUTE format('SELECT x.workspace_id, x.project_id, x.name FROM app.%I x WHERE x.id = $1 FOR UPDATE', kind || '_list')
     INTO its USING l;
  IF its.workspace_id IS NULL OR NOT app.can_manage_field(its.workspace_id, its.project_id)
     OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to manage the list' USING ERRCODE = 'insufficient_privilege';
  END IF;
  lists := '{}';
  tasks := '{}';
  views := '{}';
  EXECUTE format('SELECT ARRAY(SELECT j.id FROM app.project j WHERE j.%I = $1 ORDER BY j.created_at, j.id)', kind || '_list_id')
     INTO users USING l;
  IF its.project_id IS NULL THEN
    EXECUTE format('SELECT NOT EXISTS (SELECT 1 FROM app.%I x WHERE x.workspace_id = $1 AND x.project_id IS NULL AND x.id <> $2)',
                   kind || '_list') INTO is_last USING its.workspace_id, l;
    IF is_last THEN
      RAISE EXCEPTION 'the last list of the workspace' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF cardinality(users) > 0 THEN
    RAISE EXCEPTION 'the project uses the list' USING ERRCODE = 'check_violation';
  END IF;
  IF cardinality(users) = 0 THEN
    EXECUTE format('DELETE FROM app.%I x WHERE x.id = $1', kind || '_list') USING l;
    RETURN;
  END IF;

  PERFORM app.lock_project_lists(users);
  EXECUTE format(
    'SELECT u.id FROM unnest($1) WITH ORDINALITY u (id, n)
       LEFT JOIN (SELECT h.project_id, count(*) AS tasks
                    FROM app.task_homes(ARRAY(SELECT t.id FROM app.task t JOIN app.%I e ON e.id = t.%I
                                               WHERE e.list_id = $2)) h
                   GROUP BY h.project_id) c ON c.project_id = u.id
      ORDER BY COALESCE(c.tasks, 0) DESC, u.n LIMIT 1', 'task_' || kind, kind || '_id')
     INTO heir USING users, l;
  others := array_remove(users, heir);
  PERFORM app.hold_tasks_in(others);
  PERFORM set_config('app.is_consequence', 'on', true);
  FOREACH p IN ARRAY others LOOP
    SELECT c.new_list, c.ids INTO copied FROM app.copy_entry_list(kind, its.workspace_id, p, its.name, l, true) c;
    SELECT f.tasks, f.views INTO ended FROM app.follow_copied_list(kind, p, copied.new_list, copied.ids) f;
    lists := lists || copied.new_list;
    tasks := tasks || ended.tasks;
    views := views || ended.views;
    copies := copies || jsonb_build_object('project', p, 'ids', copied.ids);
  END LOOP;
  PERFORM set_config('app.is_consequence', '', true);
  views := views || app.follow_copies_in_views(its.workspace_id, copies, heir);
  -- Last, because the keys let only the project itself use its own list.
  EXECUTE format('UPDATE app.%I x SET project_id = $1 WHERE x.id = $2', kind || '_list') USING heir, l;
  lists := lists || l;
END;
$$;

-- The changes after the operations above: own lists of projects with their entries and the project itself, tasks and
-- saved views, each where it is seen. Call it last, see recordChange in src/lib/sync.
CREATE FUNCTION app.record_entry_lists(kind text, ws uuid, lists uuid[], tasks uuid[], views uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  its      record;
  ids      uuid[];
  versions integer[];
BEGIN
  IF kind NOT IN ('status', 'type') OR NOT app.is_workspace_member(ws) THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR its IN EXECUTE format(
    'SELECT l.id, l.version, j.id AS project_id, j.version AS project_version
       FROM app.%I l JOIN app.project j ON j.id = l.project_id
      WHERE l.id = ANY ($1) AND l.workspace_id = $2 ORDER BY j.id', kind || '_list') USING lists, ws
  LOOP
    EXECUTE format('SELECT array_agg(e.id ORDER BY e.position, e.id), array_agg(e.version ORDER BY e.position, e.id)
                      FROM app.%I e WHERE e.list_id = $1', 'task_' || kind) INTO ids, versions USING its.id;
    PERFORM app.append_change(ws, its.project_id, 'project', its.project_id, 'upsert', its.project_version, NULL);
    PERFORM app.append_change(ws, its.project_id, kind || '_list', its.id, 'upsert', its.version, NULL);
    PERFORM app.append_changes(ws, its.project_id, 'task_' || kind, 'upsert', ids, versions) WHERE ids IS NOT NULL;
  END LOOP;
  PERFORM app.append_changes(ws, o.project_id, 'task', 'upsert', o.ids, o.versions)
     FROM (SELECT tp.project_id, array_agg(t.id ORDER BY t.id) AS ids, array_agg(t.version ORDER BY t.id) AS versions
             FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id AND tp.grants
            WHERE t.id = ANY (tasks) AND t.workspace_id = ws AND t.deleted_at IS NULL
            GROUP BY tp.project_id ORDER BY tp.project_id) o;
  PERFORM app.append_change(ws, v.project_id, v.type, v.id, 'upsert', v.version, v.only_for)
     FROM (SELECT s.id, s.project_id, 'saved_view' AS type, s.version, CASE WHEN NOT s.shared THEN s.created_by END AS only_for
             FROM app.saved_view s WHERE s.id = ANY (views) AND s.workspace_id = ws
           UNION ALL
           SELECT w.id, NULL, 'workspace_view', w.version, w.created_by
             FROM app.workspace_view w WHERE w.id = ANY (views) AND w.workspace_id = ws AND w.kind = 'tasks'
            ORDER BY 1) v;
END;
$$;

REVOKE EXECUTE ON FUNCTION
  app.fill_status_list(uuid), app.fill_type_list(uuid), app.hold_tasks_in(uuid[]), app.tasks_at_home(uuid),
  app.with_other_ids(jsonb, jsonb), app.copy_entry_list(text, uuid, uuid, text, uuid, boolean),
  app.follow_copied_list(text, uuid, uuid, jsonb), app.follow_copies_in_views(uuid, jsonb, uuid),
  app.switch_entry_lists(uuid, uuid, uuid)
  FROM PUBLIC;
