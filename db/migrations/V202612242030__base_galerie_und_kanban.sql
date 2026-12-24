-- A saved view of the entries of a table can also be a gallery or a board.
ALTER TABLE app.base_view DROP CONSTRAINT base_view_presentation_check;
ALTER TABLE app.base_view ADD CONSTRAINT base_view_presentation_check
  CHECK (presentation IN ('table', 'list', 'gallery', 'board'));

-- As before, with how each view is shown, because a board needs its group.
DROP FUNCTION app.base_views_naming(uuid, uuid[]);
CREATE FUNCTION app.base_views_naming(t uuid, fields uuid[])
  RETURNS TABLE (id uuid, table_id uuid, options jsonb, presentation text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT v.id, v.table_id, v.options, v.presentation
    FROM app.base_table own
    JOIN app.base_table x ON x.workspace_id = own.workspace_id AND app.has_place_permission(x.base_id, 'project.view')
    JOIN app.base_view v ON v.table_id = x.id
   WHERE own.id = t AND app.has_place_permission(own.base_id, 'project.manage')
     AND x.id IN (SELECT f.table_id FROM app.base_field f WHERE f.id = ANY (fields))
     AND EXISTS (SELECT 1 FROM unnest(fields) n (id) WHERE strpos(v.options::text, n.id::text) > 0)
   ORDER BY v.table_id, v.position, v.id
$$;
