-- What a chart in an app draws, of the entries that its block shows to whoever uses the app.

-- { count, amount, isCount, group, second, cells } as app.chart_of_entries tells them, with the values as in
-- app.summarize_app_view, amount as what is drawn of all entries and isCount when that is their number. Nothing in it
-- tells of what is held back, and nothing leads to the entries. The rest as in app.read_app_entries. Internal.
CREATE FUNCTION app.draw_app_chart(
  of_app uuid, account uuid, grants uuid[], manages boolean, of_page text, of_block text, request jsonb
) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- As MAX_CHART_GROUPS and MAX_CHART_COLORS in src/lib/bases/rules.ts.
  MAX_GROUPS CONSTANT integer := 50;
  MAX_COLORS CONSTANT integer := 8;
  s       CONSTANT app.app_source := app.app_source(of_app, account, grants, manages, of_page, of_block, false);
  measure CONSTANT text := s.chart #>> '{value,summary}';
  drawn   CONSTANT text := s.chart #>> '{value,fieldId}';
  refused jsonb;
  filters jsonb;
  result  jsonb;
BEGIN
  IF s.chart IS NULL THEN
    RETURN NULL;
  END IF;
  refused := app.app_refusal(s, request - 'sort');
  IF refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', refused);
  END IF;
  filters := app.app_filters(s, account, request);
  result := CASE WHEN filters IS NULL THEN '{"count": 0}' ELSE app.chart_of_entries(
    s.table_id, jsonb_build_object('filters', filters, 'measure', measure, 'fields',
                                   CASE WHEN drawn IS NULL THEN '[]' ELSE jsonb_build_array(drawn) END)
      || (SELECT COALESCE(jsonb_object_agg(g.name, jsonb_build_object(
                   'field', g.by -> 'fieldId', 'interval', g.by -> 'interval', 'most', g.most,
                   'direction', CASE WHEN (g.by -> 'descending')::boolean THEN 'desc' ELSE 'asc' END)), '{}')
            FROM (VALUES
              ('group', s.options -> 'group', CASE s.chart ->> 'kind' WHEN 'ring' THEN MAX_COLORS ELSE MAX_GROUPS END),
              ('second', NULLIF(s.chart -> 'secondGroup', 'null'), MAX_COLORS)) g (name, by, most)
           WHERE g.by IS NOT NULL), s.reach) END;
  RETURN jsonb_build_object(
    'count', result -> 'count',
    'amount', CASE measure WHEN 'count' THEN result -> 'count' ELSE result #> ARRAY['summary', drawn, measure] END,
    'isCount', measure = 'count', 'cells', result -> 'cells')
    || (SELECT jsonb_object_agg(g.name, (
                 SELECT jsonb_agg(p.part - '{value,name}'::text[] || CASE WHEN p.part ? 'combined' THEN '{}'
                                    ELSE jsonb_build_object('value', app.app_group_value(p.part, s.fields -> g.field)) END
                                  ORDER BY p.n)
                   FROM jsonb_array_elements(NULLIF(result -> g.name, 'null')) WITH ORDINALITY p (part, n)))
          FROM (VALUES ('group', s.options #>> '{group,fieldId}'),
                       ('second', s.chart #>> '{secondGroup,fieldId}')) g (name, field));
END;
$$;
REVOKE EXECUTE ON FUNCTION app.draw_app_chart(uuid, uuid, uuid[], boolean, text, text, jsonb) FROM PUBLIC;

CREATE FUNCTION app.app_view_chart(of_app uuid, of_page text, of_block text, request jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.draw_app_chart(x.app_id, x.account_id, x.grants, x.manages, of_page, of_block, request)
    FROM app.app_access(of_app) x
$$;
