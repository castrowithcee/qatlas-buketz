-- The search for people asks for the right of each of them. PostgreSQL never analyzes tables as small as app.role by
-- itself, and without statistics it plans every such call anew, which takes longer than the call. So one plan serves all,
-- and the places that the actor sees, the same for everybody, are read once.

-- Whether the account has the permission in one of the places. For any account and whoever asks, hence internal.
CREATE FUNCTION app.account_holds_one_of(account uuid, places uuid[], perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_generic_plan
AS $$
  SELECT EXISTS (SELECT 1 FROM app.account_places(account, perm) a WHERE a.place_id = ANY (places))
$$;
REVOKE EXECUTE ON FUNCTION app.account_holds_one_of(uuid, uuid[], text) FROM PUBLIC;

-- The first of the accounts, in their order and no more than max, for whom app.account_holds_where_seen is true. OFFSET 0
-- keeps the order below the check, so that it stops with the last one needed.
CREATE FUNCTION app.first_holders_where_seen(accounts uuid[], places uuid[], perm text, max bigint) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 50
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT o.id
    FROM (SELECT x.id FROM unnest(accounts) WITH ORDINALITY x (id, n) ORDER BY x.n OFFSET 0) o
   WHERE app.account_holds_one_of(o.id, ARRAY(
           SELECT s.id FROM unnest(places) s (id)
            WHERE s.id IN (SELECT app.places_with_permission('project.view'))), perm)
   LIMIT max
$$;
