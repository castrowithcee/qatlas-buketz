-- Editing a page through a share: the connections to open pages, and what the worker does after a
-- change. What a share opens for writing is in V202612240931.

-- As before, also for shares. Only one that lets the account edit opens the document: it holds more
-- than whoever only reads the page through a share may get. Without a right in the place the
-- connection therefore ends with the right to edit. A share never opens the history.
CREATE OR REPLACE FUNCTION app.live_access(sessions uuid[], accounts uuid[], pages uuid[])
  RETURNS TABLE (signed_in boolean, workspace_id uuid, may_view boolean, may_edit boolean, may_history boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_session s JOIN app.auth_user u ON u.id = s.user_id
                  WHERE s.id = c.session AND s.user_id = c.account AND s.expires_at > now()
                    AND u.locked_at IS NULL),
         p.workspace_id,
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.view') a WHERE a.place_id = p.place_id)
           OR shared.may_edit,
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.edit') a WHERE a.place_id = p.place_id)
           OR shared.may_edit,
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.history') a WHERE a.place_id = p.place_id)
    FROM unnest(sessions, accounts, pages) WITH ORDINALITY AS c (session, account, page, n)
    LEFT JOIN app.page p ON p.id = c.page AND p.deleted_at IS NULL
   CROSS JOIN LATERAL (
     SELECT EXISTS (SELECT 1 FROM app.account_shared_pages(c.account, 'project.edit') s
                     WHERE s.page_id = p.id) AS may_edit) shared
   ORDER BY c.n
$$;

-- What the worker does with the content of a page after a change it does for the page and not for who
-- wrote last: that right may have ended, and what others see must follow all the same. It sees the one
-- page that buketz.followed_page names. The policies of the log and the checkpoints follow app.page.
CREATE FUNCTION app.followed_page() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NULLIF(current_setting('buketz.followed_page', true), '')::uuid WHERE app.acting_account() IS NULL
$$;
CREATE POLICY page_followed_select ON app.page FOR SELECT
  USING (deleted_at IS NULL AND id = (SELECT app.followed_page()));
CREATE POLICY page_content_followed_insert ON app.page_content FOR INSERT
  WITH CHECK (page_id = (SELECT app.followed_page()));
CREATE POLICY page_content_followed_update ON app.page_content FOR UPDATE
  USING (page_id = (SELECT app.followed_page()))
  WITH CHECK (page_id = (SELECT app.followed_page()));

-- As before, also for the worker without an account.
CREATE OR REPLACE FUNCTION app.save_page_version(page uuid, saved integer, saved_blocks jsonb, why text, label text)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
  -- Both of one length, one entry per actor.
  accounts uuid[];
  tokens uuid[];
  added integer;
  -- What is saved.
  found_revision integer;
  found_blocks jsonb := saved_blocks;
BEGIN
  -- The lock of the head orders the changes of the content.
  SELECT p.workspace_id, p.title, p.type_id, h.revision, COALESCE(h.covered_revision, 0) AS covered INTO found_page
    FROM app.page p JOIN app.page_head h ON h.page_id = p.id
   WHERE p.id = page AND p.deleted_at IS NULL
     AND (app.may_write_page(p.id, p.place_id) OR (app.acting_account() IS NULL AND why = 'automatic'))
     FOR UPDATE OF h;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the page cannot be edited' USING ERRCODE = 'insufficient_privilege';
  END IF;
  found_revision := COALESCE(saved, found_page.revision);

  -- The changes of the content, and those of title and type since the last version with content.
  SELECT array_agg(o.account ORDER BY o.at, o.account, o.token), array_agg(o.token ORDER BY o.at, o.account, o.token)
    INTO accounts, tokens
    FROM (
      SELECT x.account, x.token, min(x.at) AS at FROM (
        SELECT c.created_by AS account, c.created_by_token AS token, c.created_at AS at
          FROM app.page_change c
         WHERE c.page_id = page AND c.revision > found_page.covered AND c.revision <= found_revision
        UNION ALL
        SELECT v.created_by, v.created_by_token, v.created_at
          FROM app.page_version v
         WHERE v.page_id = page AND v.number > COALESCE((
                 SELECT max(l.number) FROM app.page_version l
                  WHERE l.page_id = page AND (l.content IS NOT NULL OR l.blocks IS NOT NULL)), 0)
      ) x GROUP BY x.account, x.token
    ) o;
  -- Whoever asks for a version gets one. Otherwise only what is new counts, and an older revision
  -- never comes after a newer one.
  IF why <> 'requested' AND (accounts IS NULL OR found_revision < found_page.covered) THEN
    RETURN NULL;
  END IF;
  -- What the agent itself has changed before belongs to its own version.
  IF why = 'before_agent' AND NOT EXISTS (
    SELECT 1 FROM unnest(accounts, tokens) o (account, token)
     WHERE (o.account, o.token) IS DISTINCT FROM (app.acting_account(), app.acting_token())
  ) THEN
    RETURN NULL;
  END IF;

  IF found_blocks IS NULL THEN
    SELECT v.blocks INTO found_blocks FROM app.page_version v
     WHERE v.page_id = page AND v.revision = found_revision ORDER BY v.number DESC LIMIT 1;
  END IF;
  IF found_blocks IS NULL THEN
    SELECT c.content INTO found_blocks FROM app.page_content c
     WHERE c.page_id = page AND c.revision = found_revision;
  END IF;
  IF found_blocks IS NULL THEN
    RETURN NULL;
  END IF;

  added := app.next_page_version(page);
  -- Nobody asked for the one that the worker saves.
  INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, reason, name, revision,
                                format, blocks, created_by, created_by_token, created_at)
  VALUES (page, found_page.workspace_id, added, found_page.title, found_page.type_id, why, label, found_revision,
          (found_blocks->>'formatVersion')::integer, found_blocks,
          CASE WHEN why <> 'automatic' THEN app.acting_account() END,
          CASE WHEN why <> 'automatic' THEN app.acting_token() END, clock_timestamp());
  INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id, token_id, token_name)
  SELECT page, found_page.workspace_id, added, o.position, o.account, o.token,
         (SELECT t.name FROM app.api_token t WHERE t.id = o.token)
    FROM unnest(accounts, tokens) WITH ORDINALITY o (account, token, position)
   WHERE o.account IS NOT NULL;
  UPDATE app.page_head h SET covered_revision = GREATEST(found_page.covered, found_revision) WHERE h.page_id = page;
  RETURN added;
END;
$$;
