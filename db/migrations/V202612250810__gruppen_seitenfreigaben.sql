-- Whoever adds somebody to a group could also have given what the group opens.

-- As before, and whoever fills a group that pages are shared with manages the places of these pages: a share is no
-- role in the place. Also while the page or its place is in the trash, both may come back.
CREATE OR REPLACE FUNCTION app.may_fill_group(g uuid) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.place_group pg
                      WHERE pg.group_id = g AND NOT app.may_give_place_role(pg.place_id, pg.role_id))
     AND NOT EXISTS (SELECT 1 FROM app.base_app_access a
                      WHERE a.group_id = g AND NOT app.may_give_place_permission(a.base_id, 'project.manage'))
     AND NOT EXISTS (SELECT 1 FROM app.page_share s
                      WHERE s.group_id = g AND NOT app.may_give_place_permission(s.place_id, 'project.manage'))
$$;
