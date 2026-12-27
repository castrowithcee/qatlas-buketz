-- Tells the owners of a workspace when somebody deletes, moves or exports much in a short time, by default 20 contents
-- within ten minutes, wherever they are.
--
-- A trigger notices every such entry of the audit log and leaves a job, nothing else. The worker counts, see
-- app.count_audit_entry. What reaches the number becomes an alert, and the entries that follow with less than ten minutes
-- in between belong to it. An owner who has looked into it checks it. That counts for all owners, and only what
-- is not in an alert yet can become the next one, whatever the number is by then.

-- Null: nothing is told.
ALTER TABLE app.workspace_setting
  ADD COLUMN audit_alert_from integer DEFAULT 20 CHECK (audit_alert_from BETWEEN 1 AND 10000);

CREATE TABLE app.audit_alert (
  id            uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id  uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- The same workspace, actor and action, as a hash. There is one notification for each owner and series.
  series        uuid        NOT NULL,
  action        text        NOT NULL CHECK (action IN ('deleted', 'moved', 'exported')),
  -- As in app.audit_entry. The rest of the actor is told from there.
  actor         text        NOT NULL CHECK (actor IN ('person', 'token', 'automation', 'public')),
  account_id    uuid,
  -- Of the first and the last entry that belongs to it.
  started_at    timestamptz NOT NULL,
  ended_at      timestamptz NOT NULL,
  contents      bigint      NOT NULL DEFAULT 0,
  -- How many there were when the owners were told last.
  told_contents bigint      NOT NULL DEFAULT 0,
  checked_at    timestamptz,
  checked_by    uuid,
  CHECK ((checked_at IS NULL) = (checked_by IS NULL))
);
CREATE INDEX audit_alert_series_idx ON app.audit_alert (series, ended_at) WHERE checked_at IS NULL;
CREATE INDEX audit_alert_open_idx ON app.audit_alert (workspace_id, started_at) WHERE checked_at IS NULL;
-- For the foreign key.
CREATE INDEX audit_alert_workspace_id_idx ON app.audit_alert (workspace_id);

-- The lines of the log that it is about. One that goes on for long can be in several alerts.
CREATE TABLE app.audit_alert_line (
  alert_id uuid   NOT NULL REFERENCES app.audit_alert (id) ON DELETE CASCADE,
  line_id  uuid   NOT NULL,
  place_id uuid,
  contents bigint NOT NULL,
  PRIMARY KEY (alert_id, line_id)
);
CREATE INDEX audit_alert_line_line_idx ON app.audit_alert_line (line_id);

-- The alert that an entry is counted in, so that nothing counts twice.
ALTER TABLE app.audit_entry ADD COLUMN alert_id uuid;
CREATE INDEX audit_entry_uncounted_idx ON app.audit_entry (workspace_id, action, at, id)
  WHERE alert_id IS NULL AND actor <> 'system' AND action IN ('deleted', 'moved', 'exported');

ALTER TABLE app.audit_alert ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.audit_alert_line ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.audit_alert, app.audit_alert_line FROM buketz_app;

-- ------------------------------------------------------------------------------------- the notification

-- It names no alert, but tells of the last one of its series that nobody has checked, see app.audit_notice.
ALTER TABLE app.notification
  ADD COLUMN audit_series uuid,
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change', 'deadline_near',
                    'deadline_overdue', 'automation', 'inspection', 'inspection_rule', 'area_deletion',
                    'domain_lost', 'domain_ended', 'workspace_deleted', 'workspace_restored', 'app_limit', 'mass_action']
    AND event = ANY (events)),
  ADD CONSTRAINT notification_audit_series_check
    CHECK ((audit_series IS NOT NULL) = (event = 'mass_action') AND (audit_series IS NULL OR workspace_id IS NOT NULL));
-- Read or not: a new cause opens the one that is there again.
CREATE UNIQUE INDEX notification_audit_series_idx ON app.notification (account_id, audit_series)
  WHERE audit_series IS NOT NULL;
CREATE INDEX notification_series_idx ON app.notification (audit_series) WHERE audit_series IS NOT NULL;

-- Nobody turns it off for themselves: the workspace has a number for it.
ALTER TABLE app.notification_setting
  DROP CONSTRAINT notification_setting_choice_check,
  ADD CONSTRAINT notification_setting_choice_check CHECK (
    event NOT IN ('inspection', 'inspection_rule', 'area_deletion', 'domain_lost', 'domain_ended',
                  'workspace_deleted', 'workspace_restored', 'app_limit', 'mass_action'));

CREATE OR REPLACE FUNCTION app.notification_default(what text, OUT in_app boolean, OUT on_phone boolean)
  RETURNS record
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT true, what IN ('mention', 'assignment', 'deadline_near', 'automation', 'inspection',
                       'workspace_deleted', 'workspace_restored', 'mass_action')
$$;

-- The series with an alert that nobody has checked, of the workspaces that the acting account owns. In person only.
CREATE FUNCTION app.open_alert_series() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT a.series
    FROM app.workspace_member m
    JOIN app.audit_alert a ON a.workspace_id = m.workspace_id AND a.checked_at IS NULL
   WHERE m.user_id = app.acting_account() AND app.acting_token() IS NULL
     AND app.role_has_permission(m.role_id, 'places.manage')
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = m.workspace_id)
$$;

CREATE POLICY notification_audit_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND audit_series IS NOT NULL
         AND audit_series IN (SELECT app.open_alert_series()));
CREATE POLICY notification_audit_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND audit_series IS NOT NULL
         AND audit_series IN (SELECT app.open_alert_series()));

-- Takes away the notifications that have nothing left to tell of. Internal.
CREATE FUNCTION app.end_audit_notices(of_series uuid[]) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM app.notification n
   WHERE n.audit_series = ANY (of_series)
     AND NOT EXISTS (SELECT 1 FROM app.audit_alert a WHERE a.series = n.audit_series AND a.checked_at IS NULL)
$$;

-- ------------------------------------------------------------------------------------- counting

CREATE FUNCTION app.queue_audit_count() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Without a key: a second transaction with the same one would wait for the end of this one.
  INSERT INTO app.job (type, payload) VALUES ('audit_log.count', jsonb_build_object('entryId', NEW.id::text));
  RETURN NULL;
END;
$$;
CREATE TRIGGER audit_entry_count AFTER INSERT ON app.audit_entry
  FOR EACH ROW WHEN (NEW.actor <> 'system' AND NEW.action IN ('deleted', 'moved', 'exported'))
  EXECUTE FUNCTION app.queue_audit_count();

-- For the worker: looks whether this entry belongs to an alert or makes one with what the same actor did around it.
-- Looks at the times of the entries alone, so it does not matter when and in which order the jobs run. A place or a table
-- counts with all that was in it, at least as one, and the same object once in a line.
CREATE FUNCTION app.count_audit_entry(entry bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  span    CONSTANT interval := '10 minutes';
  -- Entries that one job adds to an alert. Those left out have jobs of their own.
  most    CONSTANT integer := 1000;
  e       app.audit_entry;
  alert   app.audit_alert;
  its     uuid;
  minimum integer;
  reached timestamptz;
  batch   bigint[];
  is_new  boolean;
BEGIN
  PERFORM app.only_for_worker();
  -- Whoever checks an alert holds it too. Every statement below sees what they did.
  PERFORM pg_advisory_xact_lock(hashtextextended('audit-alerts:' || x.workspace_id::text, 0))
    FROM app.audit_entry x WHERE x.id = entry;
  SELECT x.* INTO e FROM app.audit_entry x WHERE x.id = entry;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT s.audit_alert_from INTO minimum FROM app.workspace_setting s
   WHERE s.workspace_id = e.workspace_id
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d
                      WHERE d.workspace_id = e.workspace_id AND d.purge_started_at IS NOT NULL)
     -- One that app.purge_audit_log has begun has no start any more.
     AND EXISTS (SELECT 1 FROM app.audit_entry h WHERE h.line_id = e.line_id AND h.starts_line);
  IF minimum IS NULL THEN
    RETURN;
  END IF;

  its := md5(jsonb_build_array(e.workspace_id, e.action, e.actor, e.account_id, e.token_id, e.automation_id)::text)::uuid;
  IF e.alert_id IS NOT NULL THEN
    SELECT a.* INTO alert FROM app.audit_alert a WHERE a.id = e.alert_id AND a.checked_at IS NULL;
    IF NOT FOUND THEN
      RETURN;
    END IF;
  ELSE
    SELECT a.* INTO alert FROM app.audit_alert a
     WHERE a.series = its AND a.checked_at IS NULL AND a.started_at < e.at + span AND a.ended_at > e.at - span
     ORDER BY a.ended_at DESC LIMIT 1;
  END IF;

  IF alert.id IS NULL THEN
    -- The first moment at which the ten minutes before it hold enough. An object counts from when it appears until ten
    -- minutes later, one that was there before in the same line only from when the earlier one is over.
    WITH item AS (
      SELECT x.at, greatest(i.contents, 1)::bigint AS n,
             lag(x.at) OVER (PARTITION BY x.line_id, i.object_id ORDER BY x.at, i.id) AS earlier
        FROM app.audit_entry x JOIN app.audit_item i ON i.entry_id = x.id
       WHERE x.workspace_id = e.workspace_id AND x.action = e.action AND x.actor = e.actor AND x.alert_id IS NULL
         AND x.account_id IS NOT DISTINCT FROM e.account_id AND x.token_id IS NOT DISTINCT FROM e.token_id
         AND x.automation_id IS NOT DISTINCT FROM e.automation_id
         AND x.at > e.at - span AND x.at < e.at + span
    ), step AS (
      SELECT greatest(t.at, t.earlier + span) AS at, t.n FROM item t WHERE t.earlier IS DISTINCT FROM t.at
      UNION ALL
      SELECT t.at + span, -t.n FROM item t WHERE t.earlier IS DISTINCT FROM t.at
    ), total AS (
      SELECT s.at, sum(s.n) OVER (ORDER BY s.at) AS n FROM step s
    )
    SELECT min(t.at) INTO reached FROM total t WHERE t.n >= minimum;
    IF reached IS NULL THEN
      RETURN;
    END IF;
    WITH found AS (
      SELECT array_agg(x.id) AS ids, min(x.at) AS first_at, max(x.at) AS last_at FROM app.audit_entry x
       WHERE x.workspace_id = e.workspace_id AND x.action = e.action AND x.actor = e.actor AND x.alert_id IS NULL
         AND x.account_id IS NOT DISTINCT FROM e.account_id AND x.token_id IS NOT DISTINCT FROM e.token_id
         AND x.automation_id IS NOT DISTINCT FROM e.automation_id
         AND x.at > reached - span AND x.at <= reached
    ), made AS (
      INSERT INTO app.audit_alert (workspace_id, series, action, actor, account_id, started_at, ended_at)
      SELECT e.workspace_id, its, e.action, e.actor, e.account_id, f.first_at, f.last_at FROM found f
      RETURNING id
    )
    SELECT m.id, f.ids INTO alert.id, batch FROM made m CROSS JOIN found f;
  ELSE
    -- What follows it without a gap of ten minutes.
    batch := (
      SELECT array_agg(c.id) FILTER (WHERE NOT c.is_apart) FROM (
        SELECT b.id, bool_or(b.at >= b.earlier + span) OVER (ORDER BY b.at, b.id) AS is_apart FROM (
          SELECT x.id, x.at, greatest(alert.ended_at, lag(x.at) OVER (ORDER BY x.at, x.id)) AS earlier
            FROM app.audit_entry x
           WHERE x.workspace_id = e.workspace_id AND x.action = e.action AND x.actor = e.actor AND x.alert_id IS NULL
             AND x.account_id IS NOT DISTINCT FROM e.account_id AND x.token_id IS NOT DISTINCT FROM e.token_id
             AND x.automation_id IS NOT DISTINCT FROM e.automation_id
             AND x.at >= alert.started_at AND x.at < greatest(alert.ended_at, e.at) + span
           ORDER BY x.at, x.id LIMIT most) b) c);
    IF e.alert_id IS NULL THEN
      batch := batch || e.id;
    END IF;
    IF batch IS NULL THEN
      RETURN;
    END IF;
  END IF;

  WITH fresh AS (
    SELECT DISTINCT ON (x.line_id, i.object_id) x.line_id, x.place_id, greatest(i.contents, 1)::bigint AS n
      FROM app.audit_entry x JOIN app.audit_item i ON i.entry_id = x.id
     WHERE x.id = ANY (batch) AND NOT EXISTS (
       SELECT 1 FROM app.audit_item o JOIN app.audit_entry y ON y.id = o.entry_id
        WHERE o.title_id = i.title_id AND NOT o.is_gone AND o.object_id = i.object_id
          AND y.line_id = x.line_id AND y.alert_id = alert.id)
     ORDER BY x.line_id, i.object_id, greatest(i.contents, 1) DESC
  ), counted AS (
    INSERT INTO app.audit_alert_line AS l (alert_id, line_id, place_id, contents)
    SELECT alert.id, f.line_id, f.place_id, sum(f.n) FROM fresh f GROUP BY f.line_id, f.place_id
    ON CONFLICT (alert_id, line_id) DO UPDATE SET contents = l.contents + excluded.contents
  ), marked AS (
    UPDATE app.audit_entry x SET alert_id = alert.id WHERE x.id = ANY (batch) RETURNING x.at
  )
  UPDATE app.audit_alert a
     SET contents = a.contents + COALESCE((SELECT sum(f.n) FROM fresh f), 0),
         started_at = least(a.started_at, (SELECT min(m.at) FROM marked m)),
         ended_at = greatest(a.ended_at, (SELECT max(m.at) FROM marked m))
   WHERE a.id = alert.id
  RETURNING a.* INTO alert;

  is_new := alert.told_contents = 0;
  -- One that goes on is a new cause each time that as much came again. Until then an unread notification grows by itself,
  -- as it tells what the alert holds.
  IF is_new OR alert.contents - alert.told_contents >= minimum THEN
    UPDATE app.audit_alert a SET told_contents = a.contents WHERE a.id = alert.id;
    -- To all owners, but nobody hears of what they did themselves, also by a rule. What their agent did they do.
    INSERT INTO app.notification AS n (account_id, event, events, workspace_id, audit_series)
    SELECT u.id, 'mass_action', ARRAY['mass_action'], e.workspace_id, its
      FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id AND u.deleted_at IS NULL
     WHERE m.workspace_id = e.workspace_id AND app.role_has_permission(m.role_id, 'places.manage')
       AND (e.actor = 'token' OR u.id IS DISTINCT FROM e.account_id)
     ORDER BY u.id
    ON CONFLICT (account_id, audit_series) WHERE audit_series IS NOT NULL
    -- A higher count is what sends it to the phones, see app.route_notification.
    DO UPDATE SET read_at = NULL, count = n.count + 1, created_at = excluded.created_at
     WHERE n.read_at IS NOT NULL OR is_new;
  END IF;
  IF is_new THEN
    -- The entry may come after the moment above, and others may follow.
    PERFORM app.count_audit_entry(entry);
  END IF;
END;
$$;

-- ------------------------------------------------------------------------------------- reading and checking

-- Internal, like the next three.
CREATE FUNCTION app.owns_workspace_in_person(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND app.has_workspace_permission(ws, 'places.manage')
$$;

CREATE FUNCTION app.only_for_auditing_owner(ws uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.owns_workspace_in_person(ws) OR NOT app.acting_totp_is_confirmed() THEN
    RAISE EXCEPTION 'only for an owner of the workspace in person' USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

-- What a line and whoever checks it need to know.
CREATE FUNCTION app.audit_alert_check(a app.audit_alert) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', a.id, 'contents', a.contents,
    'checkedAt', to_char(a.checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'checkedBy', CASE WHEN a.checked_by IS NOT NULL THEN COALESCE((
      SELECT jsonb_build_object('id', u.id, 'name', u.name, 'deleted', u.deleted_at IS NOT NULL)
        FROM app.auth_user u WHERE u.id = a.checked_by),
      jsonb_build_object('id', a.checked_by, 'name', 'Gelöschtes Konto', 'deleted', true)) END)
$$;

-- An alert for an owner, with the line that most of its contents are in. The acting account is an owner.
CREATE FUNCTION app.audit_alert_state(a app.audit_alert) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', a.id, 'lineId', l.line_id, 'action', a.action,
    'actor', app.audit_actor(s.entry, r.is_owner, r.places), 'contents', a.contents,
    'startedAt', to_char(a.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'endedAt', to_char(a.ended_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'place', app.audit_place(l.place_id, app.audit_shows(r.is_owner, r.places, l.place_id, NULL, false)),
    'morePlaces', (SELECT count(DISTINCT x.place_id) FROM app.audit_alert_line x
                    WHERE x.alert_id = a.id AND x.place_id IS DISTINCT FROM l.place_id))
    FROM (SELECT x.line_id, x.place_id FROM app.audit_alert_line x
           WHERE x.alert_id = a.id ORDER BY x.contents DESC, x.line_id LIMIT 1) l
   CROSS JOIN LATERAL (SELECT x AS entry FROM app.audit_entry x WHERE x.line_id = l.line_id ORDER BY x.id LIMIT 1) s
   CROSS JOIN LATERAL app.audit_reader(a.workspace_id) r
$$;

-- What a notification tells: the last alert of the series that nobody has checked, and how many there are. Null for
-- everybody but an owner in person.
CREATE FUNCTION app.audit_notice(of_series uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.audit_alert_state(o.alert) || jsonb_build_object('open', o.open)
    FROM (SELECT x AS alert, x.workspace_id, count(*) OVER () AS open FROM app.audit_alert x
           WHERE x.series = of_series AND x.checked_at IS NULL
           ORDER BY x.started_at DESC, x.id LIMIT 1) o
   WHERE app.owns_workspace_in_person(o.workspace_id)
$$;

-- The last alerts of the workspace that nobody has checked, and how many there are. Without what the acting account did
-- itself, of which it is not told either.
CREATE FUNCTION app.read_open_audit_alerts(ws uuid, most integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_auditing_owner(ws);
  RETURN (
    SELECT jsonb_build_object(
             'alerts', COALESCE(jsonb_agg(app.audit_alert_state(o.alert) ORDER BY o.started_at DESC, o.id), '[]'),
             'total', COALESCE(max(o.total), 0))
      FROM (SELECT x AS alert, x.id, x.started_at, count(*) OVER () AS total FROM app.audit_alert x
             WHERE x.workspace_id = ws AND x.checked_at IS NULL
               AND (x.actor = 'token' OR x.account_id IS DISTINCT FROM app.acting_account())
             ORDER BY x.started_at DESC, x.id LIMIT most) o);
END;
$$;

-- Of these lines those in an alert, by their id. Of several alerts one that nobody has checked, otherwise the one that
-- was checked last. Null for everybody but an owner and their tokens, which read the log like them.
CREATE FUNCTION app.read_audit_line_alerts(ws uuid, lines uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.has_workspace_permission(ws, 'places.manage') OR NOT app.may_read_audit(ws) THEN
    RETURN NULL;
  END IF;
  RETURN (
    SELECT COALESCE(jsonb_object_agg(o.line_id::text, app.audit_alert_check(o.alert)), '{}')
      FROM (SELECT DISTINCT ON (l.line_id) l.line_id, x AS alert
              FROM app.audit_alert_line l JOIN app.audit_alert x ON x.id = l.alert_id
             WHERE l.line_id = ANY (lines) AND x.workspace_id = ws
             ORDER BY l.line_id, x.checked_at DESC NULLS FIRST, x.started_at DESC, x.id) o);
END;
$$;

-- An owner has looked into it, which ends the notifications of all owners. seen: how many contents the owner was told of.
-- When more came meanwhile it stays open.
CREATE FUNCTION app.check_audit_alert(ws uuid, alert uuid, seen bigint) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored app.audit_alert;
BEGIN
  PERFORM app.only_for_auditing_owner(ws);
  PERFORM pg_advisory_xact_lock(hashtextextended('audit-alerts:' || ws::text, 0));
  SELECT a.* INTO stored FROM app.audit_alert a WHERE a.id = alert AND a.workspace_id = ws;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  -- Whoever was first stays.
  IF stored.checked_at IS NULL THEN
    IF stored.contents IS DISTINCT FROM seen THEN
      RETURN jsonb_build_object('status', 'changed', 'alert', app.audit_alert_check(stored));
    END IF;
    UPDATE app.audit_alert a SET checked_at = now(), checked_by = app.acting_account() WHERE a.id = alert
      RETURNING a.* INTO stored;
    PERFORM app.end_audit_notices(ARRAY[stored.series]);
  END IF;
  RETURN jsonb_build_object('status', 'checked', 'alert', app.audit_alert_check(stored));
END;
$$;

-- ------------------------------------------------------------------------------------- the number

-- minimum: null for telling nothing. What is an alert already stays one.
CREATE FUNCTION app.change_audit_alert(ws uuid, minimum integer, expected integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored app.workspace_setting;
BEGIN
  PERFORM app.only_for_auditing_owner(ws);
  SELECT * INTO stored FROM app.workspace_setting s WHERE s.workspace_id = ws FOR UPDATE;
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  UPDATE app.workspace_setting s SET audit_alert_from = minimum WHERE s.workspace_id = ws;
  RETURN jsonb_build_object('status', 'changed', 'contents', minimum,
    'version', (SELECT s.version FROM app.workspace_setting s WHERE s.workspace_id = ws));
END;
$$;

CREATE FUNCTION app.audit_alert_setting() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.write_audit('settings', 'audit_alert', false, NULL,
    ARRAY[ROW(NEW.workspace_id, NULL, NEW.workspace_id, NULL, NULL, NULL, NULL)::app.audit_object],
    jsonb_build_object('contents', OLD.audit_alert_from), jsonb_build_object('contents', NEW.audit_alert_from));
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_setting_audit_alert AFTER UPDATE OF audit_alert_from ON app.workspace_setting
  FOR EACH ROW WHEN (OLD.audit_alert_from IS DISTINCT FROM NEW.audit_alert_from)
  EXECUTE FUNCTION app.audit_alert_setting();

-- ------------------------------------------------------------------------------------- the end of a line

-- As before, and an alert ends with the last of its lines.
CREATE OR REPLACE FUNCTION app.purge_audit_log(most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  lines  uuid[];
  taken  integer;
  alerts uuid[];
  ended  uuid[];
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
    WITH gone AS (
      DELETE FROM app.audit_alert_line l WHERE l.line_id = ANY (lines) RETURNING l.alert_id
    )
    SELECT array_agg(DISTINCT g.alert_id) INTO alerts FROM gone g;
    WITH gone AS (
      DELETE FROM app.audit_alert a
       WHERE a.id = ANY (alerts) AND NOT EXISTS (SELECT 1 FROM app.audit_alert_line l WHERE l.alert_id = a.id)
      RETURNING a.series
    )
    SELECT array_agg(g.series) INTO ended FROM gone g;
    PERFORM app.end_audit_notices(ended);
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

REVOKE EXECUTE ON FUNCTION app.open_alert_series(), app.end_audit_notices(uuid[]), app.queue_audit_count(),
  app.count_audit_entry(bigint), app.owns_workspace_in_person(uuid), app.only_for_auditing_owner(uuid),
  app.audit_alert_check(app.audit_alert), app.audit_alert_state(app.audit_alert), app.audit_notice(uuid),
  app.read_open_audit_alerts(uuid, integer), app.read_audit_line_alerts(uuid, uuid[]),
  app.check_audit_alert(uuid, uuid, bigint), app.change_audit_alert(uuid, integer, integer), app.audit_alert_setting()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.open_alert_series(), app.count_audit_entry(bigint), app.audit_notice(uuid),
  app.read_open_audit_alerts(uuid, integer), app.read_audit_line_alerts(uuid, uuid[]),
  app.check_audit_alert(uuid, uuid, bigint), app.change_audit_alert(uuid, integer, integer) TO buketz_app;
