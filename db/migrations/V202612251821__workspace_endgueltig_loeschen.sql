-- Deletes workspaces for good when the time in which an owner can take them back is over.
--
-- The worker calls app.purge_workspace until nothing is left. Each call is a transaction of its own that deletes a
-- limited number of rows, and starts by looking what there still is, so it can stop anywhere. It takes the lock that
-- app.restore_workspace takes as well and checks the time again behind it.
--
-- What can be many rows goes first and in parts, so that no cascade carries it along: neither with its task, page or
-- place, nor at last with the workspace, which takes the rest. Whoever adds a table that can grow large names it below;
-- one without a foreign key to its workspace has to be deleted here in any case.
--
-- The triggers that protect something let it through without ending that protection for others: those against accounts
-- where none acts, and the others for this workspace alone, by app.deleted_workspace, which the runtime role cannot
-- write. So do those that keep the last owner and manager and the one that keeps the limits of a token. A new one that
-- refuses to delete does the same.

-- From then on only what tells of the deletion is left: the ids of what is gone, the log of changes and the words of
-- the search.
ALTER TABLE app.deleted_workspace ADD COLUMN emptied_at timestamptz;

-- That it is gone for good is the one thing that stays of it. Nobody does it, so there is no actor.
ALTER TABLE app.account_event
  ALTER COLUMN actor_id DROP NOT NULL,
  DROP CONSTRAINT account_event_action_check,
  ADD CONSTRAINT account_event_action_check CHECK (CASE
    WHEN action IN ('locked', 'unlocked', 'password_reset', 'second_factor_reset', 'deleted')
      THEN actor_id IS NOT NULL AND target_id IS NOT NULL AND workspace_id IS NULL
    ELSE action IN ('workspace_deleted', 'workspace_restored', 'workspace_purged')
      AND (actor_id IS NULL) = (action = 'workspace_purged') AND target_id IS NULL AND workspace_id IS NOT NULL END);

-- Those whose time is over, the longest deleted first.
CREATE FUNCTION app.workspaces_to_purge() RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  RETURN QUERY
    SELECT d.workspace_id FROM app.deleted_workspace d
     WHERE d.purge_started_at IS NOT NULL OR app.workspace_deletion_until(d.deleted_at) <= now()
     ORDER BY d.deleted_at, d.workspace_id;
END;
$$;

-- Deletes up to so many rows and tells whether it was that many. parts: a table and which of its rows x go, in terms
-- of the ids $1, one after the other.
CREATE FUNCTION app.purge_rows(parts text[], ids uuid[], most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  room  integer := most;
  taken integer;
BEGIN
  FOR n IN 1 .. array_length(parts, 1) LOOP
    EXECUTE format('DELETE FROM app.%1$I d WHERE d.ctid = ANY (ARRAY(SELECT x.ctid FROM app.%1$I x WHERE %2$s LIMIT $2))',
                   parts[n][1], parts[n][2]) USING ids, room;
    GET DIAGNOSTICS taken = ROW_COUNT;
    room := room - taken;
    IF room <= 0 THEN
      RETURN true;
    END IF;
  END LOOP;
  RETURN false;
END;
$$;

-- Deletes the jobs that name the workspace or something in it. A failed one would stay forever.
CREATE FUNCTION app.purge_workspace_jobs(ws uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id_pattern CONSTANT text := '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
  named CONSTANT uuid[] := ARRAY(
    SELECT DISTINCT m.id[1]::uuid FROM app.job j
     CROSS JOIN LATERAL regexp_matches(concat_ws(' ', j.key, j.payload), id_pattern, 'g') m (id));
  its   uuid[] := ARRAY[ws] || ARRAY(
    SELECT i.id FROM app.symbol_image i JOIN app.symbol s ON s.id = i.symbol_id
     WHERE i.id = ANY (named) AND s.workspace_id = ws
    -- Most have no workspace_id.
    UNION ALL SELECT n.id FROM app.notification n
     WHERE n.id = ANY (named) AND (
       EXISTS (SELECT 1 FROM app.task o WHERE o.id = n.task_id AND o.workspace_id = ws)
       OR EXISTS (SELECT 1 FROM app.page o WHERE o.id = n.page_id AND o.workspace_id = ws)
       OR EXISTS (SELECT 1 FROM app.project o WHERE o.id = n.project_id AND o.workspace_id = ws)
       OR EXISTS (SELECT 1 FROM app.base_entry_with_trash o WHERE o.id = n.base_entry_id AND o.workspace_id = ws)));
  t     regclass;
  found uuid[];
BEGIN
  FOR t IN
    SELECT c.oid FROM pg_class c
     WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'r'
       AND 2 = (SELECT count(*) FROM pg_attribute a
                 WHERE a.attrelid = c.oid AND a.attname IN ('id', 'workspace_id') AND a.atttypid = 'uuid'::regtype
                   AND NOT a.attisdropped)
  LOOP
    EXECUTE format('SELECT array_agg(x.id) FROM %s x WHERE x.id = ANY ($1) AND x.workspace_id = $2', t)
      INTO found USING named, ws;
    its := its || found;
  END LOOP;
  DELETE FROM app.job j WHERE EXISTS (
    SELECT 1 FROM regexp_matches(concat_ws(' ', j.key, j.payload), id_pattern, 'g') m (id) WHERE m.id[1]::uuid = ANY (its));
END;
$$;

-- As before, but what is being deleted for good can be taken off. What the token reaches gets less, never more.
CREATE OR REPLACE FUNCTION app.api_token_keep_restriction() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  limits CONSTANT text[] := '{workspace_ids,project_ids}';
BEGIN
  IF to_jsonb(NEW) - limits = to_jsonb(OLD) - limits
     AND NEW.workspace_ids <@ OLD.workspace_ids AND NEW.project_ids <@ OLD.project_ids
     AND NOT EXISTS (
       SELECT 1 FROM unnest(OLD.workspace_ids) o (id)
        WHERE o.id <> ALL (NEW.workspace_ids) AND NOT EXISTS (
          SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = o.id AND d.purge_started_at IS NOT NULL))
     AND NOT EXISTS (
       SELECT 1 FROM unnest(OLD.project_ids) o (id)
        WHERE o.id <> ALL (NEW.project_ids) AND NOT EXISTS (
          SELECT 1 FROM app.purged g JOIN app.deleted_workspace d ON d.workspace_id = g.workspace_id
           WHERE g.id = o.id AND d.purge_started_at IS NOT NULL)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'the restriction of a token cannot change' USING ERRCODE = 'check_violation';
END;
$$;

-- Takes the workspace and its places off the tokens that are limited to them and to others. One that is limited to it
-- alone goes: left without a limit it would reach everything its account does.
CREATE FUNCTION app.purge_workspace_tokens(ws uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT x.id, array_remove(x.workspace_ids, ws) AS workspaces, l.places
      FROM app.api_token x
     CROSS JOIN LATERAL (
       SELECT ARRAY(SELECT p.id FROM unnest(x.project_ids) WITH ORDINALITY p (id, n)
                     WHERE NOT EXISTS (SELECT 1 FROM app.purged g WHERE g.id = p.id AND g.workspace_id = ws)
                     ORDER BY p.n) AS places) l
     WHERE x.workspace_ids IS NOT NULL
       AND (ws = ANY (x.workspace_ids) OR cardinality(l.places) < cardinality(x.project_ids))
     ORDER BY x.id FOR UPDATE OF x
  LOOP
    IF cardinality(t.workspaces) + cardinality(t.places) = 0 THEN
      DELETE FROM app.api_token x WHERE x.id = t.id;
    ELSE
      UPDATE app.api_token x SET workspace_ids = t.workspaces, project_ids = t.places WHERE x.id = t.id;
    END IF;
  END LOOP;
END;
$$;

-- Deletes up to so many rows of the workspace, or the workspace itself when next to nothing is left. Tells whether
-- there is more to do now. The foreign keys and triggers clean up as when each object is deleted on its own, also what
-- the storage holds (app.file_removal).
CREATE FUNCTION app.purge_workspace(ws uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Each of them takes many small rows along.
  most_objects CONSTANT integer := greatest(most / 5, 1);
  target      app.deleted_workspace;
  batch       uuid[];
  inner_place app.place;
BEGIN
  PERFORM app.only_for_worker();
  -- Whoever takes it back holds it too. Every statement below sees what they did.
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  SELECT * INTO target FROM app.deleted_workspace d
   WHERE d.workspace_id = ws
     AND (d.purge_started_at IS NOT NULL OR app.workspace_deletion_until(d.deleted_at) <= now());
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF target.purge_started_at IS NULL THEN
    -- Long over, although the worker looks every hour: none ran, or this is a backup from before somebody took it back.
    -- So the owners hear of it again and have a whole week, see app.purge_area. app.account_event tells when it was.
    IF app.workspace_deletion_until(target.deleted_at) < now() - interval '6 hours' THEN
      UPDATE app.deleted_workspace d
         SET deleted_at = d.deleted_at + (now() + interval '7 days' - app.workspace_deletion_until(d.deleted_at))
       WHERE d.workspace_id = ws;
      DELETE FROM app.notification n WHERE n.workspace_id = ws AND n.event = 'workspace_deleted';
      PERFORM app.tell_workspace_owners(ws, 'workspace_deleted');
      RETURN false;
    END IF;
    UPDATE app.deleted_workspace d SET purge_started_at = now() WHERE d.workspace_id = ws;
    PERFORM app.purge_workspace_jobs(ws);
    -- For app.purge_workspace_tokens, when the places are gone.
    INSERT INTO app.purged (id, workspace_id) SELECT pl.id, ws FROM app.place pl WHERE pl.workspace_id = ws
      ON CONFLICT DO NOTHING;
    WITH gone AS (
      DELETE FROM app.public_base b WHERE b.workspace_id = ws RETURNING b.id, b.table_id
    ), noted AS (
      DELETE FROM app.public_base_change c USING gone WHERE c.table_id = gone.table_id
    )
    DELETE FROM app.public_base_ended e USING gone WHERE e.id = gone.id;
    RETURN true;
  END IF;

  IF target.emptied_at IS NOT NULL THEN
    -- Nothing hangs on these.
    IF app.purge_rows(ARRAY[
         ['change', 'x.workspace_id = ANY ($1)'],
         ['search_word', 'x.workspace_id = ANY ($1)'],
         ['purged', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most * 10) THEN
      RETURN true;
    END IF;
    DELETE FROM app.workspace w WHERE w.id = ws;
    INSERT INTO app.account_event (workspace_id, action) VALUES (ws, 'workspace_purged');
    RETURN false;
  END IF;

  -- Imports, so that none that still runs adds anything.
  batch := ARRAY(
    SELECT i.id FROM app.place pl JOIN app.base_import i ON i.base_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT i.id FROM app.place pl JOIN app.page_import i ON i.place_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT i.id FROM app.place pl JOIN app.task_import i ON i.project_id = pl.id WHERE pl.workspace_id = ws);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['base_import_link', 'x.import_id = ANY ($1)'],
      ['base_import_item', 'x.import_id = ANY ($1)'],
      ['page_import_item', 'x.import_id = ANY ($1)'],
      ['task_import_item', 'x.import_id = ANY ($1)'],
      ['base_import', 'x.id = ANY ($1)'],
      ['page_import', 'x.id = ANY ($1)'],
      ['task_import', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(
    SELECT a.id FROM app.place pl JOIN app.automation a ON a.place_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT w.id FROM app.place pl JOIN app.webhook w ON pl.id IN (w.project_id, w.base_id) WHERE pl.workspace_id = ws);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['automation_run', 'x.automation_id = ANY ($1)'],
      ['webhook_delivery', 'x.webhook_id = ANY ($1)'],
      ['automation', 'x.id = ANY ($1)'],
      ['webhook', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(SELECT l.id FROM app.base_history_line l WHERE l.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['base_undo_entry', 'x.undo_id IN (SELECT u.id FROM app.base_undo u WHERE u.line_id = ANY ($1))'],
      ['base_history_part', 'x.line_id = ANY ($1)'],
      ['base_history_change', 'x.line_id = ANY ($1)'],
      ['base_history_line', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(
    SELECT e.id FROM app.place pl
      JOIN app.base_table_with_trash t ON t.base_id = pl.id
      JOIN app.base_entry_with_trash e ON e.table_id = t.id
     WHERE pl.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['base_entry_link_with_trash', 'x.entry_id = ANY ($1)'],
         ['base_entry_link_with_trash', 'x.target_entry_id = ANY ($1)'],
         ['base_comment', 'x.entry_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.base_entry_with_trash e WHERE e.id = ANY (batch);
      DELETE FROM app.search_waiting_entry s WHERE s.entry_id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT t.id FROM app.task t WHERE t.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['task_history', 'x.task_id = ANY ($1)'],
         ['task_version_actor', 'x.task_id = ANY ($1)'],
         ['task_version', 'x.task_id = ANY ($1)'],
         ['task_description_change', 'x.task_id = ANY ($1)'],
         ['task_comment', 'x.task_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.task t WHERE t.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  IF EXISTS (SELECT 1 FROM app.page p WHERE p.workspace_id = ws) THEN
    PERFORM app.lock_page_tree(ws);
    -- Those without a page below, so that every call finds some.
    batch := ARRAY(
      SELECT p.id FROM app.page p
       WHERE p.workspace_id = ws AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = p.id) LIMIT most_objects);
    IF NOT app.purge_rows(ARRAY[
         ['page_change', 'x.page_id = ANY ($1)'],
         ['page_version_actor', 'x.page_id = ANY ($1)'],
         -- The page needs the one that has its title.
         ['page_version', 'x.page_id = ANY ($1) AND x.number <> (SELECT p.title_version FROM app.page p WHERE p.id = x.page_id)']],
         batch, most) THEN
      DELETE FROM app.page p WHERE p.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT b.id FROM app.board b WHERE b.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['board_change', 'x.board_id = ANY ($1)'],
         ['board_version_actor', 'x.board_id = ANY ($1)'],
         ['board_version', 'x.board_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.board b WHERE b.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT f.id FROM app.file f WHERE f.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['file_version', 'x.file_id = ANY ($1) AND x.number <> (SELECT f.version FROM app.file f WHERE f.id = x.file_id)']],
         batch, most) THEN
      DELETE FROM app.file f WHERE f.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  -- What is in a personal area before the area.
  SELECT pl.* INTO inner_place FROM app.place pl WHERE pl.workspace_id = ws ORDER BY pl.kind = 'personal', pl.id LIMIT 1;
  IF FOUND THEN
    IF NOT app.purge_rows(ARRAY[
         ['base_app_version', 'x.app_id IN (SELECT a.id FROM app.base_app a WHERE a.base_id = ANY ($1))'],
         ['base_import_origin', 'x.base_id = ANY ($1)'],
         ['page_import_origin', 'x.place_id = ANY ($1)']], ARRAY[inner_place.id], most) THEN
      EXECUTE format('DELETE FROM app.%I x WHERE x.id = $1', inner_place.kind) USING inner_place.id;
    END IF;
    RETURN true;
  END IF;

  IF app.purge_rows(ARRAY[
       ['file_upload', 'x.workspace_id = ANY ($1)'],
       ['link_preview', 'x.workspace_id = ANY ($1)'],
       ['search_entry', 'x.workspace_id = ANY ($1)'],
       ['search_trash_entry', 'x.workspace_id = ANY ($1)'],
       ['notification', 'x.workspace_id = ANY ($1)'],
       ['inspection_event', 'x.workspace_id = ANY ($1)'],
       ['inspection', 'x.workspace_id = ANY ($1)'],
       ['invitation', 'x.workspace_id = ANY ($1)'],
       ['file_finding', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most)
     OR app.purge_rows(ARRAY[['workspace_member', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most_objects) THEN
    RETURN true;
  END IF;

  PERFORM app.purge_workspace_tokens(ws);
  -- Again, for what arose meanwhile.
  PERFORM app.purge_workspace_jobs(ws);
  -- Where app.remove_unused_words is. It starts over.
  UPDATE app.search_word_round r SET workspace_id = DEFAULT, word = DEFAULT WHERE r.workspace_id = ws;
  UPDATE app.deleted_workspace d SET emptied_at = now() WHERE d.workspace_id = ws;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.purge_rows(text[], uuid[], integer), app.purge_workspace_jobs(uuid),
  app.purge_workspace_tokens(uuid) FROM PUBLIC;

-- As before, but a deleted workspace, which nobody calculates any more, does not make the numbers look old.
CREATE OR REPLACE FUNCTION app.read_instance_overview() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.is_account_admin() THEN
    RAISE EXCEPTION 'only an instance admin sees the overview' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN (
    WITH spaces AS (
      SELECT w.id, w.name, u.total_bytes, u.calculated_at
        FROM app.workspace w LEFT JOIN app.workspace_usage u ON u.workspace_id = w.id
    ), previews AS (
      SELECT s.preview_bytes, s.calculated_at FROM app.instance_storage s
    ), people AS (
      -- A guest is a guest in every workspace it belongs to.
      SELECT a.locked_at IS NOT NULL AS locked, COALESCE(g.everywhere, false) AS guest
        FROM app.auth_user a
        LEFT JOIN (
          SELECT m.user_id, bool_and(r.key IS NOT DISTINCT FROM 'guest') AS everywhere
            FROM app.workspace_member m LEFT JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL
           GROUP BY m.user_id) g ON g.user_id = a.id
       WHERE a.deleted_at IS NULL)
    SELECT jsonb_build_object(
      'accounts', (
        SELECT jsonb_build_object('total', count(*), 'locked', count(*) FILTER (WHERE p.locked),
                                  'guests', count(*) FILTER (WHERE p.guest AND NOT p.locked))
          FROM people p),
      'storage', jsonb_build_object(
        'calculatedAt', (
          SELECT to_char(min(t.calculated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            FROM (SELECT calculated_at FROM spaces WHERE NOT app.is_workspace_deleted(id)
                  UNION ALL SELECT calculated_at FROM previews) t),
        'totalBytes', (SELECT COALESCE(sum(s.total_bytes), 0) FROM spaces s)
                      + COALESCE((SELECT p.preview_bytes FROM previews p), 0),
        'previewBytes', COALESCE((SELECT p.preview_bytes FROM previews p), 0),
        'workspaces', (
          SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'bytes', s.total_bytes)
                                    ORDER BY s.total_bytes DESC NULLS LAST, lower(s.name), s.id), '[]')
            FROM spaces s))));
END;
$$;
