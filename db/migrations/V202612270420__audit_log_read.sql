-- Reading the audit log, see app.audit_entry. It takes a permission of its own and a confirmed second factor. Nobody
-- reads the tables: app.read_audit_lines and app.read_audit_contents leave out what the account may not know.
--
-- Of what lies in a place that the account does not see, they tell only that it happened: action, kind, number, actor,
-- channel and time. The same goes for a place that became personal later, for everybody and also after its end. The title
-- of what is deleted for good is only for owners. A search and a filter by place find nothing else than that.

INSERT INTO app.role_permission (role_id, permission)
SELECT r.id, 'audit.view' FROM app.role r WHERE r.workspace_id IS NULL AND r.key IN ('owner', 'admin') AND r.level = 'workspace';

CREATE INDEX audit_entry_start_idx ON app.audit_entry (workspace_id, at, id) WHERE starts_line;
CREATE INDEX audit_item_title_id_idx ON app.audit_item (title_id) WHERE NOT is_gone;
CREATE INDEX audit_item_place_idx ON app.audit_item (place_id) WHERE NOT is_gone;
CREATE INDEX audit_item_other_places_idx ON app.audit_item USING gin (other_place_ids) WHERE other_place_ids IS NOT NULL;
CREATE INDEX audit_item_title_idx ON app.audit_item USING gin (search_title app.gin_trgm_ops) WITH (gin_pending_list_limit = 512);
-- The places that ended in a personal area. What else is in this table names other places.
CREATE INDEX purged_private_place_idx ON app.purged (workspace_id) WHERE private_ids = ARRAY[id];

CREATE FUNCTION app.may_read_audit(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE
AS $$
  SELECT app.has_workspace_permission(ws, 'audit.view')
     AND EXISTS (SELECT 1 FROM app.auth_user a JOIN app.auth_two_factor f ON f.user_id = a.id
                  WHERE a.id = app.acting_account() AND a.locked_at IS NULL AND a.two_factor_enabled AND f.verified)
$$;

-- What decides over names for the acting account. Of an owner places are those that nobody may learn of, of everybody else
-- those that the account sees, in the trash as well.
CREATE FUNCTION app.audit_reader(ws uuid, OUT is_owner boolean, OUT places uuid[])
  LANGUAGE plpgsql STABLE
AS $$
BEGIN
  is_owner := app.has_workspace_permission(ws, 'places.manage');
  places := CASE WHEN is_owner THEN ARRAY(
      SELECT pl.id FROM app.place pl WHERE pl.workspace_id = ws AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)
      UNION ALL SELECT p.id FROM app.purged p WHERE p.workspace_id = ws AND p.private_ids = ARRAY[p.id])
    ELSE ARRAY(
      SELECT DISTINCT a.place_id FROM app.account_places_with_trash(app.acting_account(), 'project.view') a
        JOIN app.place pl ON pl.id = a.place_id
       WHERE pl.workspace_id = ws AND pl.kind <> 'personal' AND pl.area_id IS NULL AND NOT EXISTS (
         SELECT 1 FROM app.trashed_place x WHERE x.place_id = pl.id AND x.purge_started_at IS NOT NULL)) END;
END;
$$;

-- Whether that reader learns the title of what is at these places. What concerns the workspace itself has none.
CREATE FUNCTION app.audit_shows(is_owner boolean, places uuid[], place uuid, others uuid[], gone boolean) RETURNS boolean
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN is_owner THEN place IS NULL OR place <> ALL (places) OR NOT others <@ places
              ELSE NOT gone AND (place IS NULL OR place = ANY (places) OR others && places) END
$$;

-- These three are called once for every line and content, so their plans are kept.
--
-- gone: a place that does not exist any more, or that the worker is deleting.
CREATE FUNCTION app.audit_place(place uuid, is_shown boolean) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
BEGIN
  RETURN (SELECT CASE WHEN place IS NULL THEN NULL
              WHEN is_shown IS NOT TRUE THEN
                jsonb_build_object('state', 'hidden', 'id', NULL, 'kind', NULL, 'name', NULL)
              ELSE COALESCE((
                SELECT jsonb_build_object(
                         'state', CASE WHEN x.place_id IS NULL THEN 'available' ELSE 'trashed' END,
                         'id', pl.id, 'kind', pl.kind, 'name', COALESCE(p.name, t.name, b.name))
                  FROM app.place pl
                  LEFT JOIN app.trashed_place x ON x.place_id = pl.id
                  LEFT JOIN app.project p ON p.id = pl.id
                  LEFT JOIN app.teamspace t ON t.id = pl.id
                  LEFT JOIN app.base b ON b.id = pl.id
                 WHERE pl.id = place AND x.purge_started_at IS NULL),
                jsonb_build_object('state', 'gone', 'id', place, 'kind', NULL, 'name', NULL)) END);
END;
$$;

CREATE FUNCTION app.audit_actor(e app.audit_entry, is_owner boolean, places uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
BEGIN
  RETURN (SELECT jsonb_build_object(
    'type', e.actor,
    'account', CASE WHEN e.account_id IS NOT NULL THEN COALESCE((
      SELECT jsonb_build_object('id', u.id, 'name', u.name, 'deleted', u.deleted_at IS NOT NULL)
        FROM app.auth_user u WHERE u.id = e.account_id),
      jsonb_build_object('id', e.account_id, 'name', 'Gelöschtes Konto', 'deleted', true)) END,
    'token', CASE WHEN e.token_id IS NOT NULL THEN COALESCE((
      SELECT jsonb_build_object('id', t.id, 'name', t.name, 'deleted', u.deleted_at IS NOT NULL)
        FROM app.api_token t JOIN app.auth_user u ON u.id = t.user_id WHERE t.id = e.token_id),
      jsonb_build_object('id', e.token_id, 'name', 'Gelöschtes Token', 'deleted', true)) END,
    'automation', CASE WHEN e.automation_id IS NOT NULL THEN jsonb_build_object('id', (
      SELECT a.id FROM app.automation a
       WHERE a.id = e.automation_id AND app.audit_shows(is_owner, places, a.place_id, NULL, false))) END));
END;
$$;

CREATE FUNCTION app.audit_content(e app.audit_entry, i app.audit_item, is_owner boolean, places uuid[]) RETURNS jsonb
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
           'places', w.places)
    FROM (SELECT app.audit_shows(is_owner, places, i.place_id, i.other_place_ids, i.is_gone) IS TRUE AS title) s
   CROSS JOIN LATERAL (
     -- Those that are hidden are left out without a word: one may be personal.
     SELECT COALESCE(jsonb_agg(app.audit_place(p.id, true) ORDER BY p.n), '[]') AS places
       FROM unnest(array_prepend(i.place_id, i.other_place_ids)) WITH ORDINALITY p (id, n)
      WHERE p.id IS NOT NULL AND app.audit_shows(is_owner, places, p.id, NULL, false)) w);
END;
$$;

-- For LIKE, on what is in lower case.
CREATE FUNCTION app.audit_pattern(search text) RETURNS text
  LANGUAGE sql IMMUTABLE
AS $$ SELECT '%' || regexp_replace(lower(normalize(search, NFC)), '([\\%_])', '\\\1', 'g') || '%' $$;

-- The lines of a workspace as [{"cursor", "item"}], the one that began last first. A line stays where it is however long it
-- goes on. Null for a filter that is not set. of_accounts and of_tokens together: any of them. since: also lines that began
-- before and went on.
CREATE FUNCTION app.read_audit_lines(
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
BEGIN
  IF NOT app.may_read_audit(ws) THEN
    RAISE EXCEPTION 'may not read the audit log' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO reader FROM app.audit_reader(ws);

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
       WHERE h.workspace_id = ws AND h.starts_line
         AND h.at >= GREATEST(start, known_from) AND h.at < COALESCE(until, 'infinity')
         AND (h.at, h.id) < (COALESCE(before_at, 'infinity'), COALESCE(before_id, 0))
         AND (since IS NULL OR h.at >= since OR h.line_id = ANY (carried))
         AND (of_actions IS NULL OR h.action = ANY (of_actions))
         AND (of_channels IS NULL OR h.channel = ANY (of_channels))
         AND (num_nonnulls(of_accounts, of_tokens) = 0 OR h.account_id = ANY (of_accounts) OR h.token_id = ANY (of_tokens))
         AND (of_places IS NULL OR h.place_id = ANY (of_places) OR h.line_id = ANY (placed))
         AND (search IS NULL OR h.account_id = ANY (named_accounts) OR h.token_id = ANY (named_tokens)
           OR h.place_id = ANY (named_places) OR h.line_id = ANY (named) OR h.line_id = ANY (hits))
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

-- The contents of a line as [{"cursor", "item"}] in the order in which it happened, null for a line that is not in the
-- log of the workspace. search: only those whose title it finds.
CREATE FUNCTION app.read_audit_contents(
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
  IF NOT EXISTS (SELECT 1 FROM app.audit_entry e WHERE e.line_id = line AND e.workspace_id = ws) THEN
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

REVOKE EXECUTE ON FUNCTION app.may_read_audit(uuid), app.audit_reader(uuid),
  app.audit_shows(boolean, uuid[], uuid, uuid[], boolean), app.audit_place(uuid, boolean),
  app.audit_actor(app.audit_entry, boolean, uuid[]), app.audit_content(app.audit_entry, app.audit_item, boolean, uuid[]),
  app.audit_pattern(text),
  app.read_audit_lines(uuid, text[], uuid[], uuid[], uuid[], text[], timestamptz, timestamptz, text, timestamptz, bigint, integer),
  app.read_audit_contents(uuid, uuid, text, bigint, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.read_audit_lines(uuid, text[], uuid[], uuid[], uuid[], text[], timestamptz, timestamptz, text, timestamptz, bigint, integer),
  app.read_audit_contents(uuid, uuid, text, bigint, bigint, integer) TO buketz_app;
