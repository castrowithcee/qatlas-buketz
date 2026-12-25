-- A copy from an inspected area must not bring along what lies in other personal places, although the account
-- may read there by itself: as the owner of an area or invited into it. With buketz.only_private_place in a
-- transaction the account has no rights in any personal place but that one, so whatever leads there is hidden
-- by the rules for everybody. The setting only takes rights away.

-- As before, with the setting.
CREATE OR REPLACE FUNCTION app.places_with_permission(perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.place_id
    FROM (SELECT DISTINCT a.place_id, a.workspace_id
            FROM app.account_places(app.acting_account(), perm) a) p
   WHERE ((SELECT app.acting_token()) IS NULL
      OR EXISTS (SELECT 1 FROM app.acting_token_covers(p.place_id, p.workspace_id)))
     AND (NULLIF(current_setting('buketz.only_private_place', true), '') IS NULL
      OR p.place_id::text = current_setting('buketz.only_private_place', true)
      OR NOT app.is_private_place(p.place_id))
  UNION ALL
  SELECT i.id FROM app.inspected_places() i (id)
   WHERE perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION app.has_place_permission(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places(app.acting_account(), perm) a
     WHERE a.place_id = p
       AND ((SELECT app.acting_token()) IS NULL
         OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id)))
       AND (NULLIF(current_setting('buketz.only_private_place', true), '') IS NULL
         OR a.place_id::text = current_setting('buketz.only_private_place', true)
         OR NOT app.is_private_place(a.place_id)))
    OR (perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL
      AND p IN (SELECT app.inspected_places()))
$$;
