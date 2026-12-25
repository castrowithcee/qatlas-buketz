-- Whoever manages a base sees an app over it with the eyes of a person who has access to it, only to look at it. The
-- person is the acting account meanwhile, so that every rule, also one that comes later, judges what it judges for the
-- person itself. buketz.seen_by names the account that looks: with it all rights are only those that both have, so that
-- nothing is told that this account may not know. The setting only takes rights away.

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
     AND (NULLIF(current_setting('buketz.seen_by', true), '') IS NULL
      OR app.account_has_place_permission(
           NULLIF(current_setting('buketz.seen_by', true), '')::uuid, p.place_id, perm))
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
         OR NOT app.is_private_place(a.place_id))
       AND (NULLIF(current_setting('buketz.seen_by', true), '') IS NULL
         OR app.account_has_place_permission(
              NULLIF(current_setting('buketz.seen_by', true), '')::uuid, a.place_id, perm)))
    OR (perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL
      AND p IN (SELECT app.inspected_places()))
$$;

CREATE OR REPLACE FUNCTION app.has_place_permission_with_trash(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places_with_trash(app.acting_account(), perm) a
     WHERE a.place_id = p
       AND ((SELECT app.acting_token()) IS NULL
         OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id)))
       AND (NULLIF(current_setting('buketz.seen_by', true), '') IS NULL
         OR EXISTS (SELECT 1 FROM app.account_places_with_trash(
                      NULLIF(current_setting('buketz.seen_by', true), '')::uuid, perm) o
                     WHERE o.place_id = a.place_id)))
    -- Never one in the trash.
    OR (perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL
      AND p IN (SELECT app.inspected_places()))
$$;

-- ------------------------------------------------------------------------------------- whose eyes

-- The people with whose eyes the acting account may see the app: all others who have a grant for it, their own or that
-- of a group, are in the workspace and can sign in. None for whoever does not manage the base, for a token, and over a
-- personal area for everybody but its owner. The one place that decides on both, for each call anew.
CREATE FUNCTION app.app_people(of_app uuid) RETURNS TABLE (id uuid, name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, u.name
    FROM app.base_app a
    JOIN app.workspace_member wm ON wm.workspace_id = a.workspace_id
    JOIN app.auth_user u ON u.id = wm.user_id AND u.locked_at IS NULL
   WHERE a.id = of_app AND a.deleted_at IS NULL AND NOT app.is_place_trashed(a.base_id)
     AND app.acting_token() IS NULL AND app.has_place_permission(a.base_id, 'project.manage')
     AND (app.private_area(a.base_id) IS NULL OR EXISTS (
       SELECT 1 FROM app.personal pe
        WHERE pe.id = app.private_area(a.base_id) AND pe.owner_id = app.acting_account()))
     AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id)
     AND u.id <> app.acting_account()
     AND EXISTS (
       SELECT 1 FROM app.base_app_access g
        WHERE g.app_id = a.id AND (g.user_id = u.id OR g.group_id IN (
          SELECT gm.group_id FROM app.account_group_member gm WHERE gm.user_id = u.id)))
$$;

-- Goes over to the eyes of the person, if the acting account may. From then on the transaction changes nothing any
-- more. Whoever calls it comes back with app.see_as_oneself before it returns. Both are internal.
CREATE FUNCTION app.see_app_as(of_app uuid, person uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.app_people(of_app) p WHERE p.id = person) THEN
    RETURN false;
  END IF;
  PERFORM set_config('transaction_read_only', 'on', true);
  PERFORM set_config('buketz.seen_by', app.acting_account()::text, true);
  PERFORM set_config('buketz.acting_account', person::text, true);
  RETURN true;
END;
$$;
CREATE FUNCTION app.see_as_oneself() RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM set_config('buketz.acting_account', current_setting('buketz.seen_by'), true);
  PERFORM set_config('buketz.seen_by', '', true);
END;
$$;

-- Whether something that these grants show in the app, or its conditions, leads to a place where the acting account sees
-- nothing. It is asked as whoever looks and not as the person, so that it tells nothing of what that one sees. So it can
-- be true where nothing is missing: of what is linked in several places one that is hidden is enough. Internal.
CREATE FUNCTION app.app_leads_beyond(of_app uuid, grants uuid[], manages boolean) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE used AS (
    SELECT v.* FROM app.base_app_version v WHERE v.app_id = of_app ORDER BY v.number DESC LIMIT 1
  ), pages AS (
    SELECT p.page FROM used u CROSS JOIN LATERAL jsonb_array_elements(u.document -> 'pages') p (page)
     WHERE app.app_part_seen(p.page, grants, manages)
  ), parts (part) AS (
    SELECT p.page - 'blocks' FROM pages p
    UNION ALL
    SELECT b.block || jsonb_build_object('view', u.views -> (b.block ->> 'viewId'))
      FROM used u CROSS JOIN pages p CROSS JOIN LATERAL jsonb_array_elements(p.page -> 'blocks') b (block)
     WHERE b.block ->> 'type' <> 'form' AND app.app_part_seen(b.block, grants, manages)
  ), named (id) AS (
    SELECT DISTINCT f.id #>> '{}' FROM parts x CROSS JOIN LATERAL (
      SELECT jsonb_path_query(x.part, '$.**.fieldId')
      UNION ALL SELECT jsonb_path_query(x.part, '$.view.options.fields[*]')
      UNION ALL SELECT x.part -> 'subtitleFieldId') f (id)
  ), reads (id) AS (
    SELECT f.id FROM app.base_field f WHERE f.id::text IN (SELECT n.id FROM named n)
    UNION
    SELECT y.id FROM reads r CROSS JOIN LATERAL (
      SELECT m.used_field_id FROM app.base_formula_use m WHERE m.field_id = r.id
      UNION ALL SELECT f.link_field_id FROM app.base_field f WHERE f.id = r.id
      UNION ALL SELECT k.target_field_id FROM app.base_lookup k WHERE k.field_id = r.id) y (id)
     WHERE y.id IS NOT NULL
  ), known AS MATERIALIZED (
    SELECT v.id FROM app.places_with_permission('project.view') v (id)
    UNION
    -- What is deleted leads nowhere, but nobody learns that of a place that is concealed from them.
    SELECT x.place_id FROM used u JOIN app.trashed_place x ON x.workspace_id = u.workspace_id
     WHERE NOT app.is_concealed(x.place_id)
  )
  SELECT EXISTS (
    SELECT 1 FROM reads r JOIN app.base_link l ON r.id IN (l.field_id, l.target_field_id)
     WHERE l.target_kind = 'entry'
       AND CASE r.id WHEN l.field_id THEN l.target_base_id ELSE l.base_id END NOT IN (SELECT k.id FROM known k))
  -- As app.base_link_targets tells them: of a page its place counts and not with whom it is shared, of a task only what
  -- gives a right to it, which a personal project beside one of the team does not.
  OR EXISTS (
    SELECT 1 FROM reads r JOIN app.base_entry_link t ON t.field_id = r.id
     WHERE t.target_project_id NOT IN (SELECT k.id FROM known k))
  OR EXISTS (
    SELECT 1 FROM reads r JOIN app.base_entry_link t ON t.field_id = r.id JOIN app.page p ON p.id = t.target_page_id
     WHERE p.place_id NOT IN (SELECT k.id FROM known k))
  OR EXISTS (
    SELECT 1 FROM reads r JOIN app.base_entry_link t ON t.field_id = r.id
      JOIN app.task_project tp ON tp.task_id = t.target_task_id AND tp.grants
     WHERE tp.project_id NOT IN (SELECT k.id FROM known k))
$$;
REVOKE EXECUTE ON FUNCTION app.see_app_as(uuid, uuid), app.see_as_oneself(),
  app.app_leads_beyond(uuid, uuid[], boolean) FROM PUBLIC;

-- ------------------------------------------------------------------------------------- what they see

-- Each as the function without _as answers the person, and nothing where the acting account may not look or that one
-- finds nothing. There is none for what changes something.

-- isLimited: something can be missing here that the person sees, because the acting account does not see it.
CREATE FUNCTION app.open_app_as(of_app uuid, person uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  opened     jsonb;
  held       uuid[];
  is_manager boolean;
BEGIN
  IF NOT app.see_app_as(of_app, person) THEN
    RETURN NULL;
  END IF;
  opened := app.open_app(of_app);
  SELECT x.grants, x.manages INTO held, is_manager FROM app.app_access(of_app) x;
  PERFORM app.see_as_oneself();
  RETURN CASE WHEN opened IS NOT NULL
    THEN opened || jsonb_build_object('isLimited', app.app_leads_beyond(of_app, held, is_manager)) END;
END;
$$;

-- Without editable, which is for changes alone. What the person may change, app.open_app_as tells.
CREATE FUNCTION app.app_entries_as(of_app uuid, of_page text, of_block text, request jsonb, person uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found jsonb;
BEGIN
  IF app.see_app_as(of_app, person) THEN
    found := app.app_entries(of_app, of_page, of_block, request) - 'editable';
    PERFORM app.see_as_oneself();
  END IF;
  RETURN found;
END;
$$;

CREATE FUNCTION app.app_view_summary_as(of_app uuid, of_page text, of_block text, request jsonb, person uuid)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found jsonb;
BEGIN
  IF app.see_app_as(of_app, person) THEN
    found := app.app_view_summary(of_app, of_page, of_block, request);
    PERFORM app.see_as_oneself();
  END IF;
  RETURN found;
END;
$$;

CREATE FUNCTION app.app_view_chart_as(of_app uuid, of_page text, of_block text, request jsonb, person uuid)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found jsonb;
BEGIN
  IF app.see_app_as(of_app, person) THEN
    found := app.app_view_chart(of_app, of_page, of_block, request);
    PERFORM app.see_as_oneself();
  END IF;
  RETURN found;
END;
$$;

CREATE FUNCTION app.app_entry_file_as(
  of_app uuid, of_page text, of_block text, of_entry uuid, file uuid, person uuid
) RETURNS TABLE (name text, content_type text, size bigint, sha256 text, storage_key text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.see_app_as(of_app, person) THEN
    RETURN QUERY SELECT f.* FROM app.app_entry_file(of_app, of_page, of_block, of_entry, file) f;
    PERFORM app.see_as_oneself();
  END IF;
END;
$$;

CREATE FUNCTION app.app_formulas_as(of_app uuid, of_page text, of_block text, person uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found jsonb;
BEGIN
  IF app.see_app_as(of_app, person) THEN
    found := app.app_formulas(of_app, of_page, of_block);
    PERFORM app.see_as_oneself();
  END IF;
  RETURN found;
END;
$$;

CREATE FUNCTION app.app_formula_sources_as(
  of_app uuid, of_page text, of_block text, entries uuid[], needs jsonb, most bigint, person uuid
) RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.see_app_as(of_app, person) THEN
    RETURN QUERY SELECT s.found
                   FROM app.app_formula_sources(of_app, of_page, of_block, entries, needs, most) s (found);
    PERFORM app.see_as_oneself();
  END IF;
END;
$$;
