-- A new base can take over who has a role in the place of a page. The first membership of the base already locks
-- the sequence of the workspace, so everything that the others lock comes before it, in the order of all changes
-- to memberships. Until the end of the transaction nobody gets or loses a role in the place either, and none of
-- the own roles given there changes.
CREATE FUNCTION app.lock_place_access(p uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id uuid;
  accounts uuid[];
BEGIN
  IF NOT app.has_place_permission(p, 'project.view') THEN
    RETURN;
  END IF;
  FOR id IN SELECT pg.group_id FROM app.place_group pg WHERE pg.place_id = p ORDER BY pg.group_id LOOP
    PERFORM app.lock_group(id);
  END LOOP;
  PERFORM app.lock_place_members(p);
  accounts := ARRAY(SELECT pp.user_id FROM app.place_people(p) pp UNION SELECT app.acting_account() ORDER BY 1);
  PERFORM 1 FROM app.place pl JOIN app.workspace_member w ON w.workspace_id = pl.workspace_id
    WHERE pl.id = p AND w.user_id = ANY (accounts) ORDER BY w.user_id FOR KEY SHARE OF w;
  FOREACH id IN ARRAY accounts LOOP
    PERFORM app.lock_assignee(id);
  END LOOP;
END;
$$;
