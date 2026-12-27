-- What the page of the audit log needs besides app.read_audit_lines: one line by its id, and what its filters offer.

-- The line as app.read_audit_lines tells it, or null when it is not in the log of the workspace.
CREATE FUNCTION app.read_audit_line(ws uuid, line uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  began record;
  found jsonb;
BEGIN
  IF NOT app.may_read_audit(ws) THEN
    RAISE EXCEPTION 'may not read the audit log' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT e.at, e.id INTO began FROM app.audit_entry e
   WHERE e.line_id = line AND e.workspace_id = ws ORDER BY e.id LIMIT 1;
  IF began.id IS NULL THEN
    RETURN NULL;
  END IF;
  -- The first line before the one right after its own cursor.
  found := app.read_audit_lines(ws, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, began.at, began.id + 1, 1)
    -> 0 -> 'item';
  RETURN CASE WHEN found ->> 'id' = line::text THEN found END;
END;
$$;

-- The accounts and tokens that have lines, and the places that the account sees.
CREATE FUNCTION app.read_audit_filters(ws uuid) RETURNS jsonb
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
       WHERE e.workspace_id = ws AND e.starts_line AND e.account_id IS NOT NULL),
    accounts AS (
      SELECT a.account_id AS id, COALESCE(u.name, 'Gelöschtes Konto') AS name
        FROM (SELECT DISTINCT account_id FROM actors) a LEFT JOIN app.auth_user u ON u.id = a.account_id)
    SELECT jsonb_build_object(
      'accounts', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name)
                     ORDER BY lower(a.name), a.id), '[]') FROM accounts a),
      'tokens', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                     'id', x.token_id, 'name', COALESCE(t.name, 'Gelöschtes Token'), 'account', a.name)
                     ORDER BY lower(a.name), lower(t.name), x.token_id), '[]')
                   FROM actors x JOIN accounts a ON a.id = x.account_id
                   LEFT JOIN app.api_token t ON t.id = x.token_id
                  WHERE x.token_id IS NOT NULL),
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

REVOKE EXECUTE ON FUNCTION app.read_audit_line(uuid, uuid), app.read_audit_filters(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_audit_line(uuid, uuid), app.read_audit_filters(uuid) TO buketz_app;
