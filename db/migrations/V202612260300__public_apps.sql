-- Public apps: everybody who has the address of one reads what it shows, without an account. The state is not part of
-- the document, so nobody publishes an app to everybody by building it.
--
-- Whoever reads this way is no account, and no policy knows of public apps. What they get is given by the functions
-- app.*_public alone. Each checks the state itself on every call and then goes the way of all who use an app, only that
-- app.app_version_in_use hands out what app.public_parts leaves of the version.

ALTER TABLE app.workspace_setting
  -- Off: no app opens without an account and none becomes public. Those that are rest until it is on again.
  ADD COLUMN public_apps boolean NOT NULL DEFAULT true;

-- A row stands for a public app.
CREATE TABLE app.base_app_public (
  app_id       uuid        NOT NULL PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  created_by   uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (app_id, base_id, workspace_id) REFERENCES app.base_app (id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_app_public_workspace_id_idx ON app.base_app_public (workspace_id);
CREATE INDEX base_app_public_base_id_idx ON app.base_app_public (base_id);
CREATE INDEX base_app_public_created_by_idx ON app.base_app_public (created_by);
REVOKE UPDATE ON app.base_app_public FROM buketz_app;

CREATE FUNCTION app.check_base_app_public() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL THEN
    RAISE EXCEPTION 'a token makes nothing public'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'base_app_public_token';
  END IF;
  -- Whoever deletes the base or hands it over holds this lock, and whoever deletes the app changes its row. So each of
  -- them either finds the state or is found here.
  PERFORM app.lock_place_members(NEW.base_id);
  PERFORM app.lock_places(ARRAY[NEW.base_id]);
  IF app.is_private_place(NEW.base_id) THEN
    RAISE EXCEPTION 'no app of a personal area is public'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'base_app_public_private';
  END IF;
  PERFORM 1 FROM app.base_app a WHERE a.id = NEW.app_id AND a.deleted_at IS NULL FOR SHARE;
  IF NOT FOUND OR app.is_place_trashed(NEW.base_id)
     OR NOT EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = NEW.app_id) THEN
    RAISE EXCEPTION 'not a published app'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'base_app_public_target';
  END IF;
  PERFORM 1 FROM app.workspace_setting s WHERE s.workspace_id = NEW.workspace_id AND s.public_apps FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the workspace allows no public apps'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'base_app_public_off';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER base_app_public_check BEFORE INSERT ON app.base_app_public
  FOR EACH ROW EXECUTE FUNCTION app.check_base_app_public();

-- Only for whoever manages the base, and for a person. In an archived base it can still be ended.
ALTER TABLE app.base_app_public ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_app_public_select ON app.base_app_public FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL AND base_id IN (SELECT app.places_with_permission('project.manage')));
CREATE POLICY base_app_public_insert ON app.base_app_public FOR INSERT
  WITH CHECK (app.acting_token() IS NULL AND created_by = app.acting_account() AND app.may_build_apps(base_id));
CREATE POLICY base_app_public_delete ON app.base_app_public FOR DELETE
  USING (app.acting_token() IS NULL AND app.has_place_permission(base_id, 'project.manage'));

-- Whether the acting account may publish a version now. Not a token while the app is public: what is new in it would be
-- on the internet without a person having seen that.
CREATE FUNCTION app.may_publish_app(of_app uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.base_app a
     WHERE a.id = of_app AND app.may_build_apps(a.base_id)
       AND (app.acting_token() IS NULL OR NOT EXISTS (SELECT 1 FROM app.base_app_public p WHERE p.app_id = a.id)))
$$;
ALTER POLICY base_app_version_insert ON app.base_app_version
  WITH CHECK (app.may_build_apps(base_id) AND app.may_publish_app(app_id));

-- ------------------------------------------------------------------------------------- how it ends

-- Deleted instead of resting: what comes back, or has other managers now, is made public again only by a person.

CREATE FUNCTION app.end_public_app() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.base_app_public p WHERE p.app_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_app_public_ended AFTER UPDATE OF deleted_at ON app.base_app
  FOR EACH ROW WHEN (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at) EXECUTE FUNCTION app.end_public_app();

CREATE FUNCTION app.end_public_apps_of_base() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'place' THEN
    DELETE FROM app.base_app_public p WHERE p.base_id = NEW.id;
  ELSE
    DELETE FROM app.base_app_public p WHERE p.base_id = COALESCE(NEW.place_id, OLD.place_id);
  END IF;
  RETURN NULL;
END;
$$;
-- Also when the base comes back, so that nothing that got past the trash is alive again.
CREATE TRIGGER trashed_place_public_apps AFTER INSERT OR DELETE ON app.trashed_place
  FOR EACH ROW EXECUTE FUNCTION app.end_public_apps_of_base();
CREATE TRIGGER place_public_apps AFTER UPDATE OF area_id ON app.place
  FOR EACH ROW WHEN (NEW.kind = 'base' AND OLD.area_id IS DISTINCT FROM NEW.area_id)
  EXECUTE FUNCTION app.end_public_apps_of_base();

-- ------------------------------------------------------------------------------------- what is left without an account

-- The fields that nobody gets without an account: persons, what leads out of the base, every type that is not named here,
-- and all that reads one of these. Internal.
CREATE FUNCTION app.fields_kept_from_public(of_base uuid) RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE kept (id) AS (
    SELECT f.id FROM app.base_field f
     WHERE f.base_id = of_base AND CASE
       WHEN f.type IN ('text', 'long_text', 'number', 'checkbox', 'date', 'url', 'email', 'single_select', 'multi_select',
                       'created_at', 'updated_at', 'file', 'lookup') THEN false
       WHEN f.type = 'formula' THEN NOT EXISTS (
         SELECT 1 FROM app.base_formula m WHERE m.field_id = f.id AND m.bases <@ ARRAY[of_base])
       WHEN f.type = 'link' THEN NOT EXISTS (
         SELECT 1 FROM app.base_link l
          WHERE f.id IN (l.field_id, l.target_field_id) AND l.target_kind = 'entry'
            AND l.base_id = of_base AND l.target_base_id = of_base)
       ELSE true END
    UNION
    SELECT r.id FROM kept k CROSS JOIN LATERAL (
      SELECT f.id FROM app.base_field f WHERE f.link_field_id = k.id
      UNION ALL SELECT l.field_id FROM app.base_lookup l WHERE l.target_field_id = k.id
      UNION ALL SELECT u.field_id FROM app.base_formula_use u WHERE u.used_field_id = k.id
      -- A formula that reads a link names its entries by the first field of their table.
      UNION ALL SELECT u.field_id
        FROM app.base_field f
        JOIN app.base_link l ON f.table_id IN (l.table_id, l.target_table_id)
        JOIN app.base_formula_use u ON u.used_field_id = l.field_id AND f.table_id = l.target_table_id
                                    OR u.used_field_id = l.target_field_id AND f.table_id = l.table_id
       WHERE f.id = k.id AND NOT EXISTS (
         SELECT 1 FROM app.base_field n WHERE n.table_id = f.table_id AND (n.position, n.id) < (f.position, f.id))) r (id)
  )
  SELECT ARRAY(SELECT k.id FROM kept k)
$$;

-- What everybody gets of the content of a version: the one place that decides what there is without an account. A kind
-- of page, block, view or field that comes later is not there until it is named here. Gone are the parts for some, those
-- with the own entries, buttons, forms and what can be changed. A field that is kept back is replaced by one that does
-- not exist, so that it is missed like one that was deleted. Then a view with a condition on it is empty, never less
-- filtered. Internal.
CREATE FUNCTION app.public_parts(of_base uuid, INOUT document jsonb, INOUT views jsonb, INOUT names jsonb)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  NOWHERE CONSTANT text := '00000000-0000-0000-0000-000000000000';
  parts text := jsonb_build_object('document', document, 'views', views, 'names', names)::text;
  kept  uuid;
BEGIN
  FOREACH kept IN ARRAY app.fields_kept_from_public(of_base) LOOP
    parts := replace(parts, kept::text, NOWHERE);
  END LOOP;
  names := parts::jsonb -> 'names';
  views := (SELECT COALESCE(jsonb_object_agg(v.key, v.value), '{}') FROM jsonb_each(parts::jsonb -> 'views') v
             WHERE v.value ->> 'presentation' = 'chart'
                -- Without its groups it would look like another view.
                OR v.value ->> 'presentation' IN ('table', 'list', 'gallery', 'board')
                   AND v.value #>> '{options,group,fieldId}' IS DISTINCT FROM NOWHERE);
  document := parts::jsonb -> 'document';
  document := document || jsonb_build_object('pages', (
    SELECT COALESCE(jsonb_agg(p.page || jsonb_build_object('blocks', (
             SELECT COALESCE(jsonb_agg(b.block - 'editable' ORDER BY b.n), '[]')
               FROM jsonb_array_elements(p.page -> 'blocks') WITH ORDINALITY b (block, n)
              WHERE NOT b.block ?| '{own,visibleTo}'
                AND (b.block ->> 'type' IN ('text', 'field', 'linked')
                  OR b.block ->> 'type' = 'view' AND views ? (b.block ->> 'viewId')))) ORDER BY p.n), '[]')
      FROM jsonb_array_elements(document -> 'pages') WITH ORDINALITY p (page, n)
     WHERE p.page ->> 'kind' IN ('free', 'list') AND NOT p.page ?| '{own,visibleTo}'));
END;
$$;

-- The version of an app that counts now, without an account only what everybody gets of it. All that opens or reads an
-- app for somebody starts from this. Internal.
CREATE FUNCTION app.app_version_in_use(of_app uuid) RETURNS app.base_app_version
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  used app.base_app_version;
BEGIN
  SELECT v.* INTO used FROM app.base_app_version v WHERE v.app_id = of_app ORDER BY v.number DESC LIMIT 1;
  IF FOUND AND app.acting_account() IS NULL THEN
    SELECT p.document, p.views, p.names INTO used.document, used.views, used.names
      FROM app.public_parts(used.base_id, used.document, used.views, used.names) p;
    used.shown := '{}';
  END IF;
  RETURN used;
END;
$$;

-- The next three as before, from app.app_version_in_use.
CREATE OR REPLACE FUNCTION app.shown_app(of_app uuid, grants uuid[], manages boolean, edits boolean) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.shown_version(v, grants, manages, edits, app.app_own_fields(v.document))
    FROM app.app_version_in_use(of_app) v WHERE v.app_id IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION app.app_source(
  of_app uuid, account uuid, grants uuid[], manages boolean, of_page text, of_block text, whole boolean
) RETURNS app.app_source
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  used   app.base_app_version;
  page   jsonb;
  block  jsonb;
  view   jsonb;
  judged jsonb;
  own    jsonb;
  fixed  text[];
  named  text[];
  s      app.app_source;
BEGIN
  used := app.app_version_in_use(of_app);
  page := jsonb_path_query_first(used.document, '$.pages[*] ? (@.id == $id)', jsonb_build_object('id', of_page));
  -- Before anything else is read, so that what is held back takes no longer than what is not there.
  IF NOT app.app_part_seen(page, grants, manages) THEN
    RETURN NULL;
  END IF;
  IF of_block IS NULL THEN
    IF (page ->> 'kind' = 'list') IS NOT TRUE THEN
      RETURN NULL;
    END IF;
    page := page || jsonb_build_object(
      'blocks', jsonb_path_query_array(page, '$.blocks[*] ? (@.type == "field" || @.type == "linked")'));
    used.views := '{}';
    own := page -> 'own';
  ELSE
    block := jsonb_path_query_first(page, '$.blocks[*] ? (@.type == "view" && @.id == $id)',
                                    jsonb_build_object('id', of_block));
    IF NOT app.app_part_seen(block, grants, manages) THEN
      RETURN NULL;
    END IF;
    view := used.views -> (block ->> 'viewId');
    IF view IS NULL THEN
      RETURN NULL;
    END IF;
    page := page || jsonb_build_object('blocks', jsonb_build_array(block));
    used.views := jsonb_build_object(block ->> 'viewId', view);
    own := block -> 'own';
  END IF;
  fixed := app.app_own_fields(used.document);
  -- The same judgement as in app.open_app, so that nothing is read that the app does not open.
  used.document := used.document || jsonb_build_object('pages', jsonb_build_array(page));
  judged := app.shown_version(used, grants, manages, true, fixed) #> '{pages,0}';
  IF judged IS NULL OR of_block IS NOT NULL AND judged #> '{blocks,0}' IS NULL THEN
    RETURN NULL;
  END IF;

  s.table_id := COALESCE(view, page) ->> 'tableId';
  s.fields := app.app_tables(used.base_id, ARRAY[s.table_id]) -> s.table_id::text;
  view := app.app_view(view, s.fields);
  s.reach := ROW(used.base_id, used.names, CASE WHEN own IS NOT NULL THEN
    -- Never all of them where it should be the own ones.
    COALESCE(app.app_own_entries(s.table_id, own, account), '{}') END)::app.base_reach;
  named := CASE WHEN view IS NOT NULL THEN app.app_view_fields(view, s.fields)
                ELSE ARRAY(SELECT page ->> 'subtitleFieldId'
                           UNION ALL
                           SELECT b.block ->> 'fieldId' FROM jsonb_array_elements(judged -> 'blocks') b (block)
                            WHERE whole) END;
  s.shown := ARRAY(SELECT n.id FROM unnest(named) WITH ORDINALITY n (id, n)
                    WHERE app.app_reads(n.id, s.fields -> n.id) GROUP BY n.id ORDER BY min(n.n));
  s.editable := ARRAY(
    SELECT DISTINCT e.id
      FROM jsonb_array_elements(judged -> 'blocks') b (block)
     CROSS JOIN LATERAL (
       SELECT b.block ->> 'fieldId' WHERE view IS NULL AND whole AND b.block -> 'editable' = 'true'
       UNION ALL
       SELECT jsonb_array_elements_text(b.block -> 'editable') WHERE view IS NOT NULL) e (id)
     WHERE e.id = ANY (s.shown));
  s.name_field := app.base_name_field(s.reach, s.table_id);
  IF s.fields -> s.name_field IS NULL OR view IS NOT NULL AND s.name_field <> ALL (s.shown) THEN
    s.name_field := NULL;
  END IF;
  s.filters := '[]';
  IF view IS NOT NULL THEN
    s.presentation := view ->> 'presentation';
    s.options := app.app_view_options(view, s.fields, s.shown);
    s.chart := CASE s.presentation WHEN 'chart' THEN view #> '{options,chart}' END;
    s.filters := jsonb_build_array(app.app_filter(view #> '{options,filter}', s.fields, account),
                                   app.app_filter(block -> 'filter', s.fields, account));
  END IF;
  RETURN s;
END;
$$;

CREATE OR REPLACE FUNCTION app.app_block(
  of_app uuid, grants uuid[], manages boolean, of_page text, of_block text, of_type text,
  OUT used app.base_app_version, OUT block jsonb, OUT shown jsonb
)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  page   jsonb;
  judged app.base_app_version;
BEGIN
  used := app.app_version_in_use(of_app);
  page := jsonb_path_query_first(used.document, '$.pages[*] ? (@.id == $id)', jsonb_build_object('id', of_page));
  block := jsonb_path_query_first(page, '$.blocks[*] ? (@.type == $type && @.id == $id)',
                                  jsonb_build_object('id', of_block, 'type', of_type));
  -- Before anything else is read, as in app.app_source.
  IF NOT app.app_part_seen(page, grants, manages) OR NOT app.app_part_seen(block, grants, manages) THEN
    RETURN;
  END IF;
  judged := used;
  judged.views := '{}';
  judged.document := used.document || jsonb_build_object('pages', jsonb_build_array(
    page || jsonb_build_object('blocks', jsonb_build_array(block))));
  shown := app.shown_version(judged, grants, manages, false, '{}') #> '{pages,0,blocks,0}';
END;
$$;

-- What of this content would be there without an account, as { document, views, names }. For a person who manages the
-- base, before it is published or made public.
CREATE FUNCTION app.preview_public_parts(of_base uuid, document jsonb, views jsonb, names jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT to_jsonb(p) FROM app.public_parts(of_base, document, views, names) p
   WHERE app.acting_token() IS NULL AND app.has_place_permission(of_base, 'project.manage')
$$;

-- ------------------------------------------------------------------------------------- what everybody reads

-- The app, as long as it is open to everybody. Nothing for whoever acts for an account: the functions below would judge
-- by what that one sees. Internal.
CREATE FUNCTION app.public_app(of_app uuid) RETURNS SETOF app.base_app
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.* FROM app.base_app a
    JOIN app.base_app_public p ON p.app_id = a.id
    JOIN app.workspace_setting w ON w.workspace_id = a.workspace_id AND w.public_apps
   WHERE a.id = of_app AND app.acting_account() IS NULL AND app.acting_token() IS NULL
     AND a.deleted_at IS NULL AND NOT app.is_place_trashed(a.base_id) AND NOT app.is_private_place(a.base_id)
$$;
REVOKE EXECUTE ON FUNCTION app.fields_kept_from_public(uuid), app.public_parts(uuid, jsonb, jsonb, jsonb),
  app.app_version_in_use(uuid), app.public_app(uuid) FROM PUBLIC;

-- Each as the function without _public answers, and nothing for every app that is not public, whatever the reason.

-- As app.open_app, by the address, with the one that counts now and without a word about the workspace.
CREATE FUNCTION app.open_app_public(asked text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', a.id, 'address', COALESCE(a.address, a.id::text), 'name', a.name, 'icon', a.icon,
                            'color', a.color, 'timeZone', app.zone_or_default(b.time_zone))
         || s.shown || jsonb_build_object('fields', app.app_field_looks(a.base_id, s.shown -> 'fields'))
    FROM app.public_app(app.app_at_address(asked)) a
    JOIN app.base b ON b.id = a.base_id
   CROSS JOIN LATERAL (SELECT app.shown_app(a.id, '{}', false, false) AS shown) s
   WHERE s.shown IS NOT NULL
$$;
CREATE FUNCTION app.app_entries_public(of_app uuid, of_page text, of_block text, request jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.read_app_entries(a.id, NULL, '{}', false, of_page, of_block, request) - 'editable' FROM app.public_app(of_app) a
$$;
CREATE FUNCTION app.app_view_summary_public(of_app uuid, of_page text, of_block text, request jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.summarize_app_view(a.id, NULL, '{}', false, of_page, of_block, request, false) FROM app.public_app(of_app) a
$$;
CREATE FUNCTION app.app_view_chart_public(of_app uuid, of_page text, of_block text, request jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.draw_app_chart(a.id, NULL, '{}', false, of_page, of_block, request) FROM app.public_app(of_app) a
$$;
CREATE FUNCTION app.app_entry_file_public(of_app uuid, of_page text, of_block text, of_entry uuid, file uuid)
  RETURNS TABLE (name text, content_type text, size bigint, sha256 text, storage_key text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.* FROM app.public_app(of_app) a
   CROSS JOIN LATERAL app.read_app_file(a.id, NULL, '{}', false, of_page, of_block, of_entry, file) f
$$;
CREATE FUNCTION app.app_formulas_public(of_app uuid, of_page text, of_block text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.read_app_formulas(a.id, NULL, '{}', false, of_page, of_block) FROM app.public_app(of_app) a
$$;
CREATE FUNCTION app.app_formula_sources_public(
  of_app uuid, of_page text, of_block text, entries uuid[], needs jsonb, most bigint
) RETURNS SETOF jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r.found FROM app.public_app(of_app) a
   CROSS JOIN LATERAL app.read_app_formula_sources(
     a.id, NULL, '{}', false, of_page, of_block, entries, needs, most) r (found)
$$;

-- ------------------------------------------------------------------------------------- the owners

-- As app.change_public_shares, for the public apps of the workspace.
CREATE FUNCTION app.change_public_apps(ws uuid, allowed boolean, expected integer, confirmed integer)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored app.workspace_setting;
  resting integer;
BEGIN
  IF app.acting_token() IS NOT NULL
     OR NOT app.has_workspace_permission(ws, 'places.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                     WHERE u.id = app.acting_account()
                       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'only an owner of the workspace allows public apps'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO stored FROM app.workspace_setting s WHERE s.workspace_id = ws FOR UPDATE;
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  IF allowed AND NOT stored.public_apps THEN
    SELECT count(*) INTO resting FROM app.base_app_public p WHERE p.workspace_id = ws;
    IF resting > 0 AND confirmed IS DISTINCT FROM resting THEN
      RETURN jsonb_build_object('status', 'confirmation_required', 'apps', resting);
    END IF;
  END IF;
  UPDATE app.workspace_setting s SET public_apps = allowed WHERE s.workspace_id = ws;
  RETURN jsonb_build_object('status', 'changed');
END;
$$;
