-- What the lists of the administration of the instance tell beyond names. An instance admin sees through row level
-- security only the admin memberships of a foreign workspace, so both need the rights of the owner of the schema.
-- To everybody else, tokens included, they give no row.

-- Every membership counts, those of guests and locked accounts too. bytes is the sum that its owners see, null until
-- one is calculated.
CREATE FUNCTION app.read_workspace_totals() RETURNS TABLE (workspace_id uuid, members integer, bytes bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.id,
         (SELECT count(*)::integer FROM app.workspace_member m WHERE m.workspace_id = w.id),
         u.total_bytes
    FROM app.workspace w LEFT JOIN app.workspace_usage u ON u.workspace_id = w.id
   WHERE app.is_account_admin()
$$;

-- A guest as app.read_instance_overview counts it: a guest in every workspace it belongs to. Locked ones are included.
CREATE FUNCTION app.guest_accounts() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.user_id
    FROM app.workspace_member m LEFT JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL
   WHERE app.is_account_admin()
   GROUP BY m.user_id
  HAVING bool_and(r.key IS NOT DISTINCT FROM 'guest')
$$;

REVOKE EXECUTE ON FUNCTION app.read_workspace_totals(), app.guest_accounts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_workspace_totals(), app.guest_accounts() TO buketz_app;
