-- Mentions in the descriptions of entries, by the rules of those in the descriptions of tasks, see
-- app.mention_count: they count once nobody has changed the text for a minute, and only more than there were
-- is new. A description has no log that tells who added which, so this notes it until they are counted.

ALTER TABLE app.mention_count
  ADD COLUMN base_entry_id uuid UNIQUE REFERENCES app.base_entry_with_trash (id) ON DELETE CASCADE,
  DROP CONSTRAINT mention_count_check,
  ADD CONSTRAINT mention_count_check CHECK (num_nonnulls(task_id, page_id, base_entry_id) = 1);

-- One row per mention that a change added since the description was counted. Whether it really is one, and
-- not in code, only the count tells. An account that does not exist counts as well.
CREATE TABLE app.base_entry_mention (
  id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id         uuid        NOT NULL REFERENCES app.base_entry_with_trash (id) ON DELETE CASCADE,
  account_id       uuid        NOT NULL,
  created_by       uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE CASCADE,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX base_entry_mention_entry_idx ON app.base_entry_mention (entry_id, account_id);
CREATE INDEX base_entry_mention_created_by_idx ON app.base_entry_mention (created_by);
CREATE INDEX base_entry_mention_created_by_token_idx ON app.base_entry_mention (created_by_token);
REVOKE ALL ON app.base_entry_mention FROM buketz_app;
ALTER TABLE app.base_entry_mention ENABLE ROW LEVEL SECURITY;

-- A mention of an entry without a comment is in its description.
ALTER TABLE app.notification
  DROP CONSTRAINT notification_base_comment_check,
  ADD CONSTRAINT notification_base_comment_check
    CHECK (base_comment_id IS NULL OR (event = 'mention' AND base_entry_id IS NOT NULL));

-- app.queue_mentions for an entry.
CREATE FUNCTION app.queue_entry_mentions(entry uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.job AS j (type, key, payload, run_at, max_attempts)
  VALUES ('notifications.mentions', entry::text, jsonb_build_object('baseEntryId', entry), now() + interval '1 minute',
          2147483647)
  ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL
  DO UPDATE SET run_at = LEAST(excluded.run_at, j.created_at + interval '10 minutes')
$$;

-- How often a text names each account like a mention does.
CREATE FUNCTION app.ids_like_mentions(body text) RETURNS TABLE (id uuid, times integer)
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.found[1]::uuid, count(*)::integer
    FROM regexp_matches(body, 'account\s*=\s*["'']?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})', 'gi') AS m (found)
   WHERE body LIKE '%:mention%' GROUP BY 1
$$;

CREATE FUNCTION app.await_entry_mentions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  before CONSTANT text := CASE TG_OP WHEN 'UPDATE' THEN OLD.text ELSE '' END;
  -- By account how many more there are than before, below 0 how many less.
  difference CONSTANT jsonb := (
    SELECT COALESCE(jsonb_object_agg(COALESCE(n.id, o.id), COALESCE(n.times, 0) - COALESCE(o.times, 0)), '{}')
      FROM app.ids_like_mentions(NEW.text) n FULL JOIN app.ids_like_mentions(before) o ON o.id = n.id
     WHERE n.times IS DISTINCT FROM o.times);
BEGIN
  INSERT INTO app.mention_count (base_entry_id, revision, counts) VALUES (NEW.entry_id, 0, '{}')
  ON CONFLICT (base_entry_id) DO NOTHING;
  -- What is taken back was never added, first of all by the same writer.
  DELETE FROM app.base_entry_mention m WHERE m.id IN (
    SELECT x.id
      FROM (SELECT a.id, -d.value::integer AS less, row_number() OVER (
                     PARTITION BY a.account_id
                     ORDER BY (a.created_by, a.created_by_token) IS NOT DISTINCT FROM (NEW.changed_by, NEW.changed_by_token) DESC,
                              a.id DESC) AS n
              FROM app.base_entry_mention a
              JOIN jsonb_each_text(difference) d ON d.key = a.account_id::text AND d.value::integer < 0
             WHERE a.entry_id = NEW.entry_id) x
     WHERE x.n <= x.less);
  IF NEW.changed_by IS NOT NULL AND NOT app.mentions_are_silent() THEN
    INSERT INTO app.base_entry_mention (entry_id, account_id, created_by, created_by_token)
    SELECT NEW.entry_id, d.key::uuid, NEW.changed_by, NEW.changed_by_token
      FROM jsonb_each_text(difference) d CROSS JOIN generate_series(1, d.value::integer);
  END IF;
  -- Any change puts off a count that waits.
  IF difference <> '{}' OR EXISTS (
       SELECT 1 FROM app.job j
        WHERE j.type = 'notifications.mentions' AND j.key = NEW.entry_id::text AND j.status = 'queued') THEN
    PERFORM app.queue_entry_mentions(NEW.entry_id);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_entry_description_added_mentions AFTER INSERT ON app.base_entry_description
  FOR EACH ROW WHEN (NEW.text LIKE '%:mention%') EXECUTE FUNCTION app.await_entry_mentions();
CREATE TRIGGER base_entry_description_changed_mentions AFTER UPDATE OF text ON app.base_entry_description
  FOR EACH ROW WHEN (NEW.text LIKE '%:mention%' OR OLD.text LIKE '%:mention%')
  EXECUTE FUNCTION app.await_entry_mentions();

-- The text of an entry whose mentions are to be counted, for the worker. Nothing for one that is gone, in the
-- trash or counted already.
CREATE FUNCTION app.uncounted_entry_mentions(entry uuid) RETURNS TABLE (revision integer, description text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT d.revision, d.text
    FROM app.base_entry_description d
    JOIN app.mention_count m ON m.base_entry_id = d.entry_id AND m.revision < d.revision
   WHERE d.entry_id = entry AND app.acting_account() IS NULL AND NOT app.is_base_entry_gone(entry)
$$;

-- app.may_mention at an entry.
CREATE FUNCTION app.may_mention_at_base_entry(writer uuid, token uuid, account uuid, entry uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.base_entry e
     WHERE e.id = entry
       AND (token IS NULL OR EXISTS (
             SELECT 1 FROM app.api_token t
              WHERE t.id = token AND (t.workspace_ids IS NULL OR e.workspace_id = ANY (t.workspace_ids)
                OR e.base_id = ANY (t.project_ids))))
       AND app.account_has_place_permission(writer, e.base_id, 'project.view')
       AND app.account_has_place_permission(account, e.base_id, 'project.view'))
$$;

-- app.tell_mentions for an entry: `named` are the accounts that the text of the revision `latest` mentions, in
-- its order and as often as it does. Who added what is new and whether they may mention the account is up to
-- this function. What nobody is known to have added counts without telling anybody.
CREATE FUNCTION app.tell_entry_mentions(entry uuid, latest integer, named uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  current_revision integer;
  counted jsonb;
  added jsonb;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM app.base_entry e WHERE e.id = entry FOR KEY SHARE;
  IF app.is_base_entry_gone(entry) THEN
    RETURN;
  END IF;
  -- Holds off the next change of the text.
  SELECT d.revision INTO current_revision FROM app.base_entry_description d WHERE d.entry_id = entry FOR UPDATE;
  SELECT m.counts INTO counted FROM app.mention_count m WHERE m.base_entry_id = entry AND m.revision < latest FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  added := (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('place', x.place, 'account', x.account_id, 'writer', x.created_by,
                                                 'token', x.created_by_token, 'at', x.created_at)), '[]')
      FROM (SELECT a.*, w.place, w.more, row_number() OVER (PARTITION BY a.account_id ORDER BY a.id DESC) AS n
              FROM app.base_entry_mention a
              JOIN (SELECT o.id, min(o.place) AS place, count(*) - COALESCE((counted ->> o.id::text)::integer, 0) AS more
                      FROM unnest(named) WITH ORDINALITY AS o (id, place) GROUP BY o.id) w ON w.id = a.account_id
             WHERE a.entry_id = entry) x
     WHERE x.n <= x.more);
  -- Changed since it was read, or the job did not wait for a pause, see app.tell_mentions.
  IF current_revision <> latest OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(added) AS e (entry)
        WHERE (e.entry ->> 'at')::timestamptz > clock_timestamp() - interval '30 seconds') THEN
    PERFORM app.queue_entry_mentions(entry);
    RETURN;
  END IF;
  UPDATE app.mention_count m
     SET revision = latest,
         counts = (SELECT COALESCE(jsonb_object_agg(o.id, o.times), '{}')
                     FROM (SELECT n.id, count(*) AS times FROM unnest(named) AS n (id) GROUP BY n.id) o)
   WHERE m.base_entry_id = entry;
  DELETE FROM app.base_entry_mention a WHERE a.entry_id = entry;

  PERFORM 1 FROM app.auth_user u
    WHERE u.id IN (SELECT (e.entry ->> 'account')::uuid FROM jsonb_array_elements(added) AS e (entry)
                   UNION SELECT (e.entry ->> 'writer')::uuid FROM jsonb_array_elements(added) AS e (entry))
    ORDER BY u.id FOR KEY SHARE;
  PERFORM 1 FROM app.api_token a
    WHERE a.id IN (SELECT (e.entry ->> 'token')::uuid FROM jsonb_array_elements(added) AS e (entry))
    ORDER BY a.id FOR KEY SHARE;
  INSERT INTO app.notification (account_id, event, events, base_entry_id, actor_id, actor_token_id, token_name)
  SELECT f.account, 'mention', ARRAY['mention'], entry, f.writer, f.token,
         (SELECT a.name FROM app.api_token a WHERE a.id = f.token)
    FROM (SELECT DISTINCT x.place, x.account, x.writer, x.token
            FROM jsonb_to_recordset(added) AS x (place integer, account uuid, writer uuid, token uuid)) f
    JOIN app.auth_user u ON u.id = f.account AND u.locked_at IS NULL AND u.deleted_at IS NULL
   WHERE (f.account <> f.writer OR f.token IS NOT NULL)
     AND app.may_mention_at_base_entry(f.writer, f.token, f.account, entry)
   ORDER BY f.place
   LIMIT 50;
END;
$$;
REVOKE EXECUTE ON FUNCTION
  app.queue_entry_mentions(uuid), app.may_mention_at_base_entry(uuid, uuid, uuid, uuid)
  FROM PUBLIC;

-- Nothing in the trash is counted, so it is due again for what comes back, also with its table or base.
CREATE FUNCTION app.resume_entry_mentions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  entries uuid[];
BEGIN
  IF TG_ARGV[0] = 'entry' THEN
    entries := ARRAY[NEW.id];
  ELSIF TG_ARGV[0] = 'table' THEN
    entries := ARRAY(SELECT e.id FROM app.mention_count m JOIN app.base_entry e ON e.id = m.base_entry_id
                      WHERE e.table_id = NEW.id);
  ELSE
    entries := ARRAY(SELECT e.id FROM app.mention_count m JOIN app.base_entry e ON e.id = m.base_entry_id
                      WHERE e.base_id = OLD.place_id);
  END IF;
  PERFORM app.queue_entry_mentions(d.entry_id)
     FROM app.base_entry_description d
     JOIN app.mention_count m ON m.base_entry_id = d.entry_id AND m.revision < d.revision
    WHERE d.entry_id = ANY (entries);
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_entry_restored_mentions AFTER UPDATE OF deleted_at ON app.base_entry_with_trash
  FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.resume_entry_mentions('entry');
CREATE TRIGGER base_table_restored_mentions AFTER UPDATE OF deleted_at ON app.base_table_with_trash
  FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.resume_entry_mentions('table');
CREATE TRIGGER base_restored_mentions AFTER DELETE ON app.trashed_place
  FOR EACH ROW WHEN (OLD.kind = 'base') EXECUTE FUNCTION app.resume_entry_mentions('base');
