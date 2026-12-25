-- Whether everybody who sees a page also sees what lies in the place `source` and is shown on it. With
-- `opened` the page itself opens it to whoever has a share and to the public, as it does with the files of
-- its own place. For who may edit the page and sees the source, null for everybody else.
--   all       everybody does
--   some      somebody does not
--   personal  it is in a personal area, and nobody but who asks does
-- Shares and members may be hidden from who asks: neither a name nor a number is told.
CREATE FUNCTION app.embedding_reach(page uuid, source uuid, opened boolean) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE shown AS MATERIALIZED (
    SELECT p.id, p.place_id FROM app.page p
     WHERE p.id = page AND p.deleted_at IS NULL
       AND app.has_place_permission(p.place_id, 'project.edit') AND app.has_place_permission(source, 'project.view')
  ), above (id, parent_id) AS (
    SELECT p.id, p.parent_id FROM shown s JOIN app.page p ON p.id = s.id
    UNION
    SELECT p.id, p.parent_id FROM above a JOIN app.page p ON p.id = a.parent_id WHERE p.deleted_at IS NULL
  ), invited AS (
    SELECT s.user_id, s.group_id FROM above a JOIN app.page_share s ON s.page_id = a.id
     WHERE s.page_id = page OR s.subpages
  ), reader (id) AS (
    SELECT m.id FROM shown s CROSS JOIN LATERAL app.accounts_with_permission(s.place_id, 'project.view') AS m (id)
    UNION
    SELECT i.user_id FROM invited i WHERE i.user_id IS NOT NULL
    UNION
    SELECT gm.user_id FROM invited i JOIN app.account_group_member gm ON gm.group_id = i.group_id
  ), seer (id) AS MATERIALIZED (
    SELECT m.id FROM shown s CROSS JOIN LATERAL app.accounts_with_permission(source, 'project.view') AS m (id)
  )
  SELECT CASE
           WHEN opened AND s.place_id = source THEN 'all'
           WHEN NOT EXISTS (SELECT r.id FROM reader r EXCEPT SELECT e.id FROM seer e)
            AND NOT EXISTS (
              SELECT 1 FROM app.public_share o
                JOIN app.workspace_setting w ON w.workspace_id = o.workspace_id AND w.public_shares
               WHERE o.place_id = s.place_id AND app.is_page_published(o.place_id, o.page_id, s.id)) THEN 'all'
           WHEN app.private_area(source) IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM reader r JOIN seer e ON e.id = r.id WHERE r.id <> app.acting_account()) THEN 'personal'
           ELSE 'some' END
    FROM shown s
$$;
REVOKE EXECUTE ON FUNCTION app.embedding_reach(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.embedding_reach(uuid, uuid, boolean) TO buketz_app;
