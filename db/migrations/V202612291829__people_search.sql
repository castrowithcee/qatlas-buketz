-- Finding people by typing, see src/lib/people/. The names are compared there. What is asked here is who counts, once for
-- all of them, and the right of single accounts only for the few that are about to be shown.
--
-- No index: a workspace has some thousand members at most, and reading all of their names takes a few milliseconds.

-- Everybody in the workspace, as the policy of app.workspace_member shows them. That one asks for every row.
CREATE FUNCTION app.workspace_accounts(ws uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 500
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.user_id FROM app.workspace_member m WHERE m.workspace_id = ws AND app.is_workspace_member(ws)
$$;

-- Who has a role with the permission in one of these places, as far as the actor sees them, and the owners of the workspace.
-- Not yet who has the permission: that takes app.account_holds_where_seen for each of them.
CREATE FUNCTION app.place_candidates(places uuid[], perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 500
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH seen AS MATERIALIZED (
    SELECT pl.id, pl.workspace_id, pl.area_id IS NULL AND app.owner_reaches(pl.kind) AS has_owners
      FROM app.place pl
     WHERE pl.id = ANY (places) AND pl.id IN (SELECT app.places_with_permission('project.view'))
  )
  SELECT pp.user_id
    FROM seen CROSS JOIN LATERAL app.place_people(seen.id) pp
   WHERE pp.role_id = ANY (ARRAY(SELECT rp.role_id FROM app.role_permission rp WHERE rp.permission = perm))
  UNION
  SELECT m.user_id
    FROM app.workspace_member m
   WHERE m.workspace_id IN (SELECT s.workspace_id FROM seen s WHERE s.has_owners)
     AND m.role_id = ANY (ARRAY(SELECT rp.role_id FROM app.role_permission rp WHERE rp.permission = 'places.manage'))
$$;

-- Whether the account has the permission in one of these places. Tells nothing of a place that the actor does not see.
CREATE FUNCTION app.account_holds_where_seen(account uuid, places uuid[], perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places(account, perm) a
     WHERE a.place_id = ANY (places) AND a.place_id IN (SELECT app.places_with_permission('project.view')))
$$;

-- The places of the team in the workspace that both the actor and the account see, with their names. Personal areas and
-- what is in them stay out, also those that both see.
CREATE FUNCTION app.common_places(accounts uuid[], ws uuid)
  RETURNS TABLE (account_id uuid, place_id uuid, kind text, name text, archived boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH common AS MATERIALIZED (
    SELECT DISTINCT o.id, a.place_id
      FROM unnest(accounts) o (id)
     CROSS JOIN LATERAL app.account_places(o.id, 'project.view') a
     WHERE a.workspace_id = ws AND a.place_id IN (SELECT app.places_with_permission('project.view'))
       AND NOT app.is_private_place(a.place_id)
  )
  SELECT c.id, n.place_id, n.kind, n.name, n.archived
    FROM app.place_names(ARRAY(SELECT DISTINCT x.place_id FROM common x)) n JOIN common c ON c.place_id = n.place_id
$$;

-- As in app.page_editor_candidates and app.base_editor_candidates, of a page or a base, but without asking for the right
-- of everybody: that takes app.edits_page_or_base for each of them.
CREATE FUNCTION app.editor_candidates(of_page uuid, of_base uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 500
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH managed AS MATERIALIZED (
    SELECT x.page_id, x.place_id
      FROM (SELECT p.id, p.place_id FROM app.page p WHERE p.id = of_page AND p.deleted_at IS NULL
            UNION ALL
            SELECT NULL, b.id FROM app.base b WHERE b.id = of_base) x (page_id, place_id)
     WHERE app.acting_token() IS NULL AND app.has_place_permission(x.place_id, 'project.manage')
  ), seen AS (
    SELECT s.user_id FROM managed m CROSS JOIN LATERAL app.seen_at_page(m.page_id) s
    UNION
    SELECT s.user_id FROM managed m CROSS JOIN LATERAL app.seen_at_base(m.place_id) s WHERE m.page_id IS NULL
  )
  SELECT s.user_id FROM seen s
   WHERE s.user_id IN (SELECT app.place_candidates(ARRAY(SELECT m.place_id FROM managed m), 'project.edit'))
      OR s.user_id IN (
        SELECT COALESCE(x.user_id, gm.user_id)
          FROM managed m CROSS JOIN LATERAL app.shares_of_page(m.page_id) x
          LEFT JOIN app.account_group_member gm ON gm.group_id = x.group_id
         WHERE app.role_has_permission(x.role_id, 'project.edit'))
$$;

-- Whether one of app.editor_candidates counts. Tells nothing of a page or base that the actor does not manage.
CREATE FUNCTION app.edits_page_or_base(account uuid, of_page uuid, of_base uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM (SELECT p.id, p.place_id FROM app.page p WHERE p.id = of_page
                   UNION ALL
                   SELECT NULL, of_base WHERE of_base IS NOT NULL) x (page_id, place_id)
     WHERE app.has_place_permission(x.place_id, 'project.manage')
       AND (app.account_has_place_permission(account, x.place_id, 'project.edit')
         OR EXISTS (SELECT 1 FROM app.account_shared_pages(account, 'project.edit') s WHERE s.page_id = x.page_id)))
$$;

-- What the members of a page of the list have access to, in place of that of everybody.
DROP FUNCTION app.read_access_counts(uuid);
CREATE FUNCTION app.read_access_counts(ws uuid, accounts uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seen uuid[] := app.reviewed_places(ws);
BEGIN
  RETURN (
    SELECT COALESCE(jsonb_object_agg(c.user_id, jsonb_build_object(
             'placeCount', c.place_count, 'appCount', c.app_count, 'pageCount', c.page_count)), '{}')
      FROM app.access_counts(
             ARRAY(SELECT m.user_id FROM app.workspace_member m WHERE m.workspace_id = ws AND m.user_id = ANY (accounts)),
             seen) c);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.read_access_counts(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_access_counts(uuid, uuid[]) TO buketz_app;
