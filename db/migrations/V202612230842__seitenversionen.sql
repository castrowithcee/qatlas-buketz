-- Versions of a page hold its blocks with title and type, why they were made and everybody who
-- contributed since the version before. Versions from before there were blocks keep their Markdown.
--
-- The numbers of the versions count on their own from here on: a version of the content does not
-- change app.page.version, which counts the changes of title and type. Each of those still adds an
-- entry with reason 'change'. Without content it only tells who changed the title and when, and
-- the next version of the content names that person too.

ALTER TABLE app.page
  DROP CONSTRAINT page_id_version_fkey,
  -- Number of the entry that brought the current title and type, and its time, which also those
  -- see who may not see the history.
  ADD COLUMN title_version integer     NOT NULL DEFAULT 1,
  ADD COLUMN titled_at     timestamptz NOT NULL DEFAULT now();
UPDATE app.page p SET title_version = v.number, titled_at = v.created_at
  FROM app.page_version v WHERE v.page_id = p.id AND v.number = p.version;
-- Deferred like the one before, because each of the two rows refers to the other.
ALTER TABLE app.page ADD CONSTRAINT page_title_version_fkey FOREIGN KEY (id, title_version)
  REFERENCES app.page_version (page_id, number) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE app.page_version
  ADD COLUMN reason   text NOT NULL DEFAULT 'change' CHECK (reason IN (
    'change', 'automatic', 'requested', 'before_agent', 'agent', 'before_restore', 'before_conversion')),
  ADD COLUMN name     text,
  -- Of the content that it holds.
  ADD COLUMN revision integer CHECK (revision >= 0),
  ADD COLUMN format   integer CHECK (format > 0),
  ADD COLUMN blocks   jsonb,
  ADD CONSTRAINT page_version_content_check CHECK (
    CASE WHEN reason = 'change' THEN num_nonnulls(revision, format, blocks) = 0
         ELSE num_nulls(revision, format, blocks) = 0 AND content IS NULL END),
  ADD CONSTRAINT page_version_named_check CHECK (
    CASE WHEN reason = 'requested' THEN name IS NOT NULL AND btrim(name) <> '' ELSE name IS NULL END);

CREATE TABLE app.page_version_actor (
  page_id      uuid    NOT NULL,
  workspace_id uuid    NOT NULL,
  number       integer NOT NULL,
  -- In the order of their first change.
  position     integer NOT NULL,
  account_id   uuid    REFERENCES app.auth_user (id) ON DELETE SET NULL,
  token_id     uuid    REFERENCES app.api_token (id) ON DELETE SET NULL,
  token_name   text,
  PRIMARY KEY (page_id, number, position),
  FOREIGN KEY (page_id, number) REFERENCES app.page_version (page_id, number) ON DELETE CASCADE,
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX page_version_actor_account_id_idx ON app.page_version_actor (account_id);
CREATE INDEX page_version_actor_token_id_idx ON app.page_version_actor (token_id);
INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id, token_id, token_name)
SELECT v.page_id, v.workspace_id, v.number, 1, v.created_by, v.created_by_token, t.name
  FROM app.page_version v LEFT JOIN app.api_token t ON t.id = v.created_by_token
 WHERE v.created_by IS NOT NULL;

-- app.delete_account renames the tokens of the account. The copy of the name here follows.
CREATE FUNCTION app.rename_page_version_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.page_version_actor SET token_name = NEW.name WHERE token_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_page_version_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION app.rename_page_version_token();

-- An entry for a new title or type is the one the page refers to, and names who made it. Definer:
-- nobody has the right to write actors, and only its own account sees the name of a token.
CREATE FUNCTION app.follow_page_title() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.page SET title_version = NEW.number, titled_at = NEW.created_at WHERE id = NEW.page_id;
  INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id, token_id, token_name)
  SELECT NEW.page_id, NEW.workspace_id, NEW.number, 1, NEW.created_by, NEW.created_by_token,
         (SELECT t.name FROM app.api_token t WHERE t.id = NEW.created_by_token)
   WHERE NEW.created_by IS NOT NULL;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_version_title AFTER INSERT ON app.page_version
  FOR EACH ROW WHEN (NEW.reason = 'change') EXECUTE FUNCTION app.follow_page_title();

-- The next number of a version. A lock on the row of the page has to keep others from taking the
-- same one. Definer: the policy hides the numbers from who may edit but not see the history.
CREATE FUNCTION app.next_page_version(page uuid) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(max(v.number), 0) + 1 FROM app.page_version v WHERE v.page_id = page
$$;

-- Adds a version with the blocks of the revision `saved` and what belongs to it: everybody whose
-- changes no version had yet, and the revision up to which the log is covered. Returns its number,
-- or null when there is nothing to save. The caller holds the row of the page, for the number.
--
-- Without `saved` and `saved_blocks` it is the current revision with the blocks that the last version
-- or app.page_content holds of it. When neither does, nothing is saved.
--
-- Definer and the only way to such a version, so that nobody makes up its actors. It needs the
-- right to edit, but not the one to see the history.
CREATE FUNCTION app.save_page_version(page uuid, saved integer, saved_blocks jsonb, why text, label text)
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
   WHERE p.id = page AND p.deleted_at IS NULL AND app.has_place_permission(p.place_id, 'project.edit')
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
  -- The worker saves in the name of the last writer, who did not ask for it.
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

ALTER TABLE app.page_version_actor ENABLE ROW LEVEL SECURITY;

-- Every version is history. The one exception is a page that still has its content as Markdown: the
-- current entry is that content, which everybody reads who sees the page.
ALTER POLICY page_version_select ON app.page_version
  USING (
    EXISTS (SELECT 1 FROM app.page p
             WHERE p.id = page_version.page_id
               AND p.place_id IN (SELECT app.places_with_permission('project.history')))
    OR EXISTS (SELECT 1 FROM app.page p JOIN app.page_head h ON h.page_id = p.id
                WHERE p.id = page_version.page_id AND p.title_version = page_version.number
                  AND h.state_revision IS NULL)
  );
ALTER POLICY page_version_insert ON app.page_version
  WITH CHECK (
    reason = 'change'
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND EXISTS (SELECT 1 FROM app.page p
                 WHERE p.id = page_version.page_id AND app.has_place_permission(p.place_id, 'project.edit'))
  );
-- No policy for writing: only the functions above do.
CREATE POLICY page_version_actor_select ON app.page_version_actor FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.page p
                  WHERE p.id = page_version_actor.page_id
                    AND p.place_id IN (SELECT app.places_with_permission('project.history'))));

-- As before, with the entry of the title found by its own number.
CREATE OR REPLACE FUNCTION app.search_source_page(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, type_id uuid, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, p.workspace_id, ARRAY[p.place_id], NULL, NULL::uuid, p.title, coalesce(t.body, ''),
         last.created_by, (SELECT a.name FROM app.api_token a WHERE a.id = last.created_by_token),
         false, last.created_at, NULL::uuid, '{}'::uuid[], false,
         p.type_id, coalesce(t.starts, '{}'), coalesce(t.headings, '{}')
    FROM app.page p
    LEFT JOIN app.page_content c ON c.page_id = p.id
    LEFT JOIN LATERAL app.search_page_text(c.content) t ON true
   CROSS JOIN LATERAL (
     SELECT x.created_at, x.created_by, x.created_by_token FROM (
       (SELECT 1 AS n, g.created_at, g.created_by, g.created_by_token FROM app.page_change g
         WHERE g.page_id = p.id AND g.revision <= c.revision ORDER BY g.revision DESC LIMIT 1)
       UNION ALL
       SELECT 2, v.created_at, v.created_by, v.created_by_token FROM app.page_version v
        WHERE v.page_id = p.id AND v.number = p.title_version
       UNION ALL
       -- A new page is there a moment before its first version.
       SELECT 3, p.created_at, p.created_by, p.created_by_token) x
     ORDER BY x.created_at DESC, x.n LIMIT 1) last
   -- The trash holds the pages below a deleted one as well.
   WHERE p.deleted_at IS NULL AND (ids IS NULL OR p.id = ANY (ids))
$$;

-- What was changed before there were such versions gets one as well.
INSERT INTO app.job (type, key, payload, max_attempts)
SELECT 'page_version', h.page_id::text,
       jsonb_build_object('pageId', h.page_id, 'accountId', c.created_by, 'tokenId', c.created_by_token), 2147483647
  FROM app.page_head h JOIN app.page_change c ON c.page_id = h.page_id AND c.revision = h.revision
 WHERE c.created_by IS NOT NULL;
