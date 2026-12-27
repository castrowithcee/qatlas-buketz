-- What the audit log hears of moving and of public shares, see app.write_audit.
--
-- The line of something that moved is that of the place that it left, or for a task that only came into a further
-- project, of that project: a destination may be in a personal area, and nothing of that is told.

-- The places that it left and that it came to. to_place_ids: null when it came nowhere, empty when where it went is
-- not told. Both are in other_place_ids as well, so that filter and search find an entry by either.
ALTER TABLE app.audit_item ADD COLUMN from_place_ids uuid[], ADD COLUMN to_place_ids uuid[];

-- from_ids and to_ids as above, unfiltered. more_ids: further places of a task. before and after name a parent page or
-- folder by id, see app.audit_state.
CREATE TYPE app.audit_move AS (
  object_id uuid, from_ids uuid[], to_ids uuid[], more_ids uuid[], before jsonb, after jsonb
);

DROP FUNCTION app.write_audit(text, text, boolean, text, app.audit_object[], jsonb, jsonb);

-- As before, and with where it moved.
CREATE FUNCTION app.write_audit(of_action text, of_kind text, final boolean, of_reason text, objects app.audit_object[],
  -- Of all objects of the call, so a source with different values calls once for each.
  of_before jsonb DEFAULT NULL, of_after jsonb DEFAULT NULL,
  -- For what moved. The places of such an object are the one that decides about its line.
  moves app.audit_move[] DEFAULT NULL)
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
  -- A place that is deleted makes a line of its own, apart from what is deleted in it.
  is_place   CONSTANT boolean := of_kind IN ('project', 'teamspace', 'base');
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
     from_place_ids, to_place_ids)
  SELECT e.id, p.workspace_id, p.place_id,
         NULLIF(ARRAY(SELECT DISTINCT x.id FROM unnest(p.places || m.all_ids) x (id) WHERE x.id <> p.place_id), '{}'),
         p.object_id, p.number, left(p.title, 200), p.title_id, p.contents,
         COALESCE(m.before, of_before), COALESCE(m.after, of_after), m.from_ids, m.to_ids
    FROM placed p JOIN entry e ON e.workspace_id = p.workspace_id AND e.place_id IS NOT DISTINCT FROM p.place_id
    LEFT JOIN moved m ON m.object_id = p.object_id
   ORDER BY p.n;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.write_audit(text, text, boolean, text, app.audit_object[], jsonb, jsonb, app.audit_move[])
  FROM PUBLIC;

-- ------------------------------------------------------------------------------------- what moves

-- Pages, boards, files and folders that go to another place, below another page or into another folder. A change of the
-- order alone is nothing. Places and parents are compared per statement, however they got there.
CREATE FUNCTION app.audit_moved() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  kind  CONSTANT text := CASE TG_TABLE_NAME WHEN 'file_folder' THEN 'folder' ELSE TG_TABLE_NAME END;
  col   CONSTANT text := CASE TG_TABLE_NAME WHEN 'page' THEN 'parent_id' WHEN 'file' THEN 'folder_id'
                                            WHEN 'file_folder' THEN 'parent_id' END;
  name  CONSTANT text := CASE TG_TABLE_NAME WHEN 'page' THEN 'parent' ELSE 'folder' END;
  moves app.audit_move[];
  below text := 'false';
  stays boolean;
BEGIN
  -- Most statements save a single object where it is, which is not worth the planning below.
  IF (SELECT count(*) = 1 FROM changed) THEN
    CASE TG_TABLE_NAME
      WHEN 'page' THEN
        SELECT n.place_id = o.place_id AND n.parent_id IS NOT DISTINCT FROM o.parent_id INTO stays FROM changed n, before o;
      WHEN 'file' THEN
        SELECT n.place_id = o.place_id AND n.folder_id IS NOT DISTINCT FROM o.folder_id INTO stays FROM changed n, before o;
      WHEN 'file_folder' THEN
        SELECT n.place_id = o.place_id AND n.parent_id IS NOT DISTINCT FROM o.parent_id INTO stays FROM changed n, before o;
      ELSE
        SELECT n.place_id = o.place_id INTO stays FROM changed n, before o;
    END CASE;
    IF stays THEN
      RETURN NULL;
    END IF;
  END IF;
  IF col IS NOT NULL THEN
    below := format('n.%1$I IS DISTINCT FROM o.%1$I', col);
  END IF;
  -- A file whose folder went to another place stays and loses it: nobody moved it.
  IF TG_TABLE_NAME = 'file' THEN
    below := below || ' AND NOT (n.folder_id IS NULL AND EXISTS (
      SELECT 1 FROM app.file_folder d WHERE d.id = o.folder_id AND d.place_id <> n.place_id))';
  END IF;
  -- A page that returns below a parent that just came back is part of that restoring.
  IF TG_TABLE_NAME = 'page' THEN
    below := below || ' AND NOT (o.restore_parent_id IS NOT NULL AND n.parent_id = o.restore_parent_id AND EXISTS (
      SELECT 1 FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
       WHERE i.title_id IN (n.id, n.parent_id) AND NOT i.is_gone AND e.action = ''restored''
         AND e.at >= transaction_timestamp()))';
  END IF;
  -- Planned anew each time, see app.search_base_entries_changed.
  EXECUTE format($sql$
    SELECT array_agg(ROW(n.id, ARRAY[o.place_id], ARRAY[n.place_id], NULL,
             CASE WHEN n.place_id = o.place_id THEN jsonb_build_object(%L, %s) END,
             CASE WHEN n.place_id = o.place_id THEN jsonb_build_object(%L, %s) END)::app.audit_move)
      FROM changed n JOIN before o ON o.id = n.id
     WHERE (n.place_id <> o.place_id OR %s)
       -- Created by this transaction, or restored by it, see app.audit_trashed.
       AND o.created_at < transaction_timestamp()
       AND NOT EXISTS (SELECT 1 FROM app.audit_restored r WHERE n.id = ANY (r.ids))
       %s
  $sql$, name, COALESCE('o.' || col, 'NULL::uuid'), name, COALESCE('n.' || col, 'NULL::uuid'), below,
    CASE WHEN TG_TABLE_NAME <> 'file_folder' THEN 'AND n.deleted_at IS NULL AND o.deleted_at IS NULL' ELSE '' END)
    INTO moves;
  IF moves IS NULL THEN
    RETURN NULL;
  END IF;
  -- The place of an object is where it is now, but its line is that of where it was.
  PERFORM app.write_audit('moved', kind, false, NULL, ARRAY(
      SELECT ROW(o.workspace_id, m.from_ids, o.object_id, o.number, o.title, NULL, NULL)::app.audit_object
        FROM unnest(app.audit_objects(kind, ARRAY(SELECT x.object_id FROM unnest(moves) x), false)) o
        JOIN unnest(moves) m ON m.object_id = o.object_id
       ORDER BY o.title, o.object_id), NULL, NULL, moves);
  RETURN NULL;
END;
$$;

CREATE TRIGGER page_audit_moved AFTER UPDATE ON app.page REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_moved();
CREATE TRIGGER board_audit_moved AFTER UPDATE ON app.board REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_moved();
CREATE TRIGGER file_audit_moved AFTER UPDATE ON app.file REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_moved();
CREATE TRIGGER file_folder_audit_moved AFTER UPDATE ON app.file_folder
  REFERENCING OLD TABLE AS before NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.audit_moved();

-- Projects that a task comes into or leaves. Moving it takes two statements, so they are told together at the end of
-- the transaction. Empty after it.
CREATE TABLE app.audit_relinked (
  id         bigint  NOT NULL GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id    uuid    NOT NULL,
  project_id uuid    NOT NULL,
  added      boolean NOT NULL,
  -- As it was when it happened: a handover makes the project one of the team afterwards.
  is_private boolean NOT NULL
);
ALTER TABLE app.audit_relinked ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.audit_relinked FROM buketz_app;
REVOKE ALL ON SEQUENCE app.audit_relinked_id_seq FROM buketz_app;

CREATE FUNCTION app.audit_task_links() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Not of tasks that are new, deleted or restored here, or of a project that ends for good.
  INSERT INTO app.audit_relinked (task_id, project_id, added, is_private)
  SELECT c.task_id, c.project_id, TG_OP = 'INSERT', app.is_private_place(c.project_id)
    FROM changed c JOIN app.task t ON t.id = c.task_id
   WHERE t.deleted_at IS NULL AND t.created_at < transaction_timestamp()
     AND NOT EXISTS (SELECT 1 FROM app.audit_restored r WHERE t.id = ANY (r.ids))
     AND NOT EXISTS (SELECT 1 FROM app.trashed_place x
                      WHERE x.place_id = c.project_id AND x.purge_started_at IS NOT NULL);
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_project_audit_added AFTER INSERT ON app.task_project REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_task_links();
CREATE TRIGGER task_project_audit_removed AFTER DELETE ON app.task_project REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_task_links();

-- Of projects of personal areas nothing is said. A task that had none of the team comes from a personal area and is
-- left out. One that has none any more went to one: its destination is not told.
CREATE FUNCTION app.audit_relinked_at_end() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  objects app.audit_object[];
  moves   app.audit_move[];
BEGIN
  -- The first of the transaction tells all of them.
  IF NOT EXISTS (SELECT 1 FROM app.audit_relinked r WHERE r.id = NEW.id) THEN
    RETURN NULL;
  END IF;
  WITH taken AS (
    DELETE FROM app.audit_relinked RETURNING task_id, project_id, added, is_private
  ), net AS (
    SELECT x.task_id, x.project_id, sum(CASE WHEN x.added THEN 1 ELSE -1 END) AS n
      FROM taken x WHERE NOT x.is_private GROUP BY x.task_id, x.project_id
  ), link AS (
    SELECT n.task_id,
           COALESCE(array_agg(n.project_id) FILTER (WHERE n.n > 0), '{}') AS joined,
           COALESCE(array_agg(n.project_id) FILTER (WHERE n.n < 0), '{}') AS gone
      FROM net n GROUP BY n.task_id HAVING bool_or(n.n <> 0)
  ), told AS (
    SELECT t.workspace_id, t.id, t.title, l.joined, l.gone, c.now
      FROM link l JOIN app.task t ON t.id = l.task_id AND t.deleted_at IS NULL
     CROSS JOIN LATERAL (
       SELECT ARRAY(SELECT tp.project_id FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                     WHERE tp.task_id = t.id AND pl.area_id IS NULL) AS now) c
     WHERE cardinality(l.gone) > 0 OR EXISTS (SELECT 1 FROM unnest(c.now) p (id) WHERE p.id <> ALL (l.joined))
  )
  SELECT array_agg(ROW(x.workspace_id, CASE WHEN cardinality(x.gone) > 0 THEN x.gone ELSE x.joined END,
                       x.id, NULL, x.title, NULL, NULL)::app.audit_object ORDER BY x.title, x.id),
         array_agg(ROW(x.id, NULLIF(x.gone, '{}'),
                       CASE WHEN cardinality(x.joined) > 0 THEN x.joined
                            WHEN cardinality(x.now) = 0 THEN '{}'::uuid[] END,
                       x.now, NULL, NULL)::app.audit_move)
    INTO objects, moves
    FROM told x;
  PERFORM app.write_audit('moved', 'task', false, NULL, objects, NULL, NULL, moves);
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER audit_relinked_told AFTER INSERT ON app.audit_relinked
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.audit_relinked_at_end();

-- ------------------------------------------------------------------------------------- what is public

-- A person who begins, changes or ends a public share. What ends by itself is left out: with a page or a place that
-- is deleted or moves, which the log tells of already, or by the worker. Such ends are made by other triggers. before
-- is null for a new one, after for an ended one. Neither the secret nor the address of a link is kept.
CREATE FUNCTION app.audit_shared() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  old_row CONSTANT jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_row CONSTANT jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  its     CONSTANT jsonb := COALESCE(new_row, old_row);
  share   app.public_share;
  kind    text;
  object  uuid;
  place   uuid := (its ->> 'place_id')::uuid;
  title   text;
  states  jsonb[] := ARRAY[]::jsonb[];
  state   jsonb;
BEGIN
  IF app.acting_account() IS NULL OR pg_trigger_depth() > 1 THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME IN ('public_domain', 'public_base') THEN
    SELECT s.* INTO share FROM app.public_share s WHERE s.id = (its ->> 'share_id')::uuid;
    -- Ended with its share, or over before and only removed now.
    IF NOT FOUND OR TG_TABLE_NAME = 'public_base' AND TG_OP = 'DELETE'
                    AND EXISTS (SELECT 1 FROM app.public_base_ended e WHERE e.id = (its ->> 'id')::uuid) THEN
      RETURN NULL;
    END IF;
  END IF;
  CASE TG_TABLE_NAME
    WHEN 'public_share' THEN
      kind := CASE WHEN its ->> 'page_id' IS NULL THEN 'teamspace' ELSE 'page' END;
      object := COALESCE((its ->> 'page_id')::uuid, place);
    WHEN 'public_domain' THEN
      kind := 'teamspace';
      object := share.place_id;
      place := share.place_id;
    WHEN 'public_base' THEN
      kind := 'page';
      object := (its ->> 'page_id')::uuid;
    WHEN 'base_app_public' THEN
      kind := 'app';
      object := (its ->> 'app_id')::uuid;
      place := (its ->> 'base_id')::uuid;
    WHEN 'board_guest_link' THEN
      kind := 'board';
      object := (its ->> 'board_id')::uuid;
  END CASE;
  title := CASE kind
    WHEN 'page' THEN (SELECT p.title FROM app.page p WHERE p.id = object)
    WHEN 'teamspace' THEN (SELECT t.name FROM app.teamspace t WHERE t.id = object)
    WHEN 'app' THEN (SELECT a.name FROM app.base_app a WHERE a.id = object)
    ELSE (SELECT b.name FROM app.board b WHERE b.id = object) END;
  FOREACH state IN ARRAY ARRAY[old_row, new_row] LOOP
    states := states || CASE WHEN state IS NOT NULL THEN CASE TG_TABLE_NAME
      WHEN 'public_share' THEN jsonb_build_object('public', 'link', 'searchable', state -> 'searchable')
      WHEN 'public_domain' THEN jsonb_build_object('public', 'domain', 'domain', state -> 'hostname')
      WHEN 'public_base' THEN jsonb_build_object('public', 'base', 'base', state -> 'base_id')
      WHEN 'base_app_public' THEN jsonb_build_object('public', 'app', 'dailyEntries', state -> 'daily_entries',
        'addressEntries', state -> 'address_entries', 'editLinks', state -> 'edit_links', 'editDays', state -> 'edit_days')
      ELSE jsonb_build_object('public', 'guests', 'mayDraw', state -> 'may_draw', 'expiresAt', state -> 'expires_at')
    END END;
  END LOOP;
  PERFORM app.write_audit('shared', kind, false, NULL,
    ARRAY[ROW((its ->> 'workspace_id')::uuid, ARRAY[place], object, NULL, title, NULL, NULL)::app.audit_object],
    states[1], states[2]);
  RETURN NULL;
END;
$$;

CREATE TRIGGER public_share_audit AFTER INSERT OR DELETE ON app.public_share
  FOR EACH ROW EXECUTE FUNCTION app.audit_shared();
CREATE TRIGGER public_share_audit_changed AFTER UPDATE ON app.public_share
  FOR EACH ROW WHEN (OLD.searchable <> NEW.searchable) EXECUTE FUNCTION app.audit_shared();
CREATE TRIGGER public_domain_audit AFTER INSERT OR DELETE ON app.public_domain
  FOR EACH ROW EXECUTE FUNCTION app.audit_shared();
CREATE TRIGGER public_base_audit AFTER INSERT OR DELETE ON app.public_base
  FOR EACH ROW EXECUTE FUNCTION app.audit_shared();
-- The worker writes what the page shows over and over, a person what is shown.
CREATE TRIGGER public_base_audit_changed AFTER UPDATE ON app.public_base
  FOR EACH ROW WHEN (OLD.version <> NEW.version) EXECUTE FUNCTION app.audit_shared();
CREATE TRIGGER base_app_public_audit AFTER INSERT OR DELETE ON app.base_app_public
  FOR EACH ROW EXECUTE FUNCTION app.audit_shared();
CREATE TRIGGER base_app_public_audit_changed AFTER UPDATE ON app.base_app_public
  FOR EACH ROW WHEN ((OLD.daily_entries, OLD.address_entries, OLD.edit_links, OLD.edit_days)
    IS DISTINCT FROM (NEW.daily_entries, NEW.address_entries, NEW.edit_links, NEW.edit_days))
  EXECUTE FUNCTION app.audit_shared();
CREATE TRIGGER board_guest_link_audit AFTER INSERT OR DELETE ON app.board_guest_link
  FOR EACH ROW EXECUTE FUNCTION app.audit_shared();
CREATE TRIGGER board_guest_link_audit_changed AFTER UPDATE ON app.board_guest_link
  FOR EACH ROW WHEN ((OLD.may_draw, OLD.expires_at) IS DISTINCT FROM (NEW.may_draw, NEW.expires_at))
  EXECUTE FUNCTION app.audit_shared();

-- ------------------------------------------------------------------------------------- reading

-- One side of a move, as far as the reader sees it. One entry without anything says that there is a place which may
-- not be told. Empty for no side at all.
CREATE FUNCTION app.audit_side(ids uuid[], is_owner boolean, places uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
BEGIN
  IF ids IS NULL THEN
    RETURN '[]';
  END IF;
  RETURN COALESCE(
    (SELECT jsonb_agg(app.audit_place(p.id, true) ORDER BY p.n) FROM unnest(ids) WITH ORDINALITY p (id, n)
      WHERE app.audit_shows(is_owner, places, p.id, NULL, false)),
    '[{"state": "hidden", "id": null, "kind": null, "name": null}]');
END;
$$;

-- before and after with the parent page, folder or base that they name by id, as it is now and only where the reader
-- sees its place.
CREATE FUNCTION app.audit_state(state jsonb, is_owner boolean, places uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
DECLARE
  named uuid;
BEGIN
  IF state ->> 'parent' IS NOT NULL THEN
    named := (state ->> 'parent')::uuid;
    RETURN jsonb_set(state, '{parent}', COALESCE(
      (SELECT jsonb_build_object('id', p.id, 'title', p.title) FROM app.page p
        WHERE p.id = named AND app.audit_shows(is_owner, places, p.place_id, NULL, false)),
      '{"id": null, "title": null}'));
  ELSIF state ->> 'folder' IS NOT NULL THEN
    named := (state ->> 'folder')::uuid;
    RETURN jsonb_set(state, '{folder}', COALESCE(
      (SELECT jsonb_build_object('id', d.id, 'title', d.name) FROM app.file_folder d
        WHERE d.id = named AND app.audit_shows(is_owner, places, d.place_id, NULL, false)),
      '{"id": null, "title": null}'));
  ELSIF state ->> 'base' IS NOT NULL THEN
    named := (state ->> 'base')::uuid;
    RETURN jsonb_set(state, '{base}', app.audit_place(named, app.audit_shows(is_owner, places, named, NULL, false)));
  END IF;
  RETURN state;
END;
$$;

-- As before, with both sides of a move.
CREATE OR REPLACE FUNCTION app.audit_content(e app.audit_entry, i app.audit_item, is_owner boolean, places uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
BEGIN
  RETURN (SELECT jsonb_build_object(
           'kind', e.object_kind, 'final', e.is_final,
           'at', to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'hidden', NOT s.title,
           'gone', s.title AND (i.is_gone
             OR i.place_id IS NOT NULL AND NOT jsonb_path_exists(w.places, '$[*] ? (@.state != "gone")')),
           'id', CASE WHEN s.title THEN i.object_id END,
           'titleId', CASE WHEN s.title THEN i.title_id END,
           'title', CASE WHEN s.title THEN i.title END,
           'version', CASE WHEN s.title THEN i.number END,
           'contents', CASE WHEN s.title THEN i.contents END,
           'before', CASE WHEN s.title THEN app.audit_state(i.before, is_owner, audit_content.places) END,
           'after', CASE WHEN s.title THEN app.audit_state(i.after, is_owner, audit_content.places) END,
           'places', w.places,
           'from', CASE WHEN e.action = 'moved' THEN app.audit_side(i.from_place_ids, is_owner, audit_content.places) END,
           'to', CASE WHEN e.action = 'moved' THEN app.audit_side(i.to_place_ids, is_owner, audit_content.places) END)
    FROM (SELECT app.audit_shows(is_owner, places, i.place_id, i.other_place_ids, i.is_gone) IS TRUE AS title) s
   CROSS JOIN LATERAL (
     -- Those that are hidden are left out without a word: one may be personal.
     SELECT COALESCE(jsonb_agg(app.audit_place(p.id, true) ORDER BY p.n), '[]') AS places
       FROM unnest(array_prepend(i.place_id, i.other_place_ids)) WITH ORDINALITY p (id, n)
      WHERE p.id IS NOT NULL AND app.audit_shows(is_owner, places, p.id, NULL, false)) w);
END;
$$;

-- Not even for a table of one's own.
REVOKE EXECUTE ON FUNCTION app.audit_moved(), app.audit_task_links(), app.audit_relinked_at_end(), app.audit_shared(),
  app.audit_side(uuid[], boolean, uuid[]), app.audit_state(jsonb, boolean, uuid[]) FROM PUBLIC;
