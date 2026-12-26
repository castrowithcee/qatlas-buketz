-- As before, but looks up both ends of the link fields once for all entries. The planner takes that for cheap
-- and would repeat it for each of them.
CREATE OR REPLACE FUNCTION app.base_entry_links(t uuid, entries uuid[], fields uuid[], names integer)
  RETURNS TABLE (entry_id uuid, field_id uuid, targets jsonb, named jsonb, hidden integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
  WITH ends AS MATERIALIZED (
    SELECT bt.workspace_id, e.*
      FROM app.base_table bt CROSS JOIN LATERAL app.base_link_ends(bt.id) e
     WHERE bt.id = t AND app.has_place_permission(bt.base_id, 'project.view')
       AND (fields IS NULL OR e.field_id = ANY (fields))
  )
  SELECT b.id, e.field_id, COALESCE(o.targets, '[]'), COALESCE(n.named, '[]'),
         CASE WHEN e.visible THEN 0 ELSE o.total END
    FROM ends e
   CROSS JOIN LATERAL (
     SELECT f.id, f.type FROM app.base_field f
      WHERE f.table_id = e.other_table_id ORDER BY f.position, f.id LIMIT 1) first
    JOIN app.base_entry b ON b.id = ANY (entries) AND b.table_id = t
   CROSS JOIN LATERAL (
     SELECT count(*)::integer AS total, jsonb_agg(l.id ORDER BY l.place, l.id) FILTER (WHERE e.visible) AS targets
       FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) l) o
   CROSS JOIN LATERAL (
     SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', app.base_entry_name(first.id, first.type, x.doc))
                      ORDER BY l.place, l.id) AS named
       FROM (SELECT * FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) i
              WHERE e.visible ORDER BY i.place, i.id LIMIT names) l
       JOIN app.base_entry x ON x.id = l.id) n
   WHERE o.total > 0
  UNION ALL
  SELECT o.entry_id, e.field_id, COALESCE(o.targets, '[]'), COALESCE(o.named, '[]'), o.hidden
    FROM ends e
   CROSS JOIN LATERAL (
     SELECT x.entry_id, jsonb_agg(x.id ORDER BY x.n) FILTER (WHERE x.visible) AS targets,
            jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.n)
              FILTER (WHERE x.visible AND x.n <= names) AS named,
            count(*) FILTER (WHERE NOT x.visible)::integer AS hidden
       FROM (SELECT l.entry_id, g.id, g.name, g.visible,
                    row_number() OVER (PARTITION BY l.entry_id, g.visible ORDER BY l.position, g.id) AS n
               FROM app.base_entry_link l
               JOIN app.base_link_targets(e.workspace_id, e.other_kind, ARRAY(
                      SELECT i.target_id FROM app.base_entry_link i
                       WHERE i.entry_id = ANY (entries) AND i.field_id = e.link_id)) g ON g.id = l.target_id
              WHERE l.entry_id = ANY (entries) AND l.field_id = e.link_id) x
      GROUP BY x.entry_id) o
   WHERE e.other_kind <> 'entry'
$$;
