-- The same result as before, but with a plan that also holds for thousands of places that came while the statistics know of
-- none, as after a large import.

CREATE OR REPLACE FUNCTION app.access_ways(accounts uuid[], places uuid[])
  RETURNS TABLE (user_id uuid, kind text, object_id uuid, role_id uuid, level text, via text, group_id uuid,
                 subpages boolean)
  LANGUAGE sql STABLE AS $$
  -- OFFSET 0: the place of every role by its id. Joined, the roles of all accounts could be read again for every place, as
  -- no places are expected.
  -- Both rows of a lead look the same when the group has the role of a manager itself, hence the number.
  SELECT x.user_id, x.kind, x.place_id, x.role_id, NULL::text,
         CASE WHEN x.group_id IS NULL THEN 'direct'
              WHEN x.role_id = x.group_role AND x.n = 1 THEN 'group' ELSE 'lead' END,
         x.group_id, NULL::boolean
    FROM (SELECT a.id AS user_id, pl.kind, r.place_id, r.role_id, r.group_id, g.role_id AS group_role,
                 row_number() OVER (PARTITION BY a.id, r.place_id, r.group_id, r.role_id) AS n
            FROM unnest(accounts) a (id)
           CROSS JOIN LATERAL app.place_roles(a.id) r
           CROSS JOIN LATERAL (SELECT y.kind FROM app.place y WHERE y.id = r.place_id OFFSET 0) pl
            LEFT JOIN app.place_group g ON g.place_id = r.place_id AND g.group_id = r.group_id
           WHERE r.place_id = ANY (places)) x
  UNION ALL
  SELECT a.id, pl.kind, o.place_id, (SELECT app.manager_role()), NULL::text, 'owner', NULL::uuid, NULL::boolean
    FROM unnest(accounts) a (id)
   CROSS JOIN LATERAL app.owned_places(a.id) o
   CROSS JOIN LATERAL (SELECT y.kind FROM app.place y WHERE y.id = o.place_id OFFSET 0) pl
   WHERE o.place_id = ANY (places)
  UNION ALL
  SELECT x.user_id, 'app', x.app_id, NULL::uuid, x.level,
         CASE WHEN x.group_id IS NULL THEN 'direct' ELSE 'group' END, x.group_id, NULL::boolean
    FROM (SELECT g.user_id, g.app_id, g.level, NULL::uuid AS group_id
            FROM app.base_app_access g WHERE g.user_id = ANY (accounts)
          UNION ALL
          SELECT gm.user_id, g.app_id, g.level, g.group_id
            FROM app.account_group_member gm JOIN app.base_app_access g ON g.group_id = gm.group_id
           WHERE gm.user_id = ANY (accounts)) x
   WHERE x.app_id = ANY (ARRAY(SELECT app.open_apps(places)))
  UNION ALL
  SELECT x.user_id, 'page', x.page_id, x.role_id, NULL::text,
         CASE WHEN x.group_id IS NULL THEN 'direct' ELSE 'group' END, x.group_id, x.subpages
    FROM (SELECT s.user_id, s.page_id, s.place_id, s.role_id, s.subpages, NULL::uuid AS group_id
            FROM app.page_share s WHERE s.user_id = ANY (accounts)
          UNION ALL
          SELECT gm.user_id, s.page_id, s.place_id, s.role_id, s.subpages, s.group_id
            FROM app.account_group_member gm JOIN app.page_share s ON s.group_id = gm.group_id
           WHERE gm.user_id = ANY (accounts)) x
    JOIN app.page p ON p.id = x.page_id AND p.deleted_at IS NULL
   WHERE x.place_id = ANY (places)
$$;
