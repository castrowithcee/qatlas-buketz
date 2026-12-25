-- An app groups times by the days of its base, so an open app also tells where these begin.
CREATE OR REPLACE FUNCTION app.open_app(of_app uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', a.id, 'workspaceId', a.workspace_id, 'name', a.name, 'icon', a.icon, 'color', a.color,
                            'canEdit', x.level = 'edit', 'timeZone', app.zone_or_default(b.time_zone))
         || s.shown || jsonb_build_object('fields', app.app_field_looks(a.base_id, s.shown -> 'fields'))
    FROM app.app_access(of_app) x
    JOIN app.base_app a ON a.id = x.app_id
    JOIN app.base b ON b.id = a.base_id
   CROSS JOIN LATERAL (SELECT app.shown_app(x.app_id, x.grants, x.manages, x.level = 'edit') AS shown) s
   WHERE s.shown IS NOT NULL
$$;
