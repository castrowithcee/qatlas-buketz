-- What other parts do for the channels of a workspace: the locks of whatever ends a membership, the end of the workspace
-- and the audit log.

-- As before, and then the channels that the account is in.
CREATE OR REPLACE FUNCTION app.lock_managed_places(account uuid, ws uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id uuid;
BEGIN
  FOR id IN
    SELECT gm.group_id FROM app.account_group_member gm
     WHERE gm.user_id = account AND (ws IS NULL OR gm.workspace_id = ws) ORDER BY gm.group_id
  LOOP
    PERFORM app.lock_group(id);
  END LOOP;
  FOR id IN
    SELECT DISTINCT r.place_id FROM app.place_roles(account) r
     WHERE (ws IS NULL OR r.workspace_id = ws) AND app.role_has_permission(r.role_id, 'project.manage')
     ORDER BY r.place_id
  LOOP
    PERFORM app.lock_place_members(id);
  END LOOP;
  PERFORM app.lock_chat_channels_of(ARRAY[account], ws);
END;
$$;

-- As before, and then the channels that the account is in.
CREATE OR REPLACE FUNCTION app.lock_account_roles(account uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  workspaces uuid[] := ARRAY(
    SELECT m.workspace_id FROM app.workspace_member m WHERE m.user_id = account ORDER BY m.workspace_id);
  groups uuid[];
  places uuid[];
  id uuid;
BEGIN
  FOREACH id IN ARRAY workspaces LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || id, 0));
  END LOOP;
  groups := ARRAY(
    SELECT m.group_id FROM app.account_group_member m WHERE m.user_id = account ORDER BY m.group_id);
  FOREACH id IN ARRAY groups LOOP
    PERFORM app.lock_group(id);
  END LOOP;
  places := ARRAY(
    SELECT DISTINCT r.place_id FROM app.place_roles(account) r
     WHERE app.role_has_permission(r.role_id, 'project.manage') ORDER BY r.place_id);
  FOREACH id IN ARRAY places LOOP
    PERFORM app.lock_place_members(id);
  END LOOP;
  PERFORM app.lock_chat_channels_of(ARRAY[account], NULL);
  RETURN workspaces || groups || places;
END;
$$;

-- As before, and the channels of its holders.
CREATE OR REPLACE FUNCTION app.lock_role(role_uuid uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  groups uuid[] := ARRAY(
    SELECT DISTINCT pg.group_id FROM app.place_group pg WHERE pg.role_id = role_uuid ORDER BY pg.group_id);
  places uuid[];
  accounts uuid[];
  id uuid;
BEGIN
  FOREACH id IN ARRAY groups LOOP
    PERFORM app.lock_group(id);
  END LOOP;
  places := ARRAY(
    SELECT pm.place_id FROM app.place_member pm WHERE pm.role_id = role_uuid
    UNION SELECT pg.place_id FROM app.place_group pg WHERE pg.role_id = role_uuid ORDER BY 1);
  FOREACH id IN ARRAY places LOOP
    PERFORM app.lock_place_members(id);
  END LOOP;
  -- Without its last right a role makes guests of everybody who holds it.
  PERFORM app.lock_chat_channels_of(ARRAY(SELECT wm.user_id FROM app.workspace_member wm WHERE wm.role_id = role_uuid),
                                    (SELECT r.workspace_id FROM app.role r WHERE r.id = role_uuid));
  accounts := ARRAY(
    SELECT pm.user_id FROM app.place_member pm WHERE pm.role_id = role_uuid
    UNION SELECT gm.user_id FROM app.account_group_member gm WHERE gm.group_id = ANY (groups)
    UNION SELECT wm.user_id FROM app.workspace_member wm WHERE wm.role_id = role_uuid
    -- Without personal.use nobody edits in the projects of the area either.
    UNION SELECT pm.user_id
            FROM app.workspace_member wm
            JOIN app.personal pe ON pe.workspace_id = wm.workspace_id AND pe.owner_id = wm.user_id
            JOIN app.place pl ON pl.area_id = pe.id
            JOIN app.place_member pm ON pm.place_id = pl.id
           WHERE wm.role_id = role_uuid
    ORDER BY 1);
  FOREACH id IN ARRAY accounts LOOP
    PERFORM app.lock_assignee(id);
  END LOOP;
  -- Accepting an invitation holds it before anything else.
  PERFORM 1 FROM app.invitation i WHERE i.role_id = role_uuid ORDER BY i.id FOR UPDATE;
  PERFORM 1 FROM app.role r WHERE r.id = role_uuid FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.place_group pg
              WHERE pg.role_id = role_uuid AND (pg.group_id <> ALL (groups) OR pg.place_id <> ALL (places)))
     OR EXISTS (SELECT 1 FROM app.place_member pm
                 WHERE pm.role_id = role_uuid AND (pm.place_id <> ALL (places) OR pm.user_id <> ALL (accounts)))
     OR EXISTS (SELECT 1 FROM app.workspace_member wm
                 WHERE wm.role_id = role_uuid AND wm.user_id <> ALL (accounts)) THEN
    RAISE EXCEPTION 'could not serialize the change of a role' USING ERRCODE = 'serialization_failure';
  END IF;
END;
$$;

-- As before, and the channels, before the members of the workspace.
CREATE OR REPLACE FUNCTION app.purge_workspace(ws uuid, most integer) RETURNS boolean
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
         ['audit_item', 'x.workspace_id = ANY ($1)'],
         ['audit_entry', 'x.workspace_id = ANY ($1)'],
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

  batch := ARRAY(SELECT c.id FROM app.chat_channel c WHERE c.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[['chat_channel_member', 'x.channel_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.chat_channel c WHERE c.id = ANY (batch);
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

-- As before, with lines of their own for channels.
CREATE OR REPLACE FUNCTION app.write_audit(of_action text, of_kind text, final boolean, of_reason text, objects app.audit_object[],
  -- Of all objects of the call, so a source with different values calls once for each.
  of_before jsonb DEFAULT NULL, of_after jsonb DEFAULT NULL,
  -- For what moved. The places of such an object are the one that decides about its line.
  moves app.audit_move[] DEFAULT NULL,
  -- Whom a change of members, groups or access concerns.
  of_subject app.audit_subject DEFAULT NULL)
  RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  account    CONSTANT uuid := app.acting_account();
  token      CONSTANT uuid := app.acting_token();
  automation CONSTANT uuid := CASE WHEN account IS NOT NULL THEN
                                NULLIF(current_setting('buketz.automation', true), '')::uuid END;
  -- A place that is deleted makes a line of its own, apart from what is deleted in it. So does a channel, because its
  -- line is kept from tokens.
  is_place   CONSTANT boolean := of_kind IN ('project', 'teamspace', 'base', 'chat_channel');
  who        CONSTANT text := CASE WHEN automation IS NOT NULL THEN 'automation'
                                   WHEN account IS NOT NULL AND token IS NOT NULL THEN 'token'
                                   WHEN account IS NOT NULL THEN 'person'
                                   WHEN app.acts_without_account() THEN 'public'
                                   ELSE 'system' END;
  why        CONSTANT text := CASE who WHEN 'system' THEN of_reason END;
  moment     CONSTANT timestamptz := clock_timestamp();
  told       uuid[];
  ending     uuid[];
BEGIN
  IF cardinality(objects) = 0 THEN
    RETURN;
  END IF;
  told := ARRAY(
    SELECT pl.id FROM app.place pl
     WHERE pl.id IN (SELECT p.id FROM unnest(objects) o CROSS JOIN LATERAL unnest(o.place_ids) p (id)
                     UNION SELECT p.id FROM unnest(moves) m CROSS JOIN LATERAL unnest(m.from_ids || m.to_ids || m.more_ids) p (id))
       AND pl.kind <> 'personal' AND pl.area_id IS NULL
       -- Gone when it takes everything along at once.
       AND EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = pl.workspace_id)
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d
                        WHERE d.workspace_id = pl.workspace_id AND d.purge_started_at IS NOT NULL));
  ending := ARRAY(SELECT x.place_id FROM app.trashed_place x WHERE x.place_id = ANY (told) AND x.purge_started_at IS NOT NULL);

  WITH object AS MATERIALIZED (
    SELECT o.workspace_id, o.object_id, o.number, o.title, COALESCE(o.title_id, o.object_id) AS title_id, o.contents,
           o.n, o.place_ids IS NULL AS is_general,
           ARRAY(SELECT p.id FROM unnest(o.place_ids) p (id)
                  WHERE p.id = ANY (told) AND (p.id <> ALL (ending) OR p.id = o.object_id)) AS places
      FROM unnest(objects) WITH ORDINALITY o (workspace_id, place_ids, object_id, number, title, contents, title_id, n)
  ), moved AS MATERIALIZED (
    -- What lies in a personal area is left out of all of these: then a destination is there, and empty.
    SELECT m.object_id, m.before, m.after,
           NULLIF(ARRAY(SELECT p.id FROM unnest(m.from_ids) p (id) WHERE p.id = ANY (told)), '{}') AS from_ids,
           CASE WHEN m.to_ids IS NOT NULL THEN
             ARRAY(SELECT p.id FROM unnest(m.to_ids) p (id) WHERE p.id = ANY (told)) END AS to_ids,
           ARRAY(SELECT p.id FROM unnest(m.from_ids || m.to_ids || m.more_ids) p (id) WHERE p.id = ANY (told)) AS all_ids
      FROM unnest(moves) m
  ), frequent AS MATERIALIZED (
    SELECT p.id, count(*) AS objects FROM object o CROSS JOIN LATERAL unnest(o.places) p (id) GROUP BY p.id
  ), placed AS MATERIALIZED (
    -- Of several projects the one that most of the tasks are in, so that a tree of them makes one line.
    SELECT o.*, (SELECT f.id FROM frequent f WHERE f.id = ANY (o.places) ORDER BY f.objects DESC, f.id LIMIT 1) AS place_id
      FROM object o WHERE o.is_general OR cardinality(o.places) > 0
  ), entry AS (
    INSERT INTO app.audit_entry
      (line_id, line_key, starts_line, workspace_id, action, place_id, actor, account_id, token_id, automation_id,
       channel, reason, object_kind, is_final, objects, at)
    SELECT COALESCE(before.line_id,
             -- Two transactions that begin a line at the same time do not see each other, so both get the same id by the
             -- time. The line before it ended ten minutes ago, hence with an earlier number.
             md5(concat_ws(' ', (SELECT s.salt FROM app.audit_salt s), k.key,
                           floor(extract(epoch FROM moment) / 600)))::uuid),
           k.key, before.line_id IS NULL, g.workspace_id, of_action, g.place_id, who, account, token, automation,
           CASE WHEN token IS NULL THEN 'app' ELSE 'api' END, why, of_kind, final, g.objects, moment
      FROM (SELECT p.workspace_id, p.place_id, count(*) AS objects FROM placed p GROUP BY p.workspace_id, p.place_id) g
     CROSS JOIN LATERAL (
       SELECT md5(jsonb_build_array(g.workspace_id, of_action, g.place_id, is_place, who, account, token,
                                    automation, why)::text)::uuid AS key) k
      LEFT JOIN LATERAL (
       SELECT e.line_id FROM app.audit_entry e
        WHERE e.line_key = k.key AND e.at > moment - interval '10 minutes'
        ORDER BY e.at DESC, e.id DESC LIMIT 1) before ON true
    RETURNING id, workspace_id, place_id
  )
  INSERT INTO app.audit_item
    (entry_id, workspace_id, place_id, other_place_ids, object_id, number, title, title_id, contents, before, after,
     from_place_ids, to_place_ids, subject_account_id, subject_group_id, subject_name, address)
  SELECT e.id, p.workspace_id, p.place_id,
         NULLIF(ARRAY(SELECT DISTINCT x.id FROM unnest(p.places || m.all_ids) x (id) WHERE x.id <> p.place_id), '{}'),
         p.object_id, p.number, left(p.title, 200), p.title_id, p.contents,
         COALESCE(m.before, of_before), COALESCE(m.after, of_after), m.from_ids, m.to_ids,
         (of_subject).account_id, (of_subject).group_id, (of_subject).group_name, (of_subject).address
    FROM placed p JOIN entry e ON e.workspace_id = p.workspace_id AND e.place_id IS NOT DISTINCT FROM p.place_id
    LEFT JOIN moved m ON m.object_id = p.object_id
   ORDER BY p.n;
END;
$$;

-- As before. No channel exists for a token.
CREATE OR REPLACE FUNCTION app.read_audit_lines(
  ws uuid, of_actions text[], of_accounts uuid[], of_tokens uuid[], of_places uuid[], of_channels text[],
  since timestamptz, until timestamptz, search text, before_at timestamptz, before_id bigint, most integer
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  -- By what is asked for: most conditions fall away.
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  pattern   CONSTANT text := app.audit_pattern(search);
  reader    record;
  in_person CONSTANT boolean := app.acting_token() IS NULL;
  -- Lines that go on into the time asked for, those with a task that is at one of the places as well, by filter and by
  -- name, and those with a title that is found.
  carried   uuid[];
  start     timestamptz := COALESCE(since, '-infinity');
  placed    uuid[];
  named     uuid[];
  hits      uuid[] := '{}';
  -- The titles are searched from the newest on, in steps that grow, until the lines with a hit fill the answer.
  step      integer := 2000;
  last_item bigint := 9223372036854775807;
  entries   bigint[];
  items     integer;
  -- No line that begins later has a hit that is not known yet.
  known_from timestamptz := '-infinity';
  chosen    bigint[];
  named_accounts uuid[];
  named_tokens   uuid[];
  named_places   uuid[];
  -- Lines that concern one of the accounts found by name.
  concerned      uuid[];
BEGIN
  IF NOT app.may_read_audit(ws) THEN
    RAISE EXCEPTION 'may not read the audit log' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO reader FROM app.audit_reader(ws);

  IF of_tokens IS NOT NULL THEN
    -- One stands for its agent, whose other tokens count as well.
    of_tokens := of_tokens || ARRAY(
      SELECT t.id FROM app.api_token t
       WHERE t.agent_id IN (SELECT o.agent_id FROM app.api_token o WHERE o.id = ANY (of_tokens)));
  END IF;

  IF since IS NOT NULL THEN
    -- A line has something at least every ten minutes.
    carried := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_entry e
                      WHERE e.workspace_id = ws AND e.at >= since AND e.at < since + interval '10 minutes'
                        AND e.at < COALESCE(until, 'infinity') AND NOT e.starts_line);
    start := LEAST(since, (SELECT min(e.at) FROM app.audit_entry e WHERE e.line_id = ANY (carried) AND e.starts_line));
  END IF;

  IF of_places IS NOT NULL THEN
    -- A hidden one is as good as one that does not exist.
    of_places := ARRAY(SELECT p.id FROM unnest(of_places) p (id)
                        WHERE app.audit_shows(reader.is_owner, reader.places, p.id, NULL, false));
    placed := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
                     WHERE i.workspace_id = ws AND i.other_place_ids && of_places);
  END IF;

  IF search IS NOT NULL THEN
    named_accounts := ARRAY(SELECT u.id FROM app.auth_user u WHERE lower(u.name) LIKE pattern);
    named_tokens := ARRAY(SELECT t.id FROM app.api_token t WHERE lower(t.name) LIKE pattern);
    named_places := ARRAY(
      SELECT n.id FROM (SELECT p.id, p.name FROM app.project p WHERE p.workspace_id = ws
                        UNION ALL SELECT t.id, t.name FROM app.teamspace t WHERE t.workspace_id = ws
                        UNION ALL SELECT b.id, b.name FROM app.base b WHERE b.workspace_id = ws) n
       WHERE lower(n.name) LIKE pattern AND app.audit_shows(reader.is_owner, reader.places, n.id, NULL, false)
         AND NOT EXISTS (SELECT 1 FROM app.trashed_place x WHERE x.place_id = n.id AND x.purge_started_at IS NOT NULL));
    named := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
                    WHERE i.workspace_id = ws AND i.other_place_ids && named_places);
    concerned := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
                        WHERE i.workspace_id = ws AND i.subject_account_id = ANY (named_accounts)
                          AND app.audit_shows(reader.is_owner, reader.places, i.place_id, i.other_place_ids, i.is_gone));
  END IF;

  LOOP
    IF search IS NOT NULL THEN
      SELECT array_agg(DISTINCT x.entry_id), min(x.id), count(*) INTO entries, last_item, items
        FROM (SELECT i.id, i.entry_id FROM app.audit_item i
               WHERE i.workspace_id = ws AND i.id < last_item AND i.search_title LIKE pattern
                 AND app.audit_shows(reader.is_owner, reader.places, i.place_id, i.other_place_ids, i.is_gone)
               ORDER BY i.id DESC LIMIT step) x;
      hits := hits || ARRAY(SELECT DISTINCT e.line_id FROM app.audit_entry e WHERE e.id = ANY (entries));
      -- Statements at the same time do not get their numbers in the order of their times.
      known_from := CASE WHEN items < step THEN '-infinity' ELSE (
        SELECT e.at + interval '1 minute' FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
         WHERE i.id = last_item) END;
      step := step * 10;
    END IF;
    chosen := ARRAY(
      SELECT h.id FROM app.audit_entry h
       WHERE h.workspace_id = ws AND h.starts_line AND (in_person OR h.object_kind <> 'chat_channel')
         AND h.at >= GREATEST(start, known_from) AND h.at < COALESCE(until, 'infinity')
         AND (h.at, h.id) < (COALESCE(before_at, 'infinity'), COALESCE(before_id, 0))
         AND (since IS NULL OR h.at >= since OR h.line_id = ANY (carried))
         AND (of_actions IS NULL OR h.action = ANY (of_actions))
         AND (of_channels IS NULL OR h.channel = ANY (of_channels))
         AND (num_nonnulls(of_accounts, of_tokens) = 0 OR h.account_id = ANY (of_accounts) OR h.token_id = ANY (of_tokens))
         AND (of_places IS NULL OR h.place_id = ANY (of_places) OR h.line_id = ANY (placed))
         AND (search IS NULL OR h.account_id = ANY (named_accounts) OR h.token_id = ANY (named_tokens)
           OR lower(h.token_name) LIKE pattern
           OR h.place_id = ANY (named_places) OR h.line_id = ANY (named) OR h.line_id = ANY (hits)
           OR h.line_id = ANY (concerned))
         AND h.id = (SELECT x.id FROM app.audit_entry x WHERE x.line_id = h.line_id ORDER BY x.id LIMIT 1)
       ORDER BY h.at DESC, h.id DESC LIMIT most);
    EXIT WHEN known_from = '-infinity' OR cardinality(chosen) = most;
  END LOOP;

  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'cursor', jsonb_build_object('at', ((extract(epoch FROM h.at) * 1000000)::bigint)::text, 'id', h.id::text),
             'item', jsonb_build_object(
               'id', h.line_id, 'action', h.action, 'actor', app.audit_actor(h.entry, reader.is_owner, reader.places),
               'channel', h.channel, 'reason', h.reason,
               'place', app.audit_place(h.place_id,
                                        app.audit_shows(reader.is_owner, reader.places, h.place_id, NULL, false)),
               'startedAt', to_char(h.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'endedAt', to_char(n.ended_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'count', n.objects, 'kinds', n.kinds,
               'content', CASE WHEN n.objects = 1 THEN (
                 SELECT app.audit_content(h.entry, i, reader.is_owner, reader.places)
                   FROM app.audit_item i WHERE i.entry_id = h.id LIMIT 1) END))
             ORDER BY h.at DESC, h.id DESC), '[]')
      FROM (SELECT x.*, x AS entry FROM app.audit_entry x WHERE x.id = ANY (chosen)) h
     CROSS JOIN LATERAL (
       SELECT sum(k.objects) AS objects, max(k.ended_at) AS ended_at,
              jsonb_agg(jsonb_build_object('kind', k.object_kind, 'final', k.is_final, 'count', k.objects)
                        ORDER BY k.objects DESC, k.object_kind, k.is_final) AS kinds
         FROM (SELECT x.object_kind, x.is_final, sum(x.objects) AS objects, max(x.at) AS ended_at
                 FROM app.audit_entry x WHERE x.line_id = h.line_id GROUP BY x.object_kind, x.is_final) k) n);
END;
$$;

-- As before, and nothing of channels for a token.
CREATE OR REPLACE FUNCTION app.read_audit_contents(
  ws uuid, line uuid, search text, after_entry bigint, after_item bigint, most integer
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  pattern CONSTANT text := app.audit_pattern(search);
  reader  record;
BEGIN
  IF NOT app.may_read_audit(ws) THEN
    RAISE EXCEPTION 'may not read the audit log' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.audit_entry e WHERE e.line_id = line AND e.workspace_id = ws
                    AND (app.acting_token() IS NULL OR e.object_kind <> 'chat_channel')
                    -- One that app.purge_audit_log has begun has no start any more.
                    AND EXISTS (SELECT 1 FROM app.audit_entry s WHERE s.line_id = line AND s.starts_line)) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO reader FROM app.audit_reader(ws);
  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'cursor', jsonb_build_object('entry', c.entry_id::text, 'item', c.item_id::text),
             'item', app.audit_content(c.entry, c.item, reader.is_owner, reader.places))
             ORDER BY c.entry_id, c.item_id), '[]')
      FROM (
        SELECT e.id AS entry_id, i.id AS item_id, e AS entry, i AS item
          FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
         WHERE e.line_id = line AND e.id >= COALESCE(after_entry, 0)
           AND i.id > CASE WHEN e.id = after_entry THEN after_item ELSE 0 END
           AND (search IS NULL OR i.search_title LIKE pattern
             AND app.audit_shows(reader.is_owner, reader.places, i.place_id, i.other_place_ids, i.is_gone))
         ORDER BY e.id, i.id LIMIT most) c);
END;
$$;

-- As before, and nobody because of a channel alone for a token.
CREATE OR REPLACE FUNCTION app.read_audit_filters(ws uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  reader record;
BEGIN
  IF NOT app.may_read_audit(ws) THEN
    RAISE EXCEPTION 'may not read the audit log' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO reader FROM app.audit_reader(ws);
  RETURN (
    WITH actors AS MATERIALIZED (
      SELECT DISTINCT e.account_id, e.token_id FROM app.audit_entry e
       WHERE e.workspace_id = ws AND e.starts_line AND e.account_id IS NOT NULL
         AND (app.acting_token() IS NULL OR e.object_kind <> 'chat_channel')),
    accounts AS (
      SELECT a.account_id AS id, COALESCE(u.name, 'Gelöschtes Konto') AS name
        FROM (SELECT DISTINCT account_id FROM actors) a LEFT JOIN app.auth_user u ON u.id = a.account_id)
    SELECT jsonb_build_object(
      'accounts', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name)
                     ORDER BY lower(a.name), a.id), '[]') FROM accounts a),
      'tokens', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                     'id', o.token_id, 'name', COALESCE(o.name, 'Gelöschtes Token'), 'account', o.account)
                     ORDER BY lower(o.account), lower(o.name), o.token_id), '[]')
                   FROM (SELECT DISTINCT ON (x.account_id, COALESCE(t.agent_id, x.token_id))
                                x.token_id, t.name, a.name AS account
                           FROM actors x JOIN accounts a ON a.id = x.account_id
                           LEFT JOIN app.api_token t ON t.id = x.token_id
                          WHERE x.token_id IS NOT NULL
                          ORDER BY x.account_id, COALESCE(t.agent_id, x.token_id), t.created_at, x.token_id) o),
      'places', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'name', n.name)
                     ORDER BY lower(n.name), n.id), '[]')
                   FROM (SELECT p.id, 'project' AS kind, p.name FROM app.project p WHERE p.workspace_id = ws
                         UNION ALL
                         SELECT t.id, 'teamspace', t.name FROM app.teamspace t WHERE t.workspace_id = ws
                         UNION ALL
                         SELECT b.id, 'base', b.name FROM app.base b WHERE b.workspace_id = ws) n
                  WHERE app.audit_shows(reader.is_owner, reader.places, n.id, NULL, false)
                    AND NOT EXISTS (SELECT 1 FROM app.trashed_place x
                                     WHERE x.place_id = n.id AND x.purge_started_at IS NOT NULL))));
END;
$$;
