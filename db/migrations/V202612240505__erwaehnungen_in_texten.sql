-- Mentions on pages and in the descriptions of tasks. Such a text is stored while somebody writes, so a
-- mention counts only once nobody has changed the text for a minute. Then a job compares how often the
-- text names each account with how often it did when it was last counted. Only more than that is new: a
-- mention that moves or is written anew tells nobody again.
--
-- What was there before, what an import takes over and what a restored version brings back counts
-- without telling anybody.

-- A mention outside of a comment tells who wrote it itself, and on a page where it stands.
ALTER TABLE app.notification
  DROP CONSTRAINT notification_mention_check,
  ADD COLUMN block_id text,
  ADD CONSTRAINT notification_mention_check CHECK (
    CASE WHEN event = 'mention' THEN events = '{mention}' AND count = 1 AND project_id IS NULL
                AND (comment_id IS NULL OR task_id IS NOT NULL)
                AND (block_id IS NULL OR page_id IS NOT NULL)
         ELSE 'mention' <> ALL (events) AND comment_id IS NULL AND block_id IS NULL END);
-- As before. Every mention stands for itself, now also without a comment.
DROP INDEX app.notification_bundle_idx;
CREATE UNIQUE INDEX notification_bundle_idx
  ON app.notification (account_id, COALESCE(task_id, page_id, project_id))
  WHERE read_at IS NULL AND event <> 'mention';

-- As before, but told apart from mentions by the event.
CREATE OR REPLACE FUNCTION app.add_notification(
  recipient uuid, what text, of_task uuid, of_page uuid, of_project uuid, actor uuid, token uuid,
  happened_at timestamptz
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF of_task IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM app.notification n
        WHERE n.account_id = recipient AND n.task_id = of_task AND n.read_at IS NULL AND n.event <> 'mention')
     AND (SELECT count(*) FROM app.notification n
           WHERE n.account_id = recipient AND n.task_id IS NOT NULL AND n.read_at IS NULL
             AND n.event <> 'mention' AND n.created_at > happened_at - interval '10 minutes') >= 20 THEN
    of_project := (
      SELECT tp.project_id FROM app.task_project tp
       WHERE tp.task_id = of_task AND app.account_has_place_permission(recipient, tp.project_id, 'project.view')
       ORDER BY EXISTS (SELECT 1 FROM app.watch m
                         WHERE m.account_id = recipient AND m.project_id = tp.project_id AND m.state = 'muted'),
                tp.project_id
       LIMIT 1);
    of_task := CASE WHEN of_project IS NULL THEN of_task END;
  END IF;

  INSERT INTO app.notification AS n (account_id, event, events, task_id, page_id, project_id,
                                     actor_id, actor_token_id, token_name, created_at)
  SELECT recipient, what, ARRAY[what], of_task, of_page, of_project, actor, token,
         (SELECT a.name FROM app.api_token a WHERE a.id = token), happened_at
   WHERE NOT EXISTS (
     SELECT 1 FROM app.notification d
      WHERE d.account_id = recipient AND d.created_at = happened_at AND d.event = what
        AND COALESCE(d.task_id, d.page_id, d.project_id) = COALESCE(of_task, of_page, of_project))
  ON CONFLICT (account_id, COALESCE(task_id, page_id, project_id)) WHERE read_at IS NULL AND event <> 'mention'
  DO UPDATE SET
    count = n.count + 1,
    events = CASE WHEN excluded.event = ANY (n.events) THEN n.events ELSE n.events || excluded.event END,
    event = CASE WHEN excluded.created_at >= n.created_at THEN excluded.event ELSE n.event END,
    actor_id = CASE WHEN excluded.created_at >= n.created_at THEN excluded.actor_id ELSE n.actor_id END,
    actor_token_id = CASE WHEN excluded.created_at >= n.created_at THEN excluded.actor_token_id
                          ELSE n.actor_token_id END,
    token_name = CASE WHEN excluded.created_at >= n.created_at THEN excluded.token_name ELSE n.token_name END,
    created_at = GREATEST(n.created_at, excluded.created_at);
END;
$$;

-- Up to where the mentions of a text are counted. Without a row nobody has changed the text since
-- there is this table, or since an import added it. Only for the functions below: it says who is
-- mentioned, also to somebody who may not see it.
CREATE TABLE app.mention_count (
  task_id  uuid    UNIQUE REFERENCES app.task (id) ON DELETE CASCADE,
  page_id  uuid    UNIQUE REFERENCES app.page (id) ON DELETE CASCADE,
  -- Of the description or content. -1: not even the text a new task came with.
  revision integer NOT NULL,
  -- How often the text named each account at that revision. Null: still to be read from the text.
  counts   jsonb,
  -- Later revisions that count without telling anybody.
  silent   integer[] NOT NULL DEFAULT '{}',
  CHECK (num_nonnulls(task_id, page_id) = 1)
);
REVOKE ALL ON app.mention_count FROM buketz_app;
ALTER TABLE app.mention_count ENABLE ROW LEVEL SECURITY;

-- Lets the worker count a minute after the last change, but not later than ten after the first one.
CREATE FUNCTION app.queue_mentions(of_task uuid, of_page uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.job AS j (type, key, payload, run_at, max_attempts)
  VALUES ('notifications.mentions', COALESCE(of_task, of_page)::text,
          jsonb_build_object('taskId', of_task, 'pageId', of_page), now() + interval '1 minute', 2147483647)
  ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL
  DO UPDATE SET run_at = LEAST(excluded.run_at, j.created_at + interval '10 minutes')
$$;

-- An import, or a version that is being restored.
CREATE FUNCTION app.mentions_are_silent() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(current_setting('buketz.webhooks', true), '') = 'off'
      OR COALESCE(current_setting('buketz.mentions', true), '') = 'off'
$$;

-- With every change of a text, under the lock of its head. `may_add`: whether it can add a mention.
-- A text without any, which is nearly every one, needs nothing more than a look at its row.
CREATE FUNCTION app.await_mentions(of_task uuid, of_page uuid, changed integer, may_add boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_silent CONSTANT boolean := app.mentions_are_silent();
  known record;
BEGIN
  SELECT m.revision, m.counts INTO known
    FROM app.mention_count m WHERE m.task_id = of_task OR m.page_id = of_page;
  IF NOT FOUND THEN
    INSERT INTO app.mention_count (task_id, page_id, revision)
    VALUES (of_task, of_page, CASE WHEN is_silent THEN changed ELSE changed - 1 END);
    IF is_silent THEN
      RETURN;
    END IF;
  ELSIF known.counts = '{}' AND NOT may_add AND NOT EXISTS (
    SELECT 1 FROM app.job j
     WHERE j.type = 'notifications.mentions' AND j.key = COALESCE(of_task, of_page)::text AND j.status = 'queued'
  ) THEN
    RETURN;
  ELSIF is_silent AND known.revision = changed - 1 THEN
    -- Nothing waits to be counted.
    UPDATE app.mention_count m SET revision = changed, counts = NULL
     WHERE m.task_id = of_task OR m.page_id = of_page;
    RETURN;
  ELSIF is_silent THEN
    UPDATE app.mention_count m SET silent = m.silent || changed
     WHERE m.task_id = of_task OR m.page_id = of_page;
  END IF;
  PERFORM app.queue_mentions(of_task, of_page);
END;
$$;

-- A mention is an element of that name in the Yjs update that adds it, spelled out in the bytes. The
-- word in a text only makes the worker look.
CREATE FUNCTION app.await_page_mentions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.await_mentions(NULL, NEW.page_id, NEW.revision, position('mention'::bytea IN NEW.yjs_update) > 0);
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_change_mentions AFTER INSERT ON app.page_change
  FOR EACH ROW EXECUTE FUNCTION app.await_page_mentions();

CREATE FUNCTION app.await_description_mentions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.await_mentions(NEW.task_id, NULL, NEW.revision, position('mention'::bytea IN NEW.yjs_update) > 0);
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_description_change_mentions AFTER INSERT ON app.task_description_change
  FOR EACH ROW EXECUTE FUNCTION app.await_description_mentions();

-- The description of a new task is in no log.
CREATE FUNCTION app.await_new_task_mentions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.created_by IS NOT NULL AND NOT app.mentions_are_silent() THEN
    INSERT INTO app.mention_count (task_id, revision, counts) VALUES (NEW.id, -1, '{}');
    PERFORM app.queue_mentions(NEW.id, NULL);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_added_mentions AFTER INSERT ON app.task
  FOR EACH ROW WHEN (NEW.description LIKE '%:mention%') EXECUTE FUNCTION app.await_new_task_mentions();

-- Nothing in the trash is counted, so it is due again for what comes back.
CREATE FUNCTION app.resume_mentions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.queue_mentions(m.task_id, m.page_id)
     FROM app.mention_count m WHERE m.task_id = NEW.id OR m.page_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_restored_mentions AFTER UPDATE OF deleted_at ON app.task
  FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.resume_mentions();
CREATE TRIGGER page_restored_mentions AFTER UPDATE OF deleted_at ON app.page
  FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.resume_mentions();

-- What the worker needs to count a text: the row above, the current revision, and what that consists
-- of. `state` is the checkpoint at or before the counted revision, or the first one after it when the
-- log was shortened since. `updates` are all changes after that, one per revision, `actors` who made
-- each. A description without a log is in `description`. Nothing for what is gone, in the trash or
-- counted already.
CREATE FUNCTION app.uncounted_mentions(of_task uuid, of_page uuid)
  RETURNS TABLE (revision integer, counts jsonb, silent integer[], latest integer, state_revision integer,
                 state bytea, description text, updates bytea[], actors text[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH log AS (
    SELECT c.revision, c.yjs_update, c.created_by, c.created_by_token
      FROM app.page_change c WHERE c.page_id = of_page
    UNION ALL
    SELECT c.revision, c.yjs_update, c.created_by, c.created_by_token
      FROM app.task_description_change c WHERE c.task_id = of_task
  ), states AS (
    SELECT s.revision, s.state FROM app.page_state s WHERE s.page_id = of_page
    UNION ALL
    SELECT s.revision, s.state FROM app.task_description_state s WHERE s.task_id = of_task
  ), head AS (
    SELECT h.revision, NULL AS description
      FROM app.page_head h JOIN app.page p ON p.id = h.page_id
     WHERE h.page_id = of_page AND p.deleted_at IS NULL
    UNION ALL
    SELECT COALESCE(h.revision, 0), COALESCE(h.text, t.description)
      FROM app.task t LEFT JOIN app.task_description_head h ON h.task_id = t.id
     WHERE t.id = of_task AND t.deleted_at IS NULL
  )
  SELECT m.revision, m.counts, m.silent, head.revision, base.revision, base.state,
         CASE WHEN base.revision IS NULL THEN head.description END,
         ARRAY(SELECT l.yjs_update FROM log l
                WHERE l.revision > base.revision AND l.revision <= head.revision ORDER BY l.revision),
         ARRAY(SELECT concat_ws(' ', l.created_by, l.created_by_token) FROM log l
                WHERE l.revision > base.revision AND l.revision <= head.revision ORDER BY l.revision)
    FROM app.mention_count m
   CROSS JOIN head
    LEFT JOIN LATERAL (
      SELECT s.revision, s.state FROM states s
       WHERE s.revision <= head.revision
         -- Without a gap up to now.
         AND head.revision - s.revision = (
           SELECT count(*) FROM log l WHERE l.revision > s.revision AND l.revision <= head.revision)
       ORDER BY s.revision <= m.revision DESC, abs(s.revision - m.revision) LIMIT 1) base ON true
   WHERE app.acting_account() IS NULL
     AND (m.task_id = of_task OR m.page_id = of_page)
     AND (m.revision < head.revision OR m.counts IS NULL)
$$;

-- Whether somebody may mention the account in the task or on the page: both see it from one place that
-- the token of the writer includes. Somebody who only has access through another place is left out,
-- as in app.mentionable_accounts. For accounts other than the acting one, hence internal.
CREATE FUNCTION app.may_mention(writer uuid, token uuid, account uuid, of_task uuid, of_page uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT tp.project_id AS id, tp.workspace_id FROM app.task_project tp WHERE tp.task_id = of_task
            UNION ALL
            SELECT p.place_id, p.workspace_id FROM app.page p WHERE p.id = of_page) o
     WHERE (token IS NULL OR EXISTS (
             SELECT 1 FROM app.api_token t
              WHERE t.id = token AND (t.workspace_ids IS NULL OR o.workspace_id = ANY (t.workspace_ids)
                OR o.id = ANY (t.project_ids))))
       AND app.account_has_place_permission(writer, o.id, 'project.view')
       AND app.account_has_place_permission(account, o.id, 'project.view'))
$$;

-- Ends a count: the text is counted up to the revision `latest`, and whoever is new in it is told.
-- `mentions` has one entry per new mention in the order of the text: account, block and the revision
-- that added it, 0 for the text a task came with. Who wrote that and whether they may mention the
-- account is up to this function, not to the caller. The count went on from `counted`: when the row
-- is no longer there, another worker was faster and has told already.
CREATE FUNCTION app.tell_mentions(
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
                                actor_id, actor_token_id, token_name)
  SELECT f.account, 'mention', ARRAY['mention'], of_task, of_page, CASE WHEN of_page IS NOT NULL THEN f.block END,
         f.writer, f.token, (SELECT a.name FROM app.api_token a WHERE a.id = f.token)
    FROM (SELECT DISTINCT ON (x.account, x.writer, x.token) x.*
            FROM jsonb_to_recordset(added) AS x (place integer, account uuid, block text, writer uuid, token uuid)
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
REVOKE EXECUTE ON FUNCTION
  app.queue_mentions(uuid, uuid), app.await_mentions(uuid, uuid, integer, boolean),
  app.may_mention(uuid, uuid, uuid, uuid, uuid)
  FROM PUBLIC;
