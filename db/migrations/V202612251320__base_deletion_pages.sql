-- What deleting a base, or only a table of it, ends on pages: which of them show it, also those that the acting
-- account does not see, and how many public grants are over then. Pages in personal areas are left out, also from
-- the number. No row for who may not manage the base.
CREATE FUNCTION app.base_deletion_pages(base uuid, of_table uuid)
  RETURNS TABLE (pages uuid[], public_count integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH view AS (
    SELECT v.id::text AS id, v.table_id, v.shared FROM app.base_view v JOIN app.base_table t ON t.id = v.table_id
     WHERE t.base_id = $1
    UNION ALL
    SELECT v.id::text, v.table_id, true FROM app.base_page_view v JOIN app.base_table t ON t.id = v.table_id
     WHERE t.base_id = $1
  )
  SELECT ARRAY(
           SELECT p.id FROM app.page_base_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
            WHERE u.base_id = $1 AND NOT app.is_private_place(p.place_id) AND NOT app.is_place_trashed(p.place_id)
              AND (of_table IS NULL OR EXISTS (
                SELECT 1 FROM app.page_content c CROSS JOIN LATERAL app.bases_on_page(c.content) b
                  LEFT JOIN view v ON v.id = b.view
                 WHERE c.page_id = p.id AND b.base = $1::text
                   AND (v.table_id = of_table
                     -- Without a view, or for all who do not see it, a block shows the first table.
                     OR v.shared IS NOT TRUE AND of_table = (
                       SELECT t.id FROM app.base_table t WHERE t.base_id = $1 ORDER BY t.position, t.id LIMIT 1))))),
         (SELECT count(*)::integer FROM app.public_base g
           WHERE g.base_id = $1 AND (of_table IS NULL OR g.table_id = of_table) AND app.is_public_base_valid(g))
   WHERE app.has_place_permission($1, 'project.manage')
     AND (of_table IS NULL OR EXISTS (SELECT 1 FROM app.base_table t WHERE t.id = of_table AND t.base_id = $1))
$$;
