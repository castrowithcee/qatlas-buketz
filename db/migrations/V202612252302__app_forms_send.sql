-- Sending a form of an app adds an entry for somebody who needs no right in the base for it. Table, fields and fixed
-- values come from the version in use alone. The functions that take the grants as a parameter decide on no access.

-- A block of the version in use, as whoever has these grants gets it in shown, null when there is none of the type for
-- them. block is as the version has it. Internal.
CREATE FUNCTION app.app_block(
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
  SELECT v.* INTO used FROM app.base_app_version v WHERE v.app_id = of_app ORDER BY v.number DESC LIMIT 1;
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

CREATE TYPE app.app_form AS (
  table_id uuid,
  reach    app.base_reach,
  -- The fields that are filled in, by id whether they are required.
  asked    jsonb,
  -- As the version has them. Never for whoever uses the app.
  presets  jsonb
);

-- The form in the block, without a table when there is none for these grants. Internal.
CREATE FUNCTION app.app_form(of_app uuid, grants uuid[], manages boolean, of_page text, of_block text) RETURNS app.app_form
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ROW((b.block ->> 'tableId')::uuid, ROW((b.used).base_id, (b.used).names, NULL)::app.base_reach, (
           SELECT jsonb_object_agg(f.item ->> 'fieldId', COALESCE((f.item -> 'required')::boolean, false))
             FROM jsonb_array_elements(b.shown -> 'fields') f (item)), COALESCE(b.block -> 'presets', '[]'))::app.app_form
    FROM app.app_block(of_app, grants, manages, of_page, of_block, 'form') b WHERE b.shown IS NOT NULL
$$;

-- What a link of the form can be set to: the entries of the table it leads to, without those that take only one link
-- and have it. With words only those whose name has them, one of exactly this name first, with ids only these. Internal.
CREATE FUNCTION app.form_choices(f app.app_form, field text, words text, ids uuid[], most integer)
  RETURNS TABLE (id uuid, name text)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  e app.base_link_end;
BEGIN
  SELECT l.* INTO e FROM app.app_form_links(f.reach, f.table_id) l WHERE f.asked ? field AND l.field_id::text = field;
  IF e.field_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY EXECUTE format(
    'SELECT n.id, left(n.name, 500)
       FROM (SELECT x.id, x.position, %s AS name FROM app.base_entry x
              WHERE x.table_id = $1 AND ($2 IS NULL OR x.id = ANY ($2)) %s) n
      WHERE $3 IS NULL OR strpos(lower(n.name), lower($3)) > 0
      ORDER BY lower(n.name) = lower($3) DESC NULLS LAST, n.position, n.id LIMIT $4',
    app.base_link_name_sql(e.other_table_id, app.base_name_field(f.reach, e.other_table_id)),
    CASE WHEN e.other_multiple IS FALSE THEN format(
      'AND NOT EXISTS (SELECT 1 FROM app.base_entry_link l WHERE l.field_id = %L AND l.%I = x.id)',
      e.link_id, CASE WHEN e.outgoing THEN 'target_entry_id' ELSE 'entry_id' END) ELSE '' END)
    USING e.other_table_id, ids, words, most;
END;
$$;

-- Holds what an entry of the form depends on until the end of the transaction: nobody takes the access, publishes or
-- deletes the app, archives the base, changes its fields or deletes what is linked. Internal.
CREATE FUNCTION app.hold_form(f app.app_form, of_app uuid, account uuid, grants uuid[], linked uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ends app.base_link_end[];
  e    app.base_link_end;
BEGIN
  PERFORM app.hold_table_of_entries(f.table_id);
  -- Whoever publishes holds the draft.
  PERFORM 1 FROM app.base_app_draft d WHERE d.id = of_app FOR SHARE;
  IF cardinality(linked) > 0 THEN
    -- In the order and with the strength of app.hold_base_entries.
    ends := ARRAY(SELECT l FROM app.app_form_links(f.reach, f.table_id) l
                   WHERE f.asked ? l.field_id::text ORDER BY l.link_id);
    FOREACH e IN ARRAY ends LOOP
      IF e.other_field_id IS NOT NULL THEN
        PERFORM 1 FROM app.base_link_with_trash l WHERE l.field_id = e.link_id FOR NO KEY UPDATE;
      ELSE
        PERFORM 1 FROM app.base_link_with_trash l WHERE l.field_id = e.link_id FOR KEY SHARE;
      END IF;
    END LOOP;
    PERFORM 1 FROM app.base_entry b
      WHERE b.id = ANY (linked)
        AND b.table_id IN (SELECT l.other_table_id FROM unnest(ends) l WHERE l.other_field_id IS NOT NULL)
      ORDER BY b.id FOR NO KEY UPDATE;
  END IF;
  -- In the order in which the end of a group or of a membership takes them.
  PERFORM 1 FROM app.account_group_member m
    WHERE m.user_id = account
      AND m.group_id IN (SELECT g.group_id FROM app.base_app_access g WHERE g.id = ANY (grants))
    ORDER BY m.group_id FOR SHARE;
  PERFORM 1 FROM app.base_app_access g WHERE g.id = ANY (grants) ORDER BY g.id FOR SHARE;
END;
$$;

-- What the values of a new entry are checked against, of the fields that the form asks for or presets and of those that
-- the table fills or demands: { fields, options, accounts, presets }, with accounts those of the defaults that are still
-- in the workspace, and presets by field, today by the time zone of the base. Internal.
CREATE FUNCTION app.form_rules(f app.app_form) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH preset AS (
    SELECT p.preset ->> 'fieldId' AS id, CASE WHEN p.preset ? 'computed'
             THEN to_jsonb(to_char(now() AT TIME ZONE app.base_zone(f.table_id), 'YYYY-MM-DD'))
             ELSE p.preset -> 'value' END AS value
      FROM jsonb_array_elements(f.presets) p (preset)
  ), known AS (
    SELECT b.* FROM app.base_field b
     WHERE b.table_id = f.table_id
       AND (f.asked ? b.id::text OR b.required OR b.default_value IS NOT NULL OR b.id::text IN (SELECT p.id FROM preset p))
  )
  SELECT jsonb_build_object(
    'fields', (SELECT jsonb_agg(jsonb_build_object(
                        'id', k.id, 'type', k.type, 'multiple', k.multiple, 'required', k.required,
                        'defaultValue', k.default_value, 'conversionId', k.conversion_id,
                        'asked', f.asked -> k.id::text) ORDER BY k.position, k.id) FROM known k),
    'options', (SELECT COALESCE(jsonb_object_agg(k.id, ARRAY(
                         SELECT o.id FROM app.base_field_option o WHERE o.field_id = k.id AND o.active)), '{}')
                  FROM known k WHERE k.type IN ('single_select', 'multi_select')),
    'accounts', (SELECT COALESCE(jsonb_agg(m.user_id), '[]')
                   FROM app.base b JOIN app.workspace_member m ON m.workspace_id = b.workspace_id
                  WHERE b.id = (f.reach).base_id
                    AND m.user_id::text IN (SELECT k.default_value #>> '{}' FROM known k WHERE k.type = 'person')),
    'presets', (SELECT COALESCE(jsonb_object_agg(p.id, p.value), '{}') FROM preset p))
$$;

-- Adds an entry of checked values by field and of links, lists of ids by field, to the table of a form that is held.
-- { workspaceId, baseId, changes, sources } with changes the entries that have a new version by that and sources as in
-- app.change_app_entry, or { refused: link, field } for one that cannot be chosen. Internal.
CREATE FUNCTION app.add_form_entry(f app.app_form, account uuid, new_entry uuid, new_values jsonb, new_links jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  wrong     text;
  converted uuid[];
  made      jsonb;
BEGIN
  IF EXISTS (
    SELECT 1 FROM jsonb_each(new_values) v
      LEFT JOIN app.base_field b ON b.table_id = f.table_id AND b.id::text = v.key
     WHERE (f.asked ? v.key AND (b.type <> 'person' OR v.value IN ('null', to_jsonb(account)))
            OR v.value = b.default_value
            OR jsonb_path_exists(f.presets, '$[*] ? (@.fieldId == $id)', jsonb_build_object('id', v.key))) IS NOT TRUE) THEN
    RAISE EXCEPTION 'not a value that the form writes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  wrong := (
    SELECT l.key FROM jsonb_each(new_links) l
     CROSS JOIN LATERAL (SELECT ARRAY(SELECT w.id::uuid FROM jsonb_array_elements_text(l.value) w (id)) AS ids) g
     WHERE cardinality(g.ids) > (SELECT count(*) FROM app.form_choices(f, l.key, NULL, g.ids, NULL)) LIMIT 1);
  IF wrong IS NOT NULL THEN
    RETURN jsonb_build_object('refused', 'link', 'field', wrong);
  END IF;
  made := (SELECT jsonb_agg(jsonb_build_object('id', c.entry_id, 'version', c.current_version))
             FROM app.create_entries(f.table_id, jsonb_build_array(jsonb_build_object(
                    'id', new_entry, 'values', new_values, 'links', new_links)), f.reach) c);
  converted := ARRAY(SELECT b.id FROM app.base_field b
                      WHERE b.table_id = f.table_id AND new_values ? b.id::text AND b.conversion_id IS NOT NULL);
  IF cardinality(converted) > 0 THEN
    PERFORM app.mark_entries_converted(f.table_id, jsonb_build_array(
      jsonb_build_object('id', new_entry, 'fields', converted)));
  END IF;
  RETURN (
    SELECT jsonb_build_object('workspaceId', b.workspace_id, 'baseId', b.id, 'changes', made, 'sources', (
             SELECT jsonb_agg(x.sources) FROM app.formula_sources_of_entries(
               ARRAY(SELECT (m.one ->> 'id')::uuid FROM jsonb_array_elements(made) m (one)), true, f.reach) x (sources)))
      FROM app.base b WHERE b.id = (f.reach).base_id);
END;
$$;

-- Holds the form for the acting account, if the app shows it and the account may edit there, else tells why not:
-- not_found, or forbidden for one that only reads. linked are entries that are to be linked. Internal.
CREATE FUNCTION app.hold_form_of_app(
  of_app uuid, of_page text, of_block text, linked uuid[], OUT refused text, OUT f app.app_form
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  x      record;
  held   uuid[];
  reason text;
BEGIN
  -- Judged before the locks, so that nobody holds what is not there for them, and again behind them.
  LOOP
    SELECT a.* INTO x FROM app.app_access(of_app) a;
    f := app.app_form(x.app_id, x.grants, x.manages, of_page, of_block);
    refused := CASE WHEN f.table_id IS NULL THEN 'not_found' WHEN x.level <> 'edit' THEN 'forbidden' END;
    EXIT WHEN refused IS NOT NULL OR x.grants <@ held;
    BEGIN
      PERFORM app.hold_form(f, x.app_id, x.account_id, x.grants, linked);
    EXCEPTION WHEN check_violation OR insufficient_privilege THEN
      -- The base was protected while this waited for it.
      GET STACKED DIAGNOSTICS reason = CONSTRAINT_NAME;
      IF reason NOT IN ('base_locked', 'base_restricted') THEN
        RAISE;
      END IF;
      refused := 'forbidden';
      RETURN;
    END;
    held := x.grants;
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.app_block(uuid, uuid[], boolean, text, text, text),
  app.app_form(uuid, uuid[], boolean, text, text), app.form_choices(app.app_form, text, text, uuid[], integer),
  app.hold_form(app.app_form, uuid, uuid, uuid[], uuid[]), app.form_rules(app.app_form),
  app.add_form_entry(app.app_form, uuid, uuid, jsonb, jsonb),
  app.hold_form_of_app(uuid, text, text, uuid[]) FROM PUBLIC;

-- The entries that a link in a form can be set to, { choices: [{ id, name }], more }, or { refused } as above, also for a
-- field that is no link in this form.
CREATE FUNCTION app.app_form_choices(of_app uuid, of_page text, of_block text, field text, words text, most integer)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  x     record;
  f     app.app_form;
  up_to CONSTANT integer := LEAST(most, 50);
BEGIN
  SELECT a.* INTO x FROM app.app_access(of_app) a;
  f := app.app_form(x.app_id, x.grants, x.manages, of_page, of_block);
  IF (f.asked ? field) IS NOT TRUE
     OR NOT EXISTS (SELECT 1 FROM app.app_form_links(f.reach, f.table_id) l WHERE l.field_id::text = field) THEN
    RETURN '{"refused": "not_found"}';
  ELSIF x.level <> 'edit' THEN
    RETURN '{"refused": "forbidden"}';
  END IF;
  RETURN (
    SELECT jsonb_build_object('more', count(*) > up_to, 'choices', COALESCE(
             jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.n) FILTER (WHERE c.n <= up_to), '[]'))
      FROM app.form_choices(f, field, words, NULL, up_to + 1) WITH ORDINALITY c (id, name, n));
END;
$$;

-- Holds the form and tells the server what is written with it, see app.form_rules, or { refused } as above. Nothing of
-- it is for whoever uses the app.
CREATE FUNCTION app.hold_app_form(of_app uuid, of_page text, of_block text, linked uuid[]) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held record;
BEGIN
  SELECT h.* INTO held FROM app.hold_form_of_app(of_app, of_page, of_block, linked) h;
  IF held.refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', held.refused);
  END IF;
  RETURN app.form_rules(held.f);
END;
$$;

-- Adds the entry of a form that is sent, see app.add_form_entry, or { refused } as above.
CREATE FUNCTION app.send_app_form(
  of_app uuid, of_page text, of_block text, new_entry uuid, new_values jsonb, new_links jsonb
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held record;
BEGIN
  SELECT h.* INTO held FROM app.hold_form_of_app(of_app, of_page, of_block, ARRAY(
    SELECT w.id::uuid FROM jsonb_each(new_links) l CROSS JOIN LATERAL jsonb_array_elements_text(l.value) w (id))) h;
  IF held.refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', held.refused);
  END IF;
  RETURN app.add_form_entry(held.f, app.acting_account(), new_entry, new_values, new_links);
END;
$$;
