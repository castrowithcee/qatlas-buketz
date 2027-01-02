-- A single status or task type can be deleted. Of the two, kind is 'status' or 'type'.

-- ------------------------------------------------------------------------------------- the names that stay

-- The history of tasks names an entry by its id, also once it is gone. Written by the functions below alone.
CREATE TABLE app.deleted_catalog_entry (
  id           uuid NOT NULL PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Of the project that had its list for itself.
  project_id   uuid,
  name         text NOT NULL,
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX deleted_catalog_entry_workspace_id_idx ON app.deleted_catalog_entry (workspace_id);
CREATE INDEX deleted_catalog_entry_project_id_idx ON app.deleted_catalog_entry (project_id) WHERE project_id IS NOT NULL;

-- Whoever would see the entry if it were still there, see app.sees_status_list.
ALTER TABLE app.deleted_catalog_entry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.deleted_catalog_entry FROM buketz_app;
GRANT SELECT ON app.deleted_catalog_entry TO buketz_app;
GRANT EXECUTE ON FUNCTION app.sees_lists_of(uuid) TO buketz_app;
CREATE POLICY deleted_catalog_entry_select ON app.deleted_catalog_entry FOR SELECT
  USING (app.is_workspace_member(workspace_id) AND (project_id IS NULL OR app.sees_lists_of(project_id)));

-- Those that go with their list. Nothing stays of a project or workspace that is deleted for good.
CREATE FUNCTION app.keep_entry_names() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = OLD.workspace_id)
     AND (OLD.project_id IS NULL OR EXISTS (SELECT 1 FROM app.project p WHERE p.id = OLD.project_id)) THEN
    EXECUTE format('INSERT INTO app.deleted_catalog_entry (id, workspace_id, project_id, name)
                    SELECT e.id, e.workspace_id, $2, e.name FROM app.%I e WHERE e.list_id = $1',
                   CASE TG_TABLE_NAME WHEN 'status_list' THEN 'task_status' ELSE 'task_type' END)
      USING OLD.id, OLD.project_id;
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER status_list_entry_names BEFORE DELETE ON app.status_list
  FOR EACH ROW EXECUTE FUNCTION app.keep_entry_names();
CREATE TRIGGER type_list_entry_names BEFORE DELETE ON app.type_list
  FOR EACH ROW EXECUTE FUNCTION app.keep_entry_names();

-- ------------------------------------------------------------------------------------- deletion

-- How many tasks have the entry, also those in the trash and those that the acting account does not see: its deletion is
-- about all of them. NULL for who does not manage its list.
CREATE FUNCTION app.count_entry_tasks(kind text, entry uuid) RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  tasks integer;
BEGIN
  IF kind NOT IN ('status', 'type') THEN
    RAISE EXCEPTION 'unknown kind of list' USING ERRCODE = 'check_violation';
  END IF;
  EXECUTE format('SELECT (SELECT count(*) FROM app.task t WHERE t.%I = e.id)
                    FROM app.%I e JOIN app.%I l ON l.id = e.list_id
                   WHERE e.id = $1 AND app.can_manage_field(l.workspace_id, l.project_id)',
                 kind || '_id', 'task_' || kind, kind || '_list') INTO tasks USING entry;
  RETURN tasks;
END;
$$;

-- The value with one id instead of another. Where both stood in one list of a filter, the new one stands there once.
CREATE FUNCTION app.with_replaced_id(value jsonb, former uuid, now uuid) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT regexp_replace(
           regexp_replace(app.with_other_ids(value, jsonb_build_object(former, now))::text,
                          '("' || now || '")((?:, "[^"]*")*), "' || now || '"', '\1\2', 'gi'),
           '(' || now || ')((?:,[^",]*)*),' || now, '\1\2', 'gi')::jsonb
$$;

-- Deletes an entry. With replaces, all that has or names it gets the replacement before, or none at all for a type: tasks
-- with their history, and saved views. As with another list, no webhook, rule or notification is set off. What something
-- still has or names after that is only deactivated, and deleted is false.
-- What is returned also names what the acting account does not see, so it is only for app.record_entry_lists.
CREATE FUNCTION app.delete_catalog_entry(
  kind text, entry uuid, replaces boolean, replacement uuid, OUT deleted boolean, OUT tasks uuid[], OUT views uuid[]
)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  webhooks CONSTANT text := COALESCE(current_setting('buketz.webhooks', true), '');
  entries  CONSTANT text := 'task_' || kind;
  its      record;
  gone     record;
  users    uuid[];
  fits     boolean;
  used     boolean;
BEGIN
  IF kind NOT IN ('status', 'type') THEN
    RAISE EXCEPTION 'unknown kind of list' USING ERRCODE = 'check_violation';
  END IF;
  EXECUTE format('SELECT l.id, l.workspace_id, l.project_id FROM app.%I l
                   WHERE l.id = (SELECT e.list_id FROM app.%I e WHERE e.id = $1) FOR UPDATE', kind || '_list', entries)
     INTO its USING entry;
  IF its.id IS NULL OR NOT app.can_manage_field(its.workspace_id, its.project_id) OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to manage the list' USING ERRCODE = 'insufficient_privilege';
  END IF;
  tasks := '{}';
  views := '{}';
  EXECUTE format('SELECT ARRAY(SELECT j.id FROM app.project j WHERE j.%I = $1)', kind || '_list_id') INTO users USING its.id;
  PERFORM app.lock_project_lists(users);
  PERFORM app.hold_tasks_in(users);
  -- Only now: whoever gives a task the entry holds the task first. Waits for what comes without that lock.
  EXECUTE format('SELECT e.name, e.active, %s FROM app.%I e WHERE e.id = $1 FOR UPDATE',
                 CASE kind WHEN 'status' THEN 'e.category, e.is_default_done' ELSE 'NULL AS category, false AS is_default_done' END,
                 entries) INTO gone USING entry;
  IF gone.is_default_done OR gone.active AND gone.category = 'open' AND NOT EXISTS (
    SELECT 1 FROM app.task_status s WHERE s.list_id = its.id AND s.id <> entry AND s.active AND s.category = 'open') THEN
    RAISE EXCEPTION 'the list needs this status' USING ERRCODE = 'check_violation';
  END IF;

  IF replaces THEN
    IF replacement IS NULL THEN
      fits := kind = 'type';
    ELSE
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM app.%I e WHERE e.id = $1 AND e.id <> $2 AND e.list_id = $3 AND e.active %s)',
                     entries, CASE kind WHEN 'status' THEN 'AND e.category = $4' END)
         INTO fits USING replacement, entry, its.id, gone.category;
    END IF;
    IF NOT fits THEN
      RAISE EXCEPTION 'no such replacement' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM set_config('buketz.webhooks', 'off', true);
    EXECUTE format(
      'WITH changed AS (
         UPDATE app.task t SET %1$I = $2 WHERE t.%1$I = $1 RETURNING t.id, t.workspace_id
       ), told AS (
         INSERT INTO app.task_history (task_id, workspace_id, field, old_value, new_value)
         SELECT c.id, c.workspace_id, $3, to_jsonb($1), to_jsonb($2) FROM changed c ORDER BY c.id
       )
       SELECT COALESCE(array_agg(c.id), ''{}'') FROM changed c', kind || '_id')
       INTO tasks USING entry, replacement, kind;
    PERFORM set_config('buketz.webhooks', webhooks, true);
    IF replacement IS NOT NULL THEN
      WITH changed AS (
        UPDATE app.saved_view v SET options = app.with_replaced_id(v.options, entry, replacement)
         WHERE v.workspace_id = its.workspace_id AND v.options::text ~* entry::text RETURNING v.id
      ), personal AS (
        UPDATE app.workspace_view v SET options = app.with_replaced_id(v.options, entry, replacement)
         WHERE v.workspace_id = its.workspace_id AND v.options::text ~* entry::text RETURNING v.id)
      SELECT COALESCE(array_agg(c.id), '{}') INTO views
        FROM (SELECT x.id FROM changed x UNION ALL SELECT y.id FROM personal y) c;
    END IF;
  END IF;

  EXECUTE format('SELECT EXISTS (SELECT 1 FROM app.task t WHERE t.%I = $1)', kind || '_id') INTO used USING entry;
  -- Rules as a whole row, wherever one names it. An import reads what it names later than now.
  used := used
    OR EXISTS (SELECT 1 FROM app.automation a
                WHERE a.workspace_id = its.workspace_id AND to_jsonb(a)::text ~* entry::text)
    OR EXISTS (SELECT 1 FROM app.task_import i
                WHERE i.workspace_id = its.workspace_id AND i.status <> 'executed'
                  AND (i.mapping::text ~* entry::text OR EXISTS (
                    SELECT 1 FROM app.task_import_item x WHERE x.import_id = i.id AND x.result::text ~* entry::text)));
  deleted := NOT used;
  IF used THEN
    EXECUTE format('UPDATE app.%I e SET active = false WHERE e.id = $1 AND e.active', entries) USING entry;
    RETURN;
  END IF;
  INSERT INTO app.deleted_catalog_entry (id, workspace_id, project_id, name)
  VALUES (entry, its.workspace_id, its.project_id, gone.name);
  EXECUTE format('DELETE FROM app.%I e WHERE e.id = $1', entries) USING entry;
END;
$$;

REVOKE EXECUTE ON FUNCTION
  app.keep_entry_names(), app.count_entry_tasks(text, uuid), app.with_replaced_id(jsonb, uuid, uuid),
  app.delete_catalog_entry(text, uuid, boolean, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.count_entry_tasks(text, uuid), app.delete_catalog_entry(text, uuid, boolean, uuid)
  TO buketz_app;
