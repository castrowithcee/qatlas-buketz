-- What the server needs to calculate the formulas of an app that nothing keeps, for the entries that somebody gets.
-- None of it is for whoever uses the app: that gets the results alone. Which formulas these are is judged like all
-- that an app shows, and nothing is told but what they read.

-- The table that a link leads to and the field that names its entries, for somebody with this reach: null where they
-- have no name. Nothing for other links. Internal.
CREATE FUNCTION app.app_link_names(reach app.base_reach, link uuid) RETURNS TABLE (table_id uuid, field_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT o.table_id, f.id
    FROM app.base_link l
   CROSS JOIN LATERAL (
     SELECT CASE link WHEN l.field_id THEN l.target_base_id ELSE l.base_id END AS base_id,
            CASE link WHEN l.field_id THEN l.target_table_id ELSE l.table_id END AS table_id) o
    LEFT JOIN LATERAL (
      SELECT n.id FROM app.base_field n
       WHERE n.table_id = o.table_id
         AND (o.base_id <> (reach).base_id OR n.id = app.base_name_field(reach, o.table_id))
       ORDER BY n.position, n.id LIMIT 1) f ON true
   WHERE link IN (l.field_id, l.target_field_id) AND l.target_kind = 'entry'
$$;

-- What the shown formulas read that are only calculated when they are read, on all ways over links, and what names the
-- entries that they lead to. Internal.
CREATE FUNCTION app.app_formula_fields(s app.app_source) RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE used (id) AS (
    SELECT n.id::uuid FROM unnest(s.shown) n (id) WHERE (s.fields -> n.id -> 'live')::boolean
    UNION
    SELECT x.id FROM used u CROSS JOIN LATERAL (
      SELECT r.used_field_id FROM app.base_formula m JOIN app.base_formula_use r ON r.field_id = m.field_id
       WHERE m.field_id = u.id AND NOT m.stored
      UNION ALL SELECT f.link_field_id FROM app.base_field f WHERE f.id = u.id
      UNION ALL SELECT k.target_field_id FROM app.base_lookup k WHERE k.field_id = u.id
      UNION ALL SELECT n.field_id FROM app.app_link_names(s.reach, u.id) n) x (id)
     WHERE x.id IS NOT NULL
  )
  SELECT array_agg(f.id) FROM used u JOIN app.base_field f ON f.id = u.id
   WHERE f.base_id = (s.reach).base_id OR f.base_id IN (SELECT app.places_with_permission('project.view'))
$$;

-- { tableId, timeZone, fields, names } of the page or the view in the block: the shown formulas that nothing keeps and
-- all fields that they read, as app.base_formula_fields tells them, and by table the field that names its entries.
-- Null when there are none. Internal.
CREATE FUNCTION app.read_app_formulas(
  of_app uuid, account uuid, grants uuid[], manages boolean, of_page text, of_block text
) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s    CONSTANT app.app_source := app.app_source(of_app, account, grants, manages, of_page, of_block, of_block IS NULL);
  used CONSTANT uuid[] := app.app_formula_fields(s);
BEGIN
  IF s.table_id IS NULL OR s.chart IS NOT NULL OR used IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'tableId', s.table_id,
    'timeZone', (SELECT b.time_zone FROM app.base b WHERE b.id = (s.reach).base_id),
    'fields', (SELECT jsonb_agg(f.field)
                 FROM app.base_formula_fields(ARRAY(
                   SELECT DISTINCT n.table_id FROM app.base_field n WHERE n.id = ANY (used))) f (field)
                WHERE (f.field ->> 'id')::uuid = ANY (used)),
    'names', (SELECT COALESCE(jsonb_object_agg(n.table_id, n.field_id), '{}')
                FROM unnest(used) u (id) CROSS JOIN LATERAL app.app_link_names(s.reach, u.id) n));
END;
$$;

-- What these formulas read of these entries, of which only those count that the page or view shows to the account.
-- Each of needs is a way over links from there, [] for the entries themselves, behind the one that it goes on from:
-- { via, values, links } with fields of the table where it ends. All of them have to be among what the formulas read.
-- The answers name the place of the need, from 0 on: { need, entry } as app.base_formula_values tells it, with most
-- for each need, { need, field, link } as app.base_formula_links does, and at last { options, accounts } with the names
-- of those that the values can name. Without that one the rest counts for nothing: something was asked for that the
-- formulas do not read, or no longer. Internal.
CREATE FUNCTION app.read_app_formula_sources(
  of_app uuid, account uuid, grants uuid[], manages boolean, of_page text, of_block text, entries uuid[], needs jsonb,
  most bigint
) RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s         app.app_source := app.app_source(of_app, account, grants, manages, of_page, of_block, of_block IS NULL);
  used      CONSTANT uuid[] := app.app_formula_fields(s);
  n         record;
  -- By way the table and the entries where it ends.
  reached   jsonb := '{}';
  before    jsonb;
  of_table  uuid;
  ids       uuid[];
  link      uuid;
  accounts  uuid[] := '{}';
BEGIN
  IF s.table_id IS NULL OR s.chart IS NOT NULL OR used IS NULL THEN
    RETURN;
  END IF;
  s.reach.entries := ARRAY(SELECT i.id FROM unnest(entries) i (id)
                            WHERE (s.reach).entries IS NULL OR i.id = ANY ((s.reach).entries));
  FOR n IN
    SELECT p.n::integer - 1 AS place, ARRAY(SELECT jsonb_array_elements_text(p.need -> 'via'))::uuid[] AS via,
           ARRAY(SELECT jsonb_array_elements_text(p.need -> 'values'))::uuid[] AS fields,
           ARRAY(SELECT jsonb_array_elements_text(p.need -> 'links'))::uuid[] AS links
      FROM jsonb_array_elements(needs) WITH ORDINALITY p (need, n) ORDER BY p.n
  LOOP
    link := n.via[cardinality(n.via)];
    IF link IS NULL THEN
      of_table := s.table_id;
      ids := ARRAY(SELECT p.id FROM app.page_of_entries(s.table_id, jsonb_build_object(
                     'filters', s.filters, 'fields', '[]'::jsonb, 'limit', cardinality(entries)), s.reach) p);
    ELSE
      before := reached -> trim_array(n.via, 1)::text;
      of_table := (SELECT e.other_table_id FROM app.base_link_ends((before ->> 'table')::uuid, s.reach) e
                    WHERE e.field_id = link AND e.visible AND e.other_kind = 'entry');
      ids := CASE WHEN of_table IS NULL THEN '{}' ELSE ARRAY(
        SELECT DISTINCT t.id::uuid
          FROM app.links_for_formulas((before ->> 'table')::uuid, link,
                                      ARRAY(SELECT jsonb_array_elements_text(before -> 'ids'))::uuid[], s.reach) l
         CROSS JOIN LATERAL jsonb_array_elements_text(l.targets) t (id)) END;
    END IF;
    IF (n.via || n.fields || n.links <@ used AND (of_table IS NULL OR NOT EXISTS (
          SELECT 1 FROM unnest(n.fields || n.links) f (id)
           WHERE NOT EXISTS (SELECT 1 FROM app.base_field b WHERE b.id = f.id AND b.table_id = of_table)))) IS NOT TRUE THEN
      RETURN;
    END IF;
    reached := reached || jsonb_build_object(n.via::text, jsonb_build_object('table', of_table, 'ids', to_jsonb(ids)));
    CONTINUE WHEN ids = '{}';
    RETURN QUERY SELECT jsonb_build_object('need', n.place, 'entry', to_jsonb(v))
                   FROM app.values_for_formulas(of_table, n.fields, ids, '{}', most) v;
    FOREACH link IN ARRAY n.links LOOP
      RETURN QUERY SELECT jsonb_build_object('need', n.place, 'field', link, 'link', to_jsonb(l))
                     FROM app.links_for_formulas(of_table, link, ids, s.reach) l;
    END LOOP;
    accounts := accounts || ARRAY(
      SELECT DISTINCT a.id::uuid
        FROM app.base_field f
       CROSS JOIN app.base_entry e
       CROSS JOIN LATERAL (SELECT CASE f.type WHEN 'person' THEN e.doc ->> f.id::text
                                              WHEN 'created_by' THEN e.created_by::text ELSE e.updated_by::text END AS id) a
       WHERE f.id = ANY (n.fields) AND f.type IN ('person', 'created_by', 'updated_by') AND e.id = ANY (ids)
         -- What is still to be converted can be anything.
         AND pg_input_is_valid(a.id, 'uuid'));
  END LOOP;
  RETURN NEXT jsonb_build_object(
    'options', (SELECT COALESCE(jsonb_object_agg(o.id, o.name), '{}') FROM app.base_field_option o WHERE o.field_id = ANY (used)),
    'accounts', (SELECT COALESCE(jsonb_object_agg(u.id, u.name), '{}') FROM app.auth_user u WHERE u.id = ANY (accounts)));
END;
$$;
REVOKE EXECUTE ON FUNCTION app.app_link_names(app.base_reach, uuid), app.app_formula_fields(app.app_source),
  app.read_app_formulas(uuid, uuid, uuid[], boolean, text, text),
  app.read_app_formula_sources(uuid, uuid, uuid[], boolean, text, text, uuid[], jsonb, bigint) FROM PUBLIC;

CREATE FUNCTION app.app_formulas(of_app uuid, of_page text, of_block text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.read_app_formulas(x.app_id, x.account_id, x.grants, x.manages, of_page, of_block) FROM app.app_access(of_app) x
$$;
CREATE FUNCTION app.app_formula_sources(
  of_app uuid, of_page text, of_block text, entries uuid[], needs jsonb, most bigint
) RETURNS SETOF jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r.found FROM app.app_access(of_app) x
   CROSS JOIN LATERAL app.read_app_formula_sources(
     x.app_id, x.account_id, x.grants, x.manages, of_page, of_block, entries, needs, most) r (found)
$$;
