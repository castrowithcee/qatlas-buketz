-- How long a workspace keeps the history of the entries of its bases. By the rules of its trash, see
-- app.change_trash_days, but without a limit of the instance.

ALTER TABLE app.workspace_setting
  -- Null keeps without an end.
  ADD COLUMN history_days integer DEFAULT 365 CHECK (history_days BETWEEN 1 AND 36500);

-- The lines on which nothing has happened for so many days, none without a number.
CREATE FUNCTION app.expired_base_lines(ws uuid, days integer) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT l.id FROM app.base_history_line l
   WHERE l.workspace_id = ws AND l.created_at <= now() - make_interval(days => days)
     AND NOT EXISTS (SELECT 1 FROM app.base_history_part p
                      WHERE p.line_id = l.id AND p.ended_at > now() - make_interval(days => days))
$$;
REVOKE EXECUTE ON FUNCTION app.expired_base_lines(uuid, integer) FROM PUBLIC;

-- Changes how long the workspace keeps the history, days null for without an end. confirmed is the number of changes that
-- somebody agreed to lose, null when nobody was asked. Only in person with a confirmed second factor, never for a token.
CREATE FUNCTION app.change_history_days(ws uuid, days integer, expected integer, confirmed integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored app.workspace_setting;
  lost   bigint;
BEGIN
  IF app.acting_token() IS NOT NULL
     OR NOT app.has_workspace_permission(ws, 'workspace_settings.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                     WHERE u.id = app.acting_account()
                       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'only an admin of the workspace changes its settings'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO stored FROM app.workspace_setting s WHERE s.workspace_id = ws FOR UPDATE;
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  IF days IS NOT NULL AND (stored.history_days IS NULL OR days < stored.history_days) THEN
    -- What has expired already does not count.
    lost := (SELECT COALESCE(sum(p.changes), 0) FROM app.base_history_part p
              WHERE p.line_id IN (SELECT app.expired_base_lines(ws, days)
                                  EXCEPT SELECT app.expired_base_lines(ws, stored.history_days)));
    IF confirmed IS DISTINCT FROM lost THEN
      RETURN jsonb_build_object('status', 'confirmation_required', 'entries', lost);
    END IF;
  END IF;
  UPDATE app.workspace_setting s SET history_days = days WHERE s.workspace_id = ws;
  RETURN jsonb_build_object('status', 'changed');
END;
$$;

-- For the worker: deletes up to so many changes whose time is over, and the lines that are empty by that. Returns whether
-- there may be more. A line that somebody adds to right now is left for the next time.
CREATE FUNCTION app.purge_base_history(most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  lines uuid[];
  taken integer;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  lines := ARRAY(
    SELECT l.id FROM app.workspace_setting s
      JOIN app.base_history_line l ON l.workspace_id = s.workspace_id
                                  AND l.created_at <= now() - make_interval(days => s.history_days)
     WHERE NOT EXISTS (SELECT 1 FROM app.base_history_part p
                        WHERE p.line_id = l.id AND p.ended_at > now() - make_interval(days => s.history_days))
     LIMIT 100 FOR UPDATE OF l SKIP LOCKED);
  -- Again, now that nobody adds anything any more.
  lines := ARRAY(
    SELECT l.id FROM app.workspace_setting s JOIN app.base_history_line l ON l.workspace_id = s.workspace_id
     WHERE l.id = ANY (lines)
       AND NOT EXISTS (SELECT 1 FROM app.base_history_part p
                        WHERE p.line_id = l.id AND p.ended_at > now() - make_interval(days => s.history_days)));
  DELETE FROM app.base_history_change h USING (
    SELECT x.entry_id, x.operation_id FROM app.base_history_change x WHERE x.line_id = ANY (lines) LIMIT most) b
   WHERE h.entry_id = b.entry_id AND h.operation_id = b.operation_id;
  GET DIAGNOSTICS taken = ROW_COUNT;
  IF taken < most THEN
    DELETE FROM app.base_history_line l WHERE l.id = ANY (lines);
  END IF;
  RETURN cardinality(lines) > 0;
END;
$$;
