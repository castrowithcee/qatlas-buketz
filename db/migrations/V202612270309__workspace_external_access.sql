-- Who has access to a workspace from outside, at the moment of reading: unlike the rest of the overview nothing here is
-- calculated ahead or rounded, because it tells of access and not of what somebody did.

-- Public links that open something right now, in places of the team that the account sees. A link rests while the
-- workspace allows none of its kind.
CREATE FUNCTION app.public_links(ws uuid) RETURNS TABLE (id uuid, kind text, name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH seen (place_id) AS (
    SELECT v FROM app.places_with_permission('project.view') v WHERE app.private_area(v) IS NULL
  )
  SELECT s.id, CASE WHEN s.page_id IS NULL THEN 'teamspace' ELSE 'page' END, COALESCE(p.title, t.name)
    FROM app.public_share s
    JOIN app.workspace_setting w ON w.workspace_id = s.workspace_id AND w.public_shares
    LEFT JOIN app.page p ON p.id = s.page_id
    LEFT JOIN app.teamspace t ON t.id = s.teamspace_id
   WHERE s.workspace_id = ws AND s.place_id IN (SELECT place_id FROM seen)
  UNION ALL
  SELECT a.id, 'app', a.name
    FROM app.base_app_public x
    JOIN app.workspace_setting w ON w.workspace_id = x.workspace_id AND w.public_apps
    JOIN app.base_app a ON a.id = x.app_id
   WHERE x.workspace_id = ws AND x.base_id IN (SELECT place_id FROM seen)
  UNION ALL
  SELECT l.id, 'board', b.name
    FROM app.board_guest_link l
    JOIN app.workspace_setting w ON w.workspace_id = l.workspace_id AND w.board_guests
    JOIN app.board b ON b.id = l.board_id
   WHERE l.workspace_id = ws AND l.expires_at > now() AND l.place_id IN (SELECT place_id FROM seen)
$$;

-- Needs what the overview needs. Names of guests and open invitations are member management.
CREATE FUNCTION app.read_external_access(ws uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  manages boolean;
  guest_names jsonb;
BEGIN
  IF NOT app.has_workspace_permission(ws, 'usage.view')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user a JOIN app.auth_two_factor f ON f.user_id = a.id
                     WHERE a.id = app.acting_account()
                       AND a.locked_at IS NULL AND a.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'may not see the usage' USING ERRCODE = 'insufficient_privilege';
  END IF;
  manages := app.has_workspace_permission(ws, 'members.manage');
  SELECT COALESCE(jsonb_agg(a.name ORDER BY lower(a.name), a.id), '[]') INTO guest_names
    FROM app.workspace_member m
    JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL AND r.key = 'guest'
    JOIN app.auth_user a ON a.id = m.user_id
   WHERE m.workspace_id = ws;
  RETURN jsonb_build_object(
    'externalAccounts', jsonb_array_length(guest_names),
    'externalNames', CASE WHEN manages THEN guest_names END,
    'publicLinks', (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY lower(l.name), l.id), '[]')
                      FROM app.public_links(ws) l),
    'openInvitations', CASE WHEN manages THEN
      (SELECT count(*) FROM app.invitation i
        WHERE i.workspace_id = ws AND i.accepted_at IS NULL AND i.expires_at > now()) END,
    'endsPublicLinks', app.acting_token() IS NULL AND app.has_workspace_permission(ws, 'places.manage'));
END;
$$;

REVOKE EXECUTE ON FUNCTION app.public_links(uuid), app.read_external_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_external_access(uuid) TO buketz_app;
