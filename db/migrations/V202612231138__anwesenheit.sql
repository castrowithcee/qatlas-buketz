-- What the service collab needs to show who is on a page (src/collab).

-- As before, and also whether the account may see the history: only then it gets names.
DROP FUNCTION app.live_access(uuid[], uuid[], uuid[]);
CREATE FUNCTION app.live_access(sessions uuid[], accounts uuid[], pages uuid[])
  RETURNS TABLE (signed_in boolean, workspace_id uuid, may_view boolean, may_edit boolean, may_history boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_session s JOIN app.auth_user u ON u.id = s.user_id
                  WHERE s.id = c.session AND s.user_id = c.account AND s.expires_at > now()
                    AND u.locked_at IS NULL),
         p.workspace_id,
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.view') a WHERE a.place_id = p.place_id),
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.edit') a WHERE a.place_id = p.place_id),
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.history') a WHERE a.place_id = p.place_id)
    FROM unnest(sessions, accounts, pages) WITH ORDINALITY AS c (session, account, page, n)
    LEFT JOIN app.page p ON p.id = c.page AND p.deleted_at IS NULL
   ORDER BY c.n
$$;

-- What each token has changed in some revisions of a page, with its name and that of its account.
-- Definer: only its own account sees the name of a token, and the changes before a checkpoint are
-- hidden from who only reads. The service decides who gets the names.
CREATE FUNCTION app.live_agent_changes(page uuid, after integer, up_to integer)
  RETURNS TABLE (blocks text[], token_name text, account_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT array_agg(DISTINCT b.id), t.name, u.name
    FROM app.page_change c
   CROSS JOIN LATERAL unnest(c.blocks) AS b (id)
    JOIN app.api_token t ON t.id = c.created_by_token
    LEFT JOIN app.auth_user u ON u.id = c.created_by
   WHERE c.page_id = page AND c.revision > after AND c.revision <= up_to
   GROUP BY c.created_by_token, t.name, u.name
$$;
