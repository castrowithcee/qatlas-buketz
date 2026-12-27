-- How long a workspace keeps its audit log, see app.audit_entry: 24 months unless an owner chooses otherwise. A line is
-- over when its last entry is. The change is told in the log itself, with the value before and after.

ALTER TABLE app.workspace_setting
  ADD COLUMN audit_months integer NOT NULL DEFAULT 24 CHECK (audit_months BETWEEN 1 AND 1200);

-- What changed, where the kind of the line has no other way to tell. Shown to whoever sees the title.
ALTER TABLE app.audit_item ADD COLUMN before jsonb, ADD COLUMN after jsonb;
-- Set on the entries that began a line whose deletion has begun, see app.purge_audit_log.
ALTER TABLE app.audit_entry ADD COLUMN is_expiring boolean NOT NULL DEFAULT false;
CREATE INDEX audit_entry_expiring_idx ON app.audit_entry (line_id) WHERE is_expiring;

DROP FUNCTION app.write_audit(text, text, boolean, text, app.audit_object[]);

-- As before, and with the value before and after.
CREATE FUNCTION app.write_audit(of_action text, of_kind text, final boolean, of_reason text, objects app.audit_object[],
  -- Of all objects of the call, so a source with different values calls once for each.
  of_before jsonb DEFAULT NULL, of_after jsonb DEFAULT NULL)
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
     WHERE pl.id IN (SELECT p.id FROM unnest(objects) o CROSS JOIN LATERAL unnest(o.place_ids) p (id))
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
    (entry_id, workspace_id, place_id, other_place_ids, object_id, number, title, title_id, contents, before, after)
  SELECT e.id, p.workspace_id, p.place_id, NULLIF(array_remove(p.places, p.place_id), '{}'), p.object_id, p.number,
         left(p.title, 200), p.title_id, p.contents, of_before, of_after
    FROM placed p JOIN entry e ON e.workspace_id = p.workspace_id AND e.place_id IS NOT DISTINCT FROM p.place_id
   ORDER BY p.n;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.write_audit(text, text, boolean, text, app.audit_object[], jsonb, jsonb) FROM PUBLIC;

-- As before, with before and after.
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
           'before', CASE WHEN s.title THEN i.before END,
           'after', CASE WHEN s.title THEN i.after END,
           'places', w.places)
    FROM (SELECT app.audit_shows(is_owner, places, i.place_id, i.other_place_ids, i.is_gone) IS TRUE AS title) s
   CROSS JOIN LATERAL (
     -- Those that are hidden are left out without a word: one may be personal.
     SELECT COALESCE(jsonb_agg(app.audit_place(p.id, true) ORDER BY p.n), '[]') AS places
       FROM unnest(array_prepend(i.place_id, i.other_place_ids)) WITH ORDINALITY p (id, n)
      WHERE p.id IS NOT NULL AND app.audit_shows(is_owner, places, p.id, NULL, false)) w);
END;
$$;

-- As before, and nothing of a line that is being deleted.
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

CREATE FUNCTION app.audit_retention() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.write_audit('settings', 'audit_retention', false, NULL,
    ARRAY[ROW(NEW.workspace_id, NULL, NEW.workspace_id, NULL, NULL, NULL, NULL)::app.audit_object],
    jsonb_build_object('months', OLD.audit_months), jsonb_build_object('months', NEW.audit_months));
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.audit_retention() FROM PUBLIC;
CREATE TRIGGER workspace_setting_audit_retention AFTER UPDATE OF audit_months ON app.workspace_setting
  FOR EACH ROW WHEN (OLD.audit_months <> NEW.audit_months) EXECUTE FUNCTION app.audit_retention();

-- Changes how long the workspace keeps the log. confirmed is the number of lines that somebody agreed to lose, null when
-- nobody was asked. Only an owner in person with a confirmed second factor, never for a token.
CREATE FUNCTION app.change_audit_months(ws uuid, months integer, expected integer, confirmed integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  stored app.workspace_setting;
  lost   bigint;
BEGIN
  IF app.acting_token() IS NOT NULL
     OR NOT app.has_workspace_permission(ws, 'places.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                     WHERE u.id = app.acting_account()
                       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'only an owner of the workspace decides how long the audit log is kept'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO stored FROM app.workspace_setting s WHERE s.workspace_id = ws FOR UPDATE;
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  IF months < stored.audit_months THEN
    -- What is over already does not count.
    lost := (SELECT count(DISTINCT h.line_id) FROM app.audit_entry h
              WHERE h.workspace_id = ws AND h.starts_line AND h.at <= now() - make_interval(months => months)
                AND NOT EXISTS (SELECT 1 FROM app.audit_entry x
                                 WHERE x.line_id = h.line_id AND x.at > now() - make_interval(months => months))
                AND EXISTS (SELECT 1 FROM app.audit_entry x
                             WHERE x.line_id = h.line_id AND x.at > now() - make_interval(months => stored.audit_months)));
    IF confirmed IS DISTINCT FROM lost THEN
      RETURN jsonb_build_object('status', 'confirmation_required', 'lines', lost);
    END IF;
  END IF;
  UPDATE app.workspace_setting s SET audit_months = months WHERE s.workspace_id = ws;
  RETURN jsonb_build_object('status', 'changed', 'months', months,
    'version', (SELECT s.version FROM app.workspace_setting s WHERE s.workspace_id = ws));
END;
$$;

-- For the worker: deletes up to so many contents, then so many entries, of lines whose time is over, and returns whether
-- there may be more. A line goes as a whole: the first step takes its start away, by which the lists find it, so that
-- nobody sees a part of it however many steps it takes. It does not come back when the time is made longer meanwhile.
CREATE FUNCTION app.purge_audit_log(most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  lines uuid[];
  taken integer;
BEGIN
  PERFORM app.only_for_worker();
  lines := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_entry e WHERE e.is_expiring LIMIT 100);
  IF cardinality(lines) = 0 THEN
    lines := ARRAY(
      SELECT h.line_id FROM app.workspace_setting s
        JOIN app.audit_entry h ON h.workspace_id = s.workspace_id AND h.starts_line
                              AND h.at <= now() - make_interval(months => s.audit_months)
       WHERE NOT EXISTS (SELECT 1 FROM app.audit_entry x
                          WHERE x.line_id = h.line_id AND x.at > now() - make_interval(months => s.audit_months))
       LIMIT 100);
    IF cardinality(lines) = 0 THEN
      RETURN false;
    END IF;
    UPDATE app.audit_entry e SET starts_line = false, is_expiring = true
     WHERE e.line_id = ANY (lines) AND e.starts_line;
  END IF;
  DELETE FROM app.audit_item i WHERE i.id = ANY (ARRAY(
    SELECT x.id FROM app.audit_entry e JOIN app.audit_item x ON x.entry_id = e.id WHERE e.line_id = ANY (lines) LIMIT most));
  GET DIAGNOSTICS taken = ROW_COUNT;
  IF taken < most THEN
    -- The marked ones last: by them the next step finds the line.
    DELETE FROM app.audit_entry e WHERE e.id = ANY (ARRAY(
      SELECT x.id FROM app.audit_entry x WHERE x.line_id = ANY (lines) AND NOT x.is_expiring LIMIT most));
    GET DIAGNOSTICS taken = ROW_COUNT;
    IF taken < most THEN
      DELETE FROM app.audit_entry e WHERE e.line_id = ANY (lines) AND e.is_expiring;
    END IF;
  END IF;
  RETURN true;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.change_audit_months(uuid, integer, integer, integer), app.purge_audit_log(integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.change_audit_months(uuid, integer, integer, integer), app.purge_audit_log(integer)
  TO buketz_app;
