-- Pages carry values of custom fields too: of those of the workspace and, in a project, of its own. A page has no
-- binding, a value alone puts a field on it. The values count as a part of its title, like its labels: every change of them
-- is a new entry of app.page_version.

ALTER TABLE app.field_value
  ADD COLUMN page_id uuid,
  ADD CONSTRAINT field_value_page_fkey FOREIGN KEY (page_id, workspace_id)
    REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  ADD CONSTRAINT field_value_page_definition_key UNIQUE (page_id, definition_id),
  DROP CONSTRAINT field_value_check,
  ADD CONSTRAINT field_value_owner_check CHECK (num_nonnulls(task_id, project_id, page_id) = 1);
-- By id of the field. Pages had none before.
ALTER TABLE app.page_version ADD COLUMN field_values jsonb NOT NULL DEFAULT '{}';

-- The subselects are subject to the policies of app.page.
ALTER POLICY field_value_select ON app.field_value
  USING (CASE WHEN task_id IS NOT NULL
              THEN EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
                AND (private_in IS NULL OR EXISTS (
                     SELECT 1 FROM app.task_project tp
                      WHERE tp.task_id = field_value.task_id AND tp.grants
                        AND tp.project_id = ANY (field_value.private_in)))
              WHEN page_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id)
              ELSE project_id IN (SELECT app.places_with_permission('project.view')) END);
ALTER POLICY field_value_insert ON app.field_value
  WITH CHECK (CASE WHEN page_id IS NOT NULL
                   THEN EXISTS (SELECT 1 FROM app.page p
                                 WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit'))
                   ELSE app.can_change_field_value(task_id, project_id) END);
ALTER POLICY field_value_delete ON app.field_value
  USING (CASE WHEN page_id IS NOT NULL
              THEN EXISTS (SELECT 1 FROM app.page p
                            WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit'))
              ELSE app.can_change_field_value(task_id, project_id) END);

-- Not for the functions below, which change the values of all pages.
CREATE TRIGGER field_value_page_editors_added AFTER INSERT ON app.field_value
  FOR EACH ROW WHEN (NEW.page_id IS NOT NULL AND CURRENT_USER = 'buketz_app')
  EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER field_value_page_editors_removed AFTER DELETE ON app.field_value
  FOR EACH ROW WHEN (OLD.page_id IS NOT NULL AND CURRENT_USER = 'buketz_app')
  EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER field_value_page_locked_added AFTER INSERT ON app.field_value
  FOR EACH ROW WHEN (NEW.page_id IS NOT NULL AND CURRENT_USER = 'buketz_app')
  EXECUTE FUNCTION app.check_page_unlocked();
CREATE TRIGGER field_value_page_locked_removed AFTER DELETE ON app.field_value
  FOR EACH ROW WHEN (OLD.page_id IS NOT NULL AND CURRENT_USER = 'buketz_app')
  EXECUTE FUNCTION app.check_page_unlocked();

-- A page that has moved keeps the values of fields of the project it left. Whoever sees the page may know what such a
-- field and its options are called, but not that the project exists: shown only within withPageFields
-- (src/lib/fields/page-values.ts), because the row names it.
CREATE POLICY field_definition_page_select ON app.field_definition FOR SELECT
  USING (id IN (SELECT v.definition_id FROM app.field_value v
                 WHERE v.page_id = ANY (NULLIF(current_setting('buketz.page_fields_of', true), '')::uuid[])));

-- What an entry of app.page_version holds.
CREATE FUNCTION app.page_field_values(page uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(jsonb_object_agg(v.definition_id, app.field_value_json(v)), '{}')
    FROM app.field_value v WHERE v.page_id = page
$$;

-- As before, but not for what the database does with all pages, see app.add_page_entries.
DROP TRIGGER page_locked ON app.page;
CREATE TRIGGER page_locked AFTER UPDATE ON app.page
  FOR EACH ROW WHEN (OLD.protection = 'locked' AND app.acting_account() IS NOT NULL
                     AND (OLD.title IS DISTINCT FROM NEW.title OR OLD.type_id IS DISTINCT FROM NEW.type_id
                          OR OLD.title_version IS DISTINCT FROM NEW.title_version))
  EXECUTE FUNCTION app.refuse_locked_page();

-- Adds the entry of a change of values to each of the pages, also to those that are locked, restricted or in the trash,
-- like insertTitle and updateTitle in src/lib/pages/write.ts. The caller holds the lock of the tree and those of the pages.
CREATE FUNCTION app.add_page_entries(pages uuid[], account uuid, token uuid)
  RETURNS TABLE (id uuid, workspace_id uuid, place_id uuid, version integer, deleted boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  acting CONSTANT text := COALESCE(current_setting('buketz.acting_account', true), '');
BEGIN
  PERFORM set_config('buketz.acting_account', '', true);
  INSERT INTO app.page_version (page_id, workspace_id, number, title, label_ids, field_values, content,
                                created_by, created_by_token)
  SELECT p.id, p.workspace_id, app.next_page_version(p.id), p.title,
         ARRAY(SELECT l.label_id FROM app.page_label l WHERE l.page_id = p.id ORDER BY 1), app.page_field_values(p.id),
         CASE WHEN h.state_revision IS NULL THEN v.content END, account, token
    FROM app.page p JOIN app.page_head h ON h.page_id = p.id
    LEFT JOIN app.page_version v ON v.page_id = p.id AND v.number = p.title_version
   WHERE p.id = ANY (pages) ORDER BY p.id;
  -- As saveSoon in src/lib/pages/content-sql.ts. With its text the entry is a version already.
  INSERT INTO app.job AS j (type, key, payload, run_at, max_attempts)
  SELECT 'page_version', h.page_id, jsonb_build_object('pageId', h.page_id), now() + interval '5 minutes', 2147483647
    FROM app.page_head h WHERE h.page_id = ANY (pages) AND h.state_revision IS NOT NULL
  ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL
  DO UPDATE SET run_at = LEAST(excluded.run_at, j.created_at + interval '30 minutes');
  RETURN QUERY
    UPDATE app.page p SET version = p.version + 1 WHERE p.id = ANY (pages)
    RETURNING p.id, p.workspace_id, p.place_id, p.version, p.deleted_at IS NOT NULL;
  PERFORM set_config('buketz.acting_account', acting, true);
END;
$$;
-- The same where no person has changed the values, with the changes that clients follow.
CREATE FUNCTION app.record_page_entries(pages uuid[]) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.append_changes(c.workspace_id, c.place_id, 'page', 'upsert', c.ids, c.versions)
    FROM (SELECT e.workspace_id, e.place_id, array_agg(e.id ORDER BY e.id) AS ids,
                 array_agg(e.version ORDER BY e.id) AS versions
            FROM app.add_page_entries(pages, NULL, NULL) e WHERE NOT e.deleted
           GROUP BY e.workspace_id, e.place_id ORDER BY e.workspace_id, e.place_id) c
$$;
REVOKE EXECUTE ON FUNCTION app.add_page_entries(uuid[], uuid, uuid), app.record_page_entries(uuid[]) FROM PUBLIC;

-- As before, with the values.
CREATE OR REPLACE FUNCTION app.save_page_version(page uuid, saved integer, saved_blocks jsonb, why text, label text)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
  -- All of one length, one entry per actor.
  accounts uuid[];
  tokens uuid[];
  latest timestamptz[];
  added integer;
  -- What is saved.
  found_revision integer;
  found_blocks jsonb := saved_blocks;
BEGIN
  -- The lock of the head orders the changes of the content.
  SELECT p.workspace_id, p.title, h.revision, COALESCE(h.covered_revision, 0) AS covered,
         ARRAY(SELECT l.label_id FROM app.page_label l WHERE l.page_id = p.id ORDER BY 1) AS label_ids,
         app.page_field_values(p.id) AS field_values INTO found_page
    FROM app.page p JOIN app.page_head h ON h.page_id = p.id
   WHERE p.id = page AND p.deleted_at IS NULL
     AND (app.may_write_page(p.id, p.place_id) OR (app.acting_account() IS NULL AND why = 'automatic'))
     FOR UPDATE OF h;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the page cannot be edited' USING ERRCODE = 'insufficient_privilege';
  END IF;
  found_revision := COALESCE(saved, found_page.revision);

  -- The changes of the content, and those of title and labels since the last version with content.
  SELECT array_agg(o.account ORDER BY o.at, o.account, o.token), array_agg(o.token ORDER BY o.at, o.account, o.token),
         array_agg(o.latest ORDER BY o.at, o.account, o.token)
    INTO accounts, tokens, latest
    FROM (
      SELECT x.account, x.token, min(x.at) AS at, max(x.at) AS latest FROM (
        SELECT c.created_by AS account, c.created_by_token AS token, c.created_at AS at
          FROM app.page_change c
         WHERE c.page_id = page AND c.revision > found_page.covered AND c.revision <= found_revision
        UNION ALL
        SELECT v.created_by, v.created_by_token, v.created_at
          FROM app.page_version v
         WHERE v.page_id = page AND v.number > COALESCE((
                 SELECT max(l.number) FROM app.page_version l
                  WHERE l.page_id = page AND (l.content IS NOT NULL OR l.blocks IS NOT NULL)), 0)
      ) x GROUP BY x.account, x.token
    ) o;
  -- Whoever asks for a version gets one. Otherwise only what is new counts, and an older revision
  -- never comes after a newer one.
  IF why <> 'requested' AND (accounts IS NULL OR found_revision < found_page.covered) THEN
    RETURN NULL;
  END IF;
  -- What the agent itself has changed before belongs to its own version.
  IF why = 'before_agent' AND NOT EXISTS (
    SELECT 1 FROM unnest(accounts, tokens) o (account, token)
     WHERE (o.account, o.token) IS DISTINCT FROM (app.acting_account(), app.acting_token())
  ) THEN
    RETURN NULL;
  END IF;

  IF found_blocks IS NULL THEN
    SELECT v.blocks INTO found_blocks FROM app.page_version v
     WHERE v.page_id = page AND v.revision = found_revision ORDER BY v.number DESC LIMIT 1;
  END IF;
  IF found_blocks IS NULL THEN
    SELECT c.content INTO found_blocks FROM app.page_content c
     WHERE c.page_id = page AND c.revision = found_revision;
  END IF;
  IF found_blocks IS NULL THEN
    RETURN NULL;
  END IF;

  added := app.next_page_version(page);
  -- Nobody asked for the one that the worker saves.
  INSERT INTO app.page_version (page_id, workspace_id, number, title, label_ids, field_values, reason, name,
                                revision, format, blocks, created_by, created_by_token, created_at, last_change_at)
  VALUES (page, found_page.workspace_id, added, found_page.title, found_page.label_ids, found_page.field_values, why,
          label, found_revision,
          (found_blocks->>'formatVersion')::integer, found_blocks,
          CASE WHEN why <> 'automatic' THEN app.acting_account() END,
          CASE WHEN why <> 'automatic' THEN app.acting_token() END, clock_timestamp(),
          -- Whoever asks for a version does something of their own, the others are as old as what they hold. One of
          -- an older text is as old as that, whatever became of the title since.
          CASE WHEN why <> 'requested' THEN COALESCE(
            (SELECT c.created_at FROM app.page_change c
              WHERE c.page_id = page AND c.revision = found_revision AND found_revision < found_page.revision),
            (SELECT max(l.at) FROM unnest(latest) l (at))) END);
  INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id, token_id, token_name,
                                      last_change_at)
  SELECT page, found_page.workspace_id, added, o.position, o.account, o.token,
         (SELECT t.name FROM app.api_token t WHERE t.id = o.token), o.latest
    FROM unnest(accounts, tokens, latest) WITH ORDINALITY o (account, token, latest, position)
   WHERE o.account IS NOT NULL;
  UPDATE app.page_head h SET covered_revision = GREATEST(found_page.covered, found_revision) WHERE h.page_id = page;
  RETURN added;
END;
$$;

-- As before, also where a page has the value.
CREATE OR REPLACE FUNCTION app.is_concealed_value(v app.field_value) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN (v).page_id IS NOT NULL
              THEN app.is_concealed((SELECT g.place_id FROM app.page g WHERE g.id = (v).page_id))
              WHEN (v).task_id IS NULL THEN app.is_concealed((v).project_id)
              ELSE app.is_concealed_task((v).task_id) OR app.is_hidden_value(v) END
$$;

CREATE OR REPLACE FUNCTION app.trashed_field_keys(f uuid) RETURNS SETOF text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.demand_field_conversion(f);
  RETURN QUERY
  SELECT DISTINCT app.field_value_key(app.field_value_json(v))
    FROM app.field_value v
    JOIN app.task t ON t.id = v.task_id AND t.deleted_at IS NOT NULL
   WHERE v.definition_id = f AND app.has_task_project_permission(t.id, 'project.edit') AND NOT app.is_hidden_value(v)
  UNION
  SELECT app.field_value_key(app.field_value_json(v))
    FROM app.field_value v
    JOIN app.page g ON g.id = v.page_id AND g.deleted_at IS NOT NULL
   WHERE v.definition_id = f AND app.has_place_permission(g.place_id, 'project.edit');
END;
$$;

CREATE OR REPLACE FUNCTION app.lock_field_conversion(f uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held uuid[];
  busy_task uuid;
  busy_project uuid;
  busy_page uuid;
  ws CONSTANT uuid := (SELECT d.workspace_id FROM app.field_definition d WHERE d.id = f);
  -- Pages are changed under the lock of their tree, which comes before that of any page.
  tree_is_free boolean;
  free boolean;
BEGIN
  IF NOT app.can_convert_field(f) OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to convert the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    -- Leaving a block with an error gives back the locks taken in it.
    BEGIN
      tree_is_free := NOT EXISTS (SELECT 1 FROM app.field_value v WHERE v.definition_id = f AND v.page_id IS NOT NULL)
        OR pg_try_advisory_xact_lock(hashtextextended('page_tree:' || ws, 0));
      IF NOT tree_is_free THEN
        RAISE EXCEPTION 'release' USING ERRCODE = 'BZ001';
      END IF;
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
      held := ARRAY(
        SELECT g.id FROM app.page g
         WHERE g.id IN (SELECT v.page_id FROM app.field_value v WHERE v.definition_id = f)
           FOR UPDATE OF g SKIP LOCKED);
      PERFORM 1 FROM app.field_definition d WHERE d.id = f FOR UPDATE SKIP LOCKED;
      free := FOUND;
      -- Now that no page gets a value any more: one that just got its first is locked in the next round.
      busy_page := (
        SELECT v.page_id FROM app.field_value v WHERE v.definition_id = f AND v.page_id IS NOT NULL
        EXCEPT SELECT unnest(held) LIMIT 1);
      IF busy_task IS NULL AND busy_project IS NULL AND busy_page IS NULL AND free THEN
        RETURN;
      END IF;
      RAISE EXCEPTION 'release' USING ERRCODE = 'BZ001';
    EXCEPTION WHEN SQLSTATE 'BZ001' THEN
      NULL;
    END;
    BEGIN
      IF NOT tree_is_free THEN
        PERFORM app.lock_page_tree(ws);
      ELSIF busy_task IS NOT NULL THEN
        PERFORM 1 FROM app.task t WHERE t.id = busy_task FOR NO KEY UPDATE;
      ELSIF busy_project IS NOT NULL THEN
        PERFORM 1 FROM app.project p WHERE p.id = busy_project FOR NO KEY UPDATE;
      ELSIF busy_page IS NOT NULL THEN
        PERFORM 1 FROM app.page g WHERE g.id = busy_page FOR UPDATE;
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

CREATE OR REPLACE FUNCTION app.convert_field(f uuid, new_type text, conversions jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous app.field_value[];
  changed_projects jsonb;
  changed_pages jsonb;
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
    INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, project_id, page_id,
                                 text_value, number_value, date_value, boolean_value, option_id, option_ids, private_in)
    SELECT v.workspace_id, f, new_type, v.task_id, v.project_id, v.page_id,
           CASE WHEN new_type = 'text' THEN m.value #>> '{}' END,
           CASE WHEN new_type = 'number' THEN (m.value #>> '{}')::double precision END,
           CASE WHEN new_type = 'date' THEN (m.value #>> '{}')::date END,
           CASE WHEN new_type = 'checkbox' THEN (m.value #>> '{}')::boolean END,
           CASE WHEN new_type = 'single_select' THEN (m.value #>> '{}')::uuid END,
           CASE WHEN new_type = 'multi_select'
                THEN ARRAY(SELECT e.id::uuid FROM jsonb_array_elements_text(m.value) WITH ORDINALITY AS e (id, number)
                            ORDER BY e.number) END,
           v.private_in
      FROM unnest(previous) v
      JOIN jsonb_to_recordset(conversions) AS m (key text, value jsonb)
        ON m.key = app.field_value_key(app.field_value_json(v))
     WHERE NULLIF(m.value, 'null') IS NOT NULL;

    INSERT INTO app.task_history (task_id, workspace_id, field, old_value, new_value)
    SELECT v.task_id, v.workspace_id, 'customFields.' || f, app.field_value_json(v), NULLIF(m.value, 'null')
      FROM unnest(previous) v
      JOIN jsonb_to_recordset(conversions) AS m (key text, value jsonb)
        ON m.key = app.field_value_key(app.field_value_json(v))
     WHERE v.task_id IS NOT NULL AND NOT app.is_hidden_value(v)
     ORDER BY v.task_id;
    -- Values are part of the object: the new time makes the trigger count the version of the task.
    UPDATE app.task t SET updated_at = clock_timestamp()
     WHERE t.id IN (SELECT v.task_id FROM unnest(previous) v WHERE NOT app.is_hidden_value(v));
    WITH counted AS (
      UPDATE app.project p SET version = p.version + 1
       WHERE p.id IN (SELECT v.project_id FROM unnest(previous) v)
      RETURNING p.id, p.version
    )
    SELECT jsonb_agg(jsonb_build_object('id', c.id, 'version', c.version) ORDER BY c.id)
      INTO changed_projects FROM counted c;
    SELECT jsonb_agg(jsonb_build_object('id', e.id, 'placeId', e.place_id, 'version', e.version) ORDER BY e.id)
      INTO changed_pages
      FROM app.add_page_entries(ARRAY(
             SELECT v.page_id FROM unnest(previous) v
               JOIN jsonb_to_recordset(conversions) AS m (key text, value jsonb)
                 ON m.key = app.field_value_key(app.field_value_json(v))
              WHERE v.page_id IS NOT NULL
                AND app.field_value_json(v) IS DISTINCT FROM NULLIF(m.value, 'null')),
             app.acting_account(), app.acting_token()) e
     WHERE NOT e.deleted;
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
                FROM unnest(previous) v
               WHERE v.task_id IS NOT NULL AND NOT app.is_hidden_value(v)),
    'projects', COALESCE(changed_projects, '[]'),
    'pages', COALESCE(changed_pages, '[]'),
    'projectFields', COALESCE(changed_bindings, '[]'));
END;
$$;

-- As before. The pages that name the account lose the value with an entry that names nobody, like the history of a task.
CREATE OR REPLACE FUNCTION app.delete_account(target uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  fields uuid[];
  entries uuid[];
  pages uuid[];
  result jsonb;
BEGIN
  PERFORM app.begin_account_action();
  -- Whoever changes a page holds the lock of its tree and waits for others that are taken here. With it no page gets a
  -- value that names the account.
  PERFORM app.lock_page_tree(w.id)
     FROM (SELECT m.workspace_id FROM app.workspace_member m WHERE m.user_id = target
           UNION SELECT v.workspace_id FROM app.field_value v WHERE v.account_id = target AND v.page_id IS NOT NULL
           ORDER BY 1) w (id);
  pages := ARRAY(
    SELECT g.id FROM app.page g
     WHERE g.id IN (SELECT v.page_id FROM app.field_value v WHERE v.account_id = target)
     ORDER BY g.id FOR UPDATE);
  -- app.remove_account_base_defaults changes them.
  fields := ARRAY(
    SELECT f.id FROM app.base_field_with_trash f
     WHERE f.type = 'person' AND f.default_value = to_jsonb(target)
     ORDER BY f.id FOR NO KEY UPDATE);
  entries := ARRAY(
    SELECT b.id FROM app.base_entry_with_trash b
     WHERE b.id IN (SELECT v.entry_id FROM app.base_values_of_account(target) v)
     ORDER BY b.id FOR NO KEY UPDATE OF b);
  BEGIN
    DELETE FROM app.field_value v WHERE v.account_id = target AND v.page_id IS NOT NULL;
    result := app.delete_account_outside_bases(target);
    IF result ->> 'status' <> 'deleted' THEN
      -- Leaving the block with an error brings the values back.
      RAISE EXCEPTION 'keep' USING ERRCODE = 'BZ001';
    END IF;
  EXCEPTION WHEN SQLSTATE 'BZ001' THEN
    RETURN result;
  END;
  -- From the lock on the account on, no value can name it any more.
  IF EXISTS (SELECT 1 FROM app.base_values_of_account(target) v WHERE v.entry_id <> ALL (entries)) THEN
    RAISE EXCEPTION 'could not serialize the change of an account' USING ERRCODE = 'serialization_failure';
  END IF;
  WITH named AS (
    SELECT v.entry_id, array_agg(v.field_id::text) AS keys
      FROM app.base_values_of_account(target) v GROUP BY v.entry_id
  ), emptied AS (
    UPDATE app.base_entry_with_trash b
       SET doc = b.doc - n.keys, version = b.version + 1, updated_at = now(),
           changed = b.changed || (SELECT jsonb_object_agg(k, b.version + 1) FROM unnest(n.keys) k)
      FROM named n WHERE b.id = n.entry_id
    RETURNING b.id
  )
  SELECT COALESCE(array_agg(m.id), '{}') INTO entries FROM emptied m;
  PERFORM app.append_changes(g.workspace_id, g.base_id, g.type, 'upsert', g.ids, g.versions)
     FROM (SELECT c.workspace_id, c.base_id, c.type,
                  array_agg(c.id ORDER BY c.id) AS ids, array_agg(c.version ORDER BY c.id) AS versions
             FROM (SELECT f.workspace_id, f.base_id, 'base_field' AS type, f.id, f.version
                     FROM app.base_field f WHERE f.id = ANY (fields)
                   UNION ALL
                   SELECT b.workspace_id, b.base_id, 'base_entry', b.id, b.version
                     FROM app.base_entry b
                    WHERE b.id = ANY (entries) AND b.table_id IN (SELECT bt.id FROM app.base_table bt)) c
            GROUP BY c.workspace_id, c.base_id, c.type
            ORDER BY c.workspace_id, c.base_id, c.type) g;
  PERFORM app.record_page_entries(pages);
  RETURN result;
END;
$$;

-- As before, and the values that a project leaves behind at pages elsewhere.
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

-- As before, also for the text of a field at a page.
CREATE OR REPLACE FUNCTION app.file_mention_sources()
  RETURNS TABLE (source text, held_in text, object_id text, part text, workspace_id text, rewritten boolean, body text)
  LANGUAGE sql IMMUTABLE
AS $$
  VALUES
    ('task', 'task', 'r.id', '''''', 'r.workspace_id', true, 'r.description'),
    -- The current text while somebody writes it, before it becomes the description above.
    ('task_text', 'task_description_head', 'r.task_id', '''''', 'r.workspace_id', true, 'r.text'),
    ('task_version', 'task_version', 'r.task_id', 'r.number::text', 'r.workspace_id', false, 'r.description'),
    ('task_comment', 'task_comment', 'r.task_id', 'r.id::text', 'r.workspace_id', true, 'r.body'),
    ('field_value', 'field_value', 'COALESCE(r.task_id, r.project_id, r.page_id)', 'r.id::text', 'r.workspace_id', true, 'r.text_value'),
    ('entry', 'base_entry_with_trash', 'r.id', '''''', 'r.workspace_id', true,
     'CASE WHEN r.doc::text ~ ''/(files|dateien|html-pages)/'' THEN r.doc::text END'),
    ('entry_text', 'base_entry_description', 'r.entry_id', '''''', 'r.workspace_id', true, 'r.text'),
    ('entry_comment', 'base_comment', 'r.entry_id', 'r.id::text', 'r.workspace_id', true, 'r.body'),
    ('entry_change', 'base_history_change', 'r.entry_id', 'r.operation_id::text',
     '(SELECT t.workspace_id FROM app.base_table_with_trash t WHERE t.id = r.table_id)', true,
     'concat(jsonb_path_query_array(r.before, ''$.*''), jsonb_path_query_array(r.after, ''$.*''))'),
    ('page', 'page_content', 'r.page_id', '''''', 'r.workspace_id', true, 'r.content::text'),
    ('page_version', 'page_version', 'r.page_id', 'r.number::text', 'r.workspace_id', false,
     'COALESCE(r.content, r.blocks::text)'),
    -- What stands on it. The files that its elements show or link to are in app.board_file_usage.
    ('board', 'board_content', 'r.board_id', '''''', 'r.workspace_id', true, 'r.body'),
    ('board_version', 'board_version', 'r.board_id', 'r.number::text', 'r.workspace_id', false, 'r.elements::text'),
    ('app', 'base_app_draft', 'r.id', '''''', 'r.workspace_id', true, 'r.document::text'),
    ('app_version', 'base_app_version', 'r.app_id', 'r.number::text', 'r.workspace_id', false, 'r.document::text')
$$;

CREATE OR REPLACE FUNCTION app.file_uses(files uuid[])
  RETURNS TABLE (file_id uuid, kind text, object_id uuid, place_id uuid, reason text, also uuid[])
  LANGUAGE sql STABLE
AS $$
  WITH target AS MATERIALIZED (
    SELECT f.id, f.workspace_id, f.place_id FROM app.file f WHERE f.id = ANY (files)
  ), named AS MATERIALIZED (
    SELECT DISTINCT m.source, m.object_id, m.file_id FROM target f JOIN app.file_mention m ON m.file_id = f.id
  ), used AS (
    SELECT a.file_id, 'task' AS kind, t.id AS object_id, a.project_id AS place_id, 'content' AS reason,
           t.deleted_at IS NOT NULL AS deleted
      FROM target f JOIN app.task_attachment a ON a.file_id = f.id JOIN app.task t ON t.id = a.task_id
    UNION ALL
    SELECT r.file_id, 'entry', e.id, r.base_id, 'content',
           e.deleted_at IS NOT NULL OR t.deleted_at IS NOT NULL OR COALESCE(c.away, false)
      FROM target f JOIN app.base_entry_file r ON r.file_id = f.id
      JOIN app.base_entry_with_trash e ON e.id = r.entry_id
      JOIN app.base_table_with_trash t ON t.id = e.table_id
      LEFT JOIN app.base_field_with_trash c ON c.id = r.field_id
    UNION ALL
    SELECT u.file_id, 'page', p.id, p.place_id, 'content', p.deleted_at IS NOT NULL
      FROM target f JOIN app.page_file_usage u ON u.file_id = f.id JOIN app.page p ON p.id = u.page_id
    UNION ALL
    SELECT u.file_id, 'board', b.id, b.place_id, 'content', b.deleted_at IS NOT NULL
      FROM target f JOIN app.board_file_usage u ON u.file_id = f.id JOIN app.board b ON b.id = u.board_id
    UNION ALL
    -- Pages and boards whose last changes the worker has not followed yet, by what stands in them. As in
    -- app.files_of_pages.
    SELECT f.id, CASE WHEN g.id IS NULL THEN 'board' ELSE 'page' END, c.id, c.place_id, 'content',
           COALESCE(g.deleted_at, b.deleted_at) IS NOT NULL
      FROM app.content c
     CROSS JOIN LATERAL (
       SELECT encode(h.yjs_update, 'escape') AS body FROM app.content_change h
        WHERE h.content_id = c.id AND h.revision > COALESCE(c.followed, -1)
       UNION ALL
       SELECT encode(s.state, 'escape') FROM app.content_checkpoint s
        WHERE s.content_id = c.id AND s.revision > COALESCE(c.followed, -1)
       UNION ALL
       SELECT c.markdown
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
      JOIN target f ON f.id = i.id
      LEFT JOIN app.page g ON g.id = c.id
      LEFT JOIN app.board b ON b.id = c.id
     WHERE c.workspace_id IN (SELECT t.workspace_id FROM target t) AND c.workspace_id = f.workspace_id
       AND (c.followed IS NULL OR c.followed < c.revision)
    UNION ALL
    SELECT m.file_id, 'task', t.id, tp.project_id,
           CASE m.source WHEN 'task_comment' THEN 'comment' WHEN 'task_version' THEN 'earlier_version' ELSE 'content' END,
           t.deleted_at IS NOT NULL
      FROM named m JOIN app.task t ON t.id = m.object_id LEFT JOIN app.task_project tp ON tp.task_id = t.id
     WHERE m.source IN ('task', 'task_text', 'task_version', 'task_comment')
    UNION ALL
    SELECT m.file_id, 'task', t.id, tp.project_id, 'content', t.deleted_at IS NOT NULL
      FROM target f JOIN app.file_mention m ON m.file_id = f.id AND m.source = 'field_value'
      JOIN app.field_value v ON v.id = m.part::uuid
      JOIN app.task t ON t.id = v.task_id
      LEFT JOIN LATERAL (
        SELECT x.project_id FROM app.task_project x WHERE v.private_in IS NULL AND x.task_id = t.id
        UNION ALL
        SELECT pl.id FROM app.place pl WHERE pl.id = ANY (v.private_in)) tp ON true
     WHERE v.private_in IS NULL OR tp.project_id IS NOT NULL
    UNION ALL
    SELECT m.file_id, 'entry', e.id, e.base_id,
           CASE m.source WHEN 'entry_comment' THEN 'comment' WHEN 'entry_change' THEN 'earlier_version' ELSE 'content' END,
           e.deleted_at IS NOT NULL OR t.deleted_at IS NOT NULL
      FROM named m JOIN app.base_entry_with_trash e ON e.id = m.object_id
      JOIN app.base_table_with_trash t ON t.id = e.table_id
     WHERE m.source IN ('entry', 'entry_text', 'entry_comment', 'entry_change')
    UNION ALL
    SELECT m.file_id, 'page', p.id, p.place_id,
           CASE m.source WHEN 'page_version' THEN 'earlier_version' ELSE 'content' END, p.deleted_at IS NOT NULL
      FROM named m JOIN app.page p ON p.id = m.object_id
     WHERE m.source IN ('page', 'page_version', 'field_value')
    UNION ALL
    SELECT m.file_id, 'board', b.id, b.place_id,
           CASE m.source WHEN 'board_version' THEN 'earlier_version' ELSE 'content' END, b.deleted_at IS NOT NULL
      FROM named m JOIN app.board b ON b.id = m.object_id
     WHERE m.source IN ('board', 'board_link', 'board_version')
    UNION ALL
    SELECT m.file_id, 'app', a.id, a.base_id, 'content', a.deleted_at IS NOT NULL
      FROM named m JOIN app.base_app a ON a.id = m.object_id
     WHERE m.source = 'app'
    UNION ALL
    -- The last version is the one that is published.
    SELECT m.file_id, 'app', a.id, a.base_id,
           CASE WHEN m.part = (SELECT max(v.number)::text FROM app.base_app_version v WHERE v.app_id = a.id)
                THEN 'content' ELSE 'earlier_version' END, a.deleted_at IS NOT NULL
      FROM target f JOIN app.file_mention m ON m.file_id = f.id AND m.source = 'app_version'
      JOIN app.base_app a ON a.id = m.object_id
    UNION ALL
    SELECT m.file_id, 'project', p.id, p.id, 'content', false
      FROM named m JOIN app.project p ON p.id = m.object_id
     WHERE m.source = 'field_value'
    UNION ALL
    -- Texts of places and of what belongs to them as a whole, of which there are few.
    SELECT f.id, x.kind, x.id, x.place_id, 'content', false
      FROM (
        SELECT 'project' AS kind, p.id, p.id AS place_id, p.workspace_id, p.description || p.web_links::text AS body
          FROM app.project p
        UNION ALL
        SELECT 'project', d.project_id, d.project_id, d.workspace_id, d.default_value::text
          FROM app.project_field d WHERE d.default_value IS NOT NULL
        UNION ALL
        -- A field of the whole workspace lies in no place.
        SELECT CASE WHEN d.project_id IS NULL THEN 'workspace' ELSE 'project' END,
               COALESCE(d.project_id, d.workspace_id), d.project_id, d.workspace_id, d.description
          FROM app.field_definition d
        UNION ALL
        SELECT 'teamspace', t.id, t.id, t.workspace_id, t.description FROM app.teamspace t
        UNION ALL
        SELECT 'base', b.id, b.id, b.workspace_id, b.description FROM app.base b
        UNION ALL
        SELECT 'base', t.base_id, t.base_id, t.workspace_id, t.description FROM app.base_table_with_trash t
        UNION ALL
        SELECT 'base', d.base_id, d.base_id, d.workspace_id, concat(d.description, d.default_value)
          FROM app.base_field_with_trash d
        UNION ALL
        SELECT 'base', n.base_id, n.base_id, n.workspace_id, n.label FROM app.base_button n
        UNION ALL
        -- Not a view that somebody has for themselves.
        SELECT 'base', v.base_id, v.base_id, v.workspace_id, v.options::text FROM app.base_view v WHERE v.shared
        UNION ALL
        SELECT 'app', a.id, a.base_id, a.workspace_id, a.description FROM app.base_app a
        UNION ALL
        SELECT pl.kind, pl.id, pl.id, r.workspace_id, r.action::text
          FROM app.automation r JOIN app.place pl ON pl.id = r.place_id
      ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
      JOIN target f ON f.id = i.id AND f.workspace_id = x.workspace_id
     WHERE x.workspace_id IN (SELECT t.workspace_id FROM target t)
    UNION ALL
    -- How a page shows a table of a base is a matter of the page, which may be a private one.
    SELECT f.id, 'page', p.id, p.place_id, 'content', p.deleted_at IS NOT NULL
      FROM app.base_page_view v JOIN app.page p ON p.id = v.page_id
     CROSS JOIN LATERAL app.ids_in(v.options::text) AS i (id)
      JOIN target f ON f.id = i.id AND f.workspace_id = v.workspace_id
     WHERE v.workspace_id IN (SELECT t.workspace_id FROM target t)
    UNION ALL
    SELECT f.id, 'page', p.id, p.place_id, 'content', p.deleted_at IS NOT NULL
      FROM app.base_page_form v JOIN app.page p ON p.id = v.page_id
     CROSS JOIN LATERAL app.ids_in(v.settings::text) AS i (id)
      JOIN target f ON f.id = i.id AND f.workspace_id = v.workspace_id
     WHERE v.workspace_id IN (SELECT t.workspace_id FROM target t)
    UNION ALL
    -- As in app.files_of_pages.
    SELECT DISTINCT o.file_id, 'import', m.id, m.place_id, 'pending', false
      FROM target f JOIN app.page_import_origin o ON o.file_id = f.id
      JOIN app.page_import m ON m.place_id = o.place_id AND m.source = o.source
      JOIN app.page_import_item t ON t.import_id = m.id AND t.step = 'content'
    UNION ALL
    -- An import into a base makes the files first and lets the entries name them in the end.
    SELECT o.file_id, 'import', m.id, m.base_id, 'pending', false
      FROM target f JOIN app.base_import_origin o ON o.file_id = f.id
      JOIN app.base_import m ON m.base_id = o.base_id AND m.source = o.source AND m.status <> 'executed'
     WHERE EXISTS (SELECT 1 FROM app.base_import_item t WHERE t.import_id = m.id AND t.step <> 'done')
    UNION ALL
    -- As long as their session lasts, guests put images on the board and take back that they have removed one.
    SELECT o.file_id, 'board', b.id, b.place_id, 'pending', b.deleted_at IS NOT NULL
      FROM target f JOIN app.board_guest_file o ON o.file_id = f.id AND o.guest_id IS NOT NULL AND NOT o.kept
      JOIN app.board b ON b.id = o.board_id
    UNION ALL
    SELECT o.file_id, 'board', b.id, b.place_id, 'pending', b.deleted_at IS NOT NULL
      FROM app.board_guest_removed_file o JOIN target f ON f.id = o.file_id JOIN app.board b ON b.id = o.board_id
  )
  SELECT u.file_id, u.kind, u.object_id, u.place_id,
         CASE WHEN u.deleted OR x.place_id IS NOT NULL THEN 'trash' ELSE u.reason END, u.also
    FROM (
      SELECT *, NULL::uuid[] AS also FROM used
      UNION ALL
      -- Whoever does not see all bases that a formula reads does not see the formula.
      SELECT f.id, 'base', m.base_id, m.base_id, 'content', false, m.bases
        FROM app.base_formula_with_trash m CROSS JOIN LATERAL app.ids_in(m.source) AS i (id)
        JOIN target f ON f.id = i.id AND f.workspace_id = m.workspace_id
       WHERE m.workspace_id IN (SELECT t.workspace_id FROM target t)
    ) u LEFT JOIN app.trashed_place x ON x.place_id = u.place_id
$$;
