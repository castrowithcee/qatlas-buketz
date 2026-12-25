-- The history of a page stays with who may see it where the page was. When somebody moves a page without
-- the right to see the history of its place, what happened up to then keeps following the rights of that
-- place, wherever the page goes from there. What happens later follows the place the page is in.

-- Every time a page left a place. No policy: only the functions below read it, so nobody learns from it
-- where a page was. The row outlives the place, and one without a place gives nobody the right.
CREATE TABLE app.page_departure (
  page_id      uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  -- After everything that happened to the page before it.
  left_at      timestamptz NOT NULL,
  place_id     uuid,
  -- Whether whoever moved the page could not see the history of the place.
  guarded      boolean     NOT NULL,
  PRIMARY KEY (page_id, left_at),
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (place_id, workspace_id) REFERENCES app.place (id, workspace_id) ON DELETE SET NULL (place_id)
);
CREATE INDEX page_departure_place_id_idx ON app.page_departure (place_id);
CREATE INDEX page_departure_guarded_idx ON app.page_departure (workspace_id) WHERE guarded;
ALTER TABLE app.page_departure ENABLE ROW LEVEL SECURITY;

-- A version can be saved long after the changes it holds. Null where the entry is as old as its row, and
-- for the actors of versions from before this column, which are older than any departure.
ALTER TABLE app.page_version ADD COLUMN last_change_at timestamptz;
ALTER TABLE app.page_version_actor ADD COLUMN last_change_at timestamptz;
-- Like the changes of the content: the beginning of a transaction can lie before a departure.
ALTER TABLE app.page_version ALTER COLUMN created_at SET DEFAULT clock_timestamp();

-- On the table, so that no way to another place can leave it out. Definer: nobody may write departures.
CREATE FUNCTION app.record_page_departure() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.page_departure (page_id, workspace_id, left_at, place_id, guarded)
  VALUES (OLD.id, OLD.workspace_id,
          -- The clock may have been set back since the last entry.
          GREATEST(clock_timestamp(), interval '1 microsecond' + GREATEST(OLD.titled_at,
            (SELECT max(d.left_at) FROM app.page_departure d WHERE d.page_id = OLD.id),
            (SELECT v.created_at FROM app.page_version v WHERE v.page_id = OLD.id ORDER BY v.number DESC LIMIT 1),
            (SELECT c.created_at FROM app.page_change c WHERE c.page_id = OLD.id ORDER BY c.revision DESC LIMIT 1))),
          OLD.place_id, app.has_place_permission(OLD.place_id, 'project.history') IS NOT TRUE);
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_departure AFTER UPDATE OF place_id ON app.page
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.record_page_departure();

-- Whether nothing keeps from the acting account who did something to the page at that time, and when.
-- Everything that tells of the past of a page asks this, beside the right to the history of the place
-- the page is in. It needs that right in each place that somebody took the page from without having it.
-- Back in a place where the page was with this past, only what applied there then counts again.
CREATE FUNCTION app.sees_page_past(page uuid, at timestamptz) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- An unknown time is one of long ago.
  since CONSTANT timestamptz := COALESCE(at, '-infinity');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.page_departure d WHERE d.page_id = page AND d.guarded AND d.left_at > since) THEN
    RETURN true;
  END IF;
  RETURN NOT EXISTS (
    SELECT 1 FROM app.page_departure d
     WHERE d.page_id = page AND d.guarded AND d.left_at > since
       AND d.left_at < COALESCE((
         SELECT min(o.left_at) FROM app.page_departure o JOIN app.page p ON p.id = o.page_id AND p.place_id = o.place_id
          WHERE o.page_id = page AND o.left_at > since), 'infinity')
       AND app.has_place_permission(d.place_id, 'project.history') IS NOT TRUE);
END;
$$;

-- Whether some entry of the history is kept from the acting account by that. Neither which nor how many.
CREATE FUNCTION app.hides_page_past(page uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.page_departure d
                  WHERE d.page_id = page AND d.guarded
                    AND app.has_place_permission(d.place_id, 'project.history') IS NOT TRUE)
     AND EXISTS (SELECT 1 FROM app.page_version v
                  WHERE v.page_id = page AND NOT app.sees_page_past(page, COALESCE(v.last_change_at, v.created_at)))
$$;

-- The number of the entry before another one, null for the first. Definer: also one that is hidden, so
-- that nobody takes another entry for the one before.
CREATE FUNCTION app.page_entry_before(page uuid, entry integer) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT max(v.number) FROM app.page_version v WHERE v.page_id = page AND v.number < entry $$;

-- The exception stays: the current text of a page that still is Markdown is no history.
ALTER POLICY page_version_select ON app.page_version
  USING (
    (EXISTS (SELECT 1 FROM app.page p
              WHERE p.id = page_version.page_id
                AND p.place_id IN (SELECT app.places_with_permission('project.history')))
     AND app.sees_page_past(page_version.page_id, COALESCE(page_version.last_change_at, page_version.created_at)))
    OR EXISTS (SELECT 1 FROM app.page p JOIN app.page_head h ON h.page_id = p.id
                WHERE p.id = page_version.page_id AND p.title_version = page_version.number
                  AND h.state_revision IS NULL)
  );
-- A version can hold what some did before the page came and others after it.
ALTER POLICY page_version_actor_select ON app.page_version_actor
  USING (
    EXISTS (SELECT 1 FROM app.page p
             WHERE p.id = page_version_actor.page_id
               AND p.place_id IN (SELECT app.places_with_permission('project.history')))
    AND app.sees_page_past(page_version_actor.page_id, page_version_actor.last_change_at)
  );

-- As before, but behind entries that a departure may hide it goes on far from their number, which would
-- tell how many there are.
CREATE OR REPLACE FUNCTION app.next_page_version(page uuid) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE((
    SELECT CASE WHEN EXISTS (
             SELECT 1 FROM app.page_departure d
              WHERE d.page_id = page AND d.guarded AND d.left_at > COALESCE(v.last_change_at, v.created_at))
           THEN (v.number / 1000 + 1) * 1000 + 1 ELSE v.number + 1 END
      FROM app.page_version v WHERE v.page_id = page ORDER BY v.number DESC LIMIT 1), 1)
$$;

-- As before, with the time of the change.
CREATE OR REPLACE FUNCTION app.follow_page_title() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.page SET title_version = NEW.number, titled_at = NEW.created_at WHERE id = NEW.page_id;
  INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id, token_id, token_name,
                                      last_change_at)
  SELECT NEW.page_id, NEW.workspace_id, NEW.number, 1, NEW.created_by, NEW.created_by_token,
         (SELECT t.name FROM app.api_token t WHERE t.id = NEW.created_by_token), NEW.created_at
   WHERE NEW.created_by IS NOT NULL;
  RETURN NULL;
END;
$$;

-- As before, with the time of the last change that it holds, of all and of each actor.
CREATE OR REPLACE FUNCTION app.save_page_version(page uuid, saved integer, saved_blocks jsonb, why text, label text)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
  -- All of one length, one entry per actor.
  accounts uuid[];
  tokens uuid[];
  latest timestamptz[];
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
  SELECT array_agg(o.account ORDER BY o.at, o.account, o.token), array_agg(o.token ORDER BY o.at, o.account, o.token),
         array_agg(o.latest ORDER BY o.at, o.account, o.token)
    INTO accounts, tokens, latest
    FROM (
      SELECT x.account, x.token, min(x.at) AS at, max(x.at) AS latest FROM (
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
                                format, blocks, created_by, created_by_token, created_at, last_change_at)
  VALUES (page, found_page.workspace_id, added, found_page.title, found_page.type_id, why, label, found_revision,
          (found_blocks->>'formatVersion')::integer, found_blocks,
          CASE WHEN why <> 'automatic' THEN app.acting_account() END,
          CASE WHEN why <> 'automatic' THEN app.acting_token() END, clock_timestamp(),
          -- Whoever asks for a version does something of their own, the others are as old as what they hold. One of
          -- an older text is as old as that, whatever became of the title since.
          CASE WHEN why <> 'requested' THEN COALESCE(
            (SELECT c.created_at FROM app.page_change c
              WHERE c.page_id = page AND c.revision = found_revision AND found_revision < found_page.revision),
            (SELECT max(l.at) FROM unnest(latest) l (at))) END);
  INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id, token_id, token_name,
                                      last_change_at)
  SELECT page, found_page.workspace_id, added, o.position, o.account, o.token,
         (SELECT t.name FROM app.api_token t WHERE t.id = o.token), o.latest
    FROM unnest(accounts, tokens, latest) WITH ORDINALITY o (account, token, latest, position)
   WHERE o.account IS NOT NULL;
  UPDATE app.page_head h SET covered_revision = GREATEST(found_page.covered, found_revision) WHERE h.page_id = page;
  RETURN added;
END;
$$;

-- As before, but the notification of what was written in another place has the time of the writing.
CREATE OR REPLACE FUNCTION app.tell_mentions(
  of_task uuid, of_page uuid, counted integer, latest integer, named jsonb, mentions jsonb
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  added jsonb;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The order of locks is that of app.deliver_notification.
  IF of_page IS NOT NULL THEN
    PERFORM 1 FROM app.page p WHERE p.id = of_page AND p.deleted_at IS NULL FOR KEY SHARE;
  ELSE
    PERFORM 1 FROM app.task t WHERE t.id = of_task AND t.deleted_at IS NULL FOR KEY SHARE;
  END IF;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  added := (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'place', f.place, 'account', f.account, 'block', f.block,
             'writer', w.created_by, 'token', w.created_by_token, 'at', w.created_at)), '[]')
      FROM (SELECT (e.entry ->> 'account')::uuid AS account, e.entry ->> 'block' AS block,
                   (e.entry ->> 'revision')::integer AS revision, e.place
              FROM jsonb_array_elements(mentions) WITH ORDINALITY AS e (entry, place)) f
      JOIN LATERAL (
        SELECT c.created_by, c.created_by_token, c.created_at FROM app.page_change c
         WHERE c.page_id = of_page AND c.revision = f.revision
        UNION ALL
        SELECT c.created_by, c.created_by_token, c.created_at FROM app.task_description_change c
         WHERE c.task_id = of_task AND c.revision = f.revision
        UNION ALL
        SELECT t.created_by, t.created_by_token, t.created_at FROM app.task t
         WHERE t.id = of_task AND f.revision = 0) w ON w.created_by IS NOT NULL);
  -- Only when the job did not wait for a pause: who has just typed a name may still take it back.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(added) AS e (entry)
              WHERE (e.entry ->> 'at')::timestamptz > clock_timestamp() - interval '30 seconds') THEN
    PERFORM app.queue_mentions(of_task, of_page);
    RETURN;
  END IF;
  UPDATE app.mention_count m
     SET revision = latest, counts = named,
         silent = ARRAY(SELECT s.revision FROM unnest(m.silent) AS s (revision) WHERE s.revision > latest)
   WHERE (m.task_id = of_task OR m.page_id = of_page) AND m.revision = counted;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM 1 FROM app.auth_user u
    WHERE u.id IN (SELECT (e.entry ->> 'account')::uuid FROM jsonb_array_elements(added) AS e (entry)
                   UNION SELECT (e.entry ->> 'writer')::uuid FROM jsonb_array_elements(added) AS e (entry))
    ORDER BY u.id FOR KEY SHARE;
  PERFORM 1 FROM app.api_token a
    WHERE a.id IN (SELECT (e.entry ->> 'token')::uuid FROM jsonb_array_elements(added) AS e (entry))
    ORDER BY a.id FOR KEY SHARE;
  -- Several mentions of an account by the same writer are one notification, which leads to the first.
  INSERT INTO app.notification (account_id, event, events, task_id, page_id, block_id,
                                actor_id, actor_token_id, token_name, created_at)
  SELECT f.account, 'mention', ARRAY['mention'], of_task, of_page, CASE WHEN of_page IS NOT NULL THEN f.block END,
         f.writer, f.token, (SELECT a.name FROM app.api_token a WHERE a.id = f.token),
         -- What was written before the page left its place belongs to its history there, see app.sees_page_past.
         CASE WHEN EXISTS (SELECT 1 FROM app.page_departure d WHERE d.page_id = of_page AND d.left_at > f.at)
              THEN f.at ELSE clock_timestamp() END
    FROM (SELECT DISTINCT ON (x.account, x.writer, x.token) x.*
            FROM jsonb_to_recordset(added) AS x (place integer, account uuid, block text, writer uuid, token uuid, at timestamptz)
           ORDER BY x.account, x.writer, x.token, x.place) f
    JOIN app.auth_user u ON u.id = f.account AND u.locked_at IS NULL AND u.deleted_at IS NULL
   -- Nobody needs to hear what they wrote themselves, but what their agent wrote.
   WHERE (f.account <> f.writer OR f.token IS NOT NULL)
     AND app.may_mention(f.writer, f.token, f.account, of_task, of_page)
   ORDER BY f.place
   -- As for one comment.
   LIMIT 50;
END;
$$;
