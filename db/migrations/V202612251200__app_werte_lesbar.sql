-- An app shows numbers, dates and what formulas come to as the base does, so an open app also tells how the values of a
-- field read.

-- The fields that an open app tells, each with valueType for a lookup and a formula: the type that its values read as,
-- missing where the account learns nothing of it, and with format for numbers that are no plain ones. Internal.
CREATE FUNCTION app.app_field_looks(of_base uuid, shown jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH known AS MATERIALIZED (
    SELECT f.key AS id, f.value AS field
      FROM jsonb_each(app.app_tables(of_base, ARRAY(
             SELECT DISTINCT b.table_id FROM app.base_field b
              WHERE b.base_id = of_base AND b.id::text IN (SELECT jsonb_object_keys(shown))))) t
     CROSS JOIN LATERAL jsonb_each(t.value) f
     WHERE shown ? f.key
  )
  SELECT COALESCE(jsonb_object_agg(s.key, s.value || jsonb_strip_nulls(jsonb_build_object(
           'valueType', CASE WHEN s.value ->> 'type' IN ('lookup', 'formula') THEN r.type END,
           'format', CASE WHEN r.type = 'number' AND r.format ->> 'kind' IN ('currency', 'percent') THEN r.format END))), '{}')
    FROM jsonb_each(shown) s
    LEFT JOIN known k ON k.id = s.key
    -- What a lookup reads, else the field itself.
    LEFT JOIN app.base_field o ON o.id = (k.field ->> 'options')::uuid
    LEFT JOIN app.base_formula m ON m.field_id = o.id
   CROSS JOIN LATERAL (
     SELECT COALESCE(k.field ->> 'compared', CASE WHEN (k.field -> 'live')::boolean
                       THEN app.base_formula_type(COALESCE(m.result -> 'of', m.result)) END) AS type,
            CASE WHEN o.number_format IS NOT NULL
                   THEN jsonb_strip_nulls(jsonb_build_object('kind', o.number_format, 'currency', o.currency))
                 ELSE COALESCE(m.result -> 'of', m.result) -> 'format' END AS format) r
$$;
REVOKE EXECUTE ON FUNCTION app.app_field_looks(uuid, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.open_app(of_app uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', a.id, 'workspaceId', a.workspace_id, 'name', a.name, 'icon', a.icon, 'color', a.color,
                            'canEdit', x.level = 'edit')
         || s.shown || jsonb_build_object('fields', app.app_field_looks(a.base_id, s.shown -> 'fields'))
    FROM app.app_access(of_app) x
    JOIN app.base_app a ON a.id = x.app_id
   CROSS JOIN LATERAL (SELECT app.shown_app(x.app_id, x.grants, x.manages, x.level = 'edit') AS shown) s
   WHERE s.shown IS NOT NULL
$$;
