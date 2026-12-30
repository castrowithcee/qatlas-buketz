-- The search for people calls this once for each of them. PostgreSQL never analyzes tables as small as app.role by itself,
-- and without statistics it plans every call anew, which takes longer than the call. So one plan serves all of them. It
-- asks for the right of the actor only at the places that count, not for all of its places each time.
CREATE OR REPLACE FUNCTION app.account_holds_where_seen(account uuid, places uuid[], perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_generic_plan
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places(account, perm) a
     WHERE a.place_id = ANY (places) AND app.has_place_permission(a.place_id, 'project.view'))
$$;
