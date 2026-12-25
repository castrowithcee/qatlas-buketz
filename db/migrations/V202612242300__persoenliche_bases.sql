-- Bases of the own: a base in the personal area of a member, a place with the same mark as a project there.
-- The rights follow from the ownership of the area, so nobody else sees one without an invitation, not even
-- an owner of the workspace.

ALTER TABLE app.place
  DROP CONSTRAINT place_area_check,
  ADD CONSTRAINT place_area_check CHECK (area_id IS NULL OR kind IN ('project', 'base'));

DROP TRIGGER place_member_personal ON app.place_member;
CREATE TRIGGER place_member_personal BEFORE INSERT OR UPDATE ON app.place_member
  FOR EACH ROW WHEN (NEW.kind IN ('personal', 'project', 'base')) EXECUTE FUNCTION app.check_personal_member();

-- As before, and the bases in personal areas for whom they were shared with.
CREATE OR REPLACE FUNCTION app.read_only_personal(account uuid) RETURNS TABLE (place_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pe.place_id
    FROM (SELECT o.id AS place_id, o.workspace_id, o.owner_id FROM app.personal o WHERE o.owner_id = account
          UNION ALL
          SELECT pl.id, o.workspace_id, o.owner_id
            FROM app.personal o JOIN app.place pl ON pl.area_id = o.id WHERE o.owner_id = account
          UNION ALL
          SELECT g.id, g.workspace_id, g.owner_id
            FROM app.place_member pm JOIN app.personal g ON g.id = pm.place_id
           WHERE pm.user_id = account AND pm.kind = 'personal'
          UNION ALL
          SELECT pl.id, g.workspace_id, g.owner_id
            FROM app.place_member pm
            JOIN app.place pl ON pl.id = pm.place_id AND pl.area_id IS NOT NULL
            JOIN app.personal g ON g.id = pl.area_id
           WHERE pm.user_id = account AND pm.kind IN ('project', 'base')) pe
   WHERE NOT EXISTS (
     SELECT 1 FROM app.workspace_member wm
       JOIN app.role_permission rp ON rp.role_id = wm.role_id AND rp.permission = 'personal.use'
      WHERE wm.workspace_id = pe.workspace_id AND wm.user_id = pe.owner_id)
$$;

-- Like app.create_own_project, for a base.
CREATE FUNCTION app.create_own_base(ws uuid, base uuid, title text, about text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  area uuid;
BEGIN
  IF app.acting_token_is_read_only() OR NOT app.has_workspace_permission(ws, 'personal.use') THEN
    RETURN false;
  END IF;
  area := app.open_personal(ws);
  IF area IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO app.base (id, workspace_id, name, description) VALUES (base, ws, title, about);
  UPDATE app.place SET area_id = area WHERE id = base;
  PERFORM app.append_change(ws, base, 'base', base, 'access_gained', NULL, app.acting_account());
  RETURN true;
END;
$$;

-- As before, for the bases in the area as well.
CREATE OR REPLACE FUNCTION app.record_area_use(ws uuid, account uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.append_change(pe.workspace_id, pe.id, 'personal', pe.id, 'upsert', NULL, NULL)
     FROM app.personal pe WHERE pe.workspace_id = ws AND pe.owner_id = account;
  PERFORM app.append_change(p.workspace_id, p.id, 'project', p.id, 'upsert', p.version, NULL)
     FROM (SELECT pr.workspace_id, pr.id, pr.version
             FROM app.personal pe JOIN app.place pl ON pl.area_id = pe.id JOIN app.project pr ON pr.id = pl.id
            WHERE pe.workspace_id = ws AND pe.owner_id = account ORDER BY pr.id) p;
  PERFORM app.append_change(b.workspace_id, b.id, 'base', b.id, 'upsert', b.version, NULL)
     FROM (SELECT x.workspace_id, x.id, x.version
             FROM app.personal pe JOIN app.place pl ON pl.area_id = pe.id JOIN app.base x ON x.id = pl.id
            WHERE pe.workspace_id = ws AND pe.owner_id = account ORDER BY x.id) b;
END;
$$;

-- As before, of projects alone.
CREATE OR REPLACE FUNCTION app.may_hand_over(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND app.has_place_permission(p, 'project.manage') AND EXISTS (
    SELECT 1 FROM app.place pl JOIN app.personal pe ON pe.id = pl.area_id
     WHERE pl.id = p AND pl.kind = 'project' AND pe.owner_id = app.acting_account())
$$;

-- As before, without the bases in the area: no inspection opens these.
CREATE OR REPLACE FUNCTION app.places_of_area(area uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pl.id FROM app.place pl
   WHERE (pl.id = area OR pl.area_id = area) AND pl.kind <> 'base' AND NOT app.is_place_trashed(pl.id)
$$;

-- As before, and the bases go like the projects.
CREATE OR REPLACE FUNCTION app.purge_area(area uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws CONSTANT uuid := (SELECT d.workspace_id FROM app.personal_departure d WHERE d.area_id = area);
  target app.personal_departure;
  inner_place app.place;
BEGIN
  PERFORM app.only_for_worker();
  IF ws IS NULL THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  SELECT * INTO target FROM app.personal_departure d WHERE d.area_id = area FOR UPDATE;
  IF target.area_id IS NULL THEN
    RETURN false;
  END IF;
  IF target.purge_started_at IS NULL THEN
    IF target.delete_at > now() OR target.warned_at IS NULL OR EXISTS (
         SELECT 1 FROM app.workspace_member m JOIN app.personal pe ON pe.id = area
          WHERE m.workspace_id = ws AND m.user_id IN (target.member_id, pe.owner_id)) THEN
      RETURN false;
    -- Long over, although the worker looks every hour: none ran, or this is a backup that knows nothing of a
    -- return or of more time since. So the owners get the whole week again.
    ELSIF target.delete_at < now() - interval '6 hours' THEN
      UPDATE app.personal_departure d SET warned_at = NULL WHERE d.area_id = area;
      PERFORM app.announce_deletion(area);
      RETURN false;
    END IF;
    UPDATE app.personal_departure d SET purge_started_at = now() WHERE d.area_id = area;
    UPDATE app.personal pe SET owner_id = NULL WHERE pe.id = area;
    PERFORM app.close_inspection(i.id, 'ended', NULL, 'area_gone')
       FROM (SELECT x.id FROM app.inspection x WHERE x.area_id = area AND x.closed_at IS NULL ORDER BY x.id) i;
    RETURN true;
  END IF;

  SELECT pl.* INTO inner_place FROM app.place pl WHERE pl.area_id = area ORDER BY pl.id LIMIT 1;
  -- As in app.purge_place.
  PERFORM app.lock_place_members(COALESCE(inner_place.id, area));
  PERFORM app.lock_places(ARRAY[COALESCE(inner_place.id, area)]);
  IF app.purge_place_content(COALESCE(inner_place.id, area), ws, NULL, most) THEN
    RETURN true;
  ELSIF inner_place.id IS NOT NULL THEN
    EXECUTE format('DELETE FROM app.%I x WHERE x.id = $1', inner_place.kind) USING inner_place.id;
    RETURN true;
  END IF;
  DELETE FROM app.personal pe WHERE pe.id = area;
  INSERT INTO app.inspection_event (workspace_id, kind, member_id) VALUES (ws, 'area_deleted', target.member_id);
  RETURN false;
END;
$$;

-- As before, and entries in the trash go here as well: only as long as the place is there does the end of
-- their links tell whether it was a private one.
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
    DELETE FROM app.page g WHERE g.id IN (
      SELECT l.id FROM app.page l
       WHERE l.place_id = p AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = l.id)
       LIMIT most);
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

  -- What only a project in a personal area knew of a task of the team, see app.is_hidden_value.
  DELETE FROM app.field_value v WHERE v.private_in IS NOT NULL AND v.private_in = ARRAY[p];
  UPDATE app.field_value v SET private_in = array_remove(v.private_in, p)
   WHERE v.private_in IS NOT NULL AND p = ANY (v.private_in);
  RETURN false;
END;
$$;

-- As before, for bases as well, whose place is there only before the deletion.
CREATE OR REPLACE FUNCTION app.note_purged() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  places uuid[];
BEGIN
  -- Nothing to keep when the whole workspace goes.
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = OLD.workspace_id) THEN
    places := CASE TG_TABLE_NAME
      WHEN 'page' THEN ARRAY[to_jsonb(OLD) ->> 'place_id']::uuid[]
      WHEN 'file' THEN ARRAY[to_jsonb(OLD) ->> 'place_id']::uuid[]
      WHEN 'board' THEN ARRAY[to_jsonb(OLD) ->> 'place_id']::uuid[]
      WHEN 'project' THEN ARRAY[OLD.id]
      WHEN 'base' THEN ARRAY[OLD.id]
      ELSE ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = OLD.id) END;
    INSERT INTO app.purged (id, workspace_id, private_ids)
      VALUES (OLD.id, OLD.workspace_id,
              CASE WHEN (SELECT bool_and(app.is_private_place(p.id)) FROM unnest(places) p (id)) THEN places END)
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN OLD;
END;
$$;
DROP TRIGGER base_note_purged ON app.base;
CREATE TRIGGER base_note_purged BEFORE DELETE ON app.base
  FOR EACH ROW EXECUTE FUNCTION app.note_purged();

-- As before, for a token that leaves personal areas out.
CREATE OR REPLACE FUNCTION app.may_mention_at_base_entry(writer uuid, token uuid, account uuid, entry uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.base_entry e
     WHERE e.id = entry
       AND (token IS NULL OR EXISTS (
             SELECT 1 FROM app.api_token t
              WHERE t.id = token AND (t.workspace_ids IS NULL OR e.workspace_id = ANY (t.workspace_ids)
                OR e.base_id = ANY (t.project_ids))
                AND NOT (t.excludes_personal AND app.is_private_place(e.base_id))))
       AND app.account_has_place_permission(writer, e.base_id, 'project.view')
       AND app.account_has_place_permission(account, e.base_id, 'project.view'))
$$;

-- As before, and nothing tells of entries of bases in personal areas either.
CREATE OR REPLACE FUNCTION app.count_hidden_usages(files uuid[]) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH visible AS MATERIALIZED (
    SELECT app.places_with_permission('project.view') AS id
  ), seen AS MATERIALIZED (
    SELECT f.id FROM app.file f
     WHERE f.id = ANY (files) AND f.place_id IN (SELECT v.id FROM visible v)
       AND (f.only_for IS NULL OR f.only_for = app.acting_account())
       AND (f.deleted_at IS NULL OR app.may_restore_file(f))
  )
  SELECT (
    (SELECT count(DISTINCT u.page_id)
       FROM app.page_file_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
      WHERE u.file_id IN (SELECT s.id FROM seen s)
        AND p.place_id NOT IN (SELECT v.id FROM visible v)
        AND NOT app.is_private_place(p.place_id) AND NOT app.is_place_trashed(p.place_id))
    + (SELECT count(DISTINCT a.task_id)
         FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.file_id IN (SELECT s.id FROM seen s)
          AND a.project_id NOT IN (SELECT v.id FROM visible v)
          AND NOT app.is_private_place(a.project_id) AND NOT app.is_place_trashed(a.project_id))
    + (SELECT count(DISTINCT u.board_id)
         FROM app.board_file_usage u JOIN app.board b ON b.id = u.board_id AND b.deleted_at IS NULL
        WHERE u.file_id IN (SELECT s.id FROM seen s)
          AND b.place_id NOT IN (SELECT v.id FROM visible v)
          AND NOT app.is_private_place(b.place_id) AND NOT app.is_place_trashed(b.place_id))
    + (SELECT count(DISTINCT r.entry_id)
         FROM app.base_entry_file r
        WHERE r.file_id IN (SELECT s.id FROM seen s)
          AND r.base_id NOT IN (SELECT v.id FROM visible v) AND NOT app.is_private_place(r.base_id)
          AND NOT app.is_base_entry_gone(r.entry_id)
          AND (r.field_id IS NULL OR EXISTS (SELECT 1 FROM app.base_field f WHERE f.id = r.field_id)))
  )::integer
$$;

CREATE OR REPLACE FUNCTION app.files_of_pages(pages uuid[], from_place uuid, read_now jsonb)
  RETURNS TABLE (file_id uuid, stays boolean)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  shown CONSTANT uuid[] := ARRAY(SELECT app.files_shown(pages, from_place, read_now));
  ws CONSTANT uuid := (SELECT p.workspace_id FROM app.place p WHERE p.id = from_place);
  hidden CONSTANT uuid[] := ARRAY(
    SELECT pl.id FROM app.place pl
     WHERE pl.workspace_id = ws AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)
       AND app.is_concealed(pl.id));
  named uuid[];
BEGIN
  IF cardinality(shown) = 0 THEN
    RETURN;
  END IF;
  named := ARRAY(
    SELECT i.id
      FROM app.content p
     CROSS JOIN LATERAL (
       SELECT encode(g.yjs_update, 'escape') AS body FROM app.content_change g
        WHERE g.content_id = p.id AND g.revision > COALESCE(p.followed, -1)
       UNION ALL
       SELECT encode(s.state, 'escape') FROM app.content_checkpoint s
        WHERE s.content_id = p.id AND s.revision > COALESCE(p.followed, -1)
       UNION ALL
       SELECT p.markdown
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE p.workspace_id = ws AND p.id <> ALL (pages) AND p.place_id <> ALL (hidden) AND i.id = ANY (shown)
       AND (p.followed IS NULL OR p.followed < p.revision)
    UNION
    SELECT i.id
      FROM (SELECT COALESCE(d.text, t.description) AS body
              FROM app.task t LEFT JOIN app.task_description_head d ON d.task_id = t.id
             WHERE t.workspace_id = ws AND (cardinality(hidden) = 0 OR NOT app.is_concealed_task(t.id))
            UNION ALL
            SELECT c.body FROM app.task_comment c
             WHERE c.workspace_id = ws AND (cardinality(hidden) = 0 OR NOT app.is_concealed_task(c.task_id))
            UNION ALL
            SELECT c.body FROM app.base_comment c WHERE c.workspace_id = ws AND c.base_id <> ALL (hidden)
            UNION ALL
            SELECT d.text FROM app.base_entry_description d WHERE d.workspace_id = ws AND d.base_id <> ALL (hidden)) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE x.body LIKE '%file=%' AND i.id = ANY (shown));
  RETURN QUERY
    SELECT s.id,
           s.id = ANY (named)
           OR EXISTS (SELECT 1 FROM app.task_attachment a WHERE a.file_id = s.id)
           OR EXISTS (SELECT 1 FROM app.base_entry_file r WHERE r.file_id = s.id AND r.base_id <> ALL (hidden))
           OR EXISTS (SELECT 1 FROM app.content_file u JOIN app.content p ON p.id = u.content_id
                       WHERE u.file_id = s.id AND u.content_id <> ALL (pages) AND p.place_id <> ALL (hidden))
           OR EXISTS (SELECT 1 FROM app.page_import_origin o
                        JOIN app.page_import m ON m.place_id = o.place_id AND m.source = o.source
                        JOIN app.page_import_item t ON t.import_id = m.id AND t.step = 'content'
                       WHERE o.file_id = s.id)
           -- The usages of older pages are not complete until this is done.
           OR EXISTS (SELECT 1 FROM app.job j
                       WHERE j.type = 'files.usage_backfill' AND j.status IN ('queued', 'running'))
      FROM unnest(shown) AS s (id);
END;
$$;

CREATE OR REPLACE FUNCTION app.unconfirmed_trash_loss(
  ws uuid, own integer, most jsonb, shorter boolean, confirmed integer
) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lost.entries
    FROM (SELECT count(*)::integer AS entries
            FROM (SELECT t.workspace_id, t.deleted_at FROM app.task t
                   WHERE t.deleted_at IS NOT NULL AND NOT app.is_private_task(t.id)
                  UNION ALL
                  SELECT p.workspace_id, p.deleted_at FROM app.page p
                   WHERE p.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(p.place_id)
                  UNION ALL
                  SELECT f.workspace_id, f.deleted_at FROM app.file f
                   WHERE f.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(f.place_id)
                  UNION ALL
                  SELECT b.workspace_id, b.deleted_at FROM app.board b
                   WHERE b.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(b.place_id)
                  UNION ALL
                  SELECT x.workspace_id, x.deleted_at FROM app.trashed_place x
                   WHERE x.purge_started_at IS NULL AND NOT app.is_private_place(x.place_id)
                  UNION ALL
                  SELECT bt.workspace_id, bt.deleted_at FROM app.base_table_with_trash bt
                   WHERE bt.deleted_at IS NOT NULL AND bt.purge_started_at IS NULL
                     AND NOT app.is_private_place(bt.base_id)
                  UNION ALL
                  SELECT bf.workspace_id, bf.deleted_at FROM app.base_field_with_trash bf
                   WHERE bf.deleted_at IS NOT NULL AND bf.purge_started_at IS NULL
                     AND NOT app.is_private_place(bf.base_id)
                  UNION ALL
                  SELECT be.workspace_id, be.deleted_at FROM app.base_entry_with_trash be
                   WHERE be.deleted_at IS NOT NULL AND NOT app.is_private_place(be.base_id)
                  UNION ALL
                  SELECT ba.workspace_id, ba.deleted_at FROM app.base_app ba
                   WHERE ba.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(ba.base_id)) e
            JOIN app.workspace_setting s ON s.workspace_id = e.workspace_id
           WHERE (ws IS NULL OR e.workspace_id = ws)
             AND app.trash_end(e.deleted_at, app.effective_trash_days(
                   CASE WHEN ws IS NULL THEN s.trash_days ELSE own END, most)) <= now()
             AND app.trash_until(e.workspace_id, e.deleted_at) > now()) lost
   WHERE (shorter OR lost.entries > 0) AND confirmed IS DISTINCT FROM lost.entries
$$;

CREATE OR REPLACE FUNCTION app.sees_link_end(kind text, object uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE kind
    WHEN 'page' THEN (SELECT CASE WHEN p.deleted_at IS NULL AND NOT app.is_place_trashed(p.place_id)
                                    THEN app.has_place_permission(p.place_id, 'project.view')
                                  WHEN app.is_concealed(p.place_id) THEN false END
                        FROM app.page p WHERE p.id = object)
    WHEN 'task' THEN (SELECT CASE WHEN t.deleted_at IS NULL AND NOT app.is_task_away(t.id)
                                    THEN app.has_task_permission(t.id, 'project.view')
                                  WHEN app.is_concealed_task(t.id) THEN false END
                        FROM app.task t WHERE t.id = object)
    WHEN 'project' THEN (SELECT CASE WHEN NOT app.is_place_trashed(pr.id)
                                       THEN app.has_place_permission(pr.id, 'project.view')
                                     WHEN app.is_concealed(pr.id) THEN false END
                           FROM app.project pr WHERE pr.id = object)
    WHEN 'board' THEN (SELECT CASE WHEN b.deleted_at IS NULL AND NOT app.is_place_trashed(b.place_id)
                                     THEN app.has_place_permission(b.place_id, 'project.view')
                                   WHEN app.is_concealed(b.place_id) THEN false END
                         FROM app.board b WHERE b.id = object)
    WHEN 'teamspace' THEN (SELECT CASE WHEN NOT app.is_place_trashed(ts.id)
                                         THEN app.has_place_permission(ts.id, 'project.view') END
                             FROM app.teamspace ts WHERE ts.id = object)
    WHEN 'base_entry' THEN (SELECT CASE WHEN NOT app.is_base_entry_gone(e.id)
                                          THEN app.has_place_permission(e.base_id, 'project.view')
                                        WHEN app.is_concealed(e.base_id) THEN false END
                              FROM app.base_entry_with_trash e WHERE e.id = object)
  END
$$;

CREATE OR REPLACE FUNCTION app.count_hidden_links(kind text, object uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_link_end(kind, object) THEN (
    SELECT count(*)::integer FROM (
      SELECT 'outgoing' AS direction, l.origin, l.target_kind AS other_kind, l.target_id AS other_id
        FROM app.link_end l WHERE l.source_kind = count_hidden_links.kind AND l.source_id = object
      UNION
      SELECT 'incoming', l.origin, l.source_kind, l.source_id
        FROM app.link_end l WHERE l.target_kind = count_hidden_links.kind AND l.target_id = object
    ) e WHERE app.sees_link_end(e.other_kind, e.other_id) IS FALSE
       AND NOT (e.direction = 'incoming' AND CASE e.other_kind
         WHEN 'page' THEN app.is_private_place((SELECT p.place_id FROM app.page p WHERE p.id = e.other_id))
         WHEN 'board' THEN app.is_private_place((SELECT b.place_id FROM app.board b WHERE b.id = e.other_id))
         WHEN 'task' THEN app.is_concealed_task(e.other_id)
         WHEN 'base_entry' THEN app.is_private_place((SELECT b.base_id FROM app.base_entry_with_trash b WHERE b.id = e.other_id))
         ELSE false END)
  ) ELSE 0 END
$$;

CREATE OR REPLACE FUNCTION app.record_link_changes(kinds text[], objects uuid[], source_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  o record;
  hidden CONSTANT boolean := app.is_private_task(source_id) OR EXISTS (
    SELECT 1 FROM app.page p WHERE p.id = source_id AND app.is_private_place(p.place_id)) OR EXISTS (
    SELECT 1 FROM app.board b WHERE b.id = source_id AND app.is_private_place(b.place_id)) OR EXISTS (
    SELECT 1 FROM app.base_entry_with_trash e WHERE e.id = source_id AND app.is_private_place(e.base_id));
BEGIN
  FOR o IN
    SELECT DISTINCT e.kind, e.id FROM unnest(kinds, objects) AS e (kind, id) ORDER BY e.id
  LOOP
    IF o.kind = 'page' THEN
      PERFORM app.append_change(p.workspace_id, p.place_id, 'page', p.id, 'upsert', p.version, NULL)
         FROM app.page p WHERE p.id = o.id AND p.deleted_at IS NULL
          AND (NOT hidden OR app.is_private_place(p.place_id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(p.workspace_id));
    ELSIF o.kind = 'task' THEN
      PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
         FROM app.task t WHERE t.id = o.id AND t.deleted_at IS NULL
          AND (NOT hidden OR app.is_private_task(t.id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(t.workspace_id));
    ELSIF o.kind = 'board' THEN
      PERFORM app.append_change(b.workspace_id, b.place_id, 'board', b.id, 'upsert', b.version, NULL)
         FROM app.board b WHERE b.id = o.id AND b.deleted_at IS NULL
          AND (NOT hidden OR app.is_private_place(b.place_id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(b.workspace_id));
    ELSIF o.kind = 'teamspace' THEN
      -- Never part of a personal area.
      PERFORM app.append_change(ts.workspace_id, ts.id, 'teamspace', ts.id, 'upsert', ts.version, NULL)
         FROM app.teamspace ts WHERE ts.id = o.id AND NOT hidden
          AND (app.acting_account() IS NULL OR app.is_workspace_member(ts.workspace_id));
    ELSIF o.kind = 'project' THEN
      PERFORM app.append_change(pr.workspace_id, pr.id, 'project', pr.id, 'upsert', pr.version, NULL)
         FROM app.project pr WHERE pr.id = o.id
          AND (NOT hidden OR app.is_private_place(pr.id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(pr.workspace_id));
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION app.count_hidden_base_links(kind text, object uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_link_end(kind, object) THEN (
    SELECT count(*)::integer FROM app.base_entry_link l JOIN app.base_link k ON k.field_id = l.field_id
     WHERE (l.target_task_id = object OR l.target_project_id = object OR l.target_page_id = object)
       AND l.base_id NOT IN (SELECT app.places_with_permission('project.view'))
       AND NOT app.is_private_place(l.base_id) AND NOT app.is_place_trashed(l.base_id)
  ) ELSE 0 END
$$;

-- As before, but one that is away because of the trash in a personal area still counts.
CREATE OR REPLACE FUNCTION app.count_hidden_base_formulas(field uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v (id))
  SELECT count(*)::integer
    FROM app.base_formula_use u JOIN app.base_formula_with_trash m ON m.field_id = u.field_id
    JOIN app.base_field r ON r.id = m.field_id AND NOT r.lacks
   WHERE u.used_field_id = field
     AND (SELECT f.base_id FROM app.base_field f WHERE f.id = field) IN (SELECT p.id FROM places p)
     AND NOT (m.base_id IN (SELECT p.id FROM places p) AND m.bases <@ ARRAY(SELECT p.id FROM places p))
     AND NOT app.is_concealed(m.base_id)
$$;
