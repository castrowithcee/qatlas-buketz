-- Deleting a workspace locks it first and then its audit log with the alerts and notifications. What changes these holds
-- the workspace first as well, otherwise each of them can wait for the other.

-- As before, but holds the workspace first.
CREATE OR REPLACE FUNCTION app.count_audit_entry(entry bigint) RETURNS void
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
  PERFORM 1 FROM app.workspace w
    WHERE w.id = (SELECT x.workspace_id FROM app.audit_entry x WHERE x.id = entry) FOR KEY SHARE;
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

-- As before, but holds the workspace first.
CREATE OR REPLACE FUNCTION app.check_audit_alert(ws uuid, alert uuid, seen bigint) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored app.audit_alert;
BEGIN
  PERFORM app.only_for_auditing_owner(ws);
  PERFORM 1 FROM app.workspace w WHERE w.id = ws FOR KEY SHARE;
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

-- As before, but holds the workspaces first. Leaves out one that is being deleted, which takes its log along: waiting for
-- several could itself end in a deadlock.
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
  lines := ARRAY(
    SELECT e.line_id FROM app.audit_entry e JOIN app.workspace w ON w.id = e.workspace_id
     WHERE e.is_expiring
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d
                        WHERE d.workspace_id = e.workspace_id AND d.purge_started_at IS NOT NULL)
     LIMIT 100 FOR KEY SHARE OF w SKIP LOCKED);
  IF cardinality(lines) = 0 THEN
    lines := ARRAY(
      SELECT h.line_id FROM app.workspace_setting s
        JOIN app.workspace w ON w.id = s.workspace_id
        JOIN app.audit_entry h ON h.workspace_id = s.workspace_id AND h.starts_line
                              AND h.at <= now() - make_interval(months => s.audit_months)
       WHERE NOT EXISTS (SELECT 1 FROM app.audit_entry x
                          WHERE x.line_id = h.line_id AND x.at > now() - make_interval(months => s.audit_months))
         AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d
                          WHERE d.workspace_id = s.workspace_id AND d.purge_started_at IS NOT NULL)
       LIMIT 100 FOR KEY SHARE OF w SKIP LOCKED);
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
